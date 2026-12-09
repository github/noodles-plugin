import { isAbsolute, join } from "node:path";
import { describeOpenTargets } from "./doc-context.mjs";
import { createGitHubAuthResolver } from "./github-auth.mjs";
import { startNoodleCanvasServer } from "./http-server.mjs";
import { createNoodleApiClient } from "./noodle-api.mjs";
import { createTargetStore } from "./target-store.mjs";

const noodleWriteToolPattern = /^(?:[a-z0-9_-]+-)?noodle_(?:create|edit|update|replace|delete|add)_(?!agent_participation\b)[a-z0-9_]+$/;

export function isNoodleWriteTool(toolName) {
    return typeof toolName === "string" && noodleWriteToolPattern.test(toolName);
}

export function createDocCanvas({
    createCanvas,
    CanvasError,
    getSession,
    authResolver = createGitHubAuthResolver(),
    apiClient = createNoodleApiClient({ authResolver }),
    startServer = startNoodleCanvasServer,
}) {
    const openTargets = new Map();
    const pendingOpens = new Map();
    const panelServers = new Map();
    let targetStore;

    function store(sessionId) {
        const session = getSession();
        // Hosts can invoke callbacks during attachment; waiting on joinSession
        // here could block the RPC that is attaching this extension.
        if (!session) {
            throw new CanvasError("session_initializing", "Noodle Canvas is connecting. Retry opening it after the extension loads.");
        }
        if (sessionId !== session.sessionId) {
            throw new CanvasError("session_mismatch", "The Noodle Canvas target belongs to another session.");
        }
        if (!session.workspacePath || !isAbsolute(session.workspacePath)) {
            throw new CanvasError("workspace_unavailable", "The session workspace is required to remember the Noodle Canvas target.");
        }
        targetStore ??= createTargetStore(join(session.workspacePath, "noodle-canvas-target.json"), sessionId);
        return targetStore;
    }

    async function closePanelServer(instanceId) {
        const server = panelServers.get(instanceId);
        if (!server) return;
        panelServers.delete(instanceId);
        await server.close().catch(() => {});
    }

    async function resolveInitialPanelTitle(effectiveTarget) {
        const activeTitle = typeof effectiveTarget?.activeSelection?.title === "string"
            ? effectiveTarget.activeSelection.title.trim()
            : "";
        if (activeTitle) return activeTitle;

        try {
            const docId = effectiveTarget?.locator?.document_id;
            if (docId && typeof apiClient?.fetchDoc === "function") {
                const pageType = effectiveTarget?.activeSelection?.pageType || "document";
                const docRes = await apiClient.fetchDoc(effectiveTarget, docId, pageType);
                const docTitle = typeof docRes?.document?.title === "string" ? docRes.document.title.trim() : "";
                if (docTitle) return docTitle;
            }
            if (typeof apiClient?.fetchNoodleOverview === "function") {
                const overview = await apiClient.fetchNoodleOverview(effectiveTarget);
                if (docId && Array.isArray(overview?.docs)) {
                    const matched = overview.docs.find((d) => d?.id === docId);
                    const matchedTitle = typeof matched?.title === "string" ? matched.title.trim() : "";
                    if (matchedTitle) return matchedTitle;
                }
                const noodleTitle = typeof overview?.noodle?.title === "string" ? overview.noodle.title.trim() : "";
                if (noodleTitle && noodleTitle !== `${overview.owner} / Noodle ${overview.number}`) {
                    return noodleTitle;
                }
            }
        } catch {
            // Fall back to coordinate-based displayTitle when offline or unauthenticated.
        }
        return effectiveTarget.displayTitle;
    }

    return {
        hooks: {
            onUserPromptSubmitted: () => {
                const additionalContext = describeOpenTargets(openTargets);
                return additionalContext ? { additionalContext } : undefined;
            },
            onPostToolUse: (input) => {
                if (!isNoodleWriteTool(input?.toolName)) return undefined;
                for (const server of panelServers.values()) {
                    server.broadcastEvent({ type: "refresh" });
                }
                return undefined;
            },
        },
        canvases: [createCanvas({
            id: "noodle-doc",
            displayName: "Noodle / Doc",
            description: "Open a GitHub Noodle or Doc alongside chat.",
            inputSchema: {
                type: "object",
                properties: {
                    url: {
                        type: "string",
                        description: "Organization or personal Noodle or Doc URL on GitHub. Omit to restore this session's saved target.",
                    },
                },
                additionalProperties: false,
            },
            actions: [{
                name: "get_source",
                description: "Return the selected page or the URL opened in this panel, with its MCP locator.",
                inputSchema: { type: "object", properties: {}, additionalProperties: false },
                handler: (ctx) => {
                    store(ctx.sessionId);
                    const target = openTargets.get(ctx.instanceId);
                    if (!target) throw new CanvasError("target_not_open", "Open the Noodle Canvas before reading its target.");
                    return {
                        ...target,
                        observation: target.activeSelection
                            ? "Selected in the panel."
                            : "Opened URL; no selection reported.",
                    };
                },
            }],
            open: async (ctx) => {
                const targetStore = store(ctx.sessionId);
                const token = Symbol();
                pendingOpens.set(ctx.instanceId, token);
                try {
                    const target = await targetStore.select(ctx.input?.url);
                    if (pendingOpens.get(ctx.instanceId) !== token) {
                        throw new CanvasError("target_open_cancelled", "The Noodle Canvas was closed or a newer open replaced this request.");
                    }

                    let effectiveTarget = target;
                    let serverEntry = panelServers.get(ctx.instanceId);
                    if (serverEntry) {
                        effectiveTarget = serverEntry.updateTarget(target) ?? target;
                    } else {
                        let createdServer;
                        createdServer = await startServer({
                            initialTarget: target,
                            apiClient,
                            onActiveTargetChanged: (updatedTarget) => {
                                if (panelServers.get(ctx.instanceId) === createdServer && openTargets.has(ctx.instanceId)) {
                                    openTargets.set(ctx.instanceId, updatedTarget);
                                }
                            },
                        });
                        if (pendingOpens.get(ctx.instanceId) !== token) {
                            await createdServer.close().catch(() => {});
                            throw new CanvasError("target_open_cancelled", "The Noodle Canvas was closed or a newer open replaced this request.");
                        }
                        serverEntry = createdServer;
                        panelServers.set(ctx.instanceId, serverEntry);
                    }

                    const panelTitle = await resolveInitialPanelTitle(effectiveTarget);
                    if (pendingOpens.get(ctx.instanceId) !== token) {
                        throw new CanvasError("target_open_cancelled", "The Noodle Canvas was closed or a newer open replaced this request.");
                    }

                    openTargets.set(ctx.instanceId, effectiveTarget);
                    return {
                        title: panelTitle,
                        url: serverEntry.url,
                        targetUrl: target.url,
                        status: "Local viewer ready.",
                    };
                } catch (error) {
                    if (error instanceof CanvasError) throw error;
                    throw new CanvasError("target_open_failed", error.message);
                } finally {
                    if (pendingOpens.get(ctx.instanceId) === token) pendingOpens.delete(ctx.instanceId);
                }
            },
            onClose: (ctx) => {
                pendingOpens.delete(ctx.instanceId);
                openTargets.delete(ctx.instanceId);
                void closePanelServer(ctx.instanceId);
            },
        })],
    };
}
