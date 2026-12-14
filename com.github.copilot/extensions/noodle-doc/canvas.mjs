import { isAbsolute, join } from "node:path";
import { describeOpenTargets } from "./doc-context.mjs";
import { createGitHubAuthResolver } from "./github-auth.mjs";
import { startNoodleCanvasServer } from "./http-server.mjs";
import { createNoodleApiClient, createRuntimeFetch, extractTargetCoordinates } from "./noodle-api.mjs";
import { createTargetStore } from "./target-store.mjs";

const noodleWriteToolPattern = /^(?:[a-z0-9_-]+-)?noodle_(?:create|edit|update|replace|delete|add|star|unstar|reorder)_(?!agent_participation\b)[a-z0-9_]+$/;

export function isNoodleWriteTool(toolName) {
    return typeof toolName === "string" && noodleWriteToolPattern.test(toolName);
}

function sanitizeSingleLineLabel(value) {
    return String(value ?? "")
        .replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ")
        .replace(/\s+/g, " ")
        .trim();
}

export function formatPassageAttachmentTitle(rawDocTitle, rawQuote, maxLength = 60) {
    const cleanTitle = sanitizeSingleLineLabel(rawDocTitle) || "Noodle";
    const cleanQuote = sanitizeSingleLineLabel(rawQuote);
    if (!cleanQuote) {
        return cleanTitle.length > maxLength
            ? `${cleanTitle.slice(0, Math.max(1, maxLength - 1)).trimEnd()}…`
            : cleanTitle;
    }
    const maxTitleBudget = Math.min(24, Math.max(8, maxLength - 16));
    const shortTitle = cleanTitle.length > maxTitleBudget
        ? `${cleanTitle.slice(0, maxTitleBudget - 1).trimEnd()}…`
        : cleanTitle;
    const snippetBudget = Math.max(4, maxLength - (shortTitle.length + 4));
    const shortSnippet = cleanQuote.length > snippetBudget
        ? `${cleanQuote.slice(0, snippetBudget - 1).trimEnd()}…`
        : cleanQuote;
    return `${shortTitle}: "${shortSnippet}"`;
}

function isSameSelectedPassage(a, b) {
    if (!a || !b) return false;
    return a.quote === b.quote &&
        (a.prefix ?? "") === (b.prefix ?? "") &&
        (a.suffix ?? "") === (b.suffix ?? "");
}

