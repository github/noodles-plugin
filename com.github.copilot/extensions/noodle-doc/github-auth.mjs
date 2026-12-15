import { execFile } from "node:child_process";

const envTokenKeys = ["GH_TOKEN", "GITHUB_PERSONAL_ACCESS_TOKEN", "GITHUB_TOKEN"];
const defaultTimeoutMs = 5000;
const maxOutputBytes = 4096;
const maxTokenLength = 512;

export const missingGitHubAuthMessage =
    "GitHub authentication unavailable. Sign in to GitHub in Copilot App, set GH_TOKEN with `write:noodles`, or run `gh auth login --hostname github.com --scopes write:noodles`.";

export function validateOpaqueToken(raw) {
    if (typeof raw !== "string" || Buffer.byteLength(raw, "utf8") > maxOutputBytes) {
        return null;
    }
    const token = raw.trim();
    if (!token || token.length > maxTokenLength || /[\s\u0000-\u001f\u007f]/.test(token)) {
        return null;
    }
    return token;
}

export function filterCredentialEnv(env = process.env) {
    const filtered = {};
    for (const [key, value] of Object.entries(env)) {
        if (value !== undefined && !envTokenKeys.some((blocked) => blocked.toLowerCase() === key.toLowerCase())) {
            filtered[key] = value;
        }
    }
    return filtered;
}

async function resolveCopilotAppToken(importCopilotApp) {
    try {
        const mod = await importCopilotApp();
        if (typeof mod?.getHost !== "function") return null;
        const host = await mod.getHost();
        const auth = host?.authentication;
        if (
            typeof auth?.getSessionAccount !== "function" ||
            typeof auth?.listAccounts !== "function" ||
            typeof auth?.getAccessToken !== "function"
        ) {
            return null;
        }
        const accounts = await auth.listAccounts({ resource: "github" });
        if (!Array.isArray(accounts) || accounts.length === 0) return null;
        const sessionAccount = await auth.getSessionAccount({ resource: "github" }).catch(() => null);
        const isGitHubCom = (account) =>
            account && typeof account.id === "string" && account.id.length > 0 &&
            String(account.host ?? "github.com").toLowerCase() === "github.com";
        const matched = (sessionAccount && accounts.find((account) => account.id === sessionAccount.id && isGitHubCom(account))) ??
            accounts.find(isGitHubCom);
        if (!matched) return null;
        const result = await auth.getAccessToken({
            resource: "github",
            accountId: matched.id,
        });
        return validateOpaqueToken(result?.accessToken);
    } catch {
        return null;
    }
}

function resolveEnvToken(env) {
    for (const key of envTokenKeys) {
        const candidate = validateOpaqueToken(env?.[key]);
        if (candidate) return candidate;
    }
    return null;
}

function defaultRunGh(args, options) {
    return new Promise((resolve, reject) => {
        execFile("gh", args, {
            timeout: options.timeoutMs,
            maxBuffer: maxOutputBytes,
            windowsHide: true,
            env: options.env,
        }, (error, stdout) => {
            if (error) {
                reject(new Error("gh auth token failed"));
                return;
            }
            resolve(String(stdout ?? ""));
        });
    });
}

export function createGitHubAuthResolver({
    importCopilotApp = () => import("@github/copilot-app"),
    env = process.env,
    runGh = defaultRunGh,
    timeoutMs = defaultTimeoutMs,
} = {}) {
    let cachedCliToken = null;
    let cacheGeneration = 0;

    return {
        clearCache() {
            cacheGeneration++;
            cachedCliToken = null;
        },
        async resolveToken() {
            const appToken = await resolveCopilotAppToken(importCopilotApp);
            if (appToken) return appToken;

            const envToken = resolveEnvToken(env);
            if (envToken) return envToken;

            if (cachedCliToken) return cachedCliToken;

            const generation = cacheGeneration;
            try {
                const stdout = await runGh(["auth", "token", "-h", "github.com"], {
                    timeoutMs,
                    env: filterCredentialEnv(env),
                });
                const token = validateOpaqueToken(stdout);
                if (token) {
                    if (generation === cacheGeneration) {
                        cachedCliToken = token;
                    }
                    return token;
                }
            } catch {
                // Never echo subprocess errors or raw output.
            }

            throw new Error(missingGitHubAuthMessage);
        },
    };
}
