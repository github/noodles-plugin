import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { randomUUID } from "node:crypto";
import { resolveDocContext } from "./doc-context.mjs";

const validInstanceIdPattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const validCanvasTokenPattern = /^[A-Za-z0-9._~-]{1,256}$/;

export function isValidInstanceId(value) {
    return typeof value === "string" && validInstanceIdPattern.test(value);
}

export function isValidCanvasToken(value) {
    return typeof value === "string" && validCanvasTokenPattern.test(value);
}

function normalizePort(value) {
    return Number.isInteger(value) && value > 0 && value <= 65535 ? value : null;
}

function normalizeOwnerType(value) {
    return value === "organization" || value === "user" ? value : undefined;
}

function targetOwnerType(target) {
    if (typeof target?.locator?.owner !== "string") return undefined;
    return target.locator.owner_type === "user" ? "user" : "organization";
}

function normalizeStoredPanels(rawPanels) {
    if (!rawPanels || typeof rawPanels !== "object" || Array.isArray(rawPanels)) {
        return {};
    }
    const normalized = {};
    for (const [key, entry] of Object.entries(rawPanels)) {
        if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
        const instanceId = typeof entry.instanceId === "string" ? entry.instanceId : key;
        if (!isValidInstanceId(instanceId)) continue;
        const port = normalizePort(entry.port);
        if (!port || !isValidCanvasToken(entry.token) || typeof entry.url !== "string") continue;
        let target;
        try {
            target = resolveDocContext(entry.url, { ownerType: normalizeOwnerType(entry.ownerType) });
        } catch {
            continue;
        }
        const ownerType = targetOwnerType(target);
        const activeSelection = entry.activeSelection && typeof entry.activeSelection === "object" && !Array.isArray(entry.activeSelection)
            ? entry.activeSelection
            : null;
        normalized[instanceId] = {
            instanceId,
            url: target.url,
            ...(ownerType ? { ownerType } : {}),
            port,
            token: entry.token,
            ...(activeSelection ? { activeSelection } : {}),
        };
    }
    return normalized;
}

export function createTargetStore(path, sessionId) {
    let pending = Promise.resolve();

    function enqueue(fn) {
        const result = pending.then(fn, fn);
        pending = result;
        return result;
    }

    async function readRawState() {
        let content;
        try {
            content = await readFile(path, "utf8");
        } catch (error) {
            if (error.code === "ENOENT") return undefined;
            throw new Error("Could not read the saved Noodle Canvas target.");
        }
        let state;
        try {
            state = JSON.parse(content);
        } catch {
            throw new Error("The saved Noodle Canvas target is corrupt. Open an explicit URL to replace it.");
        }
        if (state?.version !== 1 || state.sessionId !== sessionId || typeof state.url !== "string") {
            throw new Error("Unsupported saved Noodle Canvas target or session mismatch. Open an explicit URL to replace it.");
        }
        const target = resolveDocContext(state.url, { ownerType: normalizeOwnerType(state.ownerType) });
        const panels = normalizeStoredPanels(state.panels);
        return { state, target, panels };
    }

    async function writeAtomically(target, panels, { ensureDir = true } = {}) {
        const hasPanels = panels && Object.keys(panels).length > 0;
        const ownerType = targetOwnerType(target);
        const payload = {
            version: 1,
            sessionId,
            url: target.url,
            ...(ownerType ? { ownerType } : {}),
            ...(hasPanels ? { panels } : {}),
        };
        const temporaryPath = `${path}.${randomUUID()}.tmp`;
        try {
            if (ensureDir) {
                await mkdir(dirname(path), { recursive: true });
            }
            try {
                await writeFile(temporaryPath, JSON.stringify(payload) + "\n", { mode: 0o600 });
                await rename(temporaryPath, path);
            } finally {
                await rm(temporaryPath, { force: true });
            }
        } catch {
            throw new Error("Could not save the Noodle Canvas target in the session workspace.");
        }
    }

    async function read() {
        const loaded = await readRawState();
        return loaded?.target;
    }

    async function select(url, options) {
        let existingPanels = {};
        if (url === undefined) {
            const loaded = await readRawState();
            if (!loaded) {
                throw new Error("No saved Noodle Canvas target. Supply a Noodle or Doc URL for the first open.");
            }
            existingPanels = loaded.panels;
            await writeAtomically(loaded.target, existingPanels);
            return loaded.target;
        }

        const target = resolveDocContext(url, options);
        try {
            const loaded = await readRawState();
            if (loaded) existingPanels = loaded.panels;
        } catch {
            // Explicit URL open replaces corrupt or mismatched state cleanly.
        }
        await writeAtomically(target, existingPanels);
        return target;
    }

    async function readPanels() {
        const loaded = await readRawState();
        if (!loaded) return [];
        return Object.values(loaded.panels).map((entry) => ({
            ...entry,
            target: resolveDocContext(entry.url, { ownerType: normalizeOwnerType(entry.ownerType) }),
            activeSelection: entry.activeSelection ?? null,
        }));
    }

    async function savePanel(instanceId, panelState) {
        if (!isValidInstanceId(instanceId)) {
            throw new Error("Invalid canvas instance ID.");
        }
        const target = resolveDocContext(panelState?.url, { ownerType: normalizeOwnerType(panelState?.ownerType) });
        const ownerType = targetOwnerType(target);
        const port = normalizePort(panelState?.port);
        if (!port) {
            throw new Error("Invalid canvas server port.");
        }
        if (!isValidCanvasToken(panelState?.token)) {
            throw new Error("Invalid canvas auth token.");
        }
        const activeSelection = panelState?.activeSelection && typeof panelState.activeSelection === "object" && !Array.isArray(panelState.activeSelection)
            ? panelState.activeSelection
            : null;

        let topLevelTarget = target;
        let panels = {};
        try {
            const loaded = await readRawState();
            if (loaded) {
                topLevelTarget = loaded.target;
                panels = { ...loaded.panels };
            }
        } catch {
            // Replace unreadable or stale state with the active panel's valid state.
        }
        panels[instanceId] = {
            instanceId,
            url: target.url,
            ...(ownerType ? { ownerType } : {}),
            port,
            token: panelState.token,
            ...(activeSelection ? { activeSelection } : {}),
        };
        await writeAtomically(topLevelTarget, panels);
        return panels[instanceId];
    }

    async function removePanel(instanceId) {
        if (!isValidInstanceId(instanceId)) return false;
        let loaded;
        try {
            loaded = await readRawState();
        } catch {
            return false;
        }
        if (!loaded || !(instanceId in loaded.panels)) return false;
        const panels = { ...loaded.panels };
        delete panels[instanceId];
        await writeAtomically(loaded.target, panels, { ensureDir: false });
        return true;
    }

    return {
        read,
        select: (url, options) => enqueue(() => select(url, options)),
        readPanels: () => enqueue(() => readPanels()),
        savePanel: (instanceId, panelState) => enqueue(() => savePanel(instanceId, panelState)),
        removePanel: (instanceId) => enqueue(() => removePanel(instanceId)),
        flush: () => pending.then(() => {}, () => {}),
    };
}