function extractServerEndpoint(serverEntry) {
    let port = Number.isInteger(serverEntry?.port) && serverEntry.port > 0 ? serverEntry.port : null;
    let token = typeof serverEntry?.token === "string" && serverEntry.token ? serverEntry.token : null;
    if ((!port || !token) && typeof serverEntry?.url === "string") {
        try {
            const parsed = new URL(serverEntry.url);
            if (!port && parsed.port) port = Number(parsed.port);
            if (!token && parsed.hash) {
                token = new URLSearchParams(parsed.hash.replace(/^#/, "")).get("token");
            }
        } catch {
            // Ignore synthetic test URLs without ports/hashes.
        }
    }
    return { port, token };
}

export function createDocCanvas({
    createCanvas,
    CanvasError,
    getSession,
    authResolver = createGitHubAuthResolver(),
    apiClient = createNoodleApiClient({
        authResolver,
        fetchImpl: createRuntimeFetch(() => getSession()?.fetch),
    }),
    startServer = startNoodleCanvasServer,
}) {
    const openTargets = new Map();
    const pendingOpens = new Map();
    const panelServers = new Map();
    const closedInstances = new Set();
    const pendingEarlyCloses = new Set();
    const inFlightWork = new Set();
    let pendingRehydration = null;
    let targetStore;

    function trackWork(promise) {
        const tracked = Promise.resolve(promise);
        const settled = tracked.then(() => {}, () => {});
        inFlightWork.add(settled);
        settled.finally(() => {
            inFlightWork.delete(settled);
        });
        return tracked;
    }

    function canonicalNoodleKey(target) {
        if (!target) return "";
        try {
            const coords = extractTargetCoordinates(target);
            return `${coords.owner.toLowerCase()}/${coords.number}`;
        } catch {
            return target.noodleUrl ?? "";
        }
    }

    function broadcastPeerPanelsForNoodle(originInstanceId, mutatedTarget) {
        const mutatedKey = canonicalNoodleKey(mutatedTarget);
        for (const [peerId, peerServer] of panelServers.entries()) {
            if (peerId === originInstanceId) continue;
            const peerTarget = openTargets.get(peerId) ?? peerServer.getEffectiveTarget?.();
            const peerKey = canonicalNoodleKey(peerTarget);
            if (!mutatedKey || !peerKey || peerKey === mutatedKey) {
                peerServer.broadcastEvent({ type: "refresh" });
            }
        }
    }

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

    function persistPanelState(ts, instanceId, serverEntry, fallbackUrl, activeSelection, fallbackTarget) {
        const { port, token } = extractServerEndpoint(serverEntry);
        const url = serverEntry?.getTargetUrl?.() ?? fallbackUrl;
        if (!port || !token || typeof url !== "string") return Promise.resolve();
        const effectiveTarget = serverEntry?.getEffectiveTarget?.() ?? fallbackTarget;
        const ownerType = typeof effectiveTarget?.locator?.owner === "string"
            ? (effectiveTarget.locator.owner_type === "user" ? "user" : "organization")
            : undefined;
        // Best-effort cache for post-restart rehydration: ts.select() already validates workspace
        // writability on open(), and transient disk hiccups must not fail live in-panel navigation.
        return trackWork(ts.savePanel(instanceId, {
            url,
            ...(ownerType ? { ownerType } : {}),
            port,
            token,
            activeSelection: activeSelection ?? null,
        }).catch(() => {}));
    }

    function pushPassageAttachmentToComposer(instanceId, updatedTarget, nextSelection) {
        const nextPassage = nextSelection?.selectedPassage ?? updatedTarget?.selectedPassage ?? null;
        if (!nextPassage || typeof nextPassage.quote !== "string" || !nextPassage.quote.trim()) {
            return Promise.resolve();
        }
        const session = getSession();
        const sendFn = session?.rpc?.extensions?.sendAttachmentsToMessage;
        if (typeof sendFn !== "function") {
            return Promise.resolve();
        }
        const docTitle = sanitizeSingleLineLabel(
            nextSelection?.title || updatedTarget?.activeSelection?.title || "",
        );
        const pillTitle = formatPassageAttachmentTitle(
            docTitle || updatedTarget?.displayTitle || "Noodle",
            nextPassage.quote,
            60,
        );
        const selectionKind = nextSelection?.kind || updatedTarget?.activeSelection?.kind || "doc";
        const selectionId = nextSelection?.id || updatedTarget?.locator?.document_id || undefined;
        const idField = selectionKind === "decision"
            ? "decision_id"
            : selectionKind === "status_update"
                ? "status_update_id"
                : "document_id";
        const payload = {
            url: updatedTarget.url,
            noodleUrl: updatedTarget.noodleUrl,
            ...(selectionId ? { [idField]: selectionId } : {}),
            ...(docTitle ? { title: docTitle } : {}),
            selectedPassage: nextPassage,
        };
        const call = (async () => {
            try {
                await sendFn({
                    instanceId,
                    attachments: [{
                        type: "extension_context",
                        title: pillTitle,
                        payload,
                    }],
                });
            } catch {
                // Non-fatal on CLI hosts or older SDKs without sendAttachmentsToMessage.
            }
        })();
        return trackWork(call);
    }

    function handleActiveTargetChanged({
        ts,
        instanceId,
        serverEntry,
        fallbackUrl,
        updatedTarget,
        hasExplicit,
        nextSelection,
        options,
    }) {
        if (panelServers.get(instanceId) !== serverEntry || !openTargets.has(instanceId)) {
            return undefined;
        }
        const prevTarget = openTargets.get(instanceId);
        openTargets.set(instanceId, updatedTarget);
        const persistPromise = persistPanelState(
            ts,
            instanceId,
            serverEntry,
            fallbackUrl,
            hasExplicit ? (nextSelection ?? updatedTarget?.activeSelection ?? null) : null,
            updatedTarget,
        );
        const nextPassage = nextSelection?.selectedPassage ?? updatedTarget?.selectedPassage ?? null;
        const prevPassage = prevTarget?.selectedPassage ?? null;
        const hasValidPassage = Boolean(
            hasExplicit &&
            nextPassage &&
            typeof nextPassage.quote === "string" &&
            nextPassage.quote.trim(),
        );
        const shouldPushAttachment = hasValidPassage && (
            options && typeof options.pushAttachment === "boolean"
                ? options.pushAttachment
                : !isSameSelectedPassage(prevPassage, nextPassage)
        );
        if (!shouldPushAttachment) {
            return persistPromise;
        }
        return Promise.all([
            persistPromise,
            pushPassageAttachmentToComposer(instanceId, updatedTarget, nextSelection),
        ]).then(() => {});
    }

    async function resolveInitialPanelTitle(effectiveTarget) {
        const activeTitle = typeof effectiveTarget?.activeSelection?.title === "string"
            ? effectiveTarget.activeSelection.title.trim()
            : "";
        if (activeTitle) return activeTitle;

        try {
            const docId = effectiveTarget?.locator?.document_id;
            if (docId && typeof apiClient?.fetchDoc === "function") {
                const pageType = effectiveTarget?.activeSelection?.page_type || effectiveTarget?.activeSelection?.pageType || "document";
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

    async function drainPendingEarlyCloses(ts) {
        if (pendingEarlyCloses.size === 0) return;
        const ids = [...pendingEarlyCloses];
        pendingEarlyCloses.clear();
        for (const id of ids) {
            await ts.removePanel(id).catch(() => {});
        }
    }

    function rehydrateSavedPanels() {
        if (pendingRehydration) return pendingRehydration;
        const run = (async () => {
            let ts;
            try {
                const session = getSession();
                if (!session?.sessionId) return [];
                ts = store(session.sessionId);
            } catch {
                return [];
            }

            await drainPendingEarlyCloses(ts);

            let savedPanels;
            try {
                savedPanels = await ts.readPanels();
            } catch {
                return [];
            }

            const rehydrated = [];
            for (const saved of savedPanels) {
                const { instanceId } = saved;
                if (
                    panelServers.has(instanceId) ||
                    pendingOpens.has(instanceId) ||
                    closedInstances.has(instanceId)
                ) {
                    continue;
                }
                try {
                    let createdServer;
                    createdServer = await startServer({
                        initialTarget: saved.target,
                        initialSelection: saved.activeSelection ?? undefined,
                        preferredPort: saved.port,
                        tokenValue: saved.token,
                        apiClient,
                        onNoodleMutated: (mutatedTarget) => {
                            broadcastPeerPanelsForNoodle(instanceId, mutatedTarget);
                        },
                        onActiveTargetChanged: (updatedTarget, hasExplicit, nextSelection, options) =>
                            handleActiveTargetChanged({
                                ts,
                                instanceId,
                                serverEntry: createdServer,
                                fallbackUrl: saved.url,
                                updatedTarget,
                                hasExplicit,
                                nextSelection,
                                options,
                            }),
                    });

                    if (
                        panelServers.has(instanceId) ||
                        pendingOpens.has(instanceId) ||
                        closedInstances.has(instanceId)
                    ) {
                        await createdServer.close().catch(() => {});
                        continue;
                    }

                    panelServers.set(instanceId, createdServer);
                    const effectiveTarget = createdServer.getEffectiveTarget?.() ?? saved.target;
                    openTargets.set(instanceId, effectiveTarget);

                    const { port, token } = extractServerEndpoint(createdServer);
                    if (createdServer.didFallbackPort && port && token) {
                        // Once the preferred port was occupied by another process, the previous token may have
                        // been sent to that listener by an open tab; durably rotate it so later restarts never revive it.
                        const activeSelection = createdServer.getActiveSelection?.() ?? saved.activeSelection ?? null;
                        await persistPanelState(ts, instanceId, createdServer, saved.url, activeSelection, saved.target);
                    }
                    rehydrated.push({
                        instanceId,
                        url: createdServer.url,
                        port,
                        token,
                        didFallbackPort: Boolean(createdServer.didFallbackPort),
                        targetUrl: saved.url,
                    });
                } catch {
                    // Non-fatal: stale or unbindable saved panel state must never crash extension startup.
                }
            }
            return rehydrated;
        })();
        pendingRehydration = run;
        void run.finally(() => {
            if (pendingRehydration === run) {
                pendingRehydration = null;
            }
        });
        return trackWork(run).then(() => run);
    }

    async function flush() {
        while (inFlightWork.size > 0) {
            await Promise.all([...inFlightWork]);
        }
        if (targetStore?.flush) {
            await targetStore.flush();
        }
    }

    return {
        rehydrateSavedPanels,
        flush,
        hooks: {
            onUserPromptSubmitted: () => {
                const buildContext = () => {
                    const additionalContext = describeOpenTargets(openTargets);
                    return additionalContext ? { additionalContext } : undefined;
                };
                if (pendingRehydration) {
                    return pendingRehydration.then(buildContext, buildContext);
                }
                return buildContext();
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
                    const readSource = () => {
                        const target = openTargets.get(ctx.instanceId);
                        if (!target) throw new CanvasError("target_not_open", "Open the Noodle Canvas before reading its target.");
                        return {
                            ...target,
                            observation: target.selectedPassage
                                ? "Selected in the panel (with highlighted passage)."
                                : target.activeSelection
                                    ? "Selected in the panel."
                                    : "Opened URL; no selection reported.",
                        };
                    };
                    if (pendingRehydration && !openTargets.has(ctx.instanceId)) {
                        return pendingRehydration.then(readSource, readSource);
                    }
                    return readSource();
                },
            }],
            open: async (ctx) => {
                const ts = store(ctx.sessionId);
                closedInstances.delete(ctx.instanceId);
                pendingEarlyCloses.delete(ctx.instanceId);
                const token = Symbol();
                pendingOpens.set(ctx.instanceId, token);
                try {
                    await drainPendingEarlyCloses(ts);
                    const target = await ts.select(ctx.input?.url);
                    if (pendingOpens.get(ctx.instanceId) !== token) {
                        throw new CanvasError("target_open_cancelled", "The Noodle Canvas was closed or a newer open replaced this request.");
                    }

                    let effectiveTarget = target;
                    let serverEntry = panelServers.get(ctx.instanceId);
                    if (serverEntry) {
                        serverEntry.didFallbackPort = false;
                        effectiveTarget = serverEntry.updateTarget(target) ?? target;
                    } else {
                        const savedPanels = await ts.readPanels().catch(() => []);
                        const savedPanel = savedPanels.find((entry) => entry.instanceId === ctx.instanceId);
                        if (pendingOpens.get(ctx.instanceId) !== token) {
                            throw new CanvasError("target_open_cancelled", "The Noodle Canvas was closed or a newer open replaced this request.");
                        }

                        let createdServer;
                        createdServer = await startServer({
                            initialTarget: target,
                            initialSelection: savedPanel?.url === target.url ? (savedPanel.activeSelection ?? undefined) : undefined,
                            preferredPort: savedPanel?.port,
                            tokenValue: savedPanel?.token,
                            apiClient,
                            onNoodleMutated: (mutatedTarget) => {
                                broadcastPeerPanelsForNoodle(ctx.instanceId, mutatedTarget);
                            },
                            onActiveTargetChanged: (updatedTarget, hasExplicit, nextSelection, options) =>
                                handleActiveTargetChanged({
                                    ts,
                                    instanceId: ctx.instanceId,
                                    serverEntry: createdServer,
                                    fallbackUrl: target.url,
                                    updatedTarget,
                                    hasExplicit,
                                    nextSelection,
                                    options,
                                }),
                        });
                        if (pendingOpens.get(ctx.instanceId) !== token) {
                            await createdServer.close().catch(() => {});
                            throw new CanvasError("target_open_cancelled", "The Noodle Canvas was closed or a newer open replaced this request.");
                        }
                        serverEntry = createdServer;
                        panelServers.set(ctx.instanceId, serverEntry);
                        effectiveTarget = createdServer.getEffectiveTarget?.() ?? target;
                    }

                    const panelTitle = await resolveInitialPanelTitle(effectiveTarget);
                    if (pendingOpens.get(ctx.instanceId) !== token) {
                        throw new CanvasError("target_open_cancelled", "The Noodle Canvas was closed or a newer open replaced this request.");
                    }

                    const latestTarget = serverEntry.getEffectiveTarget?.() ?? effectiveTarget;
                    const persistedSelection = serverEntry.getActiveSelection?.() ?? latestTarget.activeSelection ?? null;
                    await persistPanelState(ts, ctx.instanceId, serverEntry, target.url, persistedSelection, target);
                    if (pendingOpens.get(ctx.instanceId) !== token) {
                        throw new CanvasError("target_open_cancelled", "The Noodle Canvas was closed or a newer open replaced this request.");
                    }

                    const finalTarget = serverEntry.getEffectiveTarget?.() ?? latestTarget;
                    openTargets.set(ctx.instanceId, finalTarget);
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
                closedInstances.add(ctx.instanceId);
                pendingOpens.delete(ctx.instanceId);
                openTargets.delete(ctx.instanceId);
                let removePromise = Promise.resolve();
                try {
                    const session = getSession();
                    if (session?.sessionId) {
                        removePromise = store(session.sessionId).removePanel(ctx.instanceId).catch(() => {});
                    } else {
                        pendingEarlyCloses.add(ctx.instanceId);
                    }
                } catch {
                    pendingEarlyCloses.add(ctx.instanceId);
                }
                return trackWork(Promise.all([closePanelServer(ctx.instanceId), removePromise]).then(() => {}));
            },
        })],
    };
}
