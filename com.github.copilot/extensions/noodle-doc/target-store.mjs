import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { randomUUID } from "node:crypto";
import { resolveDocContext } from "./doc-context.mjs";

export function createTargetStore(path, sessionId) {
    let pending = Promise.resolve();

    async function read() {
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
        return resolveDocContext(state.url);
    }

    async function select(url) {
        const target = url === undefined ? await read() : resolveDocContext(url);
        if (!target) {
            throw new Error("No saved Noodle Canvas target. Supply a Noodle or Doc URL for the first open.");
        }
        const temporaryPath = `${path}.${randomUUID()}.tmp`;
        try {
            await mkdir(dirname(path), { recursive: true });
            try {
                await writeFile(temporaryPath, JSON.stringify({ version: 1, sessionId, url: target.url }) + "\n", { mode: 0o600 });
                await rename(temporaryPath, path);
            } finally {
                await rm(temporaryPath, { force: true });
            }
        } catch {
            throw new Error("Could not save the Noodle Canvas target in the session workspace.");
        }
        return target;
    }

    return {
        read,
        select(url) {
            const result = pending.then(() => select(url), () => select(url));
            pending = result;
            return result;
        },
    };
}
