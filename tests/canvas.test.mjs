import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import fs from "node:fs/promises";
import { request as httpRequest, createServer as createHttpServer } from "node:http";
import { syncBuiltinESMExports } from "node:module";
import test from "node:test";
import { access, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { resolveDocContext, describeOpenTargets } from "../com.github.copilot/extensions/noodle-doc/doc-context.mjs";
import { createTargetStore, isValidCanvasToken, isValidInstanceId } from "../com.github.copilot/extensions/noodle-doc/target-store.mjs";
import { createDocCanvas, formatPassageAttachmentTitle, isNoodleWriteTool } from "../com.github.copilot/extensions/noodle-doc/canvas.mjs";
import { createGitHubAuthResolver, filterCredentialEnv, validateOpaqueToken } from "../com.github.copilot/extensions/noodle-doc/github-auth.mjs";
import {
    buildActiveTarget,
    createNoodleApiClient,
    createRuntimeFetch,
    extractTargetCoordinates,
    maxSelectedPassageAffixChars,
    maxSelectedPassageQuoteChars,
    NoodleApiError,
    patchNoodleDoc,
    replaceNoodleDocMarkdown,
    updateNoodleDocTitle,
    validateSelectedPassage,
    validateSelectionInput,
} from "../com.github.copilot/extensions/noodle-doc/noodle-api.mjs";
import {
    CanvasAuthToken,
    canvasTokenHeader,
    htmlPreviewCsp,
    startNoodleCanvasServer,
    viewerDocumentCsp,
} from "../com.github.copilot/extensions/noodle-doc/http-server.mjs";
import { renderViewerHtml } from "../com.github.copilot/extensions/noodle-doc/viewer-html.mjs";
import {
    buildMarkdownPassageEdit,
    buildTaskToggleEdit,
    renderInlineMarkdown,
    renderMarkdownToHtml,
    toggleTaskMarkdown,
} from "../com.github.copilot/extensions/noodle-doc/markdown-render.mjs";
import {
    applyMarkdownInputRule,
    encodeMarkdownDestination,
    executeWysiwygCommand,
    headingMenuItems,
    markBlockDirty,
    matchMarkdownInputRule,
    parseHtmlToNodeTree,
    queryActiveToolbarState,
    renderWysiwygToolbarHtml,
    resolveEditorKeyShortcut,
    sanitizeLinkUrl,
    serializeEditableDomToMarkdown,
    wysiwygToolbarItems,
} from "../com.github.copilot/extensions/noodle-doc/viewer-editor.mjs";
import {
    buildSandboxedHtmlSrcdoc,
    clampDoodleZoom,
    collectContainerChainForDoc,
    computeDoodleBounds,
    createFocusRefreshController,
    createPresencePoller,
    decisionStatusLabel,
    DOODLE_MAX_ZOOM,
    DOODLE_MIN_ZOOM,
    estimateDoodleTextWidth,
    extractPassageFromRange,
    fitDoodleViewport,
    focusRefreshCooldownMs,
    formatDecisionEntriesSummary,
    formatDecisionEntryTransition,
    formatMarkdownBlockquote,
    formatParticipationTooltip,
    formatSectionStatusLabel,
    formatSectionTargetDate,
    formatSelectionChipLabel,
    groupAgentParticipations,
    injectPreviewCsp,
    intersectDoodleShapeOutline,
    isReopenedDecision,
    normalizeDecisionEntryKind,
    pickShapeLabelFill,
    presencePollIntervalMs,
    previewCspContent,
    previewCspMeta,
    renderBlankSlateHtml,
    renderDecisionDetailHtml,
    renderDecisionsListHtml,
    renderDecisionStatusBadge,
    renderDoodleHtml,
    renderHtmlPageView,
    renderPresencePills,
    renderSectionViewHtml,
    renderSidebarNavHtml,
    renderUpdatesListHtml,
    resolveNoodleWebUrl,
    resolveOverviewErrorSyncLabel,
    resolvePassageRangeInContainer,
    resolveStarredItems,
    stepDoodleZoom,
    syncSidebarCollapsedDom,
    wrapDoodleLabelLines,
    zoomDoodleViewportAt,
} from "../com.github.copilot/extensions/noodle-doc/viewer-app.mjs";

const noodleUrl = "https://noodles.github.com/example-org/42";
const docUrl = `${noodleUrl}/documents/12345678-1234-1234-1234-123456789abc`;

const beforeWorkspaceRemove = new WeakMap();

function getPreRemoveHooks(t) {
    let hooks = beforeWorkspaceRemove.get(t);
    if (!hooks) {
        hooks = [];
        beforeWorkspaceRemove.set(t, hooks);
    }
    return hooks;
}

async function workspace(t) {
    const directory = await mkdtemp(join(tmpdir(), "noodle-canvas-test-"));
    const hooks = getPreRemoveHooks(t);
    t.after(async () => {
        while (hooks.length > 0) {
            const fn = hooks.pop();
            await fn();
        }
        await rm(directory, { recursive: true, force: true, maxRetries: 3 });
    });
    return directory;
}

test("Doc and Noodle targets use their distinct MCP locator contracts", () => {
    const doc = resolveDocContext(docUrl);
    assert.equal(doc.url, docUrl);
    assert.equal(doc.noodleUrl, noodleUrl);
    assert.equal(doc.readTool, "noodle_get_doc");
    assert.deepEqual(doc.requiredToolInputProperties, ["url"]);
    assert.deepEqual(doc.locator, {
        url: noodleUrl, document_id: "12345678-1234-1234-1234-123456789abc",
    });
    assert.deepEqual(doc.readArguments, { url: noodleUrl, document_id: doc.locator.document_id });
    assert.equal(doc.displayTitle, "example-org / Noodle 42 / Doc");
    const noodle = resolveDocContext(`${noodleUrl}/`);
    assert.equal(noodle.readTool, "noodle_get");
    assert.deepEqual(noodle.locator, { url: noodleUrl });
    assert.deepEqual(noodle.readArguments, { url: noodleUrl });
    assert.equal(noodle.displayTitle, "example-org / Noodle 42");
});

test("query strings and fragments are removed from the target and MCP context", () => {
    assert.deepEqual(resolveDocContext(`${docUrl}?view=example#heading`), resolveDocContext(docUrl));
});

test("noodles.github.com suffixes normalize cleanly while legacy github.com Noodle routes are rejected", () => {
    const docId = "12345678-1234-1234-1234-123456789abc";
    for (const suffix of ["", "/", "/issues", "/pulls",
        `/documents/${docId}`,
        `/documents/${docId}/issues`,
        `/documents/${docId}/pulls?view=example#heading`]) {
        const hasDoc = suffix.startsWith("/documents/");
        const canonical = resolveDocContext(`${noodleUrl}${suffix}`);
        assert.deepEqual(canonical, {
            url: hasDoc ? `${noodleUrl}/documents/${docId}` : noodleUrl,
            noodleUrl,
            displayTitle: `example-org / Noodle 42${hasDoc ? " / Doc" : ""}`,
            locator: {
                url: noodleUrl,
                ...(hasDoc ? { document_id: docId } : {}),
            },
            readTool: hasDoc ? "noodle_get_doc" : "noodle_get",
            requiredToolInputProperties: ["url"],
            readArguments: {
                url: noodleUrl,
                ...(hasDoc ? { document_id: docId } : {}),
            },
        });
        for (const legacyBase of [
            "https://github.com/planning-tracking/noodles/example-org/42",
            "https://github.com/orgs/example-org/planning/workstreams/42",
            "https://github.com/users/example-user/planning/workstreams/42",
        ]) {
            assert.throws(() => resolveDocContext(`${legacyBase}${suffix}`), {
                message: "Use a credential-free https://noodles.github.com/<owner>/<number> URL.",
            });
        }
    }
    for (const owner of ["orgs", "users"]) {
        const target = resolveDocContext(`https://noodles.github.com/${owner}/42`);
        assert.equal(target.noodleUrl, `https://noodles.github.com/${owner}/42`);
        assert.deepEqual(target.locator, { url: `https://noodles.github.com/${owner}/42` });
        assert.deepEqual(target.requiredToolInputProperties, ["url"]);
    }
});

test("targets preserve URL-based context across saved target restoration", async (t) => {
    const personalUrl = "https://noodles.github.com/example-user/42";
    const docId = "12345678-1234-1234-1234-123456789abc";
    const target = resolveDocContext(`${personalUrl}/documents/${docId}`);
    assert.equal(target.noodleUrl, personalUrl);
    assert.equal(target.url, `${personalUrl}/documents/${docId}`);
    assert.deepEqual(target.locator, {
        url: personalUrl,
        document_id: docId,
    });
    assert.deepEqual(target.readArguments, target.locator);
    assert.deepEqual(target.requiredToolInputProperties, ["url"]);
    const path = join(await workspace(t), "target.json");
    await createTargetStore(path, "session-a").select(target.url);
    assert.deepEqual(await createTargetStore(path, "session-a").read(), target);
});

test("neutral targets stay URL-based in source and prompt context after restoration", async (t) => {
    const session = { sessionId: "session-a", workspacePath: await workspace(t) };
    const baseShortUrl = "https://noodles.github.com/example-user/42";
    for (const suffix of ["", "/documents/12345678-1234-1234-1234-123456789abc"]) {
        const app = harness(t, session);
        const opened = await app.open("panel", `${baseShortUrl}${suffix}`);
        assert.equal(opened.title, `example-user / Noodle 42${suffix ? " / Doc" : ""}`);
        const restored = harness(t, session);
        assert.equal((await restored.open("restored")).title, opened.title);
        const expected = {
            url: baseShortUrl,
            ...(suffix ? { document_id: "12345678-1234-1234-1234-123456789abc" } : {}),
        };
        const source = restored.source("restored");
        const prompt = JSON.parse(restored.prompt().additionalContext).noodleCanvasTargets[0];
        for (const target of [source, prompt]) {
            assert.equal(target.noodleUrl, baseShortUrl);
            assert.equal(target.url, `${baseShortUrl}${suffix}`);
            assert.deepEqual(target.locator, expected);
            assert.deepEqual(target.readArguments, expected);
            assert.deepEqual(target.requiredToolInputProperties, ["url"]);
        }
    }
});

test("short-link lookalikes and malformed paths are rejected", () => {
    for (const value of [
        "http://noodles.github.com/example-org/42",
        "https://noodles.github.com.example.com/example-org/42",
        "https://noodles.github.com@evil.example/example-org/42",
        "https://user@noodles.github.com/example-org/42",
        "https://noodles.github.com:444/example-org/42",
        "https://noodles.github.com./example-org/42",
        "https://noodles.github.com/example-org",
        "https://noodles.github.com/example-org/0",
        "https://noodles.github.com/example-org/9007199254740992",
        "https://noodles.github.com/orgs/example-org/planning/workstreams/42",
        "https://noodles.github.com/users/example-user/42",
        "https://noodles.github.com/example-org/42/documents/invalid",
        "https://noodles.github.com/example-org/42/%ZZ",
        "https://noodles.github.com/example-org%2fother/42",
        "https://github.com/example-org/42",
        "https://github.com/planning-tracking/noodles/example-org/42",
        "https://github.com/orgs/example-org/planning/workstreams/42",
        "https://github.com/users/example-user/planning/workstreams/42",
        "https://noodles.github.com//example-user/42",
        ...["/../43", "/%2e%2e/43", "/..\\43", "/documents/id%2fother"].map((suffix) => noodleUrl + suffix),
    ]) {
        assert.throws(() => resolveDocContext(value));
    }
});

test("literal tabs and newlines cannot change the selected URL coordinates", () => {
    for (const control of ["\t", "\r", "\n"]) {
        for (const value of [
            `${noodleUrl}/.${control}./.${control}./other-org/7`,
            `${noodleUrl.slice(0, -2)}4${control}2`,
            `${noodleUrl}?view=${control}example`,
            `${noodleUrl}#${control}heading`,
        ]) {
            assert.throws(() => resolveDocContext(value), {
                message: "Use a credential-free https://noodles.github.com/<owner>/<number> URL.",
            });
        }
    }
});

test("unsafe URLs and unsupported locators are rejected without echoing input", () => {
    for (const value of [
        "invalid-sensitive-input", "", null, undefined,
        docUrl.replace("https:", "http:"),
        docUrl.replace("https:", "javascript:"),
        docUrl.replace("github.com", "github.com.example.com"),
        docUrl.replace("github.com", "example.com"),
        docUrl.replace("https://", "https://user:secret@"),
        docUrl.replace("github.com", "github.com:444"),
        noodleUrl.replace("/42", "/0"),
        noodleUrl.replace("/42", "/-1"),
        noodleUrl.replace("/42", "/9007199254740992"),
        `${noodleUrl}/documents/invalid`,
        `${docUrl}/extra`,
        "https://github.com/login",
    ]) {
        assert.throws(() => resolveDocContext(value), (error) => {
            assert.doesNotMatch(error.message, /sensitive-input|secret/);
            return true;
        });
    }
});

test("prompt context labels exact opened targets without claiming navigation", () => {
    assert.equal(describeOpenTargets(new Map()), undefined);
    const result = JSON.parse(describeOpenTargets(new Map([["panel", resolveDocContext(docUrl)]])));
    const { displayTitle, ...target } = resolveDocContext(docUrl);
    assert.deepEqual(result.noodleCanvasTargets[0], { instanceId: "panel", ...target });
    assert.match(result.observation, /no selection reported/);
});

test("first open requires a target and recreation restores the session selection", async (t) => {
    const directory = await workspace(t);
    const path = join(directory, "state", "target.json");
    const store = createTargetStore(path, "session-a");
    assert.equal(await store.read(), undefined);
    await assert.rejects(store.select(), /Supply a Noodle or Doc URL/);
    await store.select(`${docUrl}?view=example#heading`);
    assert.equal((await createTargetStore(path, "session-a").select()).url, docUrl);
    assert.deepEqual(JSON.parse(await readFile(path, "utf8")), { version: 1, sessionId: "session-a", url: docUrl });
    if (process.platform !== "win32") assert.equal((await stat(path)).mode & 0o777, 0o600);
    await assert.rejects(createTargetStore(path, "session-b").select(), /session mismatch/);
});

test("invalid targets preserve saved state and the selection queue recovers", async (t) => {
    const path = join(await workspace(t), "target.json");
    const store = createTargetStore(path, "session-a");
    await store.select(docUrl);
    const before = await readFile(path, "utf8");
    await assert.rejects(store.select("https://example.com/"));
    assert.equal(await readFile(path, "utf8"), before);
    assert.equal((await store.select()).url, docUrl);
});

for (const { name, codes, succeeds } of [
    { name: "retries transient errors", codes: ["EPERM", "EACCES", "EBUSY"], succeeds: true },
    { name: "stops after exhausting retries", codes: Array(6).fill("EPERM"), succeeds: false },
    { name: "does not retry a non-transient error", codes: ["ENOSPC"], succeeds: false },
]) {
    test(`saving a Canvas target ${name} and cleans up the staged file`, async (t) => {
        const directory = await workspace(t);
        const path = join(directory, "target.json");
        const store = createTargetStore(path, "session-a");
        await store.select(noodleUrl);
        const rename = fs.rename;
        let attempts = 0;
        const mock = t.mock.method(fs, "rename", async (from, to) => {
            const code = codes[attempts++];
            if (code) throw Object.assign(new Error(code), { code });
            await rename(from, to);
        });
        syncBuiltinESMExports();
        try {
            if (succeeds) {
                await store.select(docUrl);
            } else {
                await assert.rejects(store.select(docUrl), /Could not save/);
            }
            assert.equal(attempts, codes.length + Number(succeeds));
            assert.equal((await store.read()).url, succeeds ? docUrl : noodleUrl);
            assert.deepEqual(await readdir(directory), ["target.json"]);
        } finally {
            mock.mock.restore();
            syncBuiltinESMExports();
        }
    });
}

test("corrupt and unsupported saved selections surface errors and can be replaced explicitly", async (t) => {
    const path = join(await workspace(t), "target.json");
    for (const value of [
        "not json", "null", '{"version":99}', '{"version":1,"sessionId":"session-a","url":"https://example.com"}',
    ]) {
        await writeFile(path, value);
        const store = createTargetStore(path, "session-a");
        await assert.rejects(store.select());
        assert.equal(await readFile(path, "utf8"), value);
        assert.equal((await store.select(docUrl)).url, docUrl);
    }
});

test("concurrent selections persist in request order", async (t) => {
    const store = createTargetStore(join(await workspace(t), "target.json"), "session-a");
    const results = await Promise.all([store.select(docUrl), store.select(noodleUrl), store.select()]);
    assert.deepEqual(results.map((target) => target.url), [docUrl, noodleUrl, noodleUrl]);
    assert.equal((await store.read()).url, noodleUrl);
});

test("unreadable state and unwritable workspace fail explicitly", async (t) => {
    const directory = await workspace(t);
    await assert.rejects(createTargetStore(directory, "session-a").read(), /Could not read/);
    const file = join(directory, "file");
    await writeFile(file, "");
    await assert.rejects(createTargetStore(join(file, "target.json"), "session-a").select(docUrl), /Could not save/);
});

class CanvasError extends Error {
    constructor(code, message) {
        super(message);
        this.code = code;
    }
}

function harness(t, session, extraOptions = {}) {
    const instances = new Set();
    const config = createDocCanvas({
        createCanvas: (canvas) => canvas,
        CanvasError,
        getSession: () => session,
        apiClient: {},
        ...extraOptions,
    });
    if (t && typeof t.after === "function") {
        let cleaned = false;
        const cleanup = async () => {
            if (cleaned) return;
            cleaned = true;
            await Promise.all([...instances].map((id) => config.canvases[0].onClose({ instanceId: id })));
            await config.flush();
        };
        getPreRemoveHooks(t).push(cleanup);
        t.after(cleanup);
    }
    return {
        canvas: config.canvases[0],
        hooks: config.hooks,
        async rehydrateSavedPanels() {
            const list = await config.rehydrateSavedPanels();
            for (const entry of list) {
                instances.add(entry.instanceId);
            }
            return list;
        },
        prompt: () => config.hooks.onUserPromptSubmitted(),
        postToolUse: (input) => config.hooks.onPostToolUse(input),
        attach: (value) => { session = value; },
        open(instanceId, url) {
            instances.add(instanceId);
            return config.canvases[0].open({ sessionId: session?.sessionId ?? "session-a", instanceId, input: url === undefined ? {} : { url } });
        },
        source(instanceId) {
            return config.canvases[0].actions[0].handler({ sessionId: session.sessionId, instanceId });
        },
    };
}

test("early callbacks fail promptly, then opening works after joinSession attaches", async (t) => {
    const app = harness(t);
    assert.equal(app.prompt(), undefined);
    await assert.rejects(app.open("panel", docUrl), { code: "session_initializing" });
    app.attach({ sessionId: "session-a", workspacePath: await workspace(t) });
    const opened = await app.open("panel", docUrl);
    assert.match(opened.url, /^http:\/\/127\.0\.0\.1:\d+\/#token=[0-9a-f]{64}$/);
    assert.equal(opened.targetUrl, docUrl);
});

test("missing workspace and cross-session callbacks cannot select or expose targets", async (t) => {
    const app = harness(t, { sessionId: "session-a" });
    await assert.rejects(app.open("panel", docUrl), { code: "workspace_unavailable" });
    app.attach({ sessionId: "session-a", workspacePath: "relative-path" });
    await assert.rejects(app.open("panel", docUrl), { code: "workspace_unavailable" });
    await assert.rejects(app.canvas.open({ sessionId: "session-b", instanceId: "panel", input: { url: docUrl } }), { code: "session_mismatch" });
});

test("fresh panels and extension recreation restore the selected target and hook context", async (t) => {
    const session = { sessionId: "session-a", workspacePath: await workspace(t) };
    const app = harness(t, session);
    assert.equal(app.canvas.id, "noodle-doc");
    assert.equal(app.canvas.inputSchema.additionalProperties, false);
    assert.equal(app.canvas.actions[0].name, "get_source");
    assert.throws(() => app.source("missing"), { code: "target_not_open" });
    await app.open("doc", docUrl);
    await app.open("noodle", noodleUrl);
    assert.equal(app.source("doc").readTool, "noodle_get_doc");
    assert.equal(app.source("noodle").readTool, "noodle_get");
    const context = JSON.parse(app.prompt().additionalContext);
    assert.equal(context.noodleCanvasTargets.length, 2);
    await assert.rejects(app.open("doc", "invalid"), { code: "target_open_failed" });
    assert.equal(app.source("doc").url, docUrl);
    app.canvas.onClose({ instanceId: "doc" });
    assert.throws(() => app.source("doc"), { code: "target_not_open" });
    app.canvas.onClose({ instanceId: "noodle" });
    assert.equal(app.prompt(), undefined);
    const restarted = harness(t, session);
    assert.equal((await restarted.open("fresh")).targetUrl, noodleUrl);
    assert.equal(restarted.source("fresh").url, noodleUrl);
    assert.equal(JSON.parse(restarted.prompt().additionalContext).noodleCanvasTargets[0].url, noodleUrl);
});

test("rehydrating an explicit target is idempotent and keeps precise per-panel context", async (t) => {
    const session = { sessionId: "session-a", workspacePath: await workspace(t) };
    const app = harness(t, session);
    await app.open("panel", docUrl);
    const restarted = harness(t, session);
    const first = await restarted.open("panel", docUrl);
    const second = await restarted.open("panel", docUrl);
    assert.equal(first.url, second.url);
    assert.equal(first.targetUrl, docUrl);
    assert.equal(JSON.parse(restarted.prompt().additionalContext).noodleCanvasTargets.length, 1);
});

test("closing during a pending reopen keeps the panel out of prompt and source context", async (t) => {
    const app = harness(t, { sessionId: "session-a", workspacePath: await workspace(t) });
    await app.open("panel", docUrl);
    const reopening = app.open("panel", noodleUrl);
    app.canvas.onClose({ instanceId: "panel" });
    assert.equal(app.prompt(), undefined);
    assert.throws(() => app.source("panel"), { code: "target_not_open" });
    await assert.rejects(reopening, { code: "target_open_cancelled" });
    assert.equal(app.prompt(), undefined);
    assert.throws(() => app.source("panel"), { code: "target_not_open" });
    assert.equal((await app.open("fresh")).targetUrl, noodleUrl);
});

test("an older pending open cannot publish after the same panel is closed and opened again", async (t) => {
    const app = harness(t, { sessionId: "session-a", workspacePath: await workspace(t) });
    await app.open("panel", docUrl);
    const reopening = app.open("panel", noodleUrl);
    app.canvas.onClose({ instanceId: "panel" });
    const latest = app.open("panel", docUrl);
    await assert.rejects(reopening, { code: "target_open_cancelled" });
    assert.equal(app.prompt(), undefined);
    assert.throws(() => app.source("panel"), { code: "target_not_open" });
    assert.equal((await latest).targetUrl, docUrl);
    assert.equal(app.source("panel").url, docUrl);
    assert.equal(JSON.parse(app.prompt().additionalContext).noodleCanvasTargets.length, 1);
});

test("extension manifest declares the com.github.noodles session github authentication capability", async () => {
    const manifestUrl = new URL("../com.github.copilot/extensions/noodle-doc/manifest.json", import.meta.url);
    const manifest = JSON.parse(await readFile(manifestUrl, "utf8"));
    assert.equal(manifest.id, "com.github.noodles");
    assert.deepEqual(manifest.engines, { "github-app": "^0.2.0" });
    assert.deepEqual(manifest.activations, [{
        id: "session",
        owner: "session",
        entry: { node: "./extension.mjs" },
        authentication: { resources: ["github"] },
    }]);
});

test("GitHub auth resolver prefers @github/copilot-app, falls back to env and gh CLI, and never leaks secrets", async () => {
    const appResolver = createGitHubAuthResolver({
        importCopilotApp: async () => ({
            getHost: async () => ({
                authentication: {
                    getSessionAccount: async () => ({ id: "acct-2", host: "github.com" }),
                    listAccounts: async () => [
                        { id: "acct-1", host: "enterprise.example.com" },
                        { id: "acct-2", host: "github.com" },
                    ],
                    getAccessToken: async ({ accountId }) => ({ accessToken: `app-token-${accountId}` }),
                },
            }),
        }),
        env: { GH_TOKEN: "env-token-should-not-win" },
    });
    assert.equal(await appResolver.resolveToken(), "app-token-acct-2");

    const envResolver = createGitHubAuthResolver({
        importCopilotApp: async () => { throw new Error("not allowlisted"); },
        env: { GH_TOKEN: "  gh-env-token-123  " },
    });
    assert.equal(await envResolver.resolveToken(), "gh-env-token-123");

    let ghCalls = 0;
    let capturedEnv = null;
    const cliResolver = createGitHubAuthResolver({
        importCopilotApp: async () => ({ getHost: () => null }),
        env: { GH_TOKEN: "   ", GITHUB_TOKEN: "\n", PATH: "/usr/bin" },
        runGh: async (args, options) => {
            ghCalls++;
            capturedEnv = options.env;
            assert.deepEqual(args, ["auth", "token", "-h", "github.com"]);
            return "gho_cli_token_abc\n";
        },
    });
    assert.equal(await cliResolver.resolveToken(), "gho_cli_token_abc");
    assert.equal(await cliResolver.resolveToken(), "gho_cli_token_abc");
    assert.equal(ghCalls, 1);
    assert.equal("GH_TOKEN" in capturedEnv, false);
    assert.equal("GITHUB_TOKEN" in capturedEnv, false);
    assert.equal(capturedEnv.PATH, "/usr/bin");

    cliResolver.clearCache();
    assert.equal(await cliResolver.resolveToken(), "gho_cli_token_abc");
    assert.equal(ghCalls, 2);

    // An overlapping runGh started before clearCache() must not repopulate cachedCliToken.
    let resolveInFlightGh;
    let markGhStarted;
    const ghStarted = new Promise((resolve) => { markGhStarted = resolve; });
    let racedGhCalls = 0;
    const racedResolver = createGitHubAuthResolver({
        importCopilotApp: async () => ({ getHost: () => null }),
        env: {},
        runGh: async () => {
            const call = ++racedGhCalls;
            if (call === 1) {
                markGhStarted();
                return new Promise((resolve) => { resolveInFlightGh = resolve; });
            }
            return "gho_fresh_token\n";
        },
    });
    const inFlightLookup = racedResolver.resolveToken();
    await ghStarted;
    racedResolver.clearCache();
    resolveInFlightGh("gho_stale_token\n");
    assert.equal(await inFlightLookup, "gho_stale_token");
    assert.equal(await racedResolver.resolveToken(), "gho_fresh_token");
    assert.equal(racedGhCalls, 2);

    const failingResolver = createGitHubAuthResolver({
        importCopilotApp: async () => { throw new Error("secret-host-token"); },
        env: {},
        runGh: async () => "invalid token with spaces and secret-cli-output",
    });
    await assert.rejects(failingResolver.resolveToken(), (err) => {
        assert.doesNotMatch(err.message, /secret-host-token|secret-cli-output/);
        assert.match(err.message, /GitHub authentication unavailable/);
        assert.match(err.message, /--scopes write:noodles/);
        return true;
    });

    assert.equal(validateOpaqueToken("valid_token_123"), "valid_token_123");
    assert.equal(validateOpaqueToken("bad token"), null);
    assert.equal(validateOpaqueToken(""), null);
    assert.deepEqual(filterCredentialEnv({ GH_TOKEN: "x", github_token: "y", HOME: "/tmp" }), { HOME: "/tmp" });
});

test("Noodle API requests use the runtime fetch when available and keep auth, redirect, and ETag behavior", async () => {
    const metadataUrl = "https://api.github.com/orgs/example-org/workstreams/42";
    const sent = [];
    const cancelled = [];
    const runtimeFetch = {
        create: async () => ({ requestId: `req-${sent.length}-${Math.random()}` }),
        send: async (params) => {
            sent.push(params);
            if (params.url !== metadataUrl) return { responseMode: "text", status: 200, headers: [], bodyText: "[]" };
            return sent.filter((entry) => entry.url === metadataUrl).length === 1
                ? { responseMode: "text", status: 200, headers: [{ name: "ETag", value: '"v1"' }], bodyText: JSON.stringify({ number: 42, title: "Roadmap" }) }
                : { responseMode: "text", status: 304, headers: [], bodyText: "" };
        },
        cancel: async ({ requestId }) => { cancelled.push(requestId); },
    };
    const client = createNoodleApiClient({
        authResolver: { resolveToken: async () => "test-secret-token" },
        fetchImpl: createRuntimeFetch(() => runtimeFetch, () => assert.fail("fallback fetch must not run")),
    });
    const target = resolveDocContext(noodleUrl);
    assert.equal((await client.fetchNoodleOverview(target)).noodle.title, "Roadmap");
    assert.equal((await client.fetchNoodleOverview(target)).noodle.title, "Roadmap");
    const [first, second] = sent.filter((entry) => entry.url === metadataUrl);
    assert.equal(first.method, "GET");
    assert.equal(first.redirect, "manual");
    assert.equal(first.responseMode, "text");
    assert.equal(first.credentialContextId, undefined);
    assert.ok(first.headers.some(({ name, value }) => name === "Authorization" && value === "Bearer test-secret-token"));
    assert.ok(second.headers.some(({ name, value }) => name === "If-None-Match" && value === '"v1"'));
    await new Promise((resolve) => setImmediate(resolve));
    assert.ok(cancelled.includes(first.requestId));
});

test("runtime fetch sends create and save requests with method, JSON content type, and UTF-8 body", async () => {
    const docId = "12345678-1234-1234-1234-123456789abc";
    const sent = [];
    const runtimeFetch = {
        create: async () => ({ requestId: `req-${sent.length}` }),
        send: async (params) => {
            sent.push(params);
            return { responseMode: "text", status: 200, headers: [], bodyText: JSON.stringify({ id: docId, type: "document" }) };
        },
    };
    const client = createNoodleApiClient({
        authResolver: { resolveToken: async () => "test-secret-token" },
        fetchImpl: createRuntimeFetch(() => runtimeFetch, () => assert.fail("fallback fetch must not run")),
    });
    const target = resolveDocContext(noodleUrl);
    const markdown = "Café ✓ — 日本語 🍜\n";
    await client.createDoc(target, { title: "Plan ✓", markdown });
    await client.replaceNoodleDocMarkdown(target, docId, { markdown, expectedBaseSequence: 7 });
    await client.updateNoodleDocTitle(target, docId, "Résumé 🍜");

    const decoded = sent.filter(({ method }) => method !== "GET").map(({ method, url, headers, body }) => ({
        method,
        path: new URL(url).pathname,
        contentType: headers.find(({ name }) => name === "Content-Type")?.value,
        body: JSON.parse(Buffer.from(body, "base64").toString("utf8")),
    }));
    assert.deepEqual(decoded, [
        {
            method: "POST",
            path: "/orgs/example-org/workstreams/42/docs",
            contentType: "application/json",
            body: { title: "Plan ✓", type: "document", parent_document_id: null, markdown },
        },
        {
            method: "PATCH",
            path: `/orgs/example-org/workstreams/42/docs/${docId}/markdown`,
            contentType: "application/json",
            body: { operation: { type: "replace_document", markdown }, expected_base_sequence: "7" },
        },
        {
            method: "PATCH",
            path: `/orgs/example-org/workstreams/42/docs/${docId}`,
            contentType: "application/json",
            body: { title: "Résumé 🍜" },
        },
    ]);
});

test("runtime fetch falls back to Node fetch when unavailable and maps transport failures to network errors", async () => {
    const fallbackCalls = [];
    const fallback = async (url) => {
        fallbackCalls.push(url);
        return new Response("{}", { status: 200 });
    };
    await createRuntimeFetch(() => undefined, fallback)("https://api.github.com/a");
    await createRuntimeFetch(() => ({ create: async () => { throw new Error("method not found"); }, send: async () => assert.fail() }), fallback)(
        "https://api.github.com/b",
    );
    assert.deepEqual(fallbackCalls, ["https://api.github.com/a", "https://api.github.com/b"]);

    const client = createNoodleApiClient({
        authResolver: { resolveToken: async () => "test-secret-token" },
        fetchImpl: createRuntimeFetch(() => ({
            create: async () => ({ requestId: "req" }),
            send: async () => { throw new Error("transport failure"); },
        }), () => assert.fail("fallback fetch must not run after a send")),
    });
    await assert.rejects(
        client.fetchNoodleOverview(resolveDocContext(noodleUrl)),
        (error) => error instanceof NoodleApiError && error.status === 502 && /^Network error while trying to read Noodle metadata/.test(error.message),
    );
});

test("Noodle API client resolves organization and personal Noodles, Docs, HTML Docs, Doodles, and Decisions", async () => {
    const requests = [];
    const client = createNoodleApiClient({
        authResolver: { resolveToken: async () => "test-secret-token" },
        fetchImpl: async (url, options) => {
            requests.push({ url, headers: options.headers });
            const parsed = new URL(url);
            if (parsed.pathname === "/users/example-user") {
                return new Response(JSON.stringify({ login: "example-user", type: "User" }), { status: 200 });
            }
            if (parsed.pathname === "/users/example-user/workstreams/42") {
                return new Response(JSON.stringify({
                    id: "ws-42",
                    number: 42,
                    title: "Personal Roadmap",
                    overview_document_id: "00000000-0000-0000-0000-000000000001",
                    html_url: "https://noodles.github.com/example-user/42",
                    owner: { login: "example-user" },
                }), { status: 200 });
            }
            if (parsed.pathname === "/users/example-user/workstreams/42/docs") {
                return new Response(JSON.stringify([
                    { id: "doc-1", title: "Untitled corkboard", type: "document", parent_id: null, position: 0, html_url: "https://noodles.github.com/example-user/42/documents/doc-1" },
                    { id: "html-1", title: "Dashboard", type: "html", parent_id: null, position: 1, html_url: "https://noodles.github.com/example-user/42/documents/html-1" },
                    { id: "board-1", title: "Untitled corkboard", type: "corkboard", parent_id: null, position: 2, html_url: "https://noodles.github.com/example-user/42/documents/board-1" },
                    { id: "board-2", title: "Untitled corkboard notes", type: "doodle" },
                ]), { status: 200 });
            }
            if (parsed.pathname === "/users/example-user/workstreams/42/decisions") {
                return new Response(JSON.stringify([
                    { id: "dec-1", title: "Use loopback server", status: "resolved" },
                ]), { status: 200 });
            }
            if (parsed.pathname === "/users/example-user/workstreams/42/status-updates") {
                return new Response(JSON.stringify({
                    status_updates: [
                        { id: "upd-1", title: "Week 1 Update", status: "on_track", markdown: "All systems green." },
                    ],
                }), { status: 200 });
            }
            if (parsed.pathname === "/users/example-user/workstreams/42/status-updates/upd-1") {
                return new Response(JSON.stringify({
                    id: "upd-1",
                    title: "Week 1 Update",
                    status: "on_track",
                    markdown: "All systems green.",
                }), { status: 200 });
            }
            if (parsed.pathname === "/users/example-user/workstreams/42/agent-participations") {
                return new Response(JSON.stringify({
                    participations: [
                        {
                            actor: { login: "octocat", avatar_url: "https://avatars.githubusercontent.com/u/1?v=4" },
                            client_display_name: "Copilot App",
                            summary: "Reviewing spec",
                            document: { id: "doc-1" },
                        },
                    ],
                }), { status: 200 });
            }
            if (parsed.pathname === "/users/example-user/workstreams/42/docs/doc-1") {
                return new Response(JSON.stringify({ id: "doc-1", title: "Spec", format: "markdown", markdown: "# Hello" }), { status: 200 });
            }
            if (parsed.pathname === "/users/example-user/workstreams/42/docs/html-1/html") {
                return new Response(JSON.stringify({ id: "html-1", title: "Dashboard", html: "<h1>Metrics</h1>", base_sequence: "2" }), { status: 200 });
            }
            if (parsed.pathname === "/users/example-user/workstreams/42/docs/board-1/corkboard") {
                return new Response(JSON.stringify({ id: "board-1", title: "Untitled corkboard", shapes: [], connectors: [] }), { status: 200 });
            }
            if (parsed.pathname === "/users/example-user/workstreams/42/decisions/dec-1") {
                return new Response(JSON.stringify({ id: "dec-1", title: "Use loopback server", status: "resolved", markdown: "Decided." }), { status: 200 });
            }
            return new Response("Not Found", { status: 404 });
        },
    });

    const neutralTarget = resolveDocContext("https://noodles.github.com/example-user/42");
    const overview = await client.fetchNoodleOverview(neutralTarget);
    assert.equal(overview.ownerType, "user");
    assert.equal(overview.noodle.title, "Personal Roadmap");
    assert.deepEqual(overview.docs.map((doc) => doc.title), [
        "Untitled corkboard", "Dashboard", "Untitled doodle", "Untitled corkboard notes",
    ]);
    assert.equal(overview.decisions.length, 1);
    assert.equal(overview.statusUpdates.length, 1);
    assert.equal(overview.statusUpdates[0].title, "Week 1 Update");
    assert.equal(overview.agentParticipations.length, 1);
    assert.equal(overview.agentParticipations[0].actor.login, "octocat");
    assert.equal(overview.agentParticipations[0].document.id, "doc-1");

    const updRes = await client.fetchStatusUpdate(neutralTarget, "upd-1");
    assert.equal(updRes.kind, "status_update");
    assert.equal(updRes.statusUpdate.title, "Week 1 Update");

    const presenceRes = await client.fetchAgentParticipations(neutralTarget);
    assert.equal(presenceRes.agentParticipations.length, 1);
    assert.equal(presenceRes.agentParticipations[0].actor.login, "octocat");

    let participationsStatus = 403;
    let docsStatus = 200;
    const optionalParticipationsClient = createNoodleApiClient({
        authResolver: { resolveToken: async () => "test-secret-token" },
        fetchImpl: async (url) => {
            const parsed = new URL(url);
            if (parsed.pathname === "/orgs/example-org/workstreams/42") {
                return new Response(JSON.stringify({ id: "ws-42", number: 42, title: "Org Noodle" }), { status: 200 });
            }
            if (parsed.pathname === "/orgs/example-org/workstreams/42/docs") {
                return docsStatus === 200
                    ? new Response(JSON.stringify([]), { status: 200 })
                    : new Response("Forbidden", { status: docsStatus });
            }
            if (parsed.pathname === "/orgs/example-org/workstreams/42/agent-participations" ||
                parsed.pathname === "/orgs/example-org/workstreams/42/status-updates" ||
                parsed.pathname === "/orgs/example-org/workstreams/42/starred-docs") {
                return new Response("Error", { status: participationsStatus });
            }
            return new Response(JSON.stringify([]), { status: 200 });
        },
    });
    const orgTarget = resolveDocContext(noodleUrl);
    const fallbackOverview = await optionalParticipationsClient.fetchNoodleOverview(orgTarget);
    assert.deepEqual(fallbackOverview.agentParticipations, []);
    assert.deepEqual(fallbackOverview.statusUpdates, []);
    assert.deepEqual(fallbackOverview.starred_document_ids, []);
    assert.deepEqual(await optionalParticipationsClient.fetchAgentParticipations(orgTarget), { agentParticipations: [] });
    participationsStatus = 502;
    const transientDegradedOverview = await optionalParticipationsClient.fetchNoodleOverview(orgTarget);
    assert.equal(transientDegradedOverview.agentParticipations, null);
    assert.equal(transientDegradedOverview.statusUpdates, null);
    assert.equal(transientDegradedOverview.starred_document_ids, null);
    await assert.rejects(optionalParticipationsClient.fetchAgentParticipations(orgTarget), (err) => {
        assert.ok(err instanceof NoodleApiError);
        assert.equal(err.status, 502);
        return true;
    });
    docsStatus = 403;
    await assert.rejects(optionalParticipationsClient.fetchNoodleOverview(orgTarget), (err) => {
        assert.ok(err instanceof NoodleApiError);
        assert.equal(err.status, 403);
        return true;
    });

    const docRes = await client.fetchDoc(neutralTarget, "doc-1", "document");
    assert.equal(docRes.kind, "document");
    assert.equal(docRes.document.markdown, "# Hello");

    const htmlRes = await client.fetchDoc(neutralTarget, "html-1", "html");
    assert.equal(htmlRes.kind, "html");
    assert.equal(htmlRes.document.html, "<h1>Metrics</h1>");

    for (const type of ["corkboard", "doodle"]) {
        const doodle = await client.fetchDoc(neutralTarget, "board-1", type);
        assert.equal(doodle.kind, "doodle");
        assert.equal(doodle.document.title, "Untitled doodle");
    }

    const decRes = await client.fetchDecision(neutralTarget, "dec-1");
    assert.equal(decRes.kind, "decision");
    assert.equal(decRes.decision.title, "Use loopback server");

    assert.ok(requests.every((r) => r.headers.Authorization === "Bearer test-secret-token"));
});

test("Noodle API client and viewer distinguish 401, missing write:noodles scope, SAML SSO, and offline errors", async () => {
    const target = resolveDocContext(noodleUrl);
    const docId = "12345678-1234-1234-1234-123456789abc";
    let workstreamStatus = 401;
    let workstreamHeaders = {};
    let clearCacheCalls = 0;

    const client = createNoodleApiClient({
        authResolver: {
            resolveToken: async () => "test-token",
            clearCache: () => { clearCacheCalls++; },
        },
        fetchImpl: async (url) => {
            const parsed = new URL(url);
            if (parsed.pathname === "/users/example-org") {
                return new Response(JSON.stringify({ type: "Organization" }), { status: 200 });
            }
            return new Response("Denied", { status: workstreamStatus, headers: workstreamHeaders });
        },
    });

    await assert.rejects(client.fetchNoodleOverview(target), (err) => {
        assert.ok(err instanceof NoodleApiError);
        assert.equal(err.status, 401);
        assert.match(err.message, /Update authorization/);
        assert.match(err.message, /write:noodles/);
        return true;
    });
    assert.equal(clearCacheCalls, 1);

    workstreamStatus = 403;
    workstreamHeaders = { "X-OAuth-Scopes": "repo, read:org" };
    await assert.rejects(client.fetchNoodleOverview(target), (err) => {
        assert.equal(err.status, 403);
        assert.match(err.message, /token is missing write:noodles/);
        assert.match(err.message, /Update authorization in Settings > Accounts/);
        return true;
    });

    workstreamHeaders = { "X-OAuth-Scopes": "repo, read:noodles" };
    await assert.rejects(
        client.updateDocTitle(target, docId, "Updated"),
        (err) => {
            assert.equal(err.status, 403);
            assert.match(err.message, /write:noodles is required \(token only has read:noodles\)/);
            return true;
        },
    );

    workstreamHeaders = {
        "X-OAuth-Scopes": "repo, write:noodles",
        "X-GitHub-SSO": "required; url=https://github.com/orgs/example-org/sso?authorization_request=secret-sso-nonce",
    };
    await assert.rejects(client.fetchNoodleOverview(target), (err) => {
        assert.equal(err.status, 403);
        assert.match(err.message, /complete organization SAML SSO at https:\/\/noodles\.github\.com/);
        assert.doesNotMatch(err.message, /secret-sso-nonce/);
        return true;
    });

    workstreamHeaders = {
        "X-OAuth-Scopes": "",
        "X-GitHub-SSO": "required; url=https://github.com/orgs/example-org/sso?authorization_request=secret-sso-nonce",
    };
    await assert.rejects(client.fetchNoodleOverview(target), (err) => {
        assert.equal(err.status, 403);
        assert.match(err.message, /complete organization SAML SSO at https:\/\/noodles\.github\.com/);
        assert.doesNotMatch(err.message, /missing write:noodles/);
        assert.doesNotMatch(err.message, /secret-sso-nonce/);
        return true;
    });

    workstreamHeaders = { "X-OAuth-Scopes": "" };
    await assert.rejects(client.fetchNoodleOverview(target), (err) => {
        assert.equal(err.status, 403);
        assert.match(err.message, /Check Noodle access/);
        assert.doesNotMatch(err.message, /missing write:noodles/);
        return true;
    });

    workstreamHeaders = {
        "X-OAuth-Scopes": "repo",
        "X-GitHub-SSO": "required; url=https://github.com/orgs/example-org/sso?authorization_request=secret-sso-nonce",
    };
    await assert.rejects(client.fetchNoodleOverview(target), (err) => {
        assert.equal(err.status, 403);
        assert.match(err.message, /token is missing write:noodles/);
        assert.match(err.message, /Complete SAML SSO at https:\/\/noodles\.github\.com/);
        assert.doesNotMatch(err.message, /secret-sso-nonce/);
        return true;
    });

    workstreamHeaders = {};
    await assert.rejects(client.fetchNoodleOverview(target), (err) => {
        assert.equal(err.status, 403);
        assert.match(err.message, /SAML SSO at https:\/\/noodles\.github\.com/);
        assert.match(err.message, /write:noodles/);
        return true;
    });

    // Missing-scope 404s (non-empty X-OAuth-Scopes before existence check) vs genuine 404s (including ghu_ empty X-OAuth-Scopes).
    workstreamStatus = 404;
    const beforeScope404Clears = clearCacheCalls;
    workstreamHeaders = {
        "X-OAuth-Scopes": "repo",
        "X-Accepted-OAuth-Scopes": "read:noodles",
    };
    await assert.rejects(client.fetchNoodleOverview(target), (err) => {
        assert.equal(err.status, 404);
        assert.equal(err.authRequired, true);
        assert.match(err.message, /token is missing write:noodles/);
        assert.match(err.message, /returns 404 without checking whether this Noodle exists/);
        assert.equal(resolveOverviewErrorSyncLabel(err), "Auth required");
        return true;
    });
    assert.equal(clearCacheCalls, beforeScope404Clears + 1);

    workstreamHeaders = {
        "X-OAuth-Scopes": "repo, read:noodles",
        "X-Accepted-OAuth-Scopes": "write:noodles",
    };
    await assert.rejects(client.fetchDoc(target, docId, "corkboard"), (err) => {
        assert.equal(err.status, 404);
        assert.equal(err.authRequired, true);
        assert.match(err.message, /write:noodles is required \(token only has read:noodles\)/);
        return true;
    });
    assert.equal(clearCacheCalls, beforeScope404Clears + 2);

    workstreamHeaders = {
        "X-OAuth-Scopes": "repo, read:noodles",
        "X-Accepted-OAuth-Scopes": "read:noodles, write:noodles",
    };
    await assert.rejects(client.updateDocTitle(target, docId, "Updated"), (err) => {
        assert.equal(err.status, 404);
        assert.equal(err.authRequired, true);
        assert.match(err.message, /write:noodles is required \(token only has read:noodles\)/);
        return true;
    });
    assert.equal(clearCacheCalls, beforeScope404Clears + 3);

    for (const normalNotFoundHeaders of [
        { "X-OAuth-Scopes": "repo, write:noodles", "X-Accepted-OAuth-Scopes": "read:noodles" },
        { "X-OAuth-Scopes": "", "X-Accepted-OAuth-Scopes": "read:noodles" },
        {},
    ]) {
        workstreamHeaders = normalNotFoundHeaders;
        await assert.rejects(client.fetchNoodleOverview(target), (err) => {
            assert.equal(err.status, 404);
            assert.equal(err.authRequired, false);
            assert.equal(err.message, "Could not find the requested resource to read Noodle metadata.");
            assert.equal(resolveOverviewErrorSyncLabel(err), "Error");
            return true;
        });
    }
    assert.equal(clearCacheCalls, beforeScope404Clears + 3);

    // Loopback server preserves authRequired on missing-scope 404s and omits it on genuine 404s.
    let loopbackErr = new NoodleApiError("Missing scope 404", 404, { authRequired: true });
    const loopbackAuthServer = await startNoodleCanvasServer({
        initialTarget: target,
        apiClient: {
            fetchNoodleOverview: async () => { throw loopbackErr; },
        },
    });
    try {
        const missingScopeRes = await fetch(`${loopbackAuthServer.origin}/api/noodle`, {
            headers: { [canvasTokenHeader]: loopbackAuthServer.token },
        });
        assert.equal(missingScopeRes.status, 404);
        const missingScopeJson = await missingScopeRes.json();
        assert.equal(missingScopeJson.authRequired, true);
        assert.equal(resolveOverviewErrorSyncLabel({ status: 404, data: missingScopeJson }), "Auth required");

        loopbackErr = new NoodleApiError("Not found", 404);
        const normal404Res = await fetch(`${loopbackAuthServer.origin}/api/noodle`, {
            headers: { [canvasTokenHeader]: loopbackAuthServer.token },
        });
        assert.equal(normal404Res.status, 404);
        const normal404Json = await normal404Res.json();
        assert.equal("authRequired" in normal404Json, false);
        assert.equal(resolveOverviewErrorSyncLabel({ status: 404, data: normal404Json }), "Error");

        loopbackErr = new NoodleApiError("GitHub rate limit exceeded.", 403, { authRequired: false });
        const rateLimitRes = await fetch(`${loopbackAuthServer.origin}/api/noodle`, {
            headers: { [canvasTokenHeader]: loopbackAuthServer.token },
        });
        assert.equal(rateLimitRes.status, 403);
        const rateLimitJson = await rateLimitRes.json();
        assert.equal(rateLimitJson.authRequired, false);
        assert.equal(resolveOverviewErrorSyncLabel({ status: 403, data: rateLimitJson }), "Error");
    } finally {
        await loopbackAuthServer.close();
    }

    // Rate-limit 403s (X-RateLimit-Remaining: 0 or Retry-After) and 429s keep auth cache intact, render "Error", and degrade optional collections to null.
    workstreamStatus = 403;
    const beforeRateLimitClears = clearCacheCalls;
    for (const headers of [
        { "X-RateLimit-Remaining": "0", "X-OAuth-Scopes": "repo" },
        { "Retry-After": "45-secret-header", "X-OAuth-Scopes": "repo" },
    ]) {
        workstreamHeaders = headers;
        await assert.rejects(client.fetchNoodleOverview(target), (err) => {
            assert.ok(err instanceof NoodleApiError);
            assert.equal(err.status, 403);
            assert.equal(err.authRequired, false);
            assert.equal(err.message, "GitHub rate limit exceeded while trying to read Noodle metadata. Wait a moment and retry.");
            assert.doesNotMatch(err.message, /45-secret-header/);
            assert.equal(resolveOverviewErrorSyncLabel(err), "Error");
            return true;
        });
    }
    workstreamStatus = 429;
    workstreamHeaders = {};
    await assert.rejects(client.fetchNoodleOverview(target), (err) => {
        assert.equal(err.status, 429);
        assert.equal(err.authRequired, false);
        assert.equal(err.message, "GitHub rate limit exceeded while trying to read Noodle metadata. Wait a moment and retry.");
        assert.equal(resolveOverviewErrorSyncLabel(err), "Error");
        return true;
    });
    assert.equal(clearCacheCalls, beforeRateLimitClears);

    const rateLimitedOptionalClient = createNoodleApiClient({
        authResolver: { resolveToken: async () => "test-token" },
        fetchImpl: async (url) => {
            const path = new URL(url).pathname;
            if (path === "/users/example-org") return Response.json({ type: "Organization" });
            if (path === "/orgs/example-org/workstreams/42") return Response.json({ id: "ws-42", number: 42, title: "Org Noodle" });
            if (path.endsWith("/starred-docs") || path.endsWith("/agent-participations")) {
                return new Response("Rate limit", { status: 403, headers: { "X-RateLimit-Remaining": "0" } });
            }
            return Response.json([]);
        },
    });
    const rateLimitedOverview = await rateLimitedOptionalClient.fetchNoodleOverview(target);
    assert.equal(rateLimitedOverview.starred_document_ids, null);
    assert.equal(rateLimitedOverview.agentParticipations, null);
    await assert.rejects(rateLimitedOptionalClient.fetchAgentParticipations(target), {
        status: 403,
        authRequired: false,
    });

    // A surfaced 403 invalidates cachedCliToken without auto-retrying writes, while optional allowForbidden 403/404s keep the cache warm.
    const cliTokens = ["gho_old_readonly_token\n", "gho_refreshed_write_token\n"];
    let ghTokenReads = 0;
    const sentPatches = [];
    const cliBackedClient = createNoodleApiClient({
        authResolver: createGitHubAuthResolver({
            importCopilotApp: async () => ({ getHost: () => null }),
            env: {},
            runGh: async () => cliTokens[Math.min(ghTokenReads++, cliTokens.length - 1)],
        }),
        fetchImpl: async (url, init = {}) => {
            const parsed = new URL(url);
            if (parsed.pathname === "/users/example-org") {
                return new Response(JSON.stringify({ type: "Organization" }), { status: 200 });
            }
            if (parsed.pathname === "/orgs/example-org/workstreams/42/agent-participations") {
                return new Response("Not Found", {
                    status: 404,
                    headers: {
                        "X-OAuth-Scopes": "repo, read:noodles",
                        "X-Accepted-OAuth-Scopes": "write:noodles",
                    },
                });
            }
            if (init.method === "PATCH") {
                sentPatches.push(init.headers.Authorization);
                if (init.headers.Authorization === "Bearer gho_old_readonly_token") {
                    return new Response("Forbidden", {
                        status: 403,
                        headers: { "X-OAuth-Scopes": "repo, read:noodles" },
                    });
                }
                return new Response(JSON.stringify({ id: docId, title: "Updated" }), { status: 200 });
            }
            return new Response(JSON.stringify({ id: "ws-42", number: 42, title: "Roadmap" }), { status: 200 });
        },
    });

    await assert.rejects(cliBackedClient.updateDocTitle(target, docId, "Updated"), { status: 403 });
    assert.deepEqual(sentPatches, ["Bearer gho_old_readonly_token"]);
    assert.equal(ghTokenReads, 1);

    const updatedDoc = await cliBackedClient.updateDocTitle(target, docId, "Updated");
    assert.equal(updatedDoc.title, "Updated");
    assert.deepEqual(sentPatches, ["Bearer gho_old_readonly_token", "Bearer gho_refreshed_write_token"]);
    assert.equal(ghTokenReads, 2);

    await cliBackedClient.fetchAgentParticipations(target);
    await cliBackedClient.fetchAgentParticipations(target);
    assert.equal(ghTokenReads, 2);

    assert.equal(resolveOverviewErrorSyncLabel({ status: 401 }), "Auth required");
    assert.equal(resolveOverviewErrorSyncLabel({ status: 403 }), "Auth required");
    assert.equal(resolveOverviewErrorSyncLabel({ status: 403, authRequired: false }), "Error");
    assert.equal(resolveOverviewErrorSyncLabel({ status: 404, authRequired: true }), "Auth required");
    assert.equal(resolveOverviewErrorSyncLabel({ status: 404 }), "Error");
    assert.equal(resolveOverviewErrorSyncLabel({ status: 429 }), "Error");
    assert.equal(resolveOverviewErrorSyncLabel({ status: 502 }), "Offline");
    assert.equal(resolveOverviewErrorSyncLabel(new Error("Failed to fetch")), "Offline");
});

test("loopback server enforces token, Host/Origin checks, serves viewer HTML, and tracks in-panel navigation", async (t) => {
    const session = { sessionId: "session-a", workspacePath: await workspace(t) };
    const docId = "12345678-1234-1234-1234-123456789abc";
    const secondDocId = "87654321-4321-4321-4321-cba987654321";

    let activeAgentParticipations = [
        {
            actor: { login: "octocat", avatar_url: "https://avatars.githubusercontent.com/u/1?v=4" },
            client_display_name: "Copilot App",
            summary: "Drafting overview",
            document: { id: docId },
        },
    ];

    const fakeApiClient = {
        fetchNoodleOverview: async () => ({
            owner: "example-org",
            number: 42,
            ownerType: "organization",
            noodle: {
                id: "noodle-42",
                number: 42,
                title: "Platform Noodle",
                overview_document_id: docId,
                html_url: "https://noodles.github.com/example-org/42",
                owner: { login: "example-org" },
            },
            docs: [
                { id: secondDocId, title: "Architecture Spec", type: "document", parent_id: null, position: 0 },
            ],
            decisions: [
                { id: "dec-99", title: "Adopt Token Loopback", status: "resolved" },
            ],
            statusUpdates: [
                { id: "upd-77", title: "Weekly Rollout", status: "on_track", markdown: "All green." },
            ],
            agentParticipations: activeAgentParticipations,
        }),
        fetchDoc: async (_target, id) => ({
            kind: "document",
            document: { id, title: id === secondDocId ? "Architecture Spec" : "Platform Noodle", markdown: "# Content", base_sequence: "5" },
        }),
        fetchDecision: async (_target, id) => ({
            kind: "decision",
            decision: { id, title: "Adopt Token Loopback", status: "resolved", markdown: "Approved." },
        }),
        fetchStatusUpdate: async (_target, id) => ({
            kind: "status_update",
            statusUpdate: { id, title: "Weekly Rollout", status: "on_track", markdown: "All green." },
        }),
        fetchAgentParticipations: async () => ({
            agentParticipations: activeAgentParticipations,
        }),
    };

    const app = harness(t, session, { apiClient: fakeApiClient });
    const opened = await app.open("panel", noodleUrl);
    assert.equal(opened.title, "Platform Noodle");
    const openedDoc = await app.open("doc-panel", `${noodleUrl}/documents/${secondDocId}`);
    assert.equal(openedDoc.title, "Architecture Spec");
    const parsedUrl = new URL(opened.url);
    const origin = parsedUrl.origin;
    const token = new URLSearchParams(parsedUrl.hash.slice(1)).get("token");
    assert.ok(token && token.length === 64);

    const htmlRes = await fetch(`${origin}/`);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.match(html, /Noodle \/ Doc/);
    assert.match(html, /<link rel="stylesheet" href="\/assets\/viewer\.css">/);
    assert.match(html, /<script type="module" src="\/assets\/viewer-app\.mjs"><\/script>/);
    assert.doesNotMatch(html, /example-org/);
    assert.doesNotMatch(html, new RegExp(token));

    for (const [assetPath, expectedType] of [
        ["/assets/viewer.css", "text/css; charset=utf-8"],
        ["/assets/viewer-app.mjs", "text/javascript; charset=utf-8"],
        ["/assets/viewer-editor.mjs", "text/javascript; charset=utf-8"],
        ["/assets/markdown-render.mjs", "text/javascript; charset=utf-8"],
    ]) {
        const assetRes = await fetch(`${origin}${assetPath}`);
        assert.equal(assetRes.status, 200);
        assert.equal(assetRes.headers.get("content-type"), expectedType);
        assert.equal(assetRes.headers.get("cache-control"), "no-store");
        assert.equal(assetRes.headers.get("x-content-type-options"), "nosniff");
        const assetText = await assetRes.text();
        assert.ok(assetText.length > 0);
        assert.doesNotMatch(assetText, new RegExp(token));

        const headRes = await fetch(`${origin}${assetPath}`, { method: "HEAD" });
        assert.equal(headRes.status, 200);
        assert.equal(await headRes.text(), "");

        const postAssetRes = await fetch(`${origin}${assetPath}`, { method: "POST" });
        assert.equal(postAssetRes.status, 405);
        assert.equal(postAssetRes.headers.get("allow"), "GET, HEAD");
    }

    assert.equal((await fetch(`${origin}/assets/unknown.mjs`)).status, 404);

    const badAssetOriginStatus = await new Promise((resolve, reject) => {
        httpRequest(`${origin}/assets/viewer-app.mjs`, {
            headers: { Origin: "https://evil.example.com" },
        }, (res) => {
            res.resume();
            resolve(res.statusCode);
        }).on("error", reject).end();
    });
    assert.equal(badAssetOriginStatus, 403);

    const unauthRes = await fetch(`${origin}/api/noodle`);
    assert.equal(unauthRes.status, 403);
    const wrongTokenRes = await fetch(`${origin}/api/noodle`, {
        headers: { [canvasTokenHeader]: "0".repeat(64) },
    });
    assert.equal(wrongTokenRes.status, 403);

    const badOriginStatus = await new Promise((resolve, reject) => {
        httpRequest(`${origin}/api/noodle`, {
            headers: {
                [canvasTokenHeader]: token,
                Origin: "https://evil.example.com",
            },
        }, (res) => {
            res.resume();
            resolve(res.statusCode);
        }).on("error", reject).end();
    });
    assert.equal(badOriginStatus, 403);

    const noodleRes = await fetch(`${origin}/api/noodle`, {
        headers: { [canvasTokenHeader]: token },
    });
    assert.equal(noodleRes.status, 200);
    const noodleData = await noodleRes.json();
    assert.equal(noodleData.noodle.title, "Platform Noodle");

    const docRes = await fetch(`${origin}/api/doc?id=${secondDocId}&type=document`, {
        headers: { [canvasTokenHeader]: token },
    });
    assert.equal(docRes.status, 200);
    assert.equal((await docRes.json()).document.title, "Architecture Spec");

    const selectRes = await fetch(`${origin}/api/select`, {
        method: "POST",
        headers: {
            [canvasTokenHeader]: token,
            "Content-Type": "application/json",
        },
        body: JSON.stringify({
            kind: "doc",
            id: secondDocId,
            title: "Architecture Spec",
            pageType: "document",
        }),
    });
    assert.equal(selectRes.status, 200);

    const activeSource = app.source("panel");
    assert.equal(activeSource.readTool, "noodle_get_doc");
    assert.equal(activeSource.locator.document_id, secondDocId);
    assert.equal(activeSource.activeSelection.title, "Architecture Spec");
    assert.match(activeSource.observation, /Selected in the panel/);

    const promptContext = JSON.parse(app.prompt().additionalContext);
    assert.equal(promptContext.noodleCanvasTargets[0].locator.document_id, secondDocId);
    assert.match(promptContext.observation, /activeSelection/);

    for (const [pageType, expectedTool] of [
        ["html", "noodle_get_doc_html"],
        ["corkboard", "noodle_get_doodle"],
        ["doodle", "noodle_get_doodle"],
        ["document", "noodle_get_doc"],
    ]) {
        const typeRes = await fetch(`${origin}/api/select`, {
            method: "POST",
            headers: {
                [canvasTokenHeader]: token,
                "Content-Type": "application/json",
            },
            body: JSON.stringify({
                kind: "doc",
                id: secondDocId,
                title: "Typed Page",
                pageType,
            }),
        });
        assert.equal(typeRes.status, 200);
        assert.equal(app.source("panel").readTool, expectedTool);
    }

    const selectDecRes = await fetch(`${origin}/api/select`, {
        method: "POST",
        headers: {
            [canvasTokenHeader]: token,
            "Content-Type": "application/json",
        },
        body: JSON.stringify({
            kind: "decision",
            id: "dec-99",
            title: "Adopt Token Loopback",
        }),
    });
    assert.equal(selectDecRes.status, 200);
    assert.equal(app.source("panel").readTool, "noodle_get_decision");
    assert.equal(app.source("panel").locator.decision_id, "dec-99");

    // Reopening the same target URL preserves in-panel activeSelection in both get_source and onUserPromptSubmitted.
    for (const [selectPayload, expectedTool, checkTarget] of [
        [
            { kind: "doc", id: secondDocId, title: "Architecture Spec", pageType: "document" },
            "noodle_get_doc",
            (target) => assert.equal(target.locator.document_id, secondDocId),
        ],
        [
            { kind: "decisions", title: "Decisions" },
            "noodle_list_decisions",
            (target) => assert.equal(target.activeSelection.kind, "decisions"),
        ],
    ]) {
        const reopenSelectRes = await fetch(`${origin}/api/select`, {
            method: "POST",
            headers: {
                [canvasTokenHeader]: token,
                "Content-Type": "application/json",
            },
            body: JSON.stringify(selectPayload),
        });
        assert.equal(reopenSelectRes.status, 200);

        await app.open("panel", noodleUrl);

        const preservedOverview = await (await fetch(`${origin}/api/noodle`, {
            headers: { [canvasTokenHeader]: token },
        })).json();
        assert.equal(preservedOverview.activeSelection.kind, selectPayload.kind);

        const reopenedSource = app.source("panel");
        assert.equal(reopenedSource.readTool, expectedTool);
        assert.equal(reopenedSource.activeSelection.kind, selectPayload.kind);
        assert.equal(reopenedSource.observation, "Selected in the panel.");
        checkTarget(reopenedSource);

        const reopenedPrompt = JSON.parse(app.prompt().additionalContext);
        assert.equal(reopenedPrompt.noodleCanvasTargets[0].readTool, expectedTool);
        assert.equal(reopenedPrompt.noodleCanvasTargets[0].activeSelection.kind, selectPayload.kind);
        checkTarget(reopenedPrompt.noodleCanvasTargets[0]);
    }

    assert.equal((await fetch(`${origin}/api/presence`)).status, 403);
    assert.equal((await fetch(`${origin}/api/presence`, {
        method: "POST",
        headers: { [canvasTokenHeader]: token },
    })).status, 405);
    activeAgentParticipations = [
        {
            actor: { login: "hubot", avatar_url: "https://avatars.githubusercontent.com/u/2?v=4" },
            client_display_name: "Copilot CLI",
            summary: "Updating architecture spec",
            document: { id: secondDocId },
        },
    ];
    const presenceHttpRes = await fetch(`${origin}/api/presence`, {
        headers: { [canvasTokenHeader]: token },
    });
    assert.equal(presenceHttpRes.status, 200);
    const presencePayload = await presenceHttpRes.json();
    assert.equal(presencePayload.agentParticipations.length, 1);
    assert.equal(presencePayload.agentParticipations[0].actor.login, "hubot");

    assert.equal((await fetch(`${origin}/api/status-update`, {
        headers: { [canvasTokenHeader]: token },
    })).status, 400);
    const statusUpdateRes = await fetch(`${origin}/api/status-update?id=upd-77`, {
        headers: { [canvasTokenHeader]: token },
    });
    assert.equal(statusUpdateRes.status, 200);
    assert.equal((await statusUpdateRes.json()).statusUpdate.title, "Weekly Rollout");

    for (const [kind, id, title, expectedReadTool] of [
        ["decisions", undefined, "Decisions", "noodle_list_decisions"],
        ["updates", undefined, "Updates", null],
        ["status_update", "upd-77", "Weekly Rollout", null],
    ]) {
        const navSelectRes = await fetch(`${origin}/api/select`, {
            method: "POST",
            headers: {
                [canvasTokenHeader]: token,
                "Content-Type": "application/json",
            },
            body: JSON.stringify({ kind, ...(id ? { id } : {}), title }),
        });
        assert.equal(navSelectRes.status, 200);
        assert.equal(app.source("panel").activeSelection.kind, kind);
        assert.equal(app.source("panel").readTool, expectedReadTool);
        if (expectedReadTool === null) {
            assert.equal(app.source("panel").readArguments, null);
            assert.deepEqual(app.source("panel").requiredToolInputProperties, []);
        }
    }

    const decisionsTarget = buildActiveTarget(resolveDocContext(noodleUrl), { kind: "decisions" });
    assert.equal(decisionsTarget.readTool, "noodle_list_decisions");
    assert.deepEqual(decisionsTarget.readArguments, { url: noodleUrl });

    for (const invalidBody of [
        { kind: "doc", id: "not-a-uuid" },
        { kind: "doc", id: secondDocId, pageType: "unknown-type" },
        { kind: "decision", id: "../bad/id" },
        { kind: "status_update", id: "../bad/id" },
        { kind: "overview", id: "not-a-uuid" },
    ]) {
        const badSelect = await fetch(`${origin}/api/select`, {
            method: "POST",
            headers: {
                [canvasTokenHeader]: token,
                "Content-Type": "application/json",
            },
            body: JSON.stringify(invalidBody),
        });
        assert.equal(badSelect.status, 400);
    }
});

test("modular viewer shell, Markdown renderer, and presence helpers render safely without inline script monoliths", async () => {
    const html = renderViewerHtml({ initialTitle: 'Spec <"Alpha">' });
    assert.match(html, /<title>Spec &lt;&quot;Alpha&quot;&gt;<\/title>/);
    assert.doesNotMatch(html, /class="app-header"/);
    assert.doesNotMatch(html, /class="sidebar-tabs"/);
    assert.match(html, /class="workstream-sidebar-header noodle-nav-header"/);
    assert.match(html, /viewBox="0 0 24 24"[^>]*><path d="M1 5\.50025C3\.5 11\.5 4 2\.00047 8\.955 4\.09083/);
    assert.match(html, /class="workstream-top-nav"/);
    assert.match(html, /id="noodle-home-btn"/);
    assert.match(html, /class="noodles-page-header-frame"/);
    assert.match(html, /id="sidebar-expand-btn"[^>]*\bhidden\b/);
    assert.doesNotMatch(html, /<aside[^>]*class="[^"]*\bcollapsed\b/);
    assert.match(html, /class="sidebar-resizer"[^>]*role="separator"[^>]*aria-orientation="vertical"[^>]*aria-valuemin="200"[^>]*aria-valuemax="420"[^>]*aria-valuenow="240"/);

    const cssText = await readFile(new URL("../com.github.copilot/extensions/noodle-doc/viewer.css", import.meta.url), "utf8");
    assert.match(cssText, /\[hidden\]\s*\{\s*display:\s*none\s*!important;/);
    assert.match(cssText, /--bg-inset:\s*var\(--background-color-neutral-muted,\s*var\(--background-color-control-transparent-hover,\s*rgba\(175,\s*184,\s*193,\s*0\.2\)\)\);/);
    assert.match(cssText, /--bg-selected:\s*var\(--background-color-control-transparent-selected,\s*rgba\(208,\s*215,\s*222,\s*0\.38\)\);/);
    assert.doesNotMatch(cssText, /--background-color-inset/);
    assert.match(cssText, /:root:not\(\[data-color-mode="light"\]\):not\(\[data-theme-tone="light"\]\)/);
    assert.match(cssText, /html\[data-color-mode="dark"\],\s*html\[data-theme-tone="dark"\]/);
    assert.match(cssText, /\.app-shell\s*\{[\s\S]*?background:\s*var\(--bg-muted\);/);
    assert.match(cssText, /\.sidebar\s*\{[\s\S]*?border-right:\s*none;[\s\S]*?background:\s*var\(--bg-muted\);/);
    assert.match(cssText, /\.main-pane\s*\{[\s\S]*?margin:\s*8px 8px 8px 0;[\s\S]*?border-radius:\s*12px;[\s\S]*?background:\s*var\(--bg-default\);/);
    assert.match(cssText, /\.workstream-brand\s*\{[\s\S]*?font-family:\s*var\(--font-mono-stack\);[\s\S]*?font-size:\s*13px;[\s\S]*?font-weight:\s*400;[\s\S]*?color:\s*var\(--fg-muted\);/);
    assert.match(cssText, /\.workstream-top-nav\s*\{[\s\S]*?margin-bottom:\s*12px;[\s\S]*?border-bottom:\s*none;/);
    assert.match(cssText, /\.nav-group-label\s*\{[\s\S]*?font-size:\s*12px;[\s\S]*?text-transform:\s*none;/);
    assert.match(cssText, /\.nav-item\.active\s*\{[\s\S]*?background:\s*var\(--bg-selected,\s*rgba\(208,\s*215,\s*222,\s*0\.38\)\);[\s\S]*?color:\s*var\(--fg-default\);[\s\S]*?font-weight:\s*500;/);
    assert.match(cssText, /\.leaf-page-label::before\s*\{[\s\S]*?width:\s*7px;[\s\S]*?height:\s*7px;[\s\S]*?border-radius:\s*9999px;/);
    assert.doesNotMatch(cssText, /compact-rail/);
    assert.match(cssText, /\.nav-section-header\s*\{[\s\S]*?min-height:\s*32px;[\s\S]*?border-radius:\s*8px;[\s\S]*?font-size:\s*13px;[\s\S]*?font-weight:\s*400;/);
    assert.match(cssText, /\.bookmark-blue\s*\{\s*color:\s*#0969da;\s*\}/);
    assert.doesNotMatch(cssText, /Fraunces/);
    assert.doesNotMatch(cssText, /@font-face/);
    assert.doesNotMatch(cssText, /--font-sans-display/);
    assert.match(cssText, /--font-doc-stack:\s*'Mona Sans',\s*-apple-system,\s*BlinkMacSystemFont,\s*"Segoe UI",\s*"Noto Sans",\s*Helvetica,\s*Arial,\s*sans-serif;/);
    assert.match(cssText, /\.page-header-tab\s*\{[\s\S]*?padding:\s*4px 10px;[\s\S]*?border-radius:\s*6px;[\s\S]*?background:\s*var\(--bg-inset\);[\s\S]*?color:\s*var\(--fg-default\);/);
    assert.match(cssText, /\.content-container\s*\{[\s\S]*?max-width:\s*700px;[\s\S]*?padding:\s*16px 32px 64px;/);
    assert.match(cssText, /\.markdown-body\s*\{[\s\S]*?font-family:\s*var\(--font-doc-stack\);[\s\S]*?font-size:\s*16px;[\s\S]*?font-weight:\s*400;[\s\S]*?line-height:\s*1\.7;/);
    assert.match(cssText, /\.markdown-body strong,\s*\.markdown-body b\s*\{[\s\S]*?font-weight:\s*550;[\s\S]*?color:\s*var\(--fg-default\);/);
    assert.match(cssText, /\.doc-title,\s*\.markdown-body h1,\s*\.markdown-body h2,\s*\.markdown-body h3,\s*\.markdown-body h4,\s*\.markdown-body h5,\s*\.markdown-body h6\s*\{[\s\S]*?font-family:\s*var\(--font-doc-stack\);\s*\}/);
    assert.match(cssText, /\.doc-title\s*\{[\s\S]*?font-size:\s*36px;[\s\S]*?font-weight:\s*500;[\s\S]*?line-height:\s*1\.375;[\s\S]*?color:\s*color-mix\(in srgb,\s*var\(--fg-default\)\s*85%,\s*transparent\);/);
    assert.match(cssText, /\.markdown-body h1\s*\{[\s\S]*?font-size:\s*30px;[\s\S]*?font-weight:\s*500;[\s\S]*?line-height:\s*1\.25;/);
    assert.match(cssText, /\.markdown-body h2\s*\{[\s\S]*?font-size:\s*26px;[\s\S]*?font-weight:\s*500;[\s\S]*?line-height:\s*1\.25;/);
    assert.match(cssText, /\.markdown-body h3\s*\{[\s\S]*?font-size:\s*22px;[\s\S]*?font-weight:\s*500;[\s\S]*?line-height:\s*1\.25;/);
    assert.match(cssText, /\.markdown-body h4\s*\{[\s\S]*?font-size:\s*18px;[\s\S]*?font-weight:\s*500;[\s\S]*?line-height:\s*1\.25;/);
    assert.match(cssText, /\.markdown-body li\.task-list-item input\[type="checkbox"\]\s*\{[\s\S]*?appearance:\s*none;[\s\S]*?border-radius:\s*4px;/);
    assert.match(cssText, /\.markdown-body code\s*\{[\s\S]*?font-size:\s*0\.875em;[\s\S]*?padding:\s*0\.125em 0\.375em;[\s\S]*?border-radius:\s*6px;/);
    assert.match(cssText, /\.markdown-body blockquote\s*\{[\s\S]*?margin:\s*20px 0;[\s\S]*?padding:\s*0 16px;[\s\S]*?border-left:\s*4px solid var\(--border-muted\);/);
    assert.match(cssText, /\.markdown-body a\s*\{[\s\S]*?text-decoration:\s*underline;[\s\S]*?text-underline-offset:\s*0\.15em;/);
    assert.match(cssText, /\.sidebar\s*\{[\s\S]*?min-width:\s*200px;/);
    assert.match(cssText, /@media\s*\(max-width:\s*680px\)/);
    assert.match(cssText, /grid-template-columns:\s*minmax\(0,\s*1fr\)\s*auto/);
    assert.match(cssText, /\.nav-item-title\s*\{[\s\S]*?width:\s*100%;[\s\S]*?text-overflow:\s*clip;[\s\S]*?mask-image:\s*linear-gradient\(to right,\s*#000 calc\(100% - 24px\),\s*transparent\);/);
    assert.doesNotMatch(cssText, /\.nav-item\.has-trailing\s+\.nav-item-title/);

    const renderedMd = renderMarkdownToHtml([
        "# Heading",
        "",
        "Line one",
        "Line two with **bold",
        "spanning lines**, `code`, [safe](https://github.com), and [bad](javascript:alert(1)).",
        "",
        "- Top item",
        "  - [ ] Nested open task",
        "  - [x] Nested done task",
        "",
        "| Col | Val |",
        "| --- | --- |",
        "| A | `1` |",
    ].join("\n"));
    assert.match(renderedMd, /<h1>Heading<\/h1>/);
    assert.match(renderedMd, /Line one<br>Line two with <strong>bold<br>spanning lines<\/strong>/);
    assert.match(renderedMd, /href="https:\/\/github\.com\/"/);
    assert.match(renderedMd, /href="#"/);
    assert.doesNotMatch(renderedMd, /javascript:/);
    assert.match(renderedMd, /<ul[^>]*>[\s\S]*<ul[^>]*>/);
    assert.match(renderedMd, /<input type="checkbox" disabled aria-labelledby="task-item-label-0">/);
    assert.match(renderedMd, /<input type="checkbox" disabled aria-labelledby="task-item-label-1" checked>/);
    assert.match(renderedMd, /<table><thead><tr><th>Col<\/th><th>Val<\/th><\/tr><\/thead>/);

    const prefixedMd = renderMarkdownToHtml("- [x] Scoped task", { idPrefix: "update-2-task-label" });
    assert.match(prefixedMd, /<input type="checkbox" disabled aria-labelledby="update-2-task-label-0" checked>/);
    assert.match(prefixedMd, /<span class="task-item-text" id="update-2-task-label-0">Scoped task<\/span>/);

    // Balanced parentheses, optional link/image titles, and backslash-escaped punctuation.
    const inlineHardened = renderInlineMarkdown(
        String.raw`See [Wiki](https://en.wikipedia.org/wiki/Foo_(bar) "Wiki Title"), ![Diagram](https://example.com/a_(b).png 'Img Title'), and literal \*not italic\* \_not em\_ \~not strike\~ \`not code\` \[not link\](https://example.com) \\backslash`,
        { includeSourceSpans: true },
    );
    assert.match(inlineHardened, /<a href="https:\/\/en\.wikipedia\.org\/wiki\/Foo_\(bar\)" title="Wiki Title" data-md-href="https:\/\/en\.wikipedia\.org\/wiki\/Foo_\(bar\)" data-md-title="Wiki Title" target="_blank" rel="noopener noreferrer">Wiki<\/a>/);
    assert.match(inlineHardened, /<a href="https:\/\/example\.com\/a_\(b\)\.png" title="Img Title" data-md-image-alt="Diagram" data-md-image-src="https:\/\/example\.com\/a_\(b\)\.png" data-md-title="Img Title" target="_blank" rel="noopener noreferrer">Image: Diagram &#8599;<\/a>/);
    assert.doesNotMatch(inlineHardened, /<em>/);
    assert.doesNotMatch(inlineHardened, /<del>/);
    assert.doesNotMatch(inlineHardened, /<code>/);
    assert.match(inlineHardened, /<span data-md-escaped="\*">\*<\/span>not italic<span data-md-escaped="\*">\*<\/span>/);
    assert.match(inlineHardened, /<span data-md-escaped="\[">\[<\/span>not link<span data-md-escaped="\]">\]<\/span>\(https:\/\/example\.com\)/);
    assert.match(inlineHardened, /<span data-md-escaped="\\">\\<\/span>backslash/);

    const plainEscaped = renderInlineMarkdown("Literal \\*stars\\*, \\`ticks\\`, `code\\`, ``a ` b``, and \\\\slash");
    assert.equal(plainEscaped, "Literal *stars*, `ticks`, <code>code\\</code>, <code>a ` b</code>, and \\slash");
    assert.equal(
        renderInlineMarkdown("Trailing&#32;spaces&#x20;and&#160;non-breaking&nbsp;spaces"),
        "Trailing spaces and\u00a0non-breaking\u00a0spaces",
    );

    // Block-level line range annotations (`includeBlockLines: true`) for dirty block serialization.
    const blockAnnotated = renderMarkdownToHtml([
        "# Title",                  // line 0
        "",                         // line 1
        "First para line 1",        // line 2
        "First para line 2",        // line 3
        "",                         // line 4
        "- Item A",                 // line 5
        "  - Subitem A1",           // line 6
        "",                         // line 7
        "1. Step one",              // line 8
        "2. Step two",              // line 9
        "",                         // line 10
        "> Quote line 1",           // line 11
        "> Quote line 2",           // line 12
        "",                         // line 13
        "```js",                    // line 14
        "const x = 1;",             // line 15
        "```",                      // line 16
        "",                         // line 17
        "| H1 | H2 |",              // line 18
        "| --- | --- |",            // line 19
        "| C1 | C2 |",              // line 20
        "",                         // line 21
        "---",                      // line 22
    ].join("\n"), { includeBlockLines: true });
    assert.match(blockAnnotated, /<h1 data-md-start-line="0" data-md-end-line="0">Title<\/h1>/);
    assert.match(blockAnnotated, /<p data-md-start-line="2" data-md-end-line="3">First para line 1<br>First para line 2<\/p>/);
    assert.match(blockAnnotated, /<ul data-md-start-line="5" data-md-end-line="6">/);
    assert.doesNotMatch(blockAnnotated, /<ul data-md-start-line="6"/);
    assert.match(blockAnnotated, /<ol data-md-start-line="8" data-md-end-line="9">/);
    assert.match(blockAnnotated, /<blockquote data-md-start-line="11" data-md-end-line="12">\n<p>Quote line 1<br>Quote line 2<\/p>\n<\/blockquote>/);
    assert.match(blockAnnotated, /<pre data-md-start-line="14" data-md-end-line="16"><code data-lang="js" data-code-lang="js">const x = 1;<\/code><\/pre>/);
    assert.match(blockAnnotated, /<table data-md-start-line="18" data-md-end-line="20">/);
    assert.match(blockAnnotated, /<hr data-md-start-line="22" data-md-end-line="22">/);

    // viewer-app.mjs does not retain the old 15s full-refresh timer and only invalidates presence when array arrives.
    const viewerAppSource = await readFile(new URL("../com.github.copilot/extensions/noodle-doc/viewer-app.mjs", import.meta.url), "utf8");
    assert.doesNotMatch(viewerAppSource, /scheduleNextPoll/);
    assert.doesNotMatch(viewerAppSource, /15000/);
    assert.match(viewerAppSource, /if\s*\(Array\.isArray\(overview\.agentParticipations\)\)\s*\{\s*presencePoller\?\.invalidateInFlight\(\);/);

    // Collapsible Sections and collapsible parent page trees in the sidebar.
    const treeOverview = {
        noodle: { id: "noodle-42", title: "Platform", overview_document_id: "home-doc" },
        docs: [
            { id: "sec-1", type: "section", title: "Architecture", color: "blue", status: "on_track", position: 1 },
            { id: "doc-parent", type: "document", title: "Parent Spec", section_id: "sec-1", position: 1 },
            { id: "doc-child", type: "document", title: "Nested Child", parent_id: "doc-parent", section_id: "sec-1", position: 1 },
            { id: "doc-other-parent", type: "document", title: "Other Parent", section_id: "sec-1", position: 2 },
            { id: "doc-other-child", type: "document", title: "Other Nested", parent_id: "doc-other-parent", section_id: "sec-1", position: 1 },
            { id: "doc-root", type: "document", title: "Root Note", position: 1 },
        ],
        decisions: [],
        statusUpdates: [],
        agentParticipations: [],
    };
    // Default on Overview: Sections start expanded, while parent Pages start collapsed.
    const defaultOverviewSidebar = renderSidebarNavHtml({
        overview: treeOverview,
        selected: { kind: "overview", id: "home-doc" },
    });
    assert.match(defaultOverviewSidebar, /<button type="button" class="nav-section-toggle" data-toggle-section-id="sec-1" aria-expanded="true"/);
    assert.match(defaultOverviewSidebar, /data-toggle-doc-children="doc-parent" aria-expanded="false"/);
    assert.match(defaultOverviewSidebar, /data-select-id="doc-parent"/);
    assert.doesNotMatch(defaultOverviewSidebar, /data-select-id="doc-child"/);
    assert.doesNotMatch(defaultOverviewSidebar, /data-select-id="doc-other-child"/);

    // Selecting nested doc-child auto-expands its ancestor doc-parent while keeping unrelated doc-other-parent collapsed.
    const expandedSidebar = renderSidebarNavHtml({
        overview: treeOverview,
        selected: { kind: "doc", id: "doc-child" },
    });
    assert.match(expandedSidebar, /<button type="button" class="nav-section-toggle" data-toggle-section-id="sec-1" aria-expanded="true"/);
    assert.match(expandedSidebar, /<button type="button" class="nav-section-header" data-select-kind="section" data-select-id="sec-1"/);
    assert.match(expandedSidebar, /<span class="bookmark-dot bookmark-blue" aria-hidden="true"><svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor"><path d="M3 2\.75C3 1\.784/);
    assert.match(expandedSidebar, /data-toggle-doc-children="doc-parent" aria-expanded="true"/);
    assert.match(expandedSidebar, /data-select-id="doc-parent"/);
    assert.match(expandedSidebar, /data-select-id="doc-child"/);
    assert.match(expandedSidebar, /data-toggle-doc-children="doc-other-parent" aria-expanded="false"/);
    assert.doesNotMatch(expandedSidebar, /data-select-id="doc-other-child"/);
    assert.doesNotMatch(expandedSidebar, /data-select-kind="doc"[\s\S]*?class="nav-row-icon"/);

    // Explicit user expansion/collapse overrides work in both directions.
    const userExpandedOnOverview = renderSidebarNavHtml({
        overview: treeOverview,
        selected: { kind: "overview", id: "home-doc" },
        expandedDocIds: new Set(["doc-other-parent"]),
    });
    assert.match(userExpandedOnOverview, /data-toggle-doc-children="doc-other-parent" aria-expanded="true"/);
    assert.match(userExpandedOnOverview, /data-select-id="doc-other-child"/);

    const collapsedParentSidebar = renderSidebarNavHtml({
        overview: treeOverview,
        selected: { kind: "doc", id: "doc-child" },
        collapsedDocIds: new Set(["doc-parent"]),
    });
    assert.match(collapsedParentSidebar, /data-toggle-doc-children="doc-parent" aria-expanded="false"/);
    assert.match(collapsedParentSidebar, /data-select-id="doc-parent"/);
    assert.doesNotMatch(collapsedParentSidebar, /data-select-id="doc-child"/);

    // Collapsing the section hides all pages inside that section while keeping root pages visible.
    const collapsedSectionSidebar = renderSidebarNavHtml({
        overview: treeOverview,
        selected: { kind: "overview", id: "home-doc" },
        collapsedSectionIds: new Set(["sec-1"]),
    });
    assert.match(collapsedSectionSidebar, /<button type="button" class="nav-section-toggle" data-toggle-section-id="sec-1" aria-expanded="false"/);
    assert.match(collapsedSectionSidebar, /<button type="button" class="nav-section-header is-collapsed" data-select-kind="section" data-select-id="sec-1"/);
    assert.doesNotMatch(collapsedSectionSidebar, /data-select-id="doc-parent"/);
    assert.doesNotMatch(collapsedSectionSidebar, /data-select-id="doc-child"/);
    assert.match(collapsedSectionSidebar, /data-select-id="doc-root"/);

    // Auto-expanding requestedDocumentId resolves both ancestor parent pages and owning section.
    assert.deepEqual(
        collectContainerChainForDoc(treeOverview.docs, "doc-child"),
        { sectionIds: ["sec-1", "sec-1"], docIds: ["doc-parent"] },
    );

    // #sidebar-expand-btn stays hidden while the sidebar is open and un-hides only when collapsed.
    const makeMockEl = (initialClasses = []) => {
        const classes = new Set(initialClasses);
        const attrs = new Map();
        return {
            hidden: false,
            inert: false,
            classList: {
                contains: (c) => classes.has(c),
                toggle: (c, force) => {
                    const next = force === undefined ? !classes.has(c) : Boolean(force);
                    if (next) classes.add(c);
                    else classes.delete(c);
                    return next;
                },
            },
            setAttribute: (k, v) => attrs.set(k, String(v)),
            getAttribute: (k) => attrs.get(k) ?? null,
        };
    };
    const mockSidebar = makeMockEl();
    const mockCollapseBtn = makeMockEl();
    const mockExpandBtn = makeMockEl();

    assert.equal(syncSidebarCollapsedDom({
        sidebar: mockSidebar,
        sidebarCollapseBtn: mockCollapseBtn,
        sidebarExpandBtn: mockExpandBtn,
    }, false), false);
    assert.equal(mockExpandBtn.hidden, true);
    assert.equal(mockExpandBtn.getAttribute("aria-expanded"), "true");
    assert.equal(mockSidebar.inert, false);

    assert.equal(syncSidebarCollapsedDom({
        sidebar: mockSidebar,
        sidebarCollapseBtn: mockCollapseBtn,
        sidebarExpandBtn: mockExpandBtn,
    }, true), false);
    assert.equal(mockExpandBtn.hidden, false);
    assert.equal(mockExpandBtn.getAttribute("aria-expanded"), "false");
    assert.equal(mockSidebar.inert, true);

    assert.equal(syncSidebarCollapsedDom({
        sidebar: mockSidebar,
        sidebarCollapseBtn: mockCollapseBtn,
        sidebarExpandBtn: mockExpandBtn,
    }, false), true);
    assert.equal(mockExpandBtn.hidden, true);

    const overview = {
        noodle: { overview_document_id: "home-doc" },
        agentParticipations: [
            {
                actor: { login: "octocat", avatar_url: "https://avatars.githubusercontent.com/u/1?v=4" },
                client_display_name: "Copilot App",
                summary: "Reviewing spec",
                document: { id: "doc-a" },
            },
            {
                actor: { login: "monalisa", avatar_url: "javascript:alert(1)" },
                client_display_name: "Copilot CLI",
                summary: "Updating overview",
            },
        ],
    };
    const grouped = groupAgentParticipations(overview);
    assert.equal(grouped.get("doc-a")?.length, 1);
    assert.equal(grouped.get("home-doc")?.length, 1);
    assert.equal(
        formatParticipationTooltip(overview.agentParticipations[0]),
        "octocat's agent, Copilot App: Reviewing spec",
    );
    const pillsHtml = renderPresencePills([overview.agentParticipations[0], overview.agentParticipations[1]]);
    assert.match(pillsHtml, /class="presence-avatar-img" src="https:\/\/avatars\.githubusercontent\.com\/u\/1\?v=4"/);
    assert.match(pillsHtml, /<span class="presence-avatar-initial">m<\/span>/);
    assert.doesNotMatch(pillsHtml, /javascript:/);
});

test("decision badges use the Noodles UI status labels and keep their status classes", () => {
    assert.deepEqual(["pending", "resolved"].map(renderDecisionStatusBadge), [
        '<span class="status-badge status-pending">Opened</span>',
        '<span class="status-badge status-resolved">Decided</span>',
    ]);
});

test("presence poller refreshes every 30s when visible, polls immediately on sidebar expand and visibilitychange, and guards against races", async () => {
    assert.equal(presencePollIntervalMs, 30_000);

    let nextTimerId = 1;
    const timers = new Map();
    const setTimer = (fn, ms) => {
        const id = nextTimerId++;
        timers.set(id, { fn, ms });
        return id;
    };
    const clearTimer = (id) => {
        timers.delete(id);
    };
    async function runPendingTimer() {
        assert.equal(timers.size, 1);
        const [[id, entry]] = [...timers.entries()];
        assert.equal(entry.ms, 30_000);
        timers.delete(id);
        await entry.fn();
    }

    let hidden = false;
    let sidebarVisible = true;
    let targetState = { agentParticipations: [{ actor: { login: "initial" } }] };
    let fetchCalls = 0;
    const updates = [];
    let fetchImpl = async () => ({
        agentParticipations: [{ actor: { login: `agent-${fetchCalls}` } }],
    });

    const poller = createPresencePoller({
        fetchPresence: () => {
            fetchCalls++;
            return fetchImpl();
        },
        getTargetState: () => targetState,
        isDocumentHidden: () => hidden,
        isSidebarVisible: () => sidebarVisible,
        onPresenceUpdated: (list) => updates.push(list),
        setTimer,
        clearTimer,
    });

    poller.start();
    assert.equal(fetchCalls, 0);

    // 30s tick while visible and sidebar open updates presence in place.
    await runPendingTimer();
    assert.equal(fetchCalls, 1);
    assert.deepEqual(targetState.agentParticipations, [{ actor: { login: "agent-1" } }]);
    assert.equal(updates.length, 1);

    // Hidden document skips background polling.
    hidden = true;
    await runPendingTimer();
    assert.equal(fetchCalls, 1);

    // Returning from visibilitychange polls immediately when sidebar is visible.
    hidden = false;
    await poller.onVisibilityChange();
    assert.equal(fetchCalls, 2);
    assert.deepEqual(targetState.agentParticipations, [{ actor: { login: "agent-2" } }]);

    // Collapsed sidebar skips background polling; expanding polls immediately.
    sidebarVisible = false;
    await runPendingTimer();
    assert.equal(fetchCalls, 2);
    sidebarVisible = true;
    await poller.onSidebarExpanded();
    assert.equal(fetchCalls, 3);
    assert.deepEqual(targetState.agentParticipations, [{ actor: { login: "agent-3" } }]);

    // In-flight poll invalidated by a newer full refresh does not overwrite newer state.
    let resolveStale;
    fetchImpl = () => new Promise((resolve) => { resolveStale = resolve; });
    const stalePromise = poller.pollNow();
    poller.invalidateInFlight();
    targetState.agentParticipations = [{ actor: { login: "from-full-refresh" } }];
    resolveStale({ agentParticipations: [{ actor: { login: "stale-poll" } }] });
    assert.equal(await stalePromise, false);
    assert.deepEqual(targetState.agentParticipations, [{ actor: { login: "from-full-refresh" } }]);

    // Transient poll failure preserves last known participations.
    fetchImpl = async () => { throw new Error("502 Bad Gateway"); };
    assert.equal(await poller.pollNow(), false);
    assert.deepEqual(targetState.agentParticipations, [{ actor: { login: "from-full-refresh" } }]);

    poller.stop();
    assert.equal(timers.size, 0);
});

test("replaceNoodleDocMarkdown, updateNoodleDocTitle, and patchNoodleDoc handle base sequences, owner fallback, conflicts, and titleWarning", async () => {
    const docId = "12345678-1234-1234-1234-123456789abc";
    const calls = [];
    let markdownStatus = 200;
    let titleStatus = 200;

    const client = createNoodleApiClient({
        authResolver: { resolveToken: async () => "write-token-xyz" },
        fetchImpl: async (url, options) => {
            const parsed = new URL(url);
            const body = options.body ? JSON.parse(options.body) : undefined;
            calls.push({ method: options.method, pathname: parsed.pathname, body, headers: options.headers });

            if (parsed.pathname === "/users/example-user") {
                return new Response("Not Found", { status: 404 });
            }
            if (parsed.pathname.startsWith("/orgs/example-user/")) {
                return new Response("Not Found", { status: 404 });
            }
            if (parsed.pathname === `/users/example-user/workstreams/42/docs/${docId}/markdown` && options.method === "PATCH") {
                if (markdownStatus !== 200) {
                    return new Response(JSON.stringify({ message: "error" }), { status: markdownStatus });
                }
                return new Response(JSON.stringify({
                    id: docId,
                    title: "Original Title",
                    markdown: body.operation.type === "replace_document" ? body.operation.markdown : "# Updated",
                    base_sequence: "8",
                }), { status: 200 });
            }
            if (parsed.pathname === `/users/example-user/workstreams/42/docs/${docId}` && options.method === "PATCH") {
                if (titleStatus !== 200) {
                    return new Response(JSON.stringify({ message: "title error" }), { status: titleStatus });
                }
                return new Response(JSON.stringify({
                    id: docId,
                    title: body.title,
                    markdown: "# Updated",
                    base_sequence: "8",
                }), { status: 200 });
            }
            return new Response("Not Found", { status: 404 });
        },
    });

    const neutralUserTarget = resolveDocContext("https://noodles.github.com/example-user/42");

    const replaceDocRes = await replaceNoodleDocMarkdown(client, neutralUserTarget, docId, {
        expectedBaseSequence: 7,
        markdown: "# Full Replacement\n- [x] Done",
    });
    assert.equal(replaceDocRes.base_sequence, "8");
    const patchCall = calls.at(-1);
    assert.equal(patchCall.method, "PATCH");
    assert.equal(patchCall.pathname, `/users/example-user/workstreams/42/docs/${docId}/markdown`);
    assert.deepEqual(patchCall.body, {
        expected_base_sequence: "7",
        operation: { type: "replace_document", markdown: "# Full Replacement\n- [x] Done" },
    });

    const titleRes = await updateNoodleDocTitle(client, neutralUserTarget, docId, { title: "  Renamed Spec  " });
    assert.equal(titleRes.title, "Renamed Spec");
    assert.equal(calls.at(-1).pathname, `/users/example-user/workstreams/42/docs/${docId}`);
    assert.deepEqual(calls.at(-1).body, { title: "Renamed Spec" });

    const combinedRes = await patchNoodleDoc(client, neutralUserTarget, docId, {
        markdown: "# Combined Update",
        expectedBaseSequence: "8",
        title: "Combined Title",
    });
    assert.equal(combinedRes.doc.title, "Combined Title");
    assert.equal(combinedRes.doc.base_sequence, "8");
    assert.equal(combinedRes.titleWarning, null);

    // Partial failure: markdown succeeds, title update fails -> returns { doc, titleWarning }
    titleStatus = 500;
    const partialRes = await patchNoodleDoc(client, neutralUserTarget, docId, {
        markdown: "# Saved Markdown Despite Title Error",
        expectedBaseSequence: "8",
        title: "Unsaved Title",
    });
    assert.equal(partialRes.doc.markdown, "# Saved Markdown Despite Title Error");
    assert.equal(partialRes.doc.base_sequence, "8");
    assert.match(partialRes.titleWarning, /GitHub returned status 500 while trying to update Noodle Doc title/);

    // Title-only failure still throws when no markdown update succeeded
    await assert.rejects(
        patchNoodleDoc(client, neutralUserTarget, docId, { title: "Only Title" }),
        (err) => {
            assert.ok(err instanceof NoodleApiError);
            assert.equal(err.status, 500);
            return true;
        },
    );
    titleStatus = 200;

    markdownStatus = 409;
    await assert.rejects(
        replaceNoodleDocMarkdown(client, neutralUserTarget, docId, {
            expectedBaseSequence: "7",
            markdown: "# Stale",
        }),
        (err) => {
            assert.ok(err instanceof NoodleApiError);
            assert.equal(err.status, 409);
            assert.equal(err.message, "This document was updated elsewhere. Reload before saving your changes.");
            return true;
        },
    );

    markdownStatus = 422;
    await assert.rejects(
        replaceNoodleDocMarkdown(client, neutralUserTarget, docId, {
            expectedBaseSequence: "7",
            operation: { type: "replace_passage", old_markdown: "missing", new_markdown: "next" },
        }),
        (err) => {
            assert.ok(err instanceof NoodleApiError);
            assert.equal(err.status, 422);
            return true;
        },
    );

    markdownStatus = 200;
    await assert.rejects(
        replaceNoodleDocMarkdown(client, neutralUserTarget, "not-a-uuid", { markdown: "x" }),
        { status: 400, message: "Invalid document ID." },
    );
    await assert.rejects(
        replaceNoodleDocMarkdown(client, neutralUserTarget, docId, { expectedBaseSequence: -1, markdown: "x" }),
        { status: 400, message: "Invalid expected_base_sequence." },
    );
    await assert.rejects(
        replaceNoodleDocMarkdown(client, neutralUserTarget, docId, { expectedBaseSequence: "not-a-number", markdown: "x" }),
        { status: 400, message: "Invalid expected_base_sequence." },
    );
    await assert.rejects(
        replaceNoodleDocMarkdown(client, neutralUserTarget, docId, { markdown: "x" }),
        { status: 400, message: "Missing expected_base_sequence." },
    );
    const noTitleFnPartial = await patchNoodleDoc(
        {
            replaceNoodleDocMarkdown: async () => ({ id: docId, title: "Old", markdown: "# Saved", base_sequence: "9" }),
        },
        neutralUserTarget,
        docId,
        { markdown: "# Saved", expectedBaseSequence: "8", title: "New Title" },
    );
    assert.equal(noTitleFnPartial.doc.markdown, "# Saved");
    assert.match(noTitleFnPartial.titleWarning, /Title update is not supported/);
    await assert.rejects(
        updateNoodleDocTitle(client, neutralUserTarget, docId, { title: "   " }),
        { status: 400, message: "Document title must be a non-empty string." },
    );
    await assert.rejects(
        patchNoodleDoc(client, neutralUserTarget, docId, {}),
        { status: 400, message: "Provide markdown or title to update." },
    );
});

test("PATCH /api/doc enforces token/Bearer auth, size/input validation, updates markdown and title, and surfaces 409 conflicts and titleWarning", async (t) => {
    const session = { sessionId: "session-a", workspacePath: await workspace(t) };
    const docId = "12345678-1234-1234-1234-123456789abc";
    let storedDoc = {
        id: docId,
        title: "Initial Title",
        markdown: "# Roadmap\n- [ ] Ship interactive tasks\n",
        base_sequence: "3",
    };
    let failTitleUpdate = false;
    const apiEvents = [];

    const fakeApiClient = {
        fetchNoodleOverview: async () => ({
            owner: "example-org",
            number: 42,
            ownerType: "organization",
            noodle: {
                id: "noodle-42",
                number: 42,
                title: "Platform Noodle",
                overview_document_id: docId,
                html_url: "https://noodles.github.com/example-org/42",
                owner: { login: "example-org" },
            },
            docs: [{ id: docId, title: storedDoc.title, type: "document", parent_id: null, position: 0 }],
            decisions: [],
        }),
        fetchDoc: async () => ({
            kind: "document",
            document: { ...storedDoc },
        }),
        replaceNoodleDocMarkdown: async (_target, id, { expectedBaseSequence, markdown, operation }) => {
            apiEvents.push({ type: "replaceNoodleDocMarkdown", id, expectedBaseSequence, markdown, operation });
            if (expectedBaseSequence !== undefined && String(expectedBaseSequence) !== storedDoc.base_sequence) {
                throw new NoodleApiError("This document was updated elsewhere. Reload before saving your changes.", 409);
            }
            const nextMd = markdown !== undefined ? markdown : operation?.markdown;
            storedDoc.markdown = nextMd;
            storedDoc.base_sequence = String(Number(storedDoc.base_sequence) + 1);
            return { ...storedDoc };
        },
        updateNoodleDocTitle: async (_target, id, { title }) => {
            apiEvents.push({ type: "updateNoodleDocTitle", id, title });
            if (failTitleUpdate) {
                throw new NoodleApiError("Title update failed upstream.", 502);
            }
            storedDoc.title = title.trim();
            return { ...storedDoc };
        },
    };

    const app = harness(t, session, { apiClient: fakeApiClient });
    const opened = await app.open("panel", docUrl);
    const parsedUrl = new URL(opened.url);
    const origin = parsedUrl.origin;
    const token = new URLSearchParams(parsedUrl.hash.slice(1)).get("token");

    const unauthPatch = await fetch(`${origin}/api/doc`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ documentId: docId, markdown: "# Hacked" }),
    });
    assert.equal(unauthPatch.status, 403);

    const wrongBearerPatch = await fetch(`${origin}/api/doc`, {
        method: "PATCH",
        headers: {
            Authorization: `Bearer ${"0".repeat(64)}`,
            "Content-Type": "application/json",
        },
        body: JSON.stringify({ documentId: docId, markdown: "# Hacked" }),
    });
    assert.equal(wrongBearerPatch.status, 403);

    const wrongMediaPatch = await fetch(`${origin}/api/doc`, {
        method: "PATCH",
        headers: { [canvasTokenHeader]: token, "Content-Type": "text/plain" },
        body: "{}",
    });
    assert.equal(wrongMediaPatch.status, 415);

    const missingIdPatch = await fetch(`${origin}/api/doc`, {
        method: "PATCH",
        headers: { [canvasTokenHeader]: token, "Content-Type": "application/json" },
        body: JSON.stringify({ markdown: "# No ID" }),
    });
    assert.equal(missingIdPatch.status, 400);

    const invalidIdPatch = await fetch(`${origin}/api/doc`, {
        method: "PATCH",
        headers: { [canvasTokenHeader]: token, "Content-Type": "application/json" },
        body: JSON.stringify({ documentId: "not-a-uuid", markdown: "# Bad ID" }),
    });
    assert.equal(invalidIdPatch.status, 400);

    const oversizedPatch = await fetch(`${origin}/api/doc`, {
        method: "PATCH",
        headers: { [canvasTokenHeader]: token, "Content-Type": "application/json" },
        body: JSON.stringify({ documentId: docId, markdown: "x".repeat(1050000) }),
    });
    assert.equal(oversizedPatch.status, 413);

    // Bearer token auth + markdown & title update
    const saveRes = await fetch(`${origin}/api/doc`, {
        method: "PATCH",
        headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
        },
        body: JSON.stringify({
            documentId: docId,
            expectedBaseSequence: "3",
            markdown: "# Roadmap\n- [x] Ship interactive tasks\n",
            title: "Updated Spec Title",
        }),
    });
    assert.equal(saveRes.status, 200);
    const savePayload = await saveRes.json();
    assert.equal(savePayload.doc.title, "Updated Spec Title");
    assert.equal(savePayload.doc.base_sequence, "4");
    assert.equal(savePayload.titleWarning, null);
    assert.match(savePayload.doc.markdown, /- \[x\] Ship interactive tasks/);
    assert.equal(app.source("panel").displayTitle, "example-org / Noodle 42 / Updated Spec Title");

    // 409 conflict does not run title update
    const eventsBeforeConflict = apiEvents.length;
    const conflictRes = await fetch(`${origin}/api/doc`, {
        method: "PATCH",
        headers: {
            [canvasTokenHeader]: token,
            "Content-Type": "application/json",
        },
        body: JSON.stringify({
            documentId: docId,
            expectedBaseSequence: "3",
            markdown: "# Outdated write",
            title: "Should Not Apply On Conflict",
        }),
    });
    assert.equal(conflictRes.status, 409);
    const conflictData = await conflictRes.json();
    assert.equal(conflictData.error, "This document was updated elsewhere. Reload before saving your changes.");
    assert.equal(apiEvents.length, eventsBeforeConflict + 1);
    assert.equal(apiEvents.at(-1).type, "replaceNoodleDocMarkdown");
    assert.equal(storedDoc.title, "Updated Spec Title");

    // Invalid title is rejected before mutating markdown
    const eventsBeforeInvalidTitle = apiEvents.length;
    const invalidTitleRes = await fetch(`${origin}/api/doc`, {
        method: "PATCH",
        headers: {
            [canvasTokenHeader]: token,
            "Content-Type": "application/json",
        },
        body: JSON.stringify({
            documentId: docId,
            expectedBaseSequence: "4",
            markdown: "# Should not write when title is empty",
            title: "   ",
        }),
    });
    assert.equal(invalidTitleRes.status, 400);
    assert.equal(apiEvents.length, eventsBeforeInvalidTitle);
    assert.equal(storedDoc.base_sequence, "4");

    // Partial titleWarning when markdown succeeds but title update fails
    failTitleUpdate = true;
    const partialRes = await fetch(`${origin}/api/doc`, {
        method: "PATCH",
        headers: {
            [canvasTokenHeader]: token,
            "Content-Type": "application/json",
        },
        body: JSON.stringify({
            documentId: docId,
            expectedBaseSequence: "4",
            markdown: "# Roadmap\n- [x] Ship interactive tasks\n- [ ] Layer 3\n",
            title: "Title That Fails",
        }),
    });
    assert.equal(partialRes.status, 200);
    const partialPayload = await partialRes.json();
    assert.equal(partialPayload.doc.base_sequence, "5");
    assert.match(partialPayload.doc.markdown, /Layer 3/);
    assert.equal(partialPayload.titleWarning, "Title update failed upstream.");
    assert.equal(app.source("panel").displayTitle, "example-org / Noodle 42 / Updated Spec Title");
});

test("toggleTaskMarkdown and interactive task checkboxes toggle GFM tasks while skipping fenced code blocks", async () => {
    const md = [
        "# Sprint Checklist",
        "```md",
        "- [ ] Inside backtick code block (must be ignored)",
        "```",
        "~~~md",
        "- [ ] Inside tilde code block (must be ignored)",
        "~~~",
        "- [ ] First real task",
        "  * [X] Second nested task",
        "+ [ ] Third plus task",
        "- [ ] Duplicate task",
        "- [ ] Duplicate task",
    ].join("\n");

    const afterFirst = toggleTaskMarkdown(md, 0, true);
    assert.match(afterFirst, /- \[ \] Inside backtick code block \(must be ignored\)/);
    assert.match(afterFirst, /- \[ \] Inside tilde code block \(must be ignored\)/);
    assert.match(afterFirst, /- \[x\] First real task/);
    assert.match(afterFirst, /  \* \[X\] Second nested task/);

    const firstEdit = buildTaskToggleEdit(md, 0, true);
    assert.deepEqual(firstEdit.operation, {
        type: "replace_passage",
        old_markdown: "- [ ] First real task",
        new_markdown: "- [x] First real task",
    });

    // Duplicate task line expands context so replace_passage matches uniquely
    const duplicateEdit = buildTaskToggleEdit(md, 4, true);
    assert.equal(duplicateEdit.operation.type, "replace_passage");
    assert.equal(md.split(duplicateEdit.operation.old_markdown).length - 1, 1);

    const afterSecond = toggleTaskMarkdown(afterFirst, 1, false);
    assert.match(afterSecond, /  \* \[ \] Second nested task/);

    // Omitting checked toggles the current state
    const afterThird = toggleTaskMarkdown(afterSecond, 2);
    assert.match(afterThird, /\+ \[x\] Third plus task/);

    // Preserves CRLF line endings and returns input unchanged for out-of-range taskIndex
    const crlfMd = "- [ ] One\r\n- [x] Two\r\n";
    assert.equal(toggleTaskMarkdown(crlfMd, 0, true), "- [x] One\r\n- [x] Two\r\n");
    assert.equal(toggleTaskMarkdown(md, -1, true), md);
    assert.equal(toggleTaskMarkdown(md, 99, true), md);

    const interactiveHtml = renderMarkdownToHtml(md, { interactiveTasks: true });
    assert.match(
        interactiveHtml,
        /<input type="checkbox" class="task-list-item-checkbox" data-task-index="0" aria-labelledby="task-item-label-0">/,
    );
    assert.match(
        interactiveHtml,
        /<input type="checkbox" class="task-list-item-checkbox" data-task-index="1" aria-labelledby="task-item-label-1" checked>/,
    );
    assert.match(
        interactiveHtml,
        /<input type="checkbox" class="task-list-item-checkbox" data-task-index="2" aria-labelledby="task-item-label-2">/,
    );
    assert.doesNotMatch(
        interactiveHtml,
        /data-task-index="5"/,
    );

    const viewerAppText = await readFile(new URL("../com.github.copilot/extensions/noodle-doc/viewer-app.mjs", import.meta.url), "utf8");
    assert.match(viewerAppText, /input\.task-list-item-checkbox/);
    assert.match(viewerAppText, /buildTaskToggleEdit/);
    assert.match(viewerAppText, /expectedBaseSequence:\s*previousDoc\.baseSequence/);

    // Ordered + unordered mixed tasks and empty task labels share identical task indices
    const mixedOrderedMd = "1. [ ] first\n- [ ] second\n2. [ ] \n- [x]";
    const mixedHtml = renderMarkdownToHtml(mixedOrderedMd, { interactiveTasks: true });
    assert.match(mixedHtml, /<ol>[\s\S]*data-task-index="0"[\s\S]*first/);
    assert.match(mixedHtml, /<ul>[\s\S]*data-task-index="1"[\s\S]*second/);
    assert.match(mixedHtml, /data-task-index="2"/);
    assert.match(mixedHtml, /data-task-index="3"[^>]*checked/);

    const mixedEdit0 = buildTaskToggleEdit("1. [ ] first\n- [ ] second", 0, true);
    assert.equal(mixedEdit0.markdown, "1. [x] first\n- [ ] second");
    assert.deepEqual(mixedEdit0.operation, {
        type: "replace_passage",
        old_markdown: "1. [ ] first",
        new_markdown: "1. [x] first",
    });

    const mixedEdit1 = buildTaskToggleEdit("1. [ ] first\n- [ ] second", 1, true);
    assert.equal(mixedEdit1.markdown, "1. [ ] first\n- [x] second");
    assert.deepEqual(mixedEdit1.operation, {
        type: "replace_passage",
        old_markdown: "- [ ] second",
        new_markdown: "- [x] second",
    });

    assert.equal(toggleTaskMarkdown(mixedOrderedMd, 2, true), "1. [ ] first\n- [ ] second\n2. [x] \n- [x]");
    assert.equal(toggleTaskMarkdown(mixedOrderedMd, 3, false), "1. [ ] first\n- [ ] second\n2. [ ] \n- [ ]");
});

test("buildMarkdownPassageEdit reconstructs exact target Markdown across top, middle, and bottom insertions and pure deletions", () => {
    function applyOperation(oldMd, op) {
        if (op.type === "replace_document") {
            return op.markdown;
        }
        assert.equal(op.type, "replace_passage");
        const firstIdx = oldMd.indexOf(op.old_markdown);
        assert.notEqual(firstIdx, -1, "old_markdown must exist in oldMd");
        assert.equal(oldMd.indexOf(op.old_markdown, firstIdx + 1), -1, "old_markdown must be unique in oldMd");
        return oldMd.slice(0, firstIdx) + op.new_markdown + oldMd.slice(firstIdx + op.old_markdown.length);
    }

    for (const [label, oldMd, newMd] of [
        ["top insertion", "First\n\nSecond", "New\n\nFirst\n\nSecond"],
        ["middle insertion", "First\n\nThird", "First\n\nSecond\n\nThird"],
        ["bottom insertion", "First\n\nSecond", "First\n\nSecond\n\nThird"],
        ["top deletion", "New\n\nFirst\n\nSecond", "First\n\nSecond"],
        ["middle deletion", "First\n\nSecond\n\nThird", "First\n\nThird"],
        ["bottom deletion", "First\n\nSecond\n\nThird", "First\n\nSecond"],
        ["single-line deletion with duplicates", "Alpha\nDup\nBeta\nDup\nGamma", "Alpha\nDup\nBeta\nGamma"],
        ["CRLF top insertion", "First\r\n\r\nSecond", "New\r\n\r\nFirst\r\n\r\nSecond"],
    ]) {
        const op = buildMarkdownPassageEdit(oldMd, newMd);
        assert.equal(op.type, "replace_passage", `${label} should produce replace_passage`);
        assert.equal(applyOperation(oldMd, op), newMd, `${label} must reconstruct newMd without data loss`);
    }
});

test("serializeEditableDomToMarkdown faithfully round-trips WYSIWYG DOM across headings, inline formatting, links, images, nested/task lists, blockquotes, fenced code blocks with data-code-lang, tables, and dividers", () => {
    const originalMarkdown = [
        "# Architecture Overview",
        "",
        "Paragraph with **bold**, *italic*, `inline code`, ~~strikethrough~~, [relative link](docs/spec.md), and ![Diagram](https://github.com/diagram.png).",
        "",
        "## Milestones & Tasks",
        "",
        "- Top bullet item",
        "  - Nested bullet level 1",
        "    * [ ] Unchecked nested task",
        "    * [x] Completed nested task",
        "- Second top bullet",
        "",
        "1. First ordered step",
        "2. Second ordered step",
        "  1. Nested ordered step",
        "",
        "> Important callout quote",
        "",
        "```ts",
        "const ready = true;",
        "export default ready;",
        "```",
        "",
        "| Component | Owner | Status |",
        "| --- | --- | --- |",
        "| Canvas | @octocat | `ready` |",
        "",
        "---",
    ].join("\n");

    const renderedHtml = renderMarkdownToHtml(originalMarkdown, { interactiveTasks: true });
    assert.doesNotMatch(renderedHtml, /<textarea/);
    assert.match(renderedHtml, /<ul[^>]*>[\s\S]*<ul[^>]*>/);
    assert.match(renderedHtml, /class="task-list-item-checkbox"/);
    assert.match(renderedHtml, /data-code-lang="ts"/);

    const roundTripped = serializeEditableDomToMarkdown(renderedHtml);
    assert.equal(roundTripped, originalMarkdown);

    // Direct HTML with data-code-lang on <pre> or <code> and <img alt src>
    const customDomHtml = [
        "<h3>Subheading</h3>",
        '<p><b>Bold</b> and <i>italic</i> and <s>strike</s> with <img alt="Logo" src="https://github.com/logo.svg"></p>',
        '<pre data-code-lang="python"><code>print("hi")\n<div>print("next")</div></code></pre>',
        "<hr>",
    ].join("\n");
    assert.equal(
        serializeEditableDomToMarkdown(customDomHtml),
        [
            "### Subheading",
            "",
            "**Bold** and *italic* and ~~strike~~ with ![Logo](https://github.com/logo.svg)",
            "",
            "```python",
            'print("hi")',
            'print("next")',
            "```",
            "",
            "---",
        ].join("\n"),
    );

    const editedHtml = renderedHtml
        .replace("Architecture Overview", "Updated Architecture Overview")
        .replace(
            '<input type="checkbox" class="task-list-item-checkbox" data-task-index="0" aria-labelledby="task-item-label-0">',
            '<input type="checkbox" class="task-list-item-checkbox" data-task-index="0" aria-labelledby="task-item-label-0" checked>',
        );
    const serializedEdited = serializeEditableDomToMarkdown(editedHtml);
    assert.match(serializedEdited, /^# Updated Architecture Overview/m);
    assert.match(serializedEdited, /    \* \[x\] Unchecked nested task/);
    assert.ok(parseHtmlToNodeTree(editedHtml).childNodes.length > 0);

    // Multi-line blockquote (single <p> joined with <br> + blank > starting second <p>), table alignment, inline code with backticks, dynamic code fences, ordered tasks, and empty tasks
    const edgeMarkdown = [
        "> Quoted line one",
        "> Quoted line two",
        ">",
        "> Second quoted paragraph",
        "",
        "````md",
        "```js",
        "const x = 1;",
        "```",
        "````",
        "",
        "Paragraph with `` `backticks` `` and **bold** *italic* separated by space.",
        "",
        "1. [x] Ordered completed task",
        "2. [ ] ",
        "",
        "| Left | Center | Right |",
        "| :--- | :---: | ---: |",
        "| L | C | R |",
    ].join("\n");
    const edgeHtml = renderMarkdownToHtml(edgeMarkdown, { interactiveTasks: true });
    assert.match(edgeHtml, /<blockquote>\n<p>Quoted line one<br>Quoted line two<\/p>\n<p>Second quoted paragraph<\/p>\n<\/blockquote>/);
    assert.equal(serializeEditableDomToMarkdown(edgeHtml), edgeMarkdown);

    // buildMarkdownPassageEdit produces minimal unique replace_passage and falls back to replace_document on blank oldMarkdown
    const passageOp = buildMarkdownPassageEdit(originalMarkdown, serializedEdited);
    assert.equal(passageOp.type, "replace_passage");
    assert.equal(originalMarkdown.split(passageOp.old_markdown).length - 1, 1);
    assert.deepEqual(buildMarkdownPassageEdit("", "# Brand New"), {
        type: "replace_document",
        markdown: "# Brand New",
    });
});

test("WYSIWYG editor toolbar, Markdown input rules, keyboard shortcuts, and presence polling safety are wired cleanly", async () => {
    const toolbarHtml = renderWysiwygToolbarHtml({ mode: "live", activeBlockTag: "H2" });
    assert.match(toolbarHtml, /id="wysiwyg-toolbar"/);
    assert.match(toolbarHtml, /data-markdown-toolbar/);
    assert.doesNotMatch(toolbarHtml, /Editing Revision/);
    assert.doesNotMatch(toolbarHtml, /edit-base-rev-label/);
    assert.match(toolbarHtml, /role="radiogroup" aria-label="Editor mode"/);
    assert.match(toolbarHtml, /data-editor-mode="live" aria-checked="true"[^>]*aria-label="Rich text editing" title="Rich text editing"[\s\S]*?width="14" height="14"/);
    assert.match(toolbarHtml, /data-editor-mode="raw" aria-checked="false"[^>]*aria-label="Raw Markdown" title="Raw"[\s\S]*?width="14" height="14"/);
    assert.match(toolbarHtml, /id="toolbar-heading-trigger"[\s\S]*?aria-pressed="true"/);
    assert.match(toolbarHtml, /id="toolbar-heading-menu"[\s\S]*?data-wysiwyg-cmd="h2" aria-checked="true"/);
    assert.doesNotMatch(toolbarHtml, /&bull;\s*List|1\.\s*List|&#9745;\s*Task|&ldquo;\s*Quote|&mdash;/);

    for (const cmd of ["p", "h1", "h2", "h3"]) {
        assert.ok(
            headingMenuItems.some((item) => item.cmd === cmd && item.icon.includes("<svg")),
            `Expected heading menu item for ${cmd}`,
        );
        assert.match(toolbarHtml, new RegExp(`data-wysiwyg-cmd="${cmd}"`));
    }

    for (const cmd of [
        "bold",
        "italic",
        "strikeThrough",
        "blockquote",
        "inline-code",
        "code-block",
        "link",
        "ul",
        "ol",
        "task-list",
        "hr",
    ]) {
        assert.ok(
            wysiwygToolbarItems.some((item) => item.cmd === cmd && item.icon.includes('width="16" height="16"')),
            `Expected Octicon toolbar item for ${cmd}`,
        );
        assert.match(toolbarHtml, new RegExp(`data-wysiwyg-cmd="${cmd}"`));
    }

    const rawToolbarHtml = renderWysiwygToolbarHtml({ mode: "raw" });
    assert.match(rawToolbarHtml, /data-editor-mode="raw" aria-checked="true"/);
    assert.doesNotMatch(rawToolbarHtml, /class="markdown-toolbar-controls"/);
    assert.deepEqual(queryActiveToolbarState(null), {
        blockTag: "P",
        bold: false,
        italic: false,
        strikeThrough: false,
        "inline-code": false,
        blockquote: false,
        "code-block": false,
        ul: false,
        ol: false,
        "task-list": false,
    });

    assert.equal(sanitizeLinkUrl("https://github.com/noodles"), "https://github.com/noodles");
    assert.equal(sanitizeLinkUrl("docs/guide.md"), "https://github.com/docs/guide.md");
    assert.equal(sanitizeLinkUrl("mailto:team@github.com"), "mailto:team@github.com");
    assert.equal(sanitizeLinkUrl("javascript:alert(1)"), null);
    assert.equal(encodeMarkdownDestination("docs/my spec (v2).md"), "docs/my%20spec%20%28v2%29.md");

    // IME composition guards
    assert.equal(resolveEditorKeyShortcut({ key: "Escape", isComposing: true }, { inSurface: true }), null);
    assert.equal(resolveEditorKeyShortcut({ key: "Enter", keyCode: 229 }, { inTitle: true }), null);
    assert.equal(applyMarkdownInputRule(null, { inputEvent: { isComposing: true } }), false);
    assert.equal(applyMarkdownInputRule(null, { inputEvent: { inputType: "deleteContentBackward" } }), false);

    // Markdown input rules while typing
    assert.deepEqual(matchMarkdownInputRule("## Section Title", { tagName: "P" }), {
        type: "heading",
        level: 2,
        text: "Section Title",
    });
    assert.deepEqual(matchMarkdownInputRule("- [x] Ship layer 3", { tagName: "P" }), {
        type: "task-list",
        bullet: "-",
        checked: true,
        text: "Ship layer 3",
    });
    assert.deepEqual(matchMarkdownInputRule("[ ] Convert list item", { tagName: "LI", isTaskListItem: false }), {
        type: "li-task",
        checked: false,
        text: "Convert list item",
    });
    assert.equal(matchMarkdownInputRule("[ ] Already task", { tagName: "LI", isTaskListItem: true }), null);
    assert.deepEqual(matchMarkdownInputRule("* Bullet text", { tagName: "P" }), {
        type: "ul",
        bullet: "*",
        text: "Bullet text",
    });
    assert.deepEqual(matchMarkdownInputRule("1. Ordered text", { tagName: "P" }), {
        type: "ol",
        num: "1",
        text: "Ordered text",
    });
    assert.deepEqual(matchMarkdownInputRule("> Quoted line", { tagName: "P" }), {
        type: "blockquote",
        text: "Quoted line",
    });
    assert.deepEqual(matchMarkdownInputRule("---", { tagName: "P" }), {
        type: "hr",
    });
    assert.deepEqual(matchMarkdownInputRule("```js ", { tagName: "P" }), {
        type: "code-block",
        lang: "js",
    });
    assert.equal(matchMarkdownInputRule("# Ignored inside pre", { tagName: "PRE" }), null);

    // Keyboard shortcuts: Cmd/Ctrl+S, Cmd/Ctrl+B, Cmd/Ctrl+I, Cmd/Ctrl+K, Escape
    assert.deepEqual(resolveEditorKeyShortcut({ key: "s", metaKey: true }, { inSurface: true }), {
        action: "save",
    });
    assert.deepEqual(resolveEditorKeyShortcut({ key: "S", ctrlKey: true }, { inTitle: true }), {
        action: "save",
    });
    assert.deepEqual(resolveEditorKeyShortcut({ key: "b", metaKey: true }, { inSurface: true }), {
        action: "command",
        cmd: "bold",
    });
    assert.deepEqual(resolveEditorKeyShortcut({ key: "i", ctrlKey: true }, { inSurface: true }), {
        action: "command",
        cmd: "italic",
    });
    assert.deepEqual(resolveEditorKeyShortcut({ key: "k", metaKey: true }, { inSurface: true }), {
        action: "command",
        cmd: "link",
    });
    assert.deepEqual(resolveEditorKeyShortcut({ key: "Escape" }, { inSurface: true }), {
        action: "cancel-edit",
    });
    assert.deepEqual(resolveEditorKeyShortcut({ key: "Escape" }, { inLinkInput: true }), {
        action: "cancel-link",
    });
    assert.deepEqual(resolveEditorKeyShortcut({ key: "Enter" }, { inLinkInput: true }), {
        action: "apply-link",
    });
    assert.deepEqual(resolveEditorKeyShortcut({ key: "Enter" }, { inTitle: true }), {
        action: "focus-body",
    });

    // Toolbar command execution with a lightweight DOM stub
    const execCalls = [];
    let mutatedCount = 0;
    let openedLinkRange = undefined;
    const fakeDoc = {
        execCommand: (cmd, ui, val) => execCalls.push({ cmd, ui, val }),
        createRange: () => ({
            selectNodeContents() {},
            collapse() {},
        }),
    };
    const fakeRange = {
        cloneRange: () => ({ cloned: true }),
    };
    const fakeWin = {
        getSelection: () => ({
            rangeCount: 1,
            getRangeAt: () => fakeRange,
            removeAllRanges() {},
            addRange() {},
        }),
    };
    const fakeSurface = { focus() {} };

    executeWysiwygCommand("bold", {
        surfaceEl: fakeSurface,
        doc: fakeDoc,
        win: fakeWin,
        onMutated: () => { mutatedCount++; },
    });
    executeWysiwygCommand("h2", {
        surfaceEl: fakeSurface,
        doc: fakeDoc,
        win: fakeWin,
        activeBlock: { tagName: "P" },
        onMutated: () => { mutatedCount++; },
    });
    // Re-selecting an already-active heading radio item is idempotent and does not convert it to P
    executeWysiwygCommand("h2", {
        surfaceEl: fakeSurface,
        doc: fakeDoc,
        win: fakeWin,
        activeBlock: { tagName: "H2" },
        onMutated: () => { mutatedCount++; },
    });
    executeWysiwygCommand("p", {
        surfaceEl: fakeSurface,
        doc: fakeDoc,
        win: fakeWin,
        activeBlock: { tagName: "H2" },
        onMutated: () => { mutatedCount++; },
    });
    executeWysiwygCommand("link", {
        surfaceEl: fakeSurface,
        doc: fakeDoc,
        win: fakeWin,
        onOpenLinkBar: (range) => { openedLinkRange = range; },
    });
    assert.deepEqual(execCalls, [
        { cmd: "bold", ui: false, val: null },
        { cmd: "formatBlock", ui: false, val: "H2" },
        { cmd: "formatBlock", ui: false, val: "P" },
    ]);
    assert.equal(mutatedCount, 3);
    assert.deepEqual(openedLinkRange, { cloned: true });

    // Verify viewer-html.mjs, viewer-app.mjs, and viewer.css wire in-place editing and safe presence polling
    const viewerHtml = renderViewerHtml();
    assert.match(viewerHtml, /id="page-edit-actions"/);
    assert.match(viewerHtml, /id="editor-toolbar-host"/);
    const viewerAppText = await readFile(new URL("../com.github.copilot/extensions/noodle-doc/viewer-app.mjs", import.meta.url), "utf8");
    assert.match(viewerAppText, /from "\.\/viewer-editor\.mjs"/);
    assert.doesNotMatch(viewerAppText, /edit-doc-btn/);
    assert.doesNotMatch(viewerAppText, /Editing Revision/);
    assert.match(viewerAppText, /id="save-edit-btn"/);
    assert.match(viewerAppText, /id="cancel-edit-btn"/);
    assert.match(viewerAppText, /id="reload-latest-btn"/);
    assert.match(viewerAppText, /id="edit-title-input"[^>]*contenteditable="true"/);
    assert.match(viewerAppText, /id="wysiwyg-editor-surface"[^>]*contenteditable="true"/);
    assert.match(viewerAppText, /id="raw-markdown-textarea"/);
    assert.match(viewerAppText, /onPresenceUpdated:\s*\(\)\s*=>\s*buildSidebar\(\)/);
    assert.match(viewerAppText, /includeBlockLines:\s*true,\s*\n?\s*includeSourceSpans:\s*true/);
    assert.match(viewerAppText, /data-md-clean-sig/);
    assert.match(viewerAppText, /markBlockDirty/);
    assert.match(viewerAppText, /sourceMarkdown:\s*baselineMd/);
});

test("block-scoped dirty serialization preserves untouched blocks byte-for-byte while serializing dirty, mutated, split, and escaped blocks", () => {
    const sourceMarkdown = [
        "# RFC: Block-Scoped Serialization",
        "",
        "Intro paragraph with \\*literal stars\\* and \\[escaped brackets\\] before editing.",
        "",
        "1. First step with nested code:",
        "   ```ts",
        "   const untouched = { lossless: true };",
        "   ```",
        "2. Second step with [reference link][ref-1] and [titled](<https://example.com/a b> 'Custom Title')",
        "",
        "[ref-1]: https://github.com/example/ref \"Ref Title\"",
        "",
        "<details>",
        "  <summary>Expand raw HTML details</summary>",
        "  Indented raw body line",
        "</details>",
        "",
        "| Column A     |   Column B   | Column C |",
        "|:-------------|:------------:|---------:|",
        "| `unmodified` |      42      |    100%  |",
    ].join("\n");

    const renderedHtml = renderMarkdownToHtml(sourceMarkdown, {
        interactiveTasks: true,
        includeBlockLines: true,
        includeSourceSpans: true,
    });
    const surface = parseHtmlToNodeTree(renderedHtml);
    for (const block of surface.children) {
        block.setAttribute("data-md-clean-sig", block.innerHTML);
    }

    // Untouched surface round-trips 100% byte-for-byte
    assert.equal(
        serializeEditableDomToMarkdown(surface, { sourceMarkdown }),
        sourceMarkdown,
    );

    // Edit only the intro paragraph (children[1]); keep escaped spans intact inside the dirty block
    const introParagraph = surface.children[1];
    const firstTextNode = introParagraph.childNodes[0];
    firstTextNode.nodeValue = "Updated intro paragraph with ";
    firstTextNode.textContent = "Updated intro paragraph with ";
    const markedTop = markBlockDirty(firstTextNode, surface);
    assert.equal(markedTop, introParagraph);
    assert.equal(introParagraph.getAttribute("data-md-dirty"), "true");

    const serializedAfterSingleEdit = serializeEditableDomToMarkdown(surface, { sourceMarkdown });
    const expectedAfterSingleEdit = sourceMarkdown.replace(
        "Intro paragraph with \\*literal stars\\* and \\[escaped brackets\\] before editing.",
        "Updated intro paragraph with \\*literal stars\\* and \\[escaped brackets\\] before editing.",
    );
    assert.equal(serializedAfterSingleEdit, expectedAfterSingleEdit);

    // Passage diff targets only the single modified line
    const passageEdit = buildMarkdownPassageEdit(sourceMarkdown, serializedAfterSingleEdit);
    assert.deepEqual(passageEdit, {
        type: "replace_passage",
        old_markdown: "Intro paragraph with \\*literal stars\\* and \\[escaped brackets\\] before editing.",
        new_markdown: "Updated intro paragraph with \\*literal stars\\* and \\[escaped brackets\\] before editing.",
    });

    // Mutating a block's innerHTML WITHOUT setting data-md-dirty still serializes the mutated block via data-md-clean-sig mismatch
    const sigTestMd = "First untouched `[ref][1]`\n\nSecond paragraph\n\nThird untouched";
    const sigSurface = parseHtmlToNodeTree(
        renderMarkdownToHtml(sigTestMd, {
            interactiveTasks: true,
            includeBlockLines: true,
            includeSourceSpans: true,
        }),
    );
    for (const block of sigSurface.children) {
        block.setAttribute("data-md-clean-sig", block.innerHTML);
    }
    sigSurface.children[1].innerHTML = "Silently mutated <strong>second</strong> paragraph";
    assert.equal(sigSurface.children[1].getAttribute("data-md-dirty"), null);
    assert.equal(
        serializeEditableDomToMarkdown(sigSurface, { sourceMarkdown: sigTestMd }),
        "First untouched `[ref][1]`\n\nSilently mutated **second** paragraph\n\nThird untouched",
    );

    // Splitting or duplicating a block with identical start/end line attributes serializes the split/cloned blocks instead of reusing stale source lines
    const splitTestMd = "Alphaoriginal line\n\nOmega `[ref][1]`";
    const splitHtmlWithSig = [
        '<p data-md-start-line="0" data-md-end-line="0" data-md-clean-sig="Alphaoriginal line">Alpha split head</p>',
        '<p data-md-start-line="0" data-md-end-line="0" data-md-clean-sig="Alphaoriginal line">Alpha split tail</p>',
        '<p data-md-start-line="2" data-md-end-line="2" data-md-clean-sig="Omega &lt;code&gt;[ref][1]&lt;/code&gt;">Omega <code>[ref][1]</code></p>',
    ].join("");
    assert.equal(
        serializeEditableDomToMarkdown(splitHtmlWithSig, { sourceMarkdown: splitTestMd }),
        "Alpha split head\n\nAlpha split tail\n\nOmega `[ref][1]`",
    );

    // Duplicating a clean block where the second clone has the same line range but mutated text without data-md-clean-sig
    const duplicateCloneHtml = [
        '<p data-md-start-line="0" data-md-end-line="0" data-md-clean-sig="Alphaoriginal line">Alphaoriginal line</p>',
        '<p data-md-start-line="0" data-md-end-line="0">Cloned and edited second paragraph</p>',
        '<p data-md-start-line="2" data-md-end-line="2" data-md-clean-sig="Omega &lt;code&gt;[ref][1]&lt;/code&gt;">Omega <code>[ref][1]</code></p>',
    ].join("");
    assert.equal(
        serializeEditableDomToMarkdown(duplicateCloneHtml, { sourceMarkdown: splitTestMd }),
        "Alphaoriginal line\n\nCloned and edited second paragraph\n\nOmega `[ref][1]`",
    );

    // Splitting without data-md-clean-sig also serializes both halves rather than reusing the unsplit source line
    const splitHtmlWithoutSig = [
        '<p data-md-start-line="0" data-md-end-line="0">Part one</p>',
        '<p data-md-start-line="0" data-md-end-line="0">Part two</p>',
        '<p data-md-start-line="2" data-md-end-line="2">Omega <code>[ref][1]</code></p>',
    ].join("");
    assert.equal(
        serializeEditableDomToMarkdown(splitHtmlWithoutSig, { sourceMarkdown: splitTestMd }),
        "Part one\n\nPart two\n\nOmega `[ref][1]`",
    );

    // Backslash-escaped characters inside dirty blocks round-trip cleanly, while emptied escape spans are omitted and formatted children keep their delimiters
    const escapedDirtyHtml = '<p data-md-start-line="0" data-md-end-line="0" data-md-dirty="true">Keep <span data-md-escaped="*">*</span>stars<span data-md-escaped="*">*</span>, drop <span data-md-escaped="*"></span>empty, format <span data-md-escaped="*"><em>word</em></span>, and keep <span data-md-escaped="\\">\\</span>slash</p>';
    assert.equal(
        serializeEditableDomToMarkdown(escapedDirtyHtml, { sourceMarkdown: "Keep \\*stars\\*" }),
        "Keep \\*stars\\*, drop empty, format *word*, and keep \\\\slash",
    );

    // Preserves multi-blank-line separators between an in-place edited block and an untouched sibling block
    const multiGapSource = "First paragraph\n\n\nSecond `[ref][1]`";
    const multiGapHtml = [
        '<p data-md-start-line="0" data-md-end-line="0" data-md-dirty="true">Edited first paragraph</p>',
        '<p data-md-start-line="3" data-md-end-line="3" data-md-clean-sig="Second &lt;code&gt;[ref][1]&lt;/code&gt;">Second <code>[ref][1]</code></p>',
    ].join("");
    assert.equal(
        serializeEditableDomToMarkdown(multiGapHtml, { sourceMarkdown: multiGapSource }),
        "Edited first paragraph\n\n\nSecond `[ref][1]`",
    );

    // Prepending a new block by splitting at the start of an untouched block preserves the second (untouched) block
    const prependSplitHtml = [
        '<p data-md-start-line="0" data-md-end-line="0" data-md-clean-sig="Omega &lt;code&gt;[ref][1]&lt;/code&gt;" data-md-dirty="true">Prepended paragraph</p>',
        '<p data-md-start-line="0" data-md-end-line="0" data-md-clean-sig="Omega &lt;code&gt;[ref][1]&lt;/code&gt;">Omega <code>[ref][1]</code></p>',
    ].join("");
    assert.equal(
        serializeEditableDomToMarkdown(prependSplitHtml, { sourceMarkdown: "Omega `[ref][1]`" }),
        "Prepended paragraph\n\nOmega `[ref][1]`",
    );

    // Editing inside a table cell marks the top-level <table> dirty
    const tableSurface = parseHtmlToNodeTree(
        renderMarkdownToHtml("| Col A | Col B |\n| :--- | ---: |\n| 1 | 2 |", {
            interactiveTasks: true,
            includeBlockLines: true,
            includeSourceSpans: true,
        }),
    );
    const tableEl = tableSurface.children[0];
    const firstTd = tableEl.children[1].children[0].children[0];
    assert.equal(markBlockDirty(firstTd, tableSurface), tableEl);
    assert.equal(tableEl.getAttribute("data-md-dirty"), "true");
});

test("hooks.onPostToolUse broadcasts refresh events to open Canvas panel servers after Noodle write tools and ignores read/presence/unrelated tools", async (t) => {
    for (const writeTool of [
        "noodle_edit_doc_markdown",
        "noodle_update_doc_title",
        "noodle_create_doc",
        "noodle_update_doc_position",
        "noodle_edit_corkboard",
        "noodle_replace_doc_html",
        "noodle_create_section",
        "noodle_update_section",
        "noodle_delete_section",
        "noodle_create_decision",
        "noodle_update_decision",
        "noodle_edit_decision_markdown",
        "noodle_add_decision_entry",
        "noodle_delete_decision",
        "noodle_delete_decision_entry",
        "noodle_create_context_item",
        "noodle_update_context_item",
        "noodle_delete_context_item",
        "noodles-remote-noodle_update_doc_title",
        "noodles-remote-noodle_edit_doc_markdown",
        "github-mcp-server-noodle_create_doc",
    ]) {
        assert.equal(isNoodleWriteTool(writeTool), true, `Expected ${writeTool} to match as a Noodle write tool`);
    }

    for (const ignoredTool of [
        "noodle_get",
        "noodle_get_doc",
        "noodle_get_doc_html",
        "noodle_get_corkboard",
        "noodle_get_decision",
        "noodle_get_context_item",
        "noodle_list",
        "noodle_list_docs",
        "noodle_list_decisions",
        "noodle_list_decision_entries",
        "noodle_list_context_items",
        "noodles-remote-noodle_get_doc",
        "noodles-remote-noodle_list_docs",
        "github-mcp-server-noodle_get",
        "noodle_connect_agent_participation",
        "noodle_update_agent_participation",
        "noodle_leave_agent_participation",
        "noodles-remote-noodle_connect_agent_participation",
        "noodles-remote-noodle_update_agent_participation",
        "noodles-remote-noodle_leave_agent_participation",
        "bash",
        "view",
        "",
        null,
        undefined,
    ]) {
        assert.equal(isNoodleWriteTool(ignoredTool), false, `Expected ${String(ignoredTool)} to be ignored`);
    }

    const broadcastedByPanel = new Map();
    const session = { sessionId: "session-a", workspacePath: await workspace(t) };
    let serverSeq = 0;
    const app = harness(t, session, {
        startServer: async ({ initialTarget }) => {
            const events = [];
            const id = `server-${++serverSeq}`;
            broadcastedByPanel.set(id, events);
            return {
                url: `http://127.0.0.1:${40000 + serverSeq}/#token=${"a".repeat(64)}`,
                broadcastEvent(event) {
                    events.push(event);
                },
                updateTarget(nextTarget) {
                    return nextTarget ?? initialTarget;
                },
                async close() {},
            };
        },
    });

    await app.open("panel-1", docUrl);
    await app.open("panel-2", noodleUrl);

    assert.equal(app.postToolUse({ toolName: "noodle_edit_doc_markdown" }), undefined);
    assert.deepEqual(broadcastedByPanel.get("server-1"), [{ type: "refresh" }]);
    assert.deepEqual(broadcastedByPanel.get("server-2"), [{ type: "refresh" }]);

    assert.equal(app.postToolUse({ toolName: "noodles-remote-noodle_update_doc_title" }), undefined);
    assert.equal(app.postToolUse({ toolName: "noodle_create_doc" }), undefined);
    assert.equal(broadcastedByPanel.get("server-1").length, 3);
    assert.equal(broadcastedByPanel.get("server-2").length, 3);

    for (const ignored of [
        { toolName: "noodle_get_doc" },
        { toolName: "noodles-remote-noodle_list_docs" },
        { toolName: "noodle_connect_agent_participation" },
        { toolName: "noodle_update_agent_participation" },
        { toolName: "noodle_leave_agent_participation" },
        { toolName: "bash" },
        { toolName: "view" },
        {},
        undefined,
    ]) {
        assert.equal(app.postToolUse(ignored), undefined);
    }
    assert.equal(broadcastedByPanel.get("server-1").length, 3);
    assert.equal(broadcastedByPanel.get("server-2").length, 3);

    // Closed panels no longer receive broadcasts
    app.canvas.onClose({ instanceId: "panel-1" });
    assert.equal(app.postToolUse({ toolName: "github-mcp-server-noodle_delete_section" }), undefined);
    assert.equal(broadcastedByPanel.get("server-1").length, 3);
    assert.equal(broadcastedByPanel.get("server-2").length, 4);
    assert.deepEqual(broadcastedByPanel.get("server-2").at(-1), { type: "refresh" });
});

test("Canvas enforces the dotcom noodles-ui and ghrt style and markup contract", async () => {
    const cssText = await readFile(new URL("../com.github.copilot/extensions/noodle-doc/viewer.css", import.meta.url), "utf8");
    const viewerHtml = renderViewerHtml({ initialTitle: "Contract Noodle" });

    // 1. Mona Sans sans-serif document typography, 500 heading weights, 550 emphasis, and wide + compact (<1024px) scales
    assert.doesNotMatch(cssText, /@font-face/);
    assert.doesNotMatch(cssText, /Fraunces/);
    assert.doesNotMatch(cssText, /WONK/);
    assert.match(cssText, /--font-doc-stack:\s*'Mona Sans',\s*-apple-system,\s*BlinkMacSystemFont,\s*"Segoe UI",\s*"Noto Sans",\s*Helvetica,\s*Arial,\s*sans-serif;/);
    assert.match(cssText, /\.doc-title,\s*\.markdown-body h1,\s*\.markdown-body h2,\s*\.markdown-body h3,\s*\.markdown-body h4,\s*\.markdown-body h5,\s*\.markdown-body h6\s*\{[\s\S]*?font-family:\s*var\(--font-doc-stack\);\s*\}/);
    assert.match(cssText, /\.doc-title\s*\{[\s\S]*?font-size:\s*36px;[\s\S]*?font-weight:\s*500;[\s\S]*?line-height:\s*1\.375;/);
    assert.match(cssText, /\.markdown-body h1,\s*\.markdown-body h2,\s*\.markdown-body h3,\s*\.markdown-body h4,\s*\.markdown-body h5,\s*\.markdown-body h6\s*\{[\s\S]*?border-bottom:\s*none;[\s\S]*?font-weight:\s*500;[\s\S]*?line-height:\s*1\.25;/);
    assert.match(cssText, /\.markdown-body h1\s*\{[\s\S]*?font-size:\s*30px;[\s\S]*?font-weight:\s*500;[\s\S]*?line-height:\s*1\.25;/);
    for (const [heading, size] of [["h2", "26px"], ["h3", "22px"], ["h4", "18px"], ["h5", "17px"], ["h6", "17px"]]) {
        assert.match(cssText, new RegExp(`\\.markdown-body ${heading}\\s*\\{[\\s\\S]*?font-size:\\s*${size};[\\s\\S]*?font-weight:\\s*500;[\\s\\S]*?line-height:\\s*1\\.25;`));
    }
    assert.match(cssText, /@media\s*\(max-width:\s*1023px\)\s*\{[\s\S]*?\.doc-title\s*\{\s*font-size:\s*32px;\s*\}[\s\S]*?\.markdown-body h1\s*\{\s*font-size:\s*26px;\s*\}[\s\S]*?\.markdown-body h2\s*\{\s*font-size:\s*22px;\s*\}[\s\S]*?\.markdown-body h3\s*\{\s*font-size:\s*18px;\s*\}[\s\S]*?\.markdown-body h4\s*\{\s*font-size:\s*16px;\s*\}[\s\S]*?\.markdown-body h5\s*\{\s*font-size:\s*15px;\s*\}[\s\S]*?\.markdown-body h6\s*\{\s*font-size:\s*15px;\s*\}/);
    assert.match(cssText, /\.markdown-toolbar\s*\{[\s\S]*?min-height:\s*37px;[\s\S]*?background:\s*var\(--bg-default\);[\s\S]*?border-bottom:\s*1px solid var\(--border-default\);[\s\S]*?padding:\s*4px 8px 4px 12px;/);
    assert.match(cssText, /\.toolbar-icon-btn,\s*\.wysiwyg-tool-btn\s*\{[\s\S]*?width:\s*28px;[\s\S]*?height:\s*28px;/);

    // 2. Root font-size preservation, 16px .markdown-body, 700px column, inline code, blockquote, and underlined links
    const htmlRuleMatch = cssText.match(/(?:^|\n)html\s*\{([^}]*)\}/);
    assert.ok(htmlRuleMatch, "Expected standalone html { ... } rule");
    assert.doesNotMatch(htmlRuleMatch[1], /font-size/);
    assert.doesNotMatch(cssText, /html\s*,\s*body\s*\{[^}]*font-size/);
    assert.match(cssText, /(?:^|\n)body\s*\{[\s\S]*?font-size:\s*var\(--text-body-medium,\s*14px\);/);
    assert.match(cssText, /\.markdown-body\s*\{[\s\S]*?font-family:\s*var\(--font-doc-stack\);[\s\S]*?font-size:\s*16px;[\s\S]*?font-weight:\s*400;[\s\S]*?line-height:\s*1\.7;/);
    assert.match(cssText, /\.content-container\s*\{[\s\S]*?max-width:\s*700px;[\s\S]*?padding:\s*16px 32px 64px;/);
    assert.match(cssText, /\.markdown-body code\s*\{[\s\S]*?font-size:\s*0\.875em;[\s\S]*?padding:\s*0\.125em 0\.375em;[\s\S]*?border-radius:\s*6px;/);
    assert.match(cssText, /\.markdown-body blockquote\s*\{[\s\S]*?margin:\s*20px 0;[\s\S]*?padding:\s*0 16px;[\s\S]*?border-left:\s*4px solid var\(--border-muted\);/);
    assert.match(cssText, /\.markdown-body a\s*\{[\s\S]*?color:\s*var\(--fg-accent\);[\s\S]*?text-decoration:\s*underline;[\s\S]*?text-underline-offset:\s*0\.15em;/);

    // 3. Sidebar 13px/8px items, neutral --bg-selected, --bg-inset contract token, and data-theme-tone dark mode
    assert.match(cssText, /\.nav-item\s*\{[\s\S]*?min-height:\s*32px;[\s\S]*?border-radius:\s*8px;[\s\S]*?font-size:\s*13px;[\s\S]*?line-height:\s*20px;/);
    assert.match(cssText, /\.nav-section-header\s*\{[\s\S]*?min-height:\s*32px;[\s\S]*?border-radius:\s*8px;[\s\S]*?font-size:\s*13px;[\s\S]*?font-weight:\s*400;[\s\S]*?line-height:\s*20px;/);
    assert.match(cssText, /--bg-inset:\s*var\(--background-color-neutral-muted,\s*var\(--background-color-control-transparent-hover,\s*rgba\(175,\s*184,\s*193,\s*0\.2\)\)\);/);
    assert.match(cssText, /--bg-selected:\s*var\(--background-color-control-transparent-selected,\s*rgba\(208,\s*215,\s*222,\s*0\.38\)\);/);
    assert.match(cssText, /\.nav-item\.active\s*\{[\s\S]*?background:\s*var\(--bg-selected,\s*rgba\(208,\s*215,\s*222,\s*0\.38\)\);[\s\S]*?color:\s*var\(--fg-default\);[\s\S]*?font-weight:\s*500;/);
    assert.match(cssText, /:root:not\(\[data-color-mode="light"\]\):not\(\[data-theme-tone="light"\]\)/);
    assert.match(cssText, /html\[data-color-mode="dark"\],\s*html\[data-theme-tone="dark"\]/);

    // 4. Dotcom muted sidebar + floating bg-default .main-pane card, aligned 44px headers, HomeIcon/PulseIcon SVGs, section subtitles, and leaf-page dots in renderSidebarNavHtml
    assert.match(cssText, /\.workstream-sidebar-header,\s*\.noodle-nav-header\s*\{[\s\S]*?height:\s*44px;[\s\S]*?min-height:\s*44px;[\s\S]*?padding:\s*6px 12px;/);
    assert.match(cssText, /\.noodles-page-header-frame\s*\{[\s\S]*?height:\s*44px;[\s\S]*?min-height:\s*44px;[\s\S]*?padding:\s*6px 12px;/);
    assert.match(cssText, /\.sidebar\s*\{[\s\S]*?border-right:\s*none;[\s\S]*?background:\s*var\(--bg-muted\);/);
    assert.match(cssText, /\.main-pane\s*\{[\s\S]*?margin:\s*8px 8px 8px 0;[\s\S]*?border-radius:\s*12px;[\s\S]*?background:\s*var\(--bg-default\);/);
    assert.match(viewerHtml, /class="workstream-brand-icon"[\s\S]*?viewBox="0 0 24 24"/);
    assert.match(viewerHtml, /id="noodle-home-btn"[\s\S]*?<path d="M6\.906\.664a1\.749/);
    assert.match(viewerHtml, /id="sidebar-collapse-btn"[\s\S]*?<path d="M6\.6 1\.8v12\.4"/);
    assert.match(viewerHtml, /id="sidebar-expand-btn"[\s\S]*?<path d="M4\.8 5v6"/);

    assert.equal(formatSectionStatusLabel("planned"), "Planned");
    assert.equal(formatSectionStatusLabel("in_progress"), "In progress");
    assert.equal(formatSectionStatusLabel("at_risk"), "At risk");
    assert.equal(formatSectionStatusLabel("complete"), "Complete");
    assert.equal(formatSectionTargetDate("2026-12-15"), "Dec 15, 2026");

    const sidebarHtml = renderSidebarNavHtml({
        overview: {
            noodle: { id: "noodle-42", title: "Platform", overview_document_id: "home-doc" },
            docs: [
                { id: "doc-root", type: "document", title: "Root Doc", position: 0 },
                { id: "doc-html", type: "html", title: "Dashboard", position: 1 },
                { id: "sec-1", type: "section", title: "Section A", color: "purple", status: "in_progress", target_date: "2026-12-15", position: 2 },
                { id: "doc-parent", type: "document", title: "Parent Doc", section_id: "sec-1", position: 0 },
                { id: "doc-child", type: "doodle", title: "Child Doodle", parent_id: "doc-parent", section_id: "sec-1", position: 0 },
            ],
            decisions: [{ id: "dec-1", title: "Decision 1" }],
            statusUpdates: [{ id: "upd-1", title: "Update 1" }],
            agentParticipations: [],
        },
        selected: { kind: "doc", id: "doc-child" },
    });
    const navRowIconMatches = [...sidebarHtml.matchAll(/class="nav-row-icon[^"]*"/g)];
    assert.equal(navRowIconMatches.length, 3, "Only Overview, Decisions, and Updates should render .nav-row-icon");
    assert.match(sidebarHtml, /id="noodle-home-btn"[\s\S]*?<path d="M6\.906\.664a1\.749/);
    assert.match(sidebarHtml, /id="nav-updates-btn"[\s\S]*?<path d="M6 2c\.306 0 \.582\.187/);
    assert.match(sidebarHtml, /class="bookmark-dot bookmark-purple"[^>]*><svg width="16" height="16" viewBox="0 0 16 16"/);
    assert.match(sidebarHtml, /class="nav-section-subtitle"><span>In progress<\/span><span aria-hidden="true"> &middot; <\/span><time datetime="2026-12-15">Dec 15, 2026<\/time><\/span>/);
    assert.match(sidebarHtml, /data-select-id="doc-root"[\s\S]*?class="nav-item-label leaf-page-label"/);
    assert.match(sidebarHtml, /data-select-id="doc-child"[\s\S]*?class="nav-item-label leaf-page-label"/);
    assert.match(sidebarHtml, /data-select-id="doc-parent"[\s\S]*?<span class="nav-item-label">/);
    assert.doesNotMatch(sidebarHtml, /data-select-kind="doc"[\s\S]*?class="nav-row-icon"/);
});

async function resolveBrowserBinary() {
    const execFileAsync = promisify(execFile);
    const pwCacheDirs = [
        join(homedir(), "Library/Caches/ms-playwright"),
        join(homedir(), ".cache/ms-playwright"),
    ];
    const pwCandidates = [];
    for (const cacheDir of pwCacheDirs) {
        try {
            const entries = (await readdir(cacheDir)).sort().reverse();
            for (const entry of entries) {
                if (entry.startsWith("chromium_headless_shell-")) {
                    pwCandidates.push(
                        join(cacheDir, entry, "chrome-headless-shell-mac-arm64/chrome-headless-shell"),
                        join(cacheDir, entry, "chrome-headless-shell-mac-x64/chrome-headless-shell"),
                        join(cacheDir, entry, "chrome-linux/headless_shell"),
                        join(cacheDir, entry, "chrome-headless-shell-linux64/chrome-headless-shell"),
                    );
                } else if (entry.startsWith("chromium-")) {
                    pwCandidates.push(
                        join(cacheDir, entry, "chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing"),
                        join(cacheDir, entry, "chrome-mac/Chromium.app/Contents/MacOS/Chromium"),
                        join(cacheDir, entry, "chrome-linux/chrome"),
                    );
                }
            }
        } catch {
            // continue
        }
    }

    const candidates = [
        process.env.CHROME_BIN,
        ...pwCandidates,
        "/usr/bin/google-chrome",
        "/usr/bin/google-chrome-stable",
        "/usr/bin/chromium-browser",
        "/usr/bin/chromium",
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    ].filter(Boolean);

    for (const candidate of candidates) {
        try {
            await access(candidate);
            return candidate;
        } catch {
            // continue
        }
    }

    for (const cmd of ["google-chrome", "google-chrome-stable", "chromium-browser", "chromium"]) {
        try {
            const { stdout } = await execFileAsync("which", [cmd]);
            const found = stdout.trim();
            if (found) return found;
        } catch {
            // continue
        }
    }
    return null;
}

async function openHeadlessChromiumPage(t, chromeBin, url) {
    const userDataDir = await workspace(t);
    const isHeadlessShell = chromeBin.includes("headless-shell") || chromeBin.includes("headless_shell");
    const chromeArgs = [
        ...(isHeadlessShell ? ["--headless"] : ["--headless=new"]),
        "--disable-gpu",
        "--no-sandbox",
        "--disable-dev-shm-usage",
        "--disable-background-networking",
        "--no-first-run",
        "--no-default-browser-check",
        `--user-data-dir=${userDataDir}`,
        "--remote-debugging-port=0",
        "about:blank",
    ];
    const chromeEnv = { ...process.env };
    delete chromeEnv.DBUS_SESSION_BUS_ADDRESS;
    delete chromeEnv.DBUS_SYSTEM_BUS_ADDRESS;

    const chromeProc = spawn(chromeBin, chromeArgs, {
        stdio: ["ignore", "pipe", "pipe"],
        env: chromeEnv,
    });
    let ws = null;
    const waitForChromeExit = new Promise((resolve) => {
        if (chromeProc.exitCode !== null) {
            resolve();
            return;
        }
        chromeProc.once("exit", () => resolve());
        chromeProc.once("error", () => resolve());
    });
    let nextId = 1;
    function sendCdp(method, params = {}, sessionId = undefined) {
        const id = nextId++;
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                ws?.removeEventListener("message", onMessage);
                reject(new Error(`Timed out waiting for CDP ${method}`));
            }, 15_000);
            const onMessage = (event) => {
                const msg = JSON.parse(String(event.data));
                if (msg.id === id) {
                    clearTimeout(timer);
                    ws?.removeEventListener("message", onMessage);
                    if (msg.error) reject(new Error(msg.error.message || "CDP error"));
                    else resolve(msg.result);
                }
            };
            ws.addEventListener("message", onMessage);
            ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
        });
    }

    let closedChrome = false;
    const closeChrome = async () => {
        if (closedChrome) {
            await waitForChromeExit;
            return;
        }
        closedChrome = true;
        if (ws && ws.readyState === WebSocket.OPEN) {
            await sendCdp("Browser.close").catch(() => {});
        }
        if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
            ws.close();
        }
        if (chromeProc.exitCode === null && !chromeProc.killed) {
            chromeProc.kill("SIGKILL");
        }
        await waitForChromeExit;
    };
    getPreRemoveHooks(t).push(closeChrome);
    t.after(closeChrome);

    const browserWsUrl = await new Promise((resolve, reject) => {
        let stderr = "";
        const timer = setTimeout(() => reject(new Error(`Timed out waiting for Chromium DevTools: ${stderr}`)), 30_000);
        const onExit = (code) => {
            clearTimeout(timer);
            reject(new Error(`Chromium exited early (${code}): ${stderr}`));
        };
        chromeProc.once("exit", onExit);
        chromeProc.once("error", (err) => {
            clearTimeout(timer);
            reject(err);
        });
        chromeProc.stderr.on("data", (chunk) => {
            stderr += chunk.toString("utf8");
            const match = stderr.match(/DevTools listening on (ws:\/\/[^\s]+)/);
            if (match) {
                clearTimeout(timer);
                chromeProc.removeListener("exit", onExit);
                resolve(match[1]);
            }
        });
    });

    ws = new WebSocket(browserWsUrl);
    await new Promise((resolve, reject) => {
        ws.addEventListener("open", resolve, { once: true });
        ws.addEventListener("error", reject, { once: true });
    });

    const { targetId } = await sendCdp("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await sendCdp("Target.attachToTarget", { targetId, flatten: true });
    await sendCdp("Page.enable", {}, sessionId);
    await sendCdp("Runtime.enable", {}, sessionId);

    const loadEventFired = new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
            ws.removeEventListener("message", onLoadEvent);
            reject(new Error("Timed out waiting for Page.loadEventFired"));
        }, 15_000);
        const onLoadEvent = (event) => {
            const msg = JSON.parse(String(event.data));
            if (msg.sessionId === sessionId && msg.method === "Page.loadEventFired") {
                clearTimeout(timer);
                ws.removeEventListener("message", onLoadEvent);
                resolve();
            }
        };
        ws.addEventListener("message", onLoadEvent);
    });
    await sendCdp("Page.navigate", { url }, sessionId);
    await loadEventFired;
    return { sendCdp, sessionId };
}

test("headless Chromium getComputedStyle verifies Mona Sans typography scale, seamless click-to-edit, and App-matched Octicon MarkdownToolbar", async (t) => {
    const chromeBin = await resolveBrowserBinary();
    if (!chromeBin || typeof WebSocket !== "function") {
        t.skip("Chromium binary or WebSocket unavailable");
        return;
    }

    const docId = "12345678-1234-1234-1234-123456789abc";
    const sectionUuid = "11111111-2222-3333-4444-555555555555";
    const childDocId = "87654321-4321-4321-4321-cba987654321";
    const shortLeafDocId = "22222222-3333-4444-5555-666666666666";
    const longLeafDocId = "33333333-4444-5555-6666-777777777777";
    const nestedChildDocId = "44444444-5555-6666-7777-888888888888";
    const savedPatches = [];
    let currentDocMarkdown = [
        "# Top Heading",
        "",
        "## Section Heading",
        "",
        "### Subsection Heading",
        "",
        "#### Minor Heading",
        "",
        "##### Small Heading",
        "",
        "###### Tiny Heading",
        "",
        "Body paragraph with **strong emphasis**, `inline code`, and a [link](https://github.com).",
        "",
        "- [ ] Open task",
        "- [x] Completed task",
        "",
        "> **What problem does this solve for customers?**",
        "> Noodles solves cross-team planning friction.",
        ">",
        "> Second callout paragraph.",
    ].join("\n");
    let currentDocTitle = "Platform Architecture";
    let currentSectionTitle = "Specs";
    let currentSectionMarkdown = "Initial section overview.";

    const server = await startNoodleCanvasServer({
        initialTarget: resolveDocContext(noodleUrl),
        apiClient: {
            fetchNoodleOverview: async () => ({
                owner: "example-org",
                number: 42,
                ownerType: "organization",
                noodle: {
                    id: "noodle-42",
                    number: 42,
                    title: currentDocTitle,
                    overview_document_id: docId,
                    html_url: "https://noodles.github.com/example-org/42",
                    owner: { login: "example-org" },
                },
                docs: [
                    { id: shortLeafDocId, type: "document", title: "Timezones", position: 0 },
                    { id: longLeafDocId, type: "document", title: "Comprehensive Multi-Region Failover Architecture and Rollout Guide", position: 1 },
                    { id: sectionUuid, type: "section", title: currentSectionTitle, color: "blue", status: "in_progress", target_date: "2026-12-15", position: 2 },
                    { id: childDocId, type: "document", title: "API Contract", section_id: sectionUuid, position: 0 },
                    { id: nestedChildDocId, type: "document", title: "Webhook Events", parent_id: childDocId, section_id: sectionUuid, position: 0 },
                ],
                decisions: [{ id: "dec-1", title: "Use Mona Sans", status: "resolved" }],
                statusUpdates: [{ id: "upd-1", title: "Week 1", status: "on_track" }],
                agentParticipations: [],
            }),
            fetchDoc: async (_target, id, pageType) => {
                if (id === sectionUuid || pageType === "section") {
                    return {
                        kind: "section",
                        document: {
                            id: sectionUuid,
                            type: "section",
                            title: currentSectionTitle,
                            status: "in_progress",
                            target_date: "2026-12-15",
                            markdown: currentSectionMarkdown,
                            base_sequence: "7",
                        },
                    };
                }
                return {
                    kind: "document",
                    document: {
                        id,
                        title: currentDocTitle,
                        markdown: currentDocMarkdown,
                        base_sequence: "418",
                    },
                };
            },
            replaceNoodleDocMarkdown: async (_target, id, opts) => {
                savedPatches.push({ kind: "markdown", id, opts });
                if (id === sectionUuid) {
                    if (opts.operation?.type === "replace_document") {
                        currentSectionMarkdown = opts.operation.markdown;
                    } else if (opts.operation?.type === "replace_passage") {
                        currentSectionMarkdown = currentSectionMarkdown.replace(opts.operation.old_markdown, opts.operation.new_markdown);
                    }
                    return {
                        id: sectionUuid,
                        type: "section",
                        title: currentSectionTitle,
                        status: "on_track",
                        target_date: "2026-12-31",
                        markdown: currentSectionMarkdown,
                        base_sequence: "8",
                    };
                }
                if (opts.operation?.type === "replace_document") {
                    currentDocMarkdown = opts.operation.markdown;
                } else if (opts.operation?.type === "replace_passage") {
                    currentDocMarkdown = currentDocMarkdown.replace(opts.operation.old_markdown, opts.operation.new_markdown);
                }
                return {
                    id,
                    title: currentDocTitle,
                    markdown: currentDocMarkdown,
                    base_sequence: "419",
                };
            },
            updateNoodleDocTitle: async (_target, id, opts) => {
                savedPatches.push({ kind: "title", id, title: opts.title });
                if (id === sectionUuid) {
                    currentSectionTitle = opts.title;
                    return {
                        id: sectionUuid,
                        type: "section",
                        title: currentSectionTitle,
                        status: "on_track",
                        target_date: "2026-12-31",
                        markdown: currentSectionMarkdown,
                        base_sequence: "8",
                    };
                }
                currentDocTitle = opts.title;
                return { id, title: currentDocTitle, markdown: currentDocMarkdown, base_sequence: "419" };
            },
            fetchAgentParticipations: async () => ({ agentParticipations: [] }),
        },
    });
    t.after(() => server.close());

    const { sendCdp, sessionId } = await openHeadlessChromiumPage(t, chromeBin, server.url);
    await sendCdp("Emulation.setDeviceMetricsOverride", {
        width: 1280,
        height: 800,
        deviceScaleFactor: 1,
        mobile: false,
    }, sessionId);

    const evalRes = await sendCdp("Runtime.evaluate", {
        awaitPromise: true,
        returnByValue: true,
        expression: `
            (async () => {
                const waitFor = async (pred, label = "condition") => {
                    const deadline = performance.now() + 5000;
                    while (!pred()) {
                        if (performance.now() > deadline) throw new Error("Timed out waiting for " + label);
                        await new Promise((resolve) => requestAnimationFrame(resolve));
                    }
                };
                await waitFor(() => document.querySelector(".doc-title") && document.querySelector(".markdown-body h2") && document.getElementById("sync-status")?.hidden && window.innerWidth === 1280, "wide layout");
                await document.fonts.ready;
                const pick = (sel) => {
                    const el = document.querySelector(sel);
                    if (!el) return null;
                    const cs = window.getComputedStyle(el);
                    return {
                        fontFamily: cs.fontFamily,
                        fontSize: cs.fontSize,
                        fontWeight: cs.fontWeight,
                        lineHeight: cs.lineHeight,
                        maxWidth: cs.maxWidth,
                        minHeight: cs.minHeight,
                        width: cs.width,
                        height: cs.height,
                        borderRadius: cs.borderRadius,
                        borderTopWidth: cs.borderTopWidth,
                        borderBottomWidth: cs.borderBottomWidth,
                        borderRightWidth: cs.borderRightWidth,
                        backgroundColor: cs.backgroundColor,
                        boxShadow: cs.boxShadow,
                        appearance: cs.appearance,
                        textDecorationLine: cs.textDecorationLine,
                    };
                };
                return {
                    hasEditDocBtn: Boolean(document.getElementById("edit-doc-btn")),
                    pageHeaderActionsText: document.getElementById("page-edit-actions")?.textContent?.trim() || "",
                    titleTabIndex: document.querySelector(".doc-title")?.getAttribute("tabindex"),
                    bodyTabIndex: document.querySelector(".markdown-body")?.getAttribute("tabindex"),
                    docTitle: pick(".doc-title"),
                    markdownBody: pick(".markdown-body"),
                    strong: pick(".markdown-body strong"),
                    h1: pick(".markdown-body h1"),
                    h2: pick(".markdown-body h2"),
                    h3: pick(".markdown-body h3"),
                    h4: pick(".markdown-body h4"),
                    h5: pick(".markdown-body h5"),
                    h6: pick(".markdown-body h6"),
                    contentContainer: pick(".content-container"),
                    navItem: pick(".nav-item"),
                    navSectionHeader: pick(".nav-section-header"),
                    sidebar: pick(".sidebar"),
                    sidebarHeader: pick(".workstream-sidebar-header"),
                    pageHeaderFrame: pick(".noodles-page-header-frame"),
                    mainPane: pick(".main-pane"),
                    appShell: pick(".app-shell"),
                    checkbox: pick('.markdown-body input[type="checkbox"]'),
                    code: pick(".markdown-body code"),
                    blockquote: (() => {
                        const bq = document.querySelector(".markdown-body blockquote");
                        const bqPs = bq.querySelectorAll("p");
                        const bqStrong = bq.querySelector("strong");
                        return {
                            borderLeftWidth: window.getComputedStyle(bq).borderLeftWidth,
                            color: window.getComputedStyle(bq).color,
                            paragraphCount: bqPs.length,
                            firstParagraphHasBr: Boolean(bqPs[0]?.querySelector("br")),
                            secondParagraphMarginTop: bqPs[1] ? window.getComputedStyle(bqPs[1]).marginTop : null,
                            strongColor: bqStrong ? window.getComputedStyle(bqStrong).color : null,
                            bodyColor: window.getComputedStyle(document.querySelector(".markdown-body")).color,
                        };
                    })(),
                    parity: (() => {
                        const shortTitleEl = document.querySelector(\`[data-select-id="${shortLeafDocId}"] .nav-item-title\`);
                        const longTitleEl = document.querySelector(\`[data-select-id="${longLeafDocId}"] .nav-item-title\`);
                        const shortLabelEl = document.querySelector(\`[data-select-id="${shortLeafDocId}"] .nav-item-label\`);
                        const parentLabelEl = document.querySelector(\`[data-select-id="${childDocId}"] .nav-item-label\`);
                        const leafPseudo = window.getComputedStyle(shortLabelEl, "::before");
                        const parentPseudo = window.getComputedStyle(parentLabelEl, "::before");
                        const shortCs = window.getComputedStyle(shortTitleEl);
                        const longCs = window.getComputedStyle(longTitleEl);
                        const measureRange = document.createRange();
                        measureRange.selectNodeContents(shortTitleEl);
                        const shortTextGlyphWidth = measureRange.getBoundingClientRect().width;
                        const bookmarkEl = document.querySelector(".nav-section-row .bookmark-dot");
                        const toggleEl = document.querySelector(".nav-section-row .nav-section-toggle");
                        const bookmarkRect = bookmarkEl.getBoundingClientRect();
                        const toggleRect = toggleEl.getBoundingClientRect();
                        const subtitleEl = document.querySelector(".nav-section-row .nav-section-subtitle");
                        return {
                            leafDotWidth: leafPseudo.width,
                            leafDotHeight: leafPseudo.height,
                            leafDotRadius: leafPseudo.borderRadius,
                            leafDotLeft: leafPseudo.left,
                            parentHasLeafClass: parentLabelEl.classList.contains("leaf-page-label"),
                            parentPseudoContent: parentPseudo.content,
                            shortClientWidth: shortTitleEl.clientWidth,
                            shortTextGlyphWidth,
                            shortUnclippedInOpaqueRegion: shortTextGlyphWidth < shortTitleEl.clientWidth - 24,
                            longOverflows: longTitleEl.scrollWidth > longTitleEl.clientWidth,
                            longTextOverflow: longCs.textOverflow,
                            longMaskImage: longCs.maskImage || longCs.webkitMaskImage || "",
                            shortTextOverflow: shortCs.textOverflow,
                            sectionSubtitleText: subtitleEl?.textContent?.replace(/\\s+/g, " ").trim() || "",
                            sectionSubtitleFontSize: subtitleEl ? window.getComputedStyle(subtitleEl).fontSize : null,
                            bookmarkAtRestOpacity: window.getComputedStyle(bookmarkEl).opacity,
                            toggleAtRestOpacity: window.getComputedStyle(toggleEl).opacity,
                            toggleOverlaysBookmarkInPlace:
                                Math.abs(bookmarkRect.left - toggleRect.left) <= 1 &&
                                Math.abs(bookmarkRect.top - toggleRect.top) <= 1 &&
                                Math.round(bookmarkRect.width) === 20 &&
                                Math.round(toggleRect.width) === 20,
                            homeSidebarPath: document.querySelector("#noodle-home-btn svg path")?.getAttribute("d") || "",
                            headerOverviewPath: document.querySelector("#page-header-icon svg path")?.getAttribute("d") || "",
                            updatesSidebarPath: document.querySelector("#nav-updates-btn svg path")?.getAttribute("d") || "",
                        };
                    })(),
                    link: pick(".markdown-body a"),
                    docRowIconExists: Boolean(document.querySelector('[data-select-kind="doc"] .nav-row-icon')),
                    sectionBookmarkSvgExists: Boolean(document.querySelector(".nav-section-header .bookmark-dot svg")),
                    syncStatusHidden: Boolean(document.getElementById("sync-status")?.hidden),
                    syncStatusDisplay: window.getComputedStyle(document.getElementById("sync-status")).display,
                };
            })()
        `,
    }, sessionId);

    assert.equal(evalRes.exceptionDetails, undefined);
    const computed = evalRes.result.value;

    assert.equal(computed.hasEditDocBtn, false);
    assert.equal(computed.pageHeaderActionsText, "");
    assert.equal(computed.titleTabIndex, "0");
    assert.equal(computed.bodyTabIndex, "0");

    assert.match(computed.docTitle.fontFamily, /^"?Mona Sans"?/);
    assert.equal(computed.docTitle.fontSize, "36px");
    assert.equal(computed.docTitle.fontWeight, "500");
    assert.equal(computed.docTitle.lineHeight, "49.5px");

    assert.match(computed.markdownBody.fontFamily, /^"?Mona Sans"?/);
    assert.equal(computed.markdownBody.fontSize, "16px");
    assert.equal(computed.markdownBody.fontWeight, "400");
    assert.equal(computed.markdownBody.lineHeight, "27.2px");
    assert.equal(computed.strong.fontWeight, "550");

    for (const [key, expectedSize] of [
        ["h1", "30px"],
        ["h2", "26px"],
        ["h3", "22px"],
        ["h4", "18px"],
        ["h5", "17px"],
        ["h6", "17px"],
    ]) {
        assert.match(computed[key].fontFamily, /^"?Mona Sans"?/);
        assert.equal(computed[key].fontSize, expectedSize);
        assert.equal(computed[key].fontWeight, "500");
        assert.equal(computed[key].borderBottomWidth, "0px");
    }

    assert.equal(computed.contentContainer.maxWidth, "700px");

    assert.equal(computed.navItem.fontSize, "13px");
    assert.equal(computed.navItem.borderRadius, "8px");
    assert.equal(computed.navItem.minHeight, "32px");

    assert.equal(computed.navSectionHeader.fontSize, "13px");
    assert.equal(computed.navSectionHeader.borderRadius, "8px");
    assert.equal(computed.navSectionHeader.minHeight, "32px");

    assert.equal(computed.sidebar.borderRightWidth, "0px");
    assert.equal(computed.sidebar.backgroundColor, computed.appShell.backgroundColor);
    assert.notEqual(computed.sidebar.backgroundColor, computed.mainPane.backgroundColor);
    assert.equal(computed.sidebarHeader.height, "44px");
    assert.equal(computed.pageHeaderFrame.height, "44px");
    assert.equal(computed.mainPane.borderRadius, "12px");
    assert.equal(computed.syncStatusHidden, true);
    assert.equal(computed.syncStatusDisplay, "none");

    assert.equal(computed.checkbox.width, "16px");
    assert.equal(computed.checkbox.height, "16px");
    assert.equal(computed.checkbox.borderRadius, "4px");
    assert.equal(computed.checkbox.appearance, "none");

    assert.equal(computed.code.fontSize, "14px");
    assert.equal(computed.code.borderRadius, "6px");
    assert.equal(computed.blockquote.borderLeftWidth, "4px");
    assert.equal(computed.blockquote.paragraphCount, 2);
    assert.equal(computed.blockquote.firstParagraphHasBr, true);
    assert.equal(computed.blockquote.secondParagraphMarginTop, "16px");
    assert.equal(computed.blockquote.strongColor, computed.blockquote.bodyColor);
    assert.notEqual(computed.blockquote.strongColor, computed.blockquote.color);
    assert.equal(computed.link.textDecorationLine, "underline");

    assert.equal(computed.parity.leafDotWidth, "7px");
    assert.equal(computed.parity.leafDotHeight, "7px");
    assert.equal(computed.parity.leafDotRadius, "9999px");
    assert.equal(computed.parity.leafDotLeft, "-16px");
    assert.equal(computed.parity.parentHasLeafClass, false);
    assert.equal(computed.parity.parentPseudoContent, "none");
    assert.equal(computed.parity.shortUnclippedInOpaqueRegion, true);
    assert.equal(computed.parity.longOverflows, true);
    assert.equal(computed.parity.longTextOverflow, "clip");
    assert.equal(computed.parity.shortTextOverflow, "clip");
    assert.match(computed.parity.longMaskImage, /linear-gradient/);
    assert.equal(computed.parity.sectionSubtitleText, "In progress · Dec 15, 2026");
    assert.equal(computed.parity.sectionSubtitleFontSize, "12px");
    assert.equal(computed.parity.bookmarkAtRestOpacity, "1");
    assert.equal(computed.parity.toggleAtRestOpacity, "0");
    assert.equal(computed.parity.toggleOverlaysBookmarkInPlace, true);
    assert.match(computed.parity.homeSidebarPath, /^M6\.906\.664a1\.749/);
    assert.match(computed.parity.headerOverviewPath, /^M6\.906\.664a1\.749/);
    assert.match(computed.parity.updatesSidebarPath, /^M6 2c\.306 0 \.582\.187/);

    assert.equal(computed.docRowIconExists, false);
    assert.equal(computed.sectionBookmarkSvgExists, true);

    // Verify compact (<1024px) typography scale, keyboard + click-to-edit, App-matched Octicon toolbar, Rich/Raw mode switch, and Section overview editing
    await sendCdp("Emulation.setDeviceMetricsOverride", {
        width: 900,
        height: 800,
        deviceScaleFactor: 1,
        mobile: false,
    }, sessionId);

    const interactiveRes = await sendCdp("Runtime.evaluate", {
        awaitPromise: true,
        returnByValue: true,
        expression: `
            (async () => {
                const waitFor = async (pred, label = "condition") => {
                    const deadline = performance.now() + 5000;
                    while (!pred()) {
                        if (performance.now() > deadline) throw new Error("Timed out waiting for " + label);
                        await new Promise((resolve) => requestAnimationFrame(resolve));
                    }
                };
                await waitFor(() => window.innerWidth === 900, "compact viewport");
                const compactScale = {
                    docTitle: window.getComputedStyle(document.querySelector(".doc-title")).fontSize,
                    h1: window.getComputedStyle(document.querySelector(".markdown-body h1")).fontSize,
                    h2: window.getComputedStyle(document.querySelector(".markdown-body h2")).fontSize,
                    h3: window.getComputedStyle(document.querySelector(".markdown-body h3")).fontSize,
                    h4: window.getComputedStyle(document.querySelector(".markdown-body h4")).fontSize,
                    h5: window.getComputedStyle(document.querySelector(".markdown-body h5")).fontSize,
                    h6: window.getComputedStyle(document.querySelector(".markdown-body h6")).fontSize,
                    body: window.getComputedStyle(document.querySelector(".markdown-body")).fontSize,
                };

                // Keyboard Enter on focused .doc-title enters edit mode cleanly
                const readTitle = document.querySelector(".doc-title");
                readTitle.focus();
                readTitle.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
                await waitFor(() => document.activeElement?.id === "edit-title-input", "keyboard Enter on title enters edit mode");
                document.getElementById("cancel-edit-btn").click();
                await waitFor(() => !document.getElementById("wysiwyg-editor-surface"), "cancel after title Enter");

                // Click directly into .markdown-body enters live editing seamlessly
                document.querySelector(".markdown-body p").click();
                await waitFor(() => Boolean(document.getElementById("wysiwyg-editor-surface")), "click body enters edit mode");

                const mainPane = document.getElementById("main-pane");
                const toolbar = document.getElementById("wysiwyg-toolbar");
                const surface = document.getElementById("wysiwyg-editor-surface");
                const editTitle = document.getElementById("edit-title-input");
                const toolbarCs = window.getComputedStyle(toolbar);
                const surfaceCs = window.getComputedStyle(surface);
                const editTitleCs = window.getComputedStyle(editTitle);
                const mainPaneCs = window.getComputedStyle(mainPane);
                const toolbarSnapshot = {
                    minHeight: toolbarCs.minHeight,
                    borderBottomWidth: toolbarCs.borderBottomWidth,
                    backgroundColor: toolbarCs.backgroundColor,
                    fullWidth: Math.abs(toolbar.getBoundingClientRect().width - mainPane.clientWidth) <= 2,
                };
                const surfaceSnapshot = {
                    mainPaneBg: mainPaneCs.backgroundColor,
                    surfaceBg: surfaceCs.backgroundColor,
                    surfaceBorderTop: surfaceCs.borderTopWidth,
                    editTitleBorderTop: editTitleCs.borderTopWidth,
                    editTitleShadow: editTitleCs.boxShadow,
                };

                const toolButtons = [...toolbar.querySelectorAll(".toolbar-icon-btn")];
                const allButtons28pxWithSvgOnly = toolButtons.length >= 12 && toolButtons.every((btn) => {
                    const bcs = window.getComputedStyle(btn);
                    return bcs.width === "28px" &&
                        bcs.height === "28px" &&
                        Boolean(btn.querySelector('svg[width="16"][height="16"]')) &&
                        btn.textContent.trim() === "";
                });

                const headerButtons = [...document.querySelectorAll("#page-edit-actions button")].map((b) => b.textContent.trim());
                const anyRevisionText = document.body.textContent.includes("Editing Revision");

                // Open Heading menu, select Heading 3 on first paragraph, verify Escape closes menu without exiting edit mode
                const firstP = surface.querySelector("p");
                const sel = window.getSelection();
                const range = document.createRange();
                range.selectNodeContents(firstP);
                range.collapse(true);
                sel.removeAllRanges();
                sel.addRange(range);

                const headingTrigger = document.getElementById("toolbar-heading-trigger");
                headingTrigger.click();
                const headingMenu = document.getElementById("toolbar-heading-menu");
                const menuOpened = !headingMenu.hidden && headingTrigger.getAttribute("aria-expanded") === "true";
                headingMenu.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
                const escapeClosedMenuWithoutExitingEdit = headingMenu.hidden && Boolean(document.getElementById("wysiwyg-editor-surface"));

                // Regression: multi-edit line-count change in Live mode must keep untouched trailing blocks intact when switching to Raw!
                const insertedP = document.createElement("p");
                insertedP.textContent = "Inserted paragraph shifting line offsets.";
                insertedP.setAttribute("data-md-dirty", "true");
                firstP.before(insertedP);
                surface.dispatchEvent(new Event("input", { bubbles: true }));
                firstP.setAttribute("data-md-dirty", "true");
                firstP.append(" Extra inline text.");
                surface.dispatchEvent(new Event("input", { bubbles: true }));

                // Re-selecting Heading 2 on an existing H2 keeps it as H2 (idempotent radio item)
                const existingH2 = surface.querySelector("h2");
                const h2Range = document.createRange();
                h2Range.selectNodeContents(existingH2);
                h2Range.collapse(true);
                sel.removeAllRanges();
                sel.addRange(h2Range);
                headingTrigger.click();
                toolbar.querySelector('.toolbar-heading-menu-item[data-wysiwyg-cmd="h2"]').click();
                const reselectingH2PreservedHeading = Boolean(surface.querySelector("h2")) &&
                    surface.querySelector("h2").textContent === "Section Heading";

                // Switch to Raw Markdown mode, edit raw markdown, switch back to Live, then Save!
                const rawRadio = toolbar.querySelector('[data-editor-mode="raw"]');
                rawRadio.click();
                await waitFor(() => Boolean(document.getElementById("raw-markdown-textarea")), "switched to Raw mode");
                const rawTextarea = document.getElementById("raw-markdown-textarea");
                const rawPreservedUntouchedBlocksAfterShift =
                    rawTextarea.value.includes("Inserted paragraph shifting line offsets.") &&
                    rawTextarea.value.includes("Extra inline text.") &&
                    rawTextarea.value.includes("- [ ] Open task") &&
                    rawTextarea.value.includes("> **What problem does this solve for customers?**\\n> Noodles solves cross-team planning friction.\\n>\\n> Second callout paragraph.");
                const rawCs = window.getComputedStyle(rawTextarea);
                const rawSnapshot = {
                    borderTopWidth: rawCs.borderTopWidth,
                    backgroundColor: rawCs.backgroundColor,
                };
                const formattingHiddenInRaw = !document.querySelector("#wysiwyg-toolbar .markdown-toolbar-controls");

                rawTextarea.value = rawTextarea.value + "\\n\\nAdded via Raw Markdown mode.";
                rawTextarea.dispatchEvent(new Event("input", { bubbles: true }));

                // Switch back to Rich text editing and confirm the raw edit rendered live!
                document.querySelector('[data-editor-mode="live"]').click();
                await waitFor(() => Boolean(document.getElementById("wysiwyg-editor-surface")), "switched back to Live mode");
                const livePreservedRawEdit = document.getElementById("wysiwyg-editor-surface").textContent.includes("Added via Raw Markdown mode.");

                // Save!
                document.getElementById("save-edit-btn").click();
                await waitFor(() => !document.getElementById("wysiwyg-editor-surface") && document.getElementById("sync-status")?.hidden, "saved doc edit");

                // Navigate to Section overview and verify click-to-edit + Save preserves section metadata & child links
                document.querySelector('#sidebar-pages-group [data-select-kind="section"]').click();
                await waitFor(() => document.querySelector(".section-article") && document.getElementById("sync-status")?.hidden, "section loaded");
                document.querySelector(".section-article .doc-title").click();
                await waitFor(() => document.activeElement?.id === "edit-title-input", "section title click-to-edit");
                const secTitleEl = document.getElementById("edit-title-input");
                secTitleEl.textContent = "Updated Specs";
                secTitleEl.dispatchEvent(new Event("input", { bubbles: true }));
                document.getElementById("save-edit-btn").click();
                await waitFor(() => document.querySelector(".section-article .doc-title")?.textContent === "Updated Specs" && document.getElementById("sync-status")?.hidden, "saved section title");
                const sectionPreservedChildren = document.querySelectorAll(".section-page-link").length === 1 &&
                    Boolean(document.querySelector(".section-meta .status-badge"));

                return {
                    compactScale,
                    toolbarMinHeight: toolbarSnapshot.minHeight,
                    toolbarBorderBottom: toolbarSnapshot.borderBottomWidth,
                    toolbarBg: toolbarSnapshot.backgroundColor,
                    toolbarFullWidth: toolbarSnapshot.fullWidth,
                    mainPaneBg: surfaceSnapshot.mainPaneBg,
                    surfaceBg: surfaceSnapshot.surfaceBg,
                    surfaceBorderTop: surfaceSnapshot.surfaceBorderTop,
                    editTitleBorderTop: surfaceSnapshot.editTitleBorderTop,
                    editTitleShadow: surfaceSnapshot.editTitleShadow,
                    allButtons28pxWithSvgOnly,
                    headerButtons,
                    anyRevisionText,
                    menuOpened,
                    escapeClosedMenuWithoutExitingEdit,
                    reselectingH2PreservedHeading,
                    rawPreservedUntouchedBlocksAfterShift,
                    rawBorderTop: rawSnapshot.borderTopWidth,
                    rawBg: rawSnapshot.backgroundColor,
                    formattingHiddenInRaw,
                    livePreservedRawEdit,
                    sectionPreservedChildren,
                };
            })()
        `,
    }, sessionId);

    assert.equal(interactiveRes.exceptionDetails, undefined);
    const ui = interactiveRes.result.value;
    assert.deepEqual(ui.compactScale, {
        docTitle: "32px",
        h1: "26px",
        h2: "22px",
        h3: "18px",
        h4: "16px",
        h5: "15px",
        h6: "15px",
        body: "16px",
    });
    assert.equal(ui.toolbarMinHeight, "37px");
    assert.equal(ui.toolbarBorderBottom, "1px");
    assert.equal(ui.toolbarBg, ui.mainPaneBg);
    assert.equal(ui.toolbarFullWidth, true);
    assert.equal(ui.surfaceBg, ui.mainPaneBg);
    assert.equal(ui.surfaceBorderTop, "0px");
    assert.equal(ui.editTitleBorderTop, "0px");
    assert.equal(ui.editTitleShadow, "none");
    assert.equal(ui.allButtons28pxWithSvgOnly, true);
    assert.deepEqual(ui.headerButtons, ["Cancel", "Save"]);
    assert.equal(ui.anyRevisionText, false);
    assert.equal(ui.menuOpened, true);
    assert.equal(ui.escapeClosedMenuWithoutExitingEdit, true);
    assert.equal(ui.reselectingH2PreservedHeading, true);
    assert.equal(ui.rawPreservedUntouchedBlocksAfterShift, true);
    assert.equal(ui.rawBorderTop, "0px");
    assert.equal(ui.rawBg, ui.mainPaneBg);
    assert.equal(ui.formattingHiddenInRaw, true);
    assert.equal(ui.livePreservedRawEdit, true);
    assert.equal(ui.sectionPreservedChildren, true);
    assert.ok(savedPatches.some((p) => p.kind === "markdown" && p.id === docId));
    assert.ok(savedPatches.some((p) => p.kind === "title" && p.id === sectionUuid && p.title === "Updated Specs"));
});

test("rehydrateSavedPanels restores exact loopback port, token, and activeSelection across extension restarts and falls back on EADDRINUSE", async (t) => {
    assert.equal(isValidCanvasToken("a".repeat(64)), true);
    assert.equal(isValidCanvasToken("custom-token_123.~"), true);
    for (const badToken of ["", "   ", "bad token", "tok#en", "tok?x=1", "tok\nen", "a".repeat(300), null, undefined, 42]) {
        assert.equal(isValidCanvasToken(badToken), false);
        const generated = new CanvasAuthToken(badToken);
        assert.match(generated.value, /^[0-9a-f]{64}$/);
    }
    assert.equal(isValidInstanceId("panel-1"), true);
    assert.equal(isValidInstanceId("-bad"), false);

    const workspaceDir = await workspace(t);
    const targetFile = join(workspaceDir, "noodle-canvas-target.json");
    const session = { sessionId: "session-rehydrate", workspacePath: workspaceDir };
    const docId = "12345678-1234-1234-1234-123456789abc";

    const fakeApiClient = {
        fetchNoodleOverview: async () => ({
            owner: "example-org",
            number: 42,
            ownerType: "organization",
            noodle: {
                id: "noodle-42",
                number: 42,
                title: "Rehydrated Noodle",
                overview_document_id: docId,
                html_url: "https://noodles.github.com/example-org/42",
                owner: { login: "example-org" },
            },
            docs: [],
            decisions: [{ id: "dec-42", title: "Keep exact port", status: "resolved" }],
            statusUpdates: [{ id: "upd-42", title: "Port steady", status: "on_track", markdown: "No Load failed." }],
            agentParticipations: [],
            starred_document_ids: [],
        }),
        fetchDecision: async (_target, id) => ({
            kind: "decision",
            decision: { id, title: "Keep exact port", status: "resolved", markdown: "Port and token preserved." },
        }),
        fetchStatusUpdate: async (_target, id) => ({
            kind: "status_update",
            statusUpdate: { id, title: "Port steady", status: "on_track", markdown: "No Load failed." },
        }),
    };

    // 1. First extension process opens the panel and selects a decision in-panel.
    const firstProcess = createDocCanvas({
        createCanvas: (c) => c,
        CanvasError,
        getSession: () => session,
        apiClient: fakeApiClient,
    });
    t.after(() => firstProcess.canvases[0].onClose({ instanceId: "panel-live" }));
    const opened = await firstProcess.canvases[0].open({
        sessionId: session.sessionId,
        instanceId: "panel-live",
        input: { url: noodleUrl },
    });
    const originalUrl = new URL(opened.url);
    const originalPort = Number(originalUrl.port);
    const originalToken = new URLSearchParams(originalUrl.hash.slice(1)).get("token");
    assert.ok(originalPort > 0);
    assert.ok(originalToken && originalToken.length === 64);

    const selectRes = await fetch(`${originalUrl.origin}/api/select`, {
        method: "POST",
        headers: {
            [canvasTokenHeader]: originalToken,
            "Content-Type": "application/json",
        },
        body: JSON.stringify({ kind: "decision", id: "dec-42", title: "Keep exact port" }),
    });
    assert.equal(selectRes.status, 200);

    // Verify 0o600 permissions and persisted per-instance state before explicit close.
    if (process.platform !== "win32") {
        if (process.platform !== "win32") assert.equal((await stat(targetFile)).mode & 0o777, 0o600);
    }
    const persistedBeforeRestart = JSON.parse(await readFile(targetFile, "utf8"));
    assert.equal(persistedBeforeRestart.panels["panel-live"].port, originalPort);
    assert.equal(persistedBeforeRestart.panels["panel-live"].token, originalToken);
    assert.equal(persistedBeforeRestart.panels["panel-live"].activeSelection.kind, "decision");
    assert.equal(persistedBeforeRestart.panels["panel-live"].activeSelection.id, "dec-42");

    await firstProcess.canvases[0].onClose({ instanceId: "panel-live" });
    const afterExplicitClose = JSON.parse(await readFile(targetFile, "utf8"));
    assert.equal("panels" in afterExplicitClose, false, "Explicit onClose removes the panel and restores legacy top-level shape");

    // Now open again with a tracked server list so we can simulate an ungraceful process exit (no onClose).
    const trackedServers = [];
    const trackedFirst = createDocCanvas({
        createCanvas: (c) => c,
        CanvasError,
        getSession: () => session,
        apiClient: fakeApiClient,
        startServer: async (opts) => {
            const srv = await startNoodleCanvasServer(opts);
            trackedServers.push(srv);
            return srv;
        },
    });
    t.after(async () => {
        for (const srv of trackedServers) {
            await srv.close().catch(() => {});
        }
    });
    const liveOpen = await trackedFirst.canvases[0].open({
        sessionId: session.sessionId,
        instanceId: "panel-idle",
        input: { url: noodleUrl },
    });
    const idleUrl = new URL(liveOpen.url);
    const idlePort = Number(idleUrl.port);
    const idleToken = new URLSearchParams(idleUrl.hash.slice(1)).get("token");

    assert.equal((await fetch(`${idleUrl.origin}/api/select`, {
        method: "POST",
        headers: { [canvasTokenHeader]: idleToken, "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "decision", id: "dec-42", title: "Keep exact port" }),
    })).status, 200);

    // Kill old process's server abruptly without calling onClose.
    await trackedServers[0].close();

    // 2. Restart extension process and call rehydrateSavedPanels() (just like extension.mjs startup).
    const restarted = harness(t, session, { apiClient: fakeApiClient });
    const rehydrated = await restarted.rehydrateSavedPanels();
    assert.equal(rehydrated.length, 1);
    assert.equal(rehydrated[0].instanceId, "panel-idle");
    assert.equal(rehydrated[0].port, idlePort);
    assert.equal(rehydrated[0].token, idleToken);
    assert.equal(rehydrated[0].url, liveOpen.url);

    // Existing Canvas tab's exact URL/port/token immediately serves Decisions and Updates without manual reopen!
    const decRes = await fetch(`${idleUrl.origin}/api/decision?id=dec-42`, {
        headers: { [canvasTokenHeader]: idleToken },
    });
    assert.equal(decRes.status, 200);
    assert.equal((await decRes.json()).decision.title, "Keep exact port");

    const updRes = await fetch(`${idleUrl.origin}/api/status-update?id=upd-42`, {
        headers: { [canvasTokenHeader]: idleToken },
    });
    assert.equal(updRes.status, 200);
    assert.equal((await updRes.json()).statusUpdate.title, "Port steady");

    // Restored activeSelection is immediately available in get_source and onUserPromptSubmitted.
    const sourceAfterRestart = restarted.source("panel-idle");
    assert.equal(sourceAfterRestart.readTool, "noodle_get_decision");
    assert.equal(sourceAfterRestart.activeSelection.decision_id, "dec-42");
    const promptAfterRestart = JSON.parse(restarted.prompt().additionalContext);
    assert.equal(promptAfterRestart.noodleCanvasTargets[0].activeSelection.decision_id, "dec-42");

    // 3. EADDRINUSE fallback: occupy a port on 127.0.0.1 and verify startNoodleCanvasServer + rehydrateSavedPanels fall back cleanly.
    const blocker = createHttpServer((_req, res) => res.end("occupied"));
    await new Promise((resolve, reject) => {
        blocker.once("error", reject);
        blocker.listen(0, "127.0.0.1", resolve);
    });
    t.after(() => new Promise((resolve) => blocker.close(() => resolve())));
    const occupiedPort = blocker.address().port;

    const fallbackServer = await startNoodleCanvasServer({
        initialTarget: resolveDocContext(noodleUrl),
        preferredPort: occupiedPort,
        tokenValue: idleToken,
        apiClient: fakeApiClient,
    });
    t.after(() => fallbackServer.close());
    assert.notEqual(fallbackServer.port, occupiedPort);
    assert.ok(fallbackServer.port > 0);
    assert.equal(fallbackServer.didFallbackPort, true);
    assert.notEqual(fallbackServer.token, idleToken, "Fallback server rotates token so an occupied-port squatter cannot replay it");
    assert.match(fallbackServer.token, /^[0-9a-f]{64}$/);
    await fallbackServer.close();

    // Verify rehydrateSavedPanels durably invalidates a collided token on disk so a later restart cannot revive it
    // even after the original port becomes free again.
    await restarted.canvas.onClose({ instanceId: "panel-idle" });
    await createTargetStore(targetFile, session.sessionId).savePanel("panel-collided", {
        url: noodleUrl,
        port: occupiedPort,
        token: idleToken,
        activeSelection: { kind: "decision", id: "dec-42" },
    });
    const collidedRestart = harness(t, session, { apiClient: fakeApiClient });
    const collidedRehydrated = await collidedRestart.rehydrateSavedPanels();
    assert.equal(collidedRehydrated.length, 1);
    assert.equal(collidedRehydrated[0].didFallbackPort, true);
    assert.notEqual(collidedRehydrated[0].port, occupiedPort);
    assert.notEqual(collidedRehydrated[0].token, idleToken);
    const rotatedToken = collidedRehydrated[0].token;
    const rotatedPort = collidedRehydrated[0].port;
    const diskAfterCollision = JSON.parse(await readFile(targetFile, "utf8"));
    assert.equal(diskAfterCollision.panels["panel-collided"].token, rotatedToken);
    assert.equal(diskAfterCollision.panels["panel-collided"].port, rotatedPort);

    // Free occupiedPort and verify a subsequent restart uses rotatedPort/rotatedToken and never revives idleToken.
    await new Promise((resolve) => blocker.close(() => resolve()));
    const reopenedUrl = (await collidedRestart.open("panel-collided", noodleUrl)).url;
    assert.equal(reopenedUrl, `http://127.0.0.1:${rotatedPort}/#token=${rotatedToken}`);
    await collidedRestart.canvas.onClose({ instanceId: "panel-collided" });

    // Early onClose before session attaches drains on rehydrateSavedPanels, and callbacks during active rehydration await completion.
    const preCloseController = createDocCanvas({
        createCanvas: (c) => c,
        CanvasError,
        getSession: () => undefined,
        apiClient: fakeApiClient,
    });
    await preCloseController.canvases[0].onClose({ instanceId: "panel-idle" });
    let attachedSession = session;
    const postCloseController = createDocCanvas({
        createCanvas: (c) => c,
        CanvasError,
        getSession: () => attachedSession,
        apiClient: fakeApiClient,
    });
    // Simulate early onClose before session attaches on the same controller instance:
    attachedSession = undefined;
    void postCloseController.canvases[0].onClose({ instanceId: "panel-idle" });
    attachedSession = session;
    assert.deepEqual(await postCloseController.rehydrateSavedPanels(), []);
    const afterEarlyCloseDrain = JSON.parse(await readFile(targetFile, "utf8"));
    assert.equal("panels" in afterEarlyCloseDrain, false);

    // Stale/corrupt target file never crashes rehydrateSavedPanels during startup.
    await restarted.canvas.onClose({ instanceId: "panel-idle" });
    await writeFile(targetFile, "corrupt-json", { mode: 0o600 });
    const corruptStartup = harness(t, session, { apiClient: fakeApiClient });
    assert.deepEqual(await corruptStartup.rehydrateSavedPanels(), []);
});

test("Starred pages, Section view, dotcom sidebar indentation, hidden chips, clickable Updates, and POST /api/docs work end-to-end", async (t) => {
    let starredIds = ["doc-child", "00000000-0000-0000-0000-000000000001"];
    const createdPayloads = [];
    const starRequests = [];

    const client = createNoodleApiClient({
        authResolver: { resolveToken: async () => "test-secret-token" },
        fetchImpl: async (url, options = {}) => {
            const parsed = new URL(url);
            const method = options.method || "GET";
            if (parsed.pathname === "/orgs/example-org/workstreams/42" && method === "GET") {
                return new Response(JSON.stringify({
                    id: "ws-42",
                    number: 42,
                    title: "Org Roadmap",
                    overview_document_id: "00000000-0000-0000-0000-000000000001",
                    html_url: "https://noodles.github.com/example-org/42",
                    owner: { login: "example-org" },
                }), { status: 200 });
            }
            if (parsed.pathname === "/orgs/example-org/workstreams/42/docs" && method === "GET") {
                return new Response(JSON.stringify([
                    { id: "sec-1", type: "section", title: "Execution", color: "green", status: "complete", target_date: "2026-12-20", position: 0 },
                    { id: "doc-html", type: "html", title: "Metrics HTML", position: 0 },
                    { id: "doc-doodle", type: "doodle", title: "Flow Doodle", section_id: "sec-1", position: 0 },
                    { id: "doc-child", type: "document", title: "Child Spec", parent_id: "doc-doodle", section_id: "sec-1", position: 0 },
                ]), { status: 200 });
            }
            if (parsed.pathname === "/orgs/example-org/workstreams/42/docs" && method === "POST") {
                const body = JSON.parse(options.body);
                createdPayloads.push(body);
                return new Response(JSON.stringify({
                    id: `created-${createdPayloads.length}`,
                    title: body.title,
                    type: body.type,
                    parent_id: body.parent_document_id,
                    section_id: body.parent_document_id === "sec-1" ? "sec-1" : null,
                    html_url: `https://noodles.github.com/example-org/42/documents/created-${createdPayloads.length}`,
                    color: null,
                }), { status: 201 });
            }
            if (parsed.pathname === "/orgs/example-org/workstreams/42/starred-docs" && method === "GET") {
                return new Response(JSON.stringify({ starred_document_ids: starredIds }), { status: 200 });
            }
            const starMatch = /^\/orgs\/example-org\/workstreams\/42\/docs\/([^/]+)\/star$/.exec(parsed.pathname);
            if (starMatch && (method === "PUT" || method === "DELETE")) {
                const targetDocId = decodeURIComponent(starMatch[1]);
                starRequests.push({ method, docId: targetDocId });
                if (method === "PUT" && !starredIds.includes(targetDocId)) {
                    starredIds = [...starredIds, targetDocId];
                } else if (method === "DELETE") {
                    starredIds = starredIds.filter((id) => id !== targetDocId);
                }
                return new Response(JSON.stringify({ starred_document_ids: starredIds }), { status: 200 });
            }
            if (parsed.pathname === "/orgs/example-org/workstreams/42/docs/sec-1" && method === "GET") {
                return new Response(JSON.stringify({
                    id: "sec-1",
                    title: "Execution",
                    type: "section",
                    status: "complete",
                    target_date: "2026-12-20",
                    markdown: "Section overview details.",
                }), { status: 200 });
            }
            return new Response(JSON.stringify([]), { status: 200 });
        },
    });

    const target = resolveDocContext(noodleUrl);
    const overview = await client.fetchNoodleOverview(target);
    assert.deepEqual(overview.starred_document_ids, ["doc-child", "00000000-0000-0000-0000-000000000001"]);

    // Starred items resolve pages in exact starred order (including Home overview doc), skipping missing IDs and sections.
    assert.deepEqual(resolveStarredItems({
        ...overview,
        starred_document_ids: ["missing-id", "sec-1", "doc-child", "00000000-0000-0000-0000-000000000001"],
    }), [
        { id: "doc-child", selectKind: "doc", pageType: "document", title: "Child Spec" },
        { id: "00000000-0000-0000-0000-000000000001", selectKind: "overview", pageType: "document", title: "Org Roadmap" },
    ]);

    // Sidebar renders Starred above Pages, hides all type/status chips, defaults parent Pages to collapsed, and indents pages with calc(32px + depth * 12px).
    const defaultSectionSidebar = renderSidebarNavHtml({
        overview,
        selected: { kind: "section", id: "sec-1" },
    });
    assert.match(defaultSectionSidebar, /data-toggle-doc-children="doc-doodle" aria-expanded="false"/);
    assert.doesNotMatch(defaultSectionSidebar, /data-page-row-id="doc-child"/);

    const sidebarHtml = renderSidebarNavHtml({
        overview,
        selected: { kind: "section", id: "sec-1" },
        expandedDocIds: new Set(["doc-doodle"]),
    });
    const starredIdx = sidebarHtml.indexOf('id="sidebar-starred-group"');
    const pagesIdx = sidebarHtml.indexOf('id="sidebar-pages-group"');
    assert.ok(starredIdx > -1 && pagesIdx > starredIdx, "Expected Starred group above Pages group");
    assert.doesNotMatch(sidebarHtml, /class="type-tag"/);
    assert.doesNotMatch(sidebarHtml, /class="status-badge/);
    assert.doesNotMatch(sidebarHtml, />HTML<|>Doodle<|>complete</);
    assert.match(sidebarHtml, /data-page-row-id="doc-html" data-depth="0"[\s\S]*?style="padding-left:calc\(32px \+ 0 \* 12px\)"/);
    assert.match(sidebarHtml, /data-page-row-id="doc-doodle" data-depth="1"[\s\S]*?style="left:calc\(6px \+ 1 \* 12px\)"[\s\S]*?style="padding-left:calc\(32px \+ 1 \* 12px\)"/);
    assert.match(sidebarHtml, /data-page-row-id="doc-child" data-depth="2"[\s\S]*?style="padding-left:calc\(32px \+ 2 \* 12px\)"/);
    assert.match(sidebarHtml, /id="create-root-page-btn" data-create-doc-root="true"/);
    assert.match(sidebarHtml, /data-create-doc-parent="sec-1"/);
    assert.match(sidebarHtml, /data-create-doc-parent="doc-doodle"/);

    // Empty editable section renders compact .section-empty-overview body target + doc-edit-hint aria-describedby
    const emptyEditableSectionHtml = renderSectionViewHtml({
        section: { id: "sec-empty", title: "Empty Sec", markdown: "" },
        overview: { docs: [] },
        editable: true,
    });
    assert.match(emptyEditableSectionHtml, /class="doc-title doc-editable-target" tabindex="0" aria-describedby="doc-edit-hint"/);
    assert.match(emptyEditableSectionHtml, /class="markdown-body doc-editable-target section-empty-overview" tabindex="0"[^>]*aria-describedby="doc-edit-hint"/);
    assert.match(emptyEditableSectionHtml, /Add a description/);
    const sectionRes = await client.fetchDoc(target, "sec-1", "section");
    assert.equal(sectionRes.kind, "section");
    const sectionHtml = renderSectionViewHtml({ section: sectionRes.document, overview });
    assert.match(sectionHtml, /<h1 class="doc-title">Execution<\/h1>/);
    assert.match(sectionHtml, /class="status-badge status-complete">complete<\/span>/);
    assert.match(sectionHtml, /Target: 2026-12-20/);
    assert.match(sectionHtml, /Section overview details\./);
    assert.match(sectionHtml, /class="section-page-link" data-select-kind="doc" data-select-id="doc-doodle"/);

    // Updates list cards match Decisions 1:1 with clickable button.feed-card and no "View update" button.
    const updatesHtml = renderUpdatesListHtml({
        statusUpdates: [
            { id: "upd-1", title: "Sprint 1", status: "on_track", author: { login: "evi-liu" }, created_at: "2026-12-09", markdown: "Details" },
        ],
    });
    assert.match(updatesHtml, /<button type="button" class="feed-card" data-select-kind="status_update" data-select-id="upd-1" data-select-title="Sprint 1">/);
    assert.doesNotMatch(updatesHtml, /View update/i);

    // Loopback server endpoints: POST /api/docs, PUT/DELETE /api/starred-docs/:id, Sec-Fetch-Site CSRF guard, and section selection.
    const session = { sessionId: "session-ux", workspacePath: await workspace(t) };
    const app = harness(t, session, { apiClient: client });
    const opened = await app.open("panel", noodleUrl);
    const parsed = new URL(opened.url);
    const origin = parsed.origin;
    const token = new URLSearchParams(parsed.hash.slice(1)).get("token");

    // Cross-origin iframe navigation to GET / (Sec-Fetch-Site: cross-site, no Origin) is allowed so the App host can embed the shell.
    const crossSiteShellStatus = await new Promise((resolve, reject) => {
        const req = httpRequest(`${origin}/`, {
            method: "GET",
            headers: { "Sec-Fetch-Site": "cross-site" },
        }, (res) => {
            res.resume();
            resolve(res.statusCode);
        });
        req.on("error", reject);
        req.end();
    });
    assert.equal(crossSiteShellStatus, 200);

    // Sec-Fetch-Site: cross-site on /api/* is blocked with 403 even with a valid token.
    const crossSiteStatus = await new Promise((resolve, reject) => {
        const req = httpRequest(`${origin}/api/docs`, {
            method: "POST",
            headers: {
                [canvasTokenHeader]: token,
                "Content-Type": "application/json",
                "Sec-Fetch-Site": "cross-site",
            },
        }, (res) => {
            res.resume();
            resolve(res.statusCode);
        });
        req.on("error", reject);
        req.end(JSON.stringify({ title: "Evil" }));
    });
    assert.equal(crossSiteStatus, 403);
    assert.equal(createdPayloads.length, 0);

    const createRootRes = await fetch(`${origin}/api/docs`, {
        method: "POST",
        headers: { [canvasTokenHeader]: token, "Content-Type": "application/json" },
        body: JSON.stringify({ title: "Untitled", type: "document", parent_document_id: null }),
    });
    assert.equal(createRootRes.status, 201);
    assert.equal((await createRootRes.json()).document.id, "created-1");

    const createSubRes = await fetch(`${origin}/api/docs`, {
        method: "POST",
        headers: { [canvasTokenHeader]: token, "Content-Type": "application/json" },
        body: JSON.stringify({ title: "Untitled", type: "document", parent_document_id: "sec-1" }),
    });
    assert.equal(createSubRes.status, 201);
    const createWithMatchingTargetRes = await fetch(`${origin}/api/docs`, {
        method: "POST",
        headers: { [canvasTokenHeader]: token, "Content-Type": "application/json" },
        body: JSON.stringify({
            title: "Untitled",
            type: "document",
            parent_document_id: null,
            expectedTargetUrl: noodleUrl,
        }),
    });
    assert.equal(createWithMatchingTargetRes.status, 201);
    assert.equal((await createWithMatchingTargetRes.json()).document.id, "created-3");

    const createInvalidExpectedTargetRes = await fetch(`${origin}/api/docs`, {
        method: "POST",
        headers: { [canvasTokenHeader]: token, "Content-Type": "application/json" },
        body: JSON.stringify({
            title: "Untitled",
            type: "document",
            parent_document_id: null,
            expectedTargetUrl: 123,
        }),
    });
    assert.equal(createInvalidExpectedTargetRes.status, 400);

    // Switching panel to another Noodle causes stale expectedTargetUrl to fail with 409 without calling createDoc.
    const otherNoodleUrl = "https://noodles.github.com/example-org/99";
    await app.open("panel", otherNoodleUrl);
    const staleCreateRes = await fetch(`${origin}/api/docs`, {
        method: "POST",
        headers: { [canvasTokenHeader]: token, "Content-Type": "application/json" },
        body: JSON.stringify({
            title: "Untitled",
            type: "document",
            parent_document_id: null,
            expectedTargetUrl: noodleUrl,
        }),
    });
    assert.equal(staleCreateRes.status, 409);
    assert.equal(createdPayloads.length, 3, "Stale expectedTargetUrl must not invoke createDoc on the switched Noodle");
    await app.open("panel", noodleUrl);

    const starPutRes = await fetch(`${origin}/api/starred-docs/doc-html`, {
        method: "PUT",
        headers: { [canvasTokenHeader]: token },
    });
    assert.equal(starPutRes.status, 200);
    assert.deepEqual((await starPutRes.json()).starred_document_ids, [
        "doc-child",
        "00000000-0000-0000-0000-000000000001",
        "doc-html",
    ]);

    const starDeleteRes = await fetch(`${origin}/api/starred-docs/doc-child`, {
        method: "DELETE",
        headers: { [canvasTokenHeader]: token },
    });
    assert.equal(starDeleteRes.status, 200);
    assert.deepEqual((await starDeleteRes.json()).starred_document_ids, [
        "00000000-0000-0000-0000-000000000001",
        "doc-html",
    ]);
    assert.deepEqual(starRequests, [
        { method: "PUT", docId: "doc-html" },
        { method: "DELETE", docId: "doc-child" },
    ]);

    const sectionUuid = "0191f0e4-3b7a-7c6d-9f21-2b1c4d5e6f71";
    const selectSectionRes = await fetch(`${origin}/api/select`, {
        method: "POST",
        headers: { [canvasTokenHeader]: token, "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "section", id: sectionUuid, title: "Execution" }),
    });
    assert.equal(selectSectionRes.status, 200);
    assert.equal(app.source("panel").readTool, "noodle_get_doc");
    assert.equal(app.source("panel").locator.document_id, sectionUuid);
    assert.equal(app.source("panel").activeSelection.kind, "section");

    assert.equal(isNoodleWriteTool("noodle_star_doc"), true);
    assert.equal(isNoodleWriteTool("noodle_unstar_doc"), true);
    assert.equal(isNoodleWriteTool("noodle_reorder_starred_doc"), true);
});

test("headless Chromium verifies Starred toggle, Section click vs chevron collapse, dotcom indentation, clickable Updates, and + page/subpage creation", async (t) => {
    const chromeBin = await resolveBrowserBinary();
    if (!chromeBin || typeof WebSocket !== "function") {
        t.skip("Chromium binary or WebSocket unavailable");
        return;
    }

    const homeDocId = "11111111-1111-1111-1111-111111111111";
    const rootDocId = "22222222-2222-2222-2222-222222222222";
    const sectionId = "33333333-3333-3333-3333-333333333333";
    const sectionDocId = "44444444-4444-4444-4444-444444444444";
    const subDocId = "55555555-5555-5555-5555-555555555555";

    const docs = [
        { id: rootDocId, type: "html", title: "Root Dashboard", position: 0 },
        { id: sectionId, type: "section", title: "Architecture", color: "purple", status: "in_progress", target_date: "2026-12-31", position: 1 },
        { id: sectionDocId, type: "document", title: "API Spec", section_id: sectionId, position: 0 },
        { id: subDocId, type: "doodle", title: "System Doodle", parent_id: sectionDocId, section_id: sectionId, position: 0 },
    ];
    let starredIds = [sectionDocId];
    let createdCounter = 0;
    let holdNextOverview = false;
    let notifyOverviewHeld = null;
    let releaseHeldOverview = null;

    const server = await startNoodleCanvasServer({
        initialTarget: resolveDocContext(noodleUrl),
        apiClient: {
            fetchNoodleOverview: async () => {
                const snapshotStars = [...starredIds];
                if (holdNextOverview) {
                    holdNextOverview = false;
                    await new Promise((resolve) => {
                        releaseHeldOverview = resolve;
                        notifyOverviewHeld?.();
                    });
                }
                return {
                    owner: "example-org",
                    number: 42,
                    ownerType: "organization",
                    noodle: {
                        id: "noodle-42",
                        number: 42,
                        title: "Platform Home",
                        overview_document_id: homeDocId,
                        html_url: "https://noodles.github.com/example-org/42",
                        owner: { login: "example-org" },
                    },
                    docs: [...docs],
                    decisions: [{ id: "dec-1", title: "Ship Layer 1", status: "resolved" }],
                    statusUpdates: [{ id: "upd-1", title: "Friday Check-in", status: "on_track", author: { login: "juliekang" }, markdown: "Layer 1 ready." }],
                    agentParticipations: [],
                    starred_document_ids: snapshotStars,
                };
            },
            fetchDoc: async (_target, id, pageType) => {
                if (id === sectionId) {
                    return {
                        kind: "section",
                        document: {
                            id: sectionId,
                            title: "Architecture",
                            type: "section",
                            status: "in_progress",
                            target_date: "2026-12-31",
                            markdown: "Core system architecture section.",
                        },
                    };
                }
                if (pageType === "html") {
                    return { kind: "html", document: { id, title: "Root Dashboard", html: "<p>Metrics</p>" } };
                }
                if (pageType === "doodle" || pageType === "corkboard") {
                    return { kind: "doodle", document: { id, title: "System Doodle", shapes: [], connectors: [] } };
                }
                const found = docs.find((d) => d.id === id);
                return {
                    kind: "document",
                    document: {
                        id,
                        title: found?.title || (id === homeDocId ? "Platform Home" : "Untitled"),
                        markdown: `Content for ${found?.title || id}`,
                        base_sequence: "1",
                    },
                };
            },
            fetchStatusUpdate: async (_target, id) => ({
                kind: "status_update",
                statusUpdate: { id, title: "Friday Check-in", status: "on_track", author: { login: "juliekang" }, markdown: "Layer 1 ready." },
            }),
            createDoc: async (_target, payload) => {
                createdCounter++;
                const newId = `99999999-9999-9999-9999-99999999999${createdCounter}`;
                const parent = docs.find((d) => d.id === payload.parent_document_id);
                const record = {
                    id: newId,
                    type: "document",
                    title: payload.title || "Untitled",
                    parent_id: parent?.type === "section" ? null : (payload.parent_document_id || null),
                    section_id: parent?.type === "section" ? parent.id : (parent?.section_id || null),
                    position: docs.length + 1,
                };
                docs.push(record);
                return record;
            },
            starDoc: async (_target, id) => {
                if (!starredIds.includes(id)) starredIds.push(id);
                return { starred_document_ids: [...starredIds] };
            },
            unstarDoc: async (_target, id) => {
                starredIds = starredIds.filter((x) => x !== id);
                return { starred_document_ids: [...starredIds] };
            },
            fetchAgentParticipations: async () => ({ agentParticipations: [] }),
        },
    });
    t.after(() => server.close());

    const { sendCdp, sessionId: cdpSession } = await openHeadlessChromiumPage(t, chromeBin, server.url);

    const evalRes = await sendCdp("Runtime.evaluate", {
        awaitPromise: true,
        returnByValue: true,
        expression: `
            (async () => {
                const waitFor = async (predicate, label = "UI condition") => {
                    const deadline = performance.now() + 5000;
                    while (!predicate()) {
                        if (performance.now() > deadline) {
                            throw new Error(\`Timed out waiting for \${label}\`);
                        }
                        await new Promise((resolve) => requestAnimationFrame(resolve));
                    }
                };

                await waitFor(() => document.getElementById("sync-status")?.hidden && document.querySelector(".doc-title"));

                // 1. Check dotcom sidebar indentation, zero sidebar chips, and parent Pages defaulting to collapsed while Sections start expanded.
                const parentPageToggle = document.querySelector(\`[data-toggle-doc-children="${sectionDocId}"]\`);
                const parentPageStartsCollapsed = parentPageToggle?.getAttribute("aria-expanded") === "false" &&
                    !document.querySelector(\`#sidebar-pages-group [data-select-id="${subDocId}"]\`);

                // Clicking parent Page chevron expands it and preserves expansion across background refresh.
                parentPageToggle.click();
                await waitFor(() => Boolean(document.querySelector(\`#sidebar-pages-group [data-select-id="${subDocId}"]\`)), "expand parent page");
                const rootBtn = document.querySelector(\`#sidebar-pages-group [data-select-id="${rootDocId}"]\`);
                const secChildBtn = document.querySelector(\`#sidebar-pages-group [data-select-id="${sectionDocId}"]\`);
                const nestedBtn = document.querySelector(\`#sidebar-pages-group [data-select-id="${subDocId}"]\`);
                const indents = {
                    root: window.getComputedStyle(rootBtn).paddingLeft,
                    sectionChild: window.getComputedStyle(secChildBtn).paddingLeft,
                    nestedSubpage: window.getComputedStyle(nestedBtn).paddingLeft,
                };
                document.getElementById("refresh-btn").click();
                await waitFor(() => document.getElementById("sync-status")?.hidden, "refresh settled");
                const refreshPreservedExpandedParentPage =
                    document.querySelector(\`[data-toggle-doc-children="${sectionDocId}"]\`)?.getAttribute("aria-expanded") === "true" &&
                    Boolean(document.querySelector(\`#sidebar-pages-group [data-select-id="${subDocId}"]\`));

                // Collapse parent Page again before later subpage creation check.
                document.querySelector(\`[data-toggle-doc-children="${sectionDocId}"]\`).click();
                const parentPageReCollapsed = !document.querySelector(\`#sidebar-pages-group [data-select-id="${subDocId}"]\`);
                const sidebarChipCount = document.querySelectorAll("#sidebar .type-tag, #sidebar .status-badge").length;

                // 2. Check Starred group renders above Pages and star/unstar toggle updates it live.
                const starredGroup = document.getElementById("sidebar-starred-group");
                const pagesGroup = document.getElementById("sidebar-pages-group");
                const starredAbovePages = Boolean(
                    starredGroup &&
                    pagesGroup &&
                    (starredGroup.compareDocumentPosition(pagesGroup) & Node.DOCUMENT_POSITION_FOLLOWING),
                );
                const initialStarredIds = [...document.querySelectorAll("[data-starred-item]")].map((el) => el.getAttribute("data-select-id"));

                // Star the currently open Home page, then unstar it.
                const starBtn = document.getElementById("star-page-btn");
                starBtn.click();
                await waitFor(() => starBtn.getAttribute("aria-pressed") === "true" && !starBtn.disabled);
                const afterStarIds = [...document.querySelectorAll("[data-starred-item]")].map((el) => el.getAttribute("data-select-id"));

                starBtn.click();
                await waitFor(() => starBtn.getAttribute("aria-pressed") === "false" && !starBtn.disabled);
                const afterUnstarIds = [...document.querySelectorAll("[data-starred-item]")].map((el) => el.getAttribute("data-select-id"));

                // 3. Clicking section chevron collapses children without changing main pane; clicking section row opens Section in main pane.
                const sectionToggle = document.querySelector(\`[data-toggle-section-id="${sectionId}"]\`);
                sectionToggle.click();
                const collapsedHidesChild = !document.querySelector(\`#sidebar-pages-group [data-select-id="${sectionDocId}"]\`);
                const mainTitleStillHome = document.querySelector(".doc-title")?.textContent === "Platform Home";

                const sectionHeader = document.querySelector(\`#sidebar-pages-group [data-select-kind="section"][data-select-id="${sectionId}"]\`);
                sectionHeader.click();
                await waitFor(() => document.querySelector(".section-article") && document.getElementById("sync-status")?.hidden);
                const sectionView = {
                    title: document.querySelector(".doc-title")?.textContent,
                    badge: document.querySelector(".section-meta .status-badge")?.textContent,
                    targetDate: document.querySelector(".section-target-date")?.textContent,
                    body: document.querySelector(".section-article .markdown-body")?.textContent?.trim(),
                    childLinks: [...document.querySelectorAll(".section-page-link")].map((el) => el.getAttribute("data-select-id")),
                    starHiddenOnSection: document.getElementById("star-page-btn")?.hidden,
                };

                // 4. Updates list cards match Decisions: clickable button.feed-card without "View update".
                document.getElementById("nav-updates-btn").click();
                await waitFor(() => document.querySelector('button.feed-card[data-select-kind="status_update"]'));
                const updatesCardText = document.getElementById("content-container").textContent;
                const hasViewUpdateBtn = /View update/i.test(updatesCardText);
                document.querySelector('button.feed-card[data-select-kind="status_update"]').click();
                await waitFor(() => document.querySelector(".doc-title")?.textContent === "Friday Check-in" && document.getElementById("sync-status")?.hidden);
                const openedStatusUpdateBody = document.querySelector(".markdown-body")?.textContent?.trim();

                // 5. Add root page (+ on Pages header) and child page (+ on collapsed Section row -> auto-expands & selects new page).
                document.getElementById("create-root-page-btn").click();
                await waitFor(() => document.querySelector('[data-select-id="99999999-9999-9999-9999-999999999991"].active') && document.getElementById("sync-status")?.hidden);
                const rootCreatedSelected = document.querySelector(".markdown-body")?.textContent?.trim();

                const addInSectionBtn = document.querySelector(\`[data-create-doc-parent="${sectionId}"]\`);
                addInSectionBtn.click();
                await waitFor(() => document.querySelector('[data-select-id="99999999-9999-9999-9999-999999999992"].active') && document.getElementById("sync-status")?.hidden);
                const sectionAutoExpanded = document.querySelector(\`[data-toggle-section-id="${sectionId}"]\`)?.getAttribute("aria-expanded") === "true";
                const newSectionChildIndent = window.getComputedStyle(
                    document.querySelector('#sidebar-pages-group [data-select-id="99999999-9999-9999-9999-999999999992"]'),
                ).paddingLeft;

                // Clicking + on collapsed parent Page auto-expands that parent Page and selects the new subpage.
                const addSubpageBtn = document.querySelector(\`[data-create-doc-parent="${sectionDocId}"]\`);
                addSubpageBtn.click();
                await waitFor(() => document.querySelector('[data-select-id="99999999-9999-9999-9999-999999999993"].active') && document.getElementById("sync-status")?.hidden);
                const parentPageAutoExpandedOnCreate =
                    document.querySelector(\`[data-toggle-doc-children="${sectionDocId}"]\`)?.getAttribute("aria-expanded") === "true" &&
                    Boolean(document.querySelector(\`#sidebar-pages-group [data-select-id="${subDocId}"]\`));

                return {
                    indents,
                    parentPageStartsCollapsed,
                    refreshPreservedExpandedParentPage,
                    parentPageReCollapsed,
                    parentPageAutoExpandedOnCreate,
                    sidebarChipCount,
                    starredAbovePages,
                    initialStarredIds,
                    afterStarIds,
                    afterUnstarIds,
                    collapsedHidesChild,
                    mainTitleStillHome,
                    sectionView,
                    hasViewUpdateBtn,
                    openedStatusUpdateBody,
                    rootCreatedSelected,
                    sectionAutoExpanded,
                    newSectionChildIndent,
                };
            })()
        `,
    }, cdpSession);

    assert.equal(evalRes.exceptionDetails, undefined);
    const res = evalRes.result.value;

    assert.deepEqual(res.indents, {
        root: "32px",
        sectionChild: "44px",
        nestedSubpage: "56px",
    });
    assert.equal(res.parentPageStartsCollapsed, true);
    assert.equal(res.refreshPreservedExpandedParentPage, true);
    assert.equal(res.parentPageReCollapsed, true);
    assert.equal(res.parentPageAutoExpandedOnCreate, true);
    assert.equal(res.sidebarChipCount, 0);
    assert.equal(res.starredAbovePages, true);
    assert.deepEqual(res.initialStarredIds, [sectionDocId]);
    assert.deepEqual(res.afterStarIds, [sectionDocId, homeDocId]);
    assert.deepEqual(res.afterUnstarIds, [sectionDocId]);
    assert.equal(res.collapsedHidesChild, true);
    assert.equal(res.mainTitleStillHome, true);
    assert.deepEqual(res.sectionView, {
        title: "Architecture",
        badge: "in progress",
        targetDate: "Target: 2026-12-31",
        body: "Core system architecture section.",
        childLinks: [sectionDocId],
        starHiddenOnSection: true,
    });
    assert.equal(res.hasViewUpdateBtn, false);
    assert.equal(res.openedStatusUpdateBody, "Layer 1 ready.");
    assert.match(res.rootCreatedSelected, /Untitled/);
    assert.equal(res.sectionAutoExpanded, true);
    assert.equal(res.newSectionChildIndent, "44px");

    // 6. Verify star toggle during an in-flight overview refresh restarts the interrupted refresh cleanly,
    // preserves the updated stars over the stale pre-toggle overview, and clears "Syncing" / loading state.
    const overviewHeld = new Promise((resolve) => {
        notifyOverviewHeld = resolve;
    });
    holdNextOverview = true;
    await sendCdp("Runtime.evaluate", {
        awaitPromise: false,
        returnByValue: true,
        expression: `document.getElementById("refresh-btn").click()`,
    }, cdpSession);
    await overviewHeld;

    // Trigger star toggle while refreshAll is actively awaiting /api/noodle, then release the stale overview response.
    const starDuringRefreshPromise = sendCdp("Runtime.evaluate", {
        awaitPromise: true,
        returnByValue: true,
        expression: `
            (async () => {
                const waitFor = async (predicate, label = "UI condition") => {
                    const deadline = performance.now() + 5000;
                    while (!predicate()) {
                        if (performance.now() > deadline) {
                            throw new Error(\`Timed out waiting for \${label}\`);
                        }
                        await new Promise((resolve) => requestAnimationFrame(resolve));
                    }
                };
                const syncStatusBeforeClick = !document.getElementById("sync-status")?.hidden;
                const starBtn = document.getElementById("star-page-btn");
                starBtn.click();
                await waitFor(
                    () => starBtn.getAttribute("aria-pressed") === "true" && !starBtn.disabled && document.getElementById("sync-status")?.hidden,
                    "star toggle + restarted refresh completion",
                );
                return {
                    syncStatusBeforeClick,
                    syncHiddenAfter: Boolean(document.getElementById("sync-status")?.hidden),
                    starredIdsAfterRace: [...document.querySelectorAll("[data-starred-item]")].map((el) => el.getAttribute("data-select-id")),
                };
            })()
        `,
    }, cdpSession);
    releaseHeldOverview();
    const raceEval = await starDuringRefreshPromise;
    assert.equal(raceEval.exceptionDetails, undefined);
    assert.equal(raceEval.result.value.syncStatusBeforeClick, true);
    assert.equal(raceEval.result.value.syncHiddenAfter, true);
    assert.deepEqual(raceEval.result.value.starredIdsAfterRace, [
        sectionDocId,
        "99999999-9999-9999-9999-999999999993",
    ]);

    // 7. Verify viewer sends expectedTargetUrl on + page creation so a server target switch before SSE arrives rejects with 409.
    const countBeforeConflict = createdCounter;
    const conflictEval = await sendCdp("Runtime.evaluate", {
        awaitPromise: true,
        returnByValue: true,
        expression: `
            (async () => {
                const origFetch = window.fetch.bind(window);
                let capturedCreateBody = null;
                window.fetch = async (input, init) => {
                    if (String(input) === "/api/docs" && init?.method === "POST") {
                        capturedCreateBody = JSON.parse(init.body);
                    }
                    return origFetch(input, init);
                };
                document.getElementById("create-root-page-btn").click();
                const deadline = performance.now() + 5000;
                while (!capturedCreateBody) {
                    if (performance.now() > deadline) throw new Error("Timed out waiting for /api/docs POST");
                    await new Promise((r) => requestAnimationFrame(r));
                }
                while (!document.getElementById("sync-status")?.hidden) {
                    if (performance.now() > deadline) throw new Error("Timed out waiting for create settle");
                    await new Promise((r) => requestAnimationFrame(r));
                }
                return capturedCreateBody;
            })()
        `,
    }, cdpSession);
    assert.equal(conflictEval.exceptionDetails, undefined);
    assert.equal(conflictEval.result.value.expectedTargetUrl, noodleUrl);
    assert.equal(createdCounter, countBeforeConflict + 1);

    // 8. Collapse parent Page, then verify SSE target_updated to nested subpage auto-expands ancestor parent Page.
    await sendCdp("Runtime.evaluate", {
        awaitPromise: true,
        returnByValue: true,
        expression: `
            (async () => {
                document.getElementById("sidebar-expand-btn")?.click();
                document.querySelector('[data-toggle-doc-children="${sectionDocId}"]').click();
            })()
        `,
    }, cdpSession);
    server.updateTarget(resolveDocContext(`${noodleUrl}/documents/${subDocId}`));
    const sseAutoExpandRes = await sendCdp("Runtime.evaluate", {
        awaitPromise: true,
        returnByValue: true,
        expression: `
            (async () => {
                const deadline = performance.now() + 5000;
                while (!document.querySelector('#sidebar-pages-group [data-select-id="${subDocId}"].active')) {
                    if (performance.now() > deadline) throw new Error("Timed out waiting for SSE nested subpage auto-expand");
                    await new Promise((resolve) => requestAnimationFrame(resolve));
                }
                return {
                    parentAriaExpanded: document.querySelector('[data-toggle-doc-children="${sectionDocId}"]')?.getAttribute("aria-expanded"),
                    nestedActive: Boolean(document.querySelector('#sidebar-pages-group [data-select-id="${subDocId}"].active')),
                };
            })()
        `,
    }, cdpSession);
    assert.equal(sseAutoExpandRes.exceptionDetails, undefined);
    assert.deepEqual(sseAutoExpandRes.result.value, {
        parentAriaExpanded: "true",
        nestedActive: true,
    });
});

test("injectPreviewCsp and renderHtmlPageView preserve <!DOCTYPE html> standards mode, render loopback /api/html-preview src safely without srcdoc, and support Preview/Code modes", () => {
    assert.equal(viewerDocumentCsp, "frame-src 'self'; object-src 'none'; base-uri 'self';");
    assert.match(renderViewerHtml(), /<meta http-equiv="Content-Security-Policy" content="frame-src 'self'; object-src 'none'; base-uri 'self';">/);

    for (const csp of [htmlPreviewCsp, previewCspContent]) {
        assert.match(csp, /default-src 'none'/);
        assert.match(csp, /script-src 'unsafe-inline'/);
        assert.match(csp, /style-src 'unsafe-inline'/);
        assert.match(csp, /img-src data:/);
        assert.match(csp, /font-src data:/);
        assert.match(csp, /media-src data:/);
        assert.match(csp, /connect-src 'none'/);
        assert.match(csp, /form-action 'none'/);
        assert.match(csp, /frame-src 'none'/);
        assert.match(csp, /object-src 'none'/);
        assert.match(csp, /base-uri 'none'/);
        assert.match(csp, /sandbox allow-scripts;/);
    }

    // 1. Controlled <!DOCTYPE html> + CSP <meta> is emitted at byte 0 ahead of every input shape.
    const fullDoc = [
        "<!DOCTYPE html>",
        '<html lang="en" data-theme="dark">',
        '<head data-note="a>b">',
        '  <meta charset="utf-8">',
        "  <style>:root { --accent: #0969da; }</style>",
        "</head>",
        "<body>",
        '  <div id="dash">0</div>',
        '  <script>document.getElementById("dash").textContent = "42";</script>',
        "</body>",
        "</html>",
    ].join("\n");
    const injectedFull = injectPreviewCsp(fullDoc);
    assert.ok(injectedFull.startsWith(`<!DOCTYPE html>${previewCspMeta}<!DOCTYPE html>\n<html lang="en" data-theme="dark">`));
    assert.match(injectedFull, /<meta charset="utf-8">/);
    assert.match(injectedFull, /--accent: #0969da/);
    assert.match(injectedFull, /document\.getElementById\("dash"\)\.textContent = "42"/);

    // 2. HTML fragment without <!DOCTYPE>, <html>, or <head>.
    const fragment = "<style>.kpi{font-weight:700}</style><div class=\"kpi\">99.9%</div><script>window.__ran = true;</script>";
    assert.equal(buildSandboxedHtmlSrcdoc(fragment), `<!DOCTYPE html>${previewCspMeta}${fragment}`);

    // 3. renderHtmlPageView uses src="/api/html-preview?..." + sandbox="allow-scripts" (never srcdoc or allow-same-origin).
    const previewMarkup = renderHtmlPageView({
        html: "<h1>Metrics</h1><script>1+1</script>",
        previewUrl: "/api/html-preview?id=doc-1&preview_token=abc123&rev=7",
        title: "Metrics",
        viewMode: "preview",
        frameRev: 3,
    });
    assert.match(previewMarkup, /<iframe class="html-preview-frame"[^>]*sandbox="allow-scripts"/);
    assert.match(previewMarkup, /src="\/api\/html-preview\?id=doc-1&amp;preview_token=abc123&amp;rev=7&amp;_f=3"/);
    assert.doesNotMatch(previewMarkup, /\bsrcdoc=/);
    assert.doesNotMatch(previewMarkup, /allow-same-origin/);
    assert.match(previewMarkup, /data-frame-rev="3"/);

    // Rejects arbitrary external or non-/api/html-preview URLs by falling back to about:blank
    const unsafePreviewUrlMarkup = renderHtmlPageView({
        html: "<h1>Metrics</h1>",
        previewUrl: "https://evil.example/steal",
        title: "Metrics",
        viewMode: "preview",
        frameRev: 1,
    });
    assert.match(unsafePreviewUrlMarkup, /src="about:blank"/);

    const codeMarkup = renderHtmlPageView({
        html: "<h1>Metrics & <script>alert(1)</script></h1>",
        title: "Metrics",
        viewMode: "code",
    });
    assert.doesNotMatch(codeMarkup, /<iframe/);
    assert.match(codeMarkup, /class="html-code-view" tabindex="0"/);
    assert.match(codeMarkup, /&lt;h1&gt;Metrics &amp; &lt;script&gt;alert\(1\)&lt;\/script&gt;&lt;\/h1&gt;/);
});

test("Doodle viewport math, zoom clamping/stepping, fit-to-view centering, and corkboard shape rendering work accurately", () => {
    assert.equal(clampDoodleZoom(0.05), DOODLE_MIN_ZOOM);
    assert.equal(clampDoodleZoom(10), DOODLE_MAX_ZOOM);
    assert.equal(clampDoodleZoom(1.5), 1.5);
    assert.equal(clampDoodleZoom(Number.NaN), 1);

    assert.equal(stepDoodleZoom(1, 1), 1.25);
    assert.equal(stepDoodleZoom(1, -1), 0.75);
    assert.equal(stepDoodleZoom(DOODLE_MAX_ZOOM, 1), DOODLE_MAX_ZOOM);
    assert.equal(stepDoodleZoom(DOODLE_MIN_ZOOM, -1), DOODLE_MIN_ZOOM);

    // Cursor-anchored zoom keeps the exact world point beneath the focal point fixed.
    const initialCam = { zoom: 1, panX: 120, panY: 80 };
    const focal = { x: 320, y: 230 };
    const worldBeforeX = (focal.x - initialCam.panX) / initialCam.zoom;
    const worldBeforeY = (focal.y - initialCam.panY) / initialCam.zoom;
    const zoomedIn = zoomDoodleViewportAt(initialCam, 2.5, focal);
    assert.equal(zoomedIn.zoom, 2.5);
    assert.ok(Math.abs((focal.x - zoomedIn.panX) / zoomedIn.zoom - worldBeforeX) < 1e-9);
    assert.ok(Math.abs((focal.y - zoomedIn.panY) / zoomedIn.zoom - worldBeforeY) < 1e-9);

    // Small Doodle fits at capped 100% centered; large Doodle scales down to fit within padding.
    const smallBoard = {
        shapes: [
            { id: "s1", kind: "rounded", label: "API", box: { x: 100, y: 50, width: 200, height: 80 } },
        ],
        connectors: [],
    };
    const smallBounds = computeDoodleBounds(smallBoard);
    assert.equal(smallBounds.isEmpty, false);
    const smallFit = fitDoodleViewport(smallBounds, 800, 600, 48);
    assert.equal(smallFit.zoom, 1);
    assert.equal(smallFit.panX, 800 / 2 - (100 + 200 / 2) * 1);
    assert.equal(smallFit.panY, 600 / 2 - (50 + 80 / 2) * 1);

    const largeBounds = { minX: 0, minY: 0, width: 2000, height: 1200, isEmpty: false };
    const largeFit = fitDoodleViewport(largeBounds, 800, 600, 50);
    assert.ok(largeFit.zoom < 1 && largeFit.zoom >= DOODLE_MIN_ZOOM);
    assert.equal(largeFit.zoom, Math.min((800 - 100) / 2000, (600 - 100) / 1200));

    // Point-only and empty drawing shapes do not synthesize a (0, 0) box origin, and minimum bounds expand symmetrically.
    const pointOnlyBounds = computeDoodleBounds({
        shapes: [
            { id: "empty-stroke", kind: "drawing", points: [] },
            { id: "stroke-1", kind: "drawing", points: [{ x: 1000, y: 800 }, { x: 1120, y: 880 }] },
        ],
        connectors: [],
    });
    assert.equal(pointOnlyBounds.minX, 1000);
    assert.equal(pointOnlyBounds.minY, 800);

    const singlePointFit = fitDoodleViewport(
        computeDoodleBounds({ shapes: [{ id: "pt", kind: "drawing", points: [{ x: 1000, y: 800 }] }], connectors: [] }),
        800,
        600,
    );
    assert.equal(singlePointFit.zoom, 1);
    assert.equal(1000 * singlePointFit.zoom + singlePointFit.panX, 400);
    assert.equal(800 * singlePointFit.zoom + singlePointFit.panY, 300);

    // Connector outline clipping lands on shape perimeter rather than center, and custom fills use WCAG relative contrast.
    const targetRect = { kind: "rectangle", box: { x: 200, y: 100, width: 100, height: 60 } };
    assert.deepEqual(intersectDoodleShapeOutline(targetRect, { x: 50, y: 130 }), { x: 200, y: 130 });
    assert.equal(pickShapeLabelFill("#dbeafe", "rectangle"), "#1f2328");
    assert.equal(pickShapeLabelFill("#dcfce7", "section"), "#1f2328");
    assert.equal(pickShapeLabelFill("#00c000", "rounded"), "#1f2328");
    assert.equal(pickShapeLabelFill("#1e293b", "rectangle"), "#f0f6fc");
    assert.equal(pickShapeLabelFill("#dbeafe", "actor"), "var(--fg-default)");
    assert.equal(pickShapeLabelFill("#00000066", "rectangle"), "var(--fg-default)");

    // Empty drawing produces no fallback <rect>, 1-point drawing renders a dot <circle>.
    const singleAndEmptyDrawingHtml = renderDoodleHtml({
        shapes: [
            { id: "d-empty", kind: "drawing", points: [] },
            { id: "d-dot", kind: "drawing", points: [{ x: 42, y: 84 }] },
        ],
        connectors: [],
    });
    assert.doesNotMatch(singleAndEmptyDrawingHtml, /data-shape-id="d-empty"/);
    assert.match(singleAndEmptyDrawingHtml, /<circle class="doodle-shape" data-shape-id="d-dot" cx="42" cy="84"/);

    assert.match(renderDoodleHtml({ shapes: [], connectors: [] }), /class="doodle-viewport is-empty"[\s\S]*This Doodle is empty\./);

    const richDoodleHtml = renderDoodleHtml({
        shapes: [
            { id: "r1", kind: "rectangle", label: "Gateway", box: { x: 20, y: 40, width: 120, height: 60 }, fill: "#dbeafe" },
            { id: "sec", kind: "section", label: "Core", box: { x: 0, y: 0, width: 600, height: 400 }, fill: "#dcfce7" },
            { id: "e1", kind: "ellipse", label: "Queue", box: { x: 180, y: 40, width: 120, height: 60 } },
            { id: "d1", kind: "diamond", label: "Valid?", box: { x: 340, y: 40, width: 100, height: 80 } },
            { id: "db", kind: "database", label: "Postgres", box: { x: 20, y: 160, width: 120, height: 80 } },
            { id: "ac", kind: "actor", label: "User", box: { x: 200, y: 160, width: 60, height: 80 } },
            { id: "st", kind: "sticky", label: "Note", box: { x: 320, y: 160, width: 120, height: 80 } },
            { id: "tx", kind: "text", label: "v2 flow", box: { x: 460, y: 180, width: 100, height: 30 } },
            { id: "dr", kind: "drawing", points: [{ x: 10, y: 300 }, { x: 80, y: 320 }, { x: 140, y: 290 }] },
        ],
        connectors: [
            { id: "c1", source: { shape_id: "r1" }, target: { shape_id: "e1" }, waypoints: [{ x: 160, y: 20 }], label: "enqueue", line: { dashed: true } },
        ],
    });
    assert.match(richDoodleHtml, /id="doodle-viewport"/);
    assert.match(richDoodleHtml, /id="doodle-camera"/);
    // Section paints before connector, and connector paints before non-section shapes.
    const secIdx = richDoodleHtml.indexOf('data-shape-id="sec"');
    const connIdx = richDoodleHtml.indexOf('class="doodle-connector"');
    const r1Idx = richDoodleHtml.indexOf('data-shape-id="r1"');
    assert.ok(secIdx > -1 && connIdx > secIdx && r1Idx > connIdx, "Expected section -> connector -> shape z-order");
    assert.match(richDoodleHtml, /data-shape-id="r1"[\s\S]*?fill="#1f2328"[^>]*>Gateway<\/text>/);
    assert.match(richDoodleHtml, /<ellipse[^>]*cx="240"/);
    assert.match(richDoodleHtml, /<polygon[^>]*points="/);
    assert.match(richDoodleHtml, /fill="#dbeafe"/);
    assert.match(richDoodleHtml, /class="doodle-connector"[^>]*stroke-dasharray="5,4"[^>]*marker-end="url\(#doodle-arrow\)"/);
    assert.match(richDoodleHtml, /id="doodle-zoom-out"/);
    assert.match(richDoodleHtml, /id="doodle-zoom-reset"[^>]*>100%<\/button>/);
    assert.match(richDoodleHtml, /id="doodle-zoom-in"/);
    assert.match(richDoodleHtml, /id="doodle-zoom-fit"/);
});

test("selectedPassage extraction, POST /api/select validation, header chip helpers, rehydration, and prompt context injection work end-to-end", async (t) => {
    const surface = parseHtmlToNodeTree(
        renderMarkdownToHtml([
            "## Rollout Plan",
            "",
            "First line<br>does not apply: literal",
            "",
            "Alpha beta **target selection phrase** omega delta.",
            "",
            "- [ ] Task item to skip input",
        ].join("\n"), { interactiveTasks: true }),
    );
    // Find the <strong> text node inside the third block (<p>Alpha beta <strong>target selection phrase</strong> omega delta.</p>)
    const para = surface.children[2];
    const strongEl = para.children[0];
    const strongTextNode = strongEl.childNodes[0];

    const extracted = extractPassageFromRange(surface, {
        collapsed: false,
        startContainer: strongTextNode,
        startOffset: 0,
        endContainer: strongTextNode,
        endOffset: strongTextNode.nodeValue.length,
    });
    assert.equal(extracted.quote, "target selection phrase");
    assert.equal(extracted.prefix.length <= 32, true);
    assert.equal(extracted.suffix.length <= 32, true);
    assert.match(extracted.prefix, /Alpha beta $/);
    assert.match(extracted.suffix, /^ omega delta\.\n\nTask item/);

    // Leading/trailing whitespace in raw selection shifts cleanly into prefix/suffix; whitespace-only returns null.
    const rawWsText = para.childNodes[0]; // "Alpha beta "
    const shifted = extractPassageFromRange(surface, {
        collapsed: false,
        startContainer: rawWsText,
        startOffset: 5, // " beta "
        endContainer: rawWsText,
        endOffset: rawWsText.nodeValue.length,
    });
    assert.equal(shifted.quote, "beta");
    assert.match(shifted.prefix, /Alpha $/);
    assert.match(shifted.suffix, /^ target selection phrase/);

    assert.equal(extractPassageFromRange(surface, {
        collapsed: false,
        startContainer: rawWsText,
        startOffset: 5,
        endContainer: rawWsText,
        endOffset: 6, // " "
    }), null);
    assert.equal(extractPassageFromRange(surface, { collapsed: true, startContainer: rawWsText, startOffset: 0, endContainer: rawWsText, endOffset: 0 }), null);

    // Oversized selection flags exceedsLimit and preserves complete fullQuote for Copy Markdown quote.
    const oversizedSurface = parseHtmlToNodeTree(`<p>${"A".repeat(4050)} after-limit</p>`);
    const oversizedTextNode = oversizedSurface.children[0].childNodes[0];
    const oversizedPassage = extractPassageFromRange(oversizedSurface, {
        collapsed: false,
        startContainer: oversizedTextNode,
        startOffset: 0,
        endContainer: oversizedTextNode,
        endOffset: 4050,
    });
    assert.equal(oversizedPassage.exceedsLimit, true);
    assert.equal(oversizedPassage.fullQuote.length, 4050);
    assert.equal(oversizedPassage.quote.length, 4000);
    assert.equal(oversizedPassage.suffix, " after-limit");

    assert.equal(formatSelectionChipLabel("Short text"), 'Selected: "Short text"');
    assert.equal(
        formatSelectionChipLabel("This passage is definitely longer than thirty-two characters in length"),
        'Selected: "This passage is definitely longe…"',
    );
    assert.equal(formatMarkdownBlockquote("Line 1\n\nLine 2"), "> Line 1\n>\n> Line 2");

    // Validation bounds
    assert.deepEqual(validateSelectedPassage({ quote: "hello", prefix: "pre ", suffix: " suf" }), {
        quote: "hello",
        prefix: "pre ",
        suffix: " suf",
    });
    for (const invalidPassage of [
        "string",
        [],
        {},
        { quote: "   " },
        { quote: "x".repeat(maxSelectedPassageQuoteChars + 1) },
        { quote: "ok", prefix: "p".repeat(maxSelectedPassageAffixChars + 1) },
        { quote: "ok", suffix: "s".repeat(maxSelectedPassageAffixChars + 1) },
        { quote: "ok", prefix: 123 },
    ]) {
        assert.throws(() => validateSelectedPassage(invalidPassage), NoodleApiError);
    }
    assert.throws(
        () => validateSelectionInput({ kind: "decisions", selectedPassage: { quote: "nope" } }),
        { status: 400 },
    );

    // Verify formatPassageAttachmentTitle sanitizes control characters and caps at <= 60 chars, and resolvePassageRangeInContainer disambiguates duplicate quotes via prefix/suffix
    const formattedTitle = formatPassageAttachmentTitle(
        "Very\nLong\tArchitecture Specification Document Title",
        "First line\r\nSecond line with lots of extra context beyond sixty characters",
        60,
    );
    assert.ok(formattedTitle.length <= 60, `Expected <= 60 chars, got ${formattedTitle.length}: ${formattedTitle}`);
    assert.doesNotMatch(formattedTitle, /[\r\n\t]/);

    const dupTree = parseHtmlToNodeTree("<p>First copy of target phrase in intro.</p><p>Second copy of target phrase in outro.</p>");
    const fakeRangeDoc = {
        createRange() {
            return {
                startContainer: null,
                startOffset: 0,
                endContainer: null,
                endOffset: 0,
                collapsed: false,
                setStart(n, o) { this.startContainer = n; this.startOffset = o; },
                setEnd(n, o) { this.endContainer = n; this.endOffset = o; },
            };
        },
    };
    const resolvedSecond = resolvePassageRangeInContainer(dupTree, {
        quote: "target phrase",
        prefix: "Second copy of ",
        suffix: " in outro.",
    }, fakeRangeDoc);
    assert.ok(resolvedSecond);
    assert.equal(resolvedSecond.startContainer, dupTree.children[1].childNodes[0]);
    assert.equal(
        resolvedSecond.startContainer.nodeValue.slice(resolvedSecond.startOffset, resolvedSecond.endOffset),
        "target phrase",
    );

    // End-to-end HTTP POST /api/select + sendAttachmentsToMessage + get_source + onUserPromptSubmitted + rehydrateSavedPanels + clear
    const workspaceDir = await workspace(t);
    const pushedAttachments = [];
    let throwOnPush = false;
    const session = {
        sessionId: "session-passage",
        workspacePath: workspaceDir,
        rpc: {
            extensions: {
                sendAttachmentsToMessage: async (params) => {
                    if (throwOnPush) throw new Error("RPC unsupported in CLI host");
                    pushedAttachments.push(params);
                },
            },
        },
    };
    const docId = "12345678-1234-1234-1234-123456789abc";
    const fakeApiClient = {
        fetchNoodleOverview: async () => ({
            owner: "example-org",
            number: 42,
            ownerType: "organization",
            noodle: {
                id: "noodle-42",
                number: 42,
                title: "Selection Noodle",
                overview_document_id: docId,
                html_url: "https://noodles.github.com/example-org/42",
                owner: { login: "example-org" },
            },
            docs: [{ id: docId, title: "Spec Doc", type: "document", position: 0 }],
            decisions: [],
            statusUpdates: [],
            agentParticipations: [],
            starred_document_ids: [],
        }),
        fetchDoc: async () => ({
            kind: "document",
            document: { id: docId, title: "Spec Doc", markdown: "Hello world", base_sequence: "1" },
        }),
    };

    const app = harness(t, session, { apiClient: fakeApiClient });
    const opened = await app.open("panel-sel", noodleUrl);
    const parsedUrl = new URL(opened.url);
    const origin = parsedUrl.origin;
    const token = new URLSearchParams(parsedUrl.hash.slice(1)).get("token");

    const passagePayload = {
        quote: "enforce opaque-origin sandboxing",
        prefix: "All HTML pages must ",
        suffix: " while allowing inline scripts.",
    };
    const attachRes = await fetch(`${origin}/api/select`, {
        method: "POST",
        headers: {
            [canvasTokenHeader]: token,
            "Content-Type": "application/json",
        },
        body: JSON.stringify({
            kind: "doc",
            id: docId,
            pageType: "document",
            title: "Spec Doc",
            selectedPassage: passagePayload,
        }),
    });
    assert.equal(attachRes.status, 200);
    assert.equal(pushedAttachments.length, 1);
    assert.equal(pushedAttachments[0].instanceId, "panel-sel");
    assert.equal(pushedAttachments[0].attachments.length, 1);
    assert.equal(pushedAttachments[0].attachments[0].type, "extension_context");
    assert.equal(pushedAttachments[0].attachments[0].title, 'Spec Doc: "enforce opaque-origin sandboxing"');
    assert.deepEqual(pushedAttachments[0].attachments[0].payload, {
        url: `${noodleUrl}/documents/${docId}`,
        noodleUrl,
        document_id: docId,
        title: "Spec Doc",
        selectedPassage: passagePayload,
    });

    // Re-reporting the identical passage on background refresh (pushAttachment: false) does not push a duplicate pill
    const repeatRes = await fetch(`${origin}/api/select`, {
        method: "POST",
        headers: {
            [canvasTokenHeader]: token,
            "Content-Type": "application/json",
        },
        body: JSON.stringify({
            kind: "doc",
            id: docId,
            pageType: "document",
            title: "Spec Doc",
            selectedPassage: passagePayload,
            pushAttachment: false,
        }),
    });
    assert.equal(repeatRes.status, 200);
    assert.equal(pushedAttachments.length, 1);

    // Explicit "Add to chat" click (pushAttachment: true) re-pushes the composer pill even for the same passage
    const explicitReattachRes = await fetch(`${origin}/api/select`, {
        method: "POST",
        headers: {
            [canvasTokenHeader]: token,
            "Content-Type": "application/json",
        },
        body: JSON.stringify({
            kind: "doc",
            id: docId,
            pageType: "document",
            title: "Spec Doc",
            selectedPassage: passagePayload,
            pushAttachment: true,
        }),
    });
    assert.equal(explicitReattachRes.status, 200);
    assert.equal(pushedAttachments.length, 2);

    // Attaching a passage on a Decision labels its payload with decision_id rather than document_id
    const decisionPassageRes = await fetch(`${origin}/api/select`, {
        method: "POST",
        headers: {
            [canvasTokenHeader]: token,
            "Content-Type": "application/json",
        },
        body: JSON.stringify({
            kind: "decision",
            id: "dec-99",
            title: "Auth Policy",
            selectedPassage: passagePayload,
            pushAttachment: true,
        }),
    });
    assert.equal(decisionPassageRes.status, 200);
    assert.equal(pushedAttachments.length, 3);
    assert.equal(pushedAttachments[2].attachments[0].payload.decision_id, "dec-99");
    assert.equal(pushedAttachments[2].attachments[0].payload.document_id, undefined);

    // Throwing sendAttachmentsToMessage never fails POST /api/select
    throwOnPush = true;
    const secondPassageRes = await fetch(`${origin}/api/select`, {
        method: "POST",
        headers: {
            [canvasTokenHeader]: token,
            "Content-Type": "application/json",
        },
        body: JSON.stringify({
            kind: "doc",
            id: docId,
            pageType: "document",
            title: "Spec Doc",
            selectedPassage: { ...passagePayload, quote: "allowing inline scripts" },
        }),
    });
    assert.equal(secondPassageRes.status, 200);
    throwOnPush = false;
    // Restore original passagePayload for downstream assertions
    await fetch(`${origin}/api/select`, {
        method: "POST",
        headers: {
            [canvasTokenHeader]: token,
            "Content-Type": "application/json",
        },
        body: JSON.stringify({
            kind: "doc",
            id: docId,
            pageType: "document",
            title: "Spec Doc",
            selectedPassage: passagePayload,
        }),
    });

    const sourceWithPassage = app.source("panel-sel");
    assert.deepEqual(sourceWithPassage.selectedPassage, passagePayload);
    assert.deepEqual(sourceWithPassage.activeSelection.selectedPassage, passagePayload);
    assert.match(sourceWithPassage.observation, /Selected in the panel \(with highlighted passage\)/);

    const promptWithPassage = JSON.parse(app.prompt().additionalContext);
    assert.deepEqual(promptWithPassage.noodleCanvasTargets[0].selectedPassage, passagePayload);
    assert.deepEqual(promptWithPassage.noodleCanvasTargets[0].activeSelection.selectedPassage, passagePayload);
    assert.match(promptWithPassage.observation, /selectedPassage/);

    // Verify rehydration preserves selectedPassage in /api/noodle and prompt context
    const noodleOverviewJson = await (await fetch(`${origin}/api/noodle`, {
        headers: { [canvasTokenHeader]: token },
    })).json();
    assert.deepEqual(noodleOverviewJson.activeSelection.selectedPassage, passagePayload);

    // Clearing the passage via POST /api/select without selectedPassage removes it cleanly
    const clearRes = await fetch(`${origin}/api/select`, {
        method: "POST",
        headers: {
            [canvasTokenHeader]: token,
            "Content-Type": "application/json",
        },
        body: JSON.stringify({
            kind: "doc",
            id: docId,
            pageType: "document",
            title: "Spec Doc",
        }),
    });
    assert.equal(clearRes.status, 200);
    assert.equal(app.source("panel-sel").selectedPassage, undefined);
    assert.equal(app.source("panel-sel").activeSelection.selectedPassage, undefined);
    // Stale noodleUrl or same-Noodle stale targetUrl on POST /api/select is rejected with 409 Conflict
    const staleTargetRes = await fetch(`${origin}/api/select`, {
        method: "POST",
        headers: {
            [canvasTokenHeader]: token,
            "Content-Type": "application/json",
        },
        body: JSON.stringify({
            kind: "doc",
            id: docId,
            pageType: "document",
            title: "Stale Doc",
            noodleUrl: "https://noodles.github.com/other-org/99",
            selectedPassage: passagePayload,
        }),
    });
    assert.equal(staleTargetRes.status, 409);

    const sameNoodleStaleDocUrlRes = await fetch(`${origin}/api/select`, {
        method: "POST",
        headers: {
            [canvasTokenHeader]: token,
            "Content-Type": "application/json",
        },
        body: JSON.stringify({
            kind: "doc",
            id: docId,
            pageType: "document",
            title: "Stale Same-Noodle Target",
            targetUrl: `${noodleUrl}/documents/99999999-9999-9999-9999-999999999999`,
            selectedPassage: passagePayload,
        }),
    });
    assert.equal(sameNoodleStaleDocUrlRes.status, 409);
    assert.equal(app.source("panel-sel").selectedPassage, undefined);
});

test("GET /api/html-preview enforces isolated previewToken, strict HTTP CSP/sandbox headers, HTML5 doctype, and target-switch cache safety", async (t) => {
    const htmlDocId = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
    const specDocId = "dddddddd-dddd-dddd-dddd-dddddddddddd";
    let htmlLegacySource = '<!DOCTYPE HTML PUBLIC "-//W3C//DTD HTML 4.01 Transitional//EN"><html><body>Legacy</body></html>';

    const server = await startNoodleCanvasServer({
        initialTarget: resolveDocContext(noodleUrl),
        apiClient: {
            fetchNoodleOverview: async () => ({
                owner: "example-org",
                number: 42,
                ownerType: "organization",
                noodle: { id: "n1", number: 42, title: "T", overview_document_id: null },
                docs: [],
                decisions: [],
                statusUpdates: [],
                agentParticipations: [],
                starred_document_ids: [],
            }),
            fetchDoc: async (_target, id, pageType) => {
                if (pageType === "html" || id === htmlDocId) {
                    return {
                        kind: "html",
                        document: { id: htmlDocId, title: "Metrics", html: htmlLegacySource, base_sequence: "4" },
                    };
                }
                return { kind: "document", document: { id, title: "Doc", markdown: "Hi", base_sequence: "1" } };
            },
        },
    });
    t.after(() => server.close());

    const rootRes = await fetch(`${server.origin}/`);
    assert.equal(rootRes.status, 200);
    assert.equal(rootRes.headers.get("content-security-policy"), "frame-src 'self'; object-src 'none'; base-uri 'self';");

    const htmlDocApiRes = await fetch(`${server.origin}/api/doc?id=${htmlDocId}&type=html`, {
        headers: { [canvasTokenHeader]: server.token },
    });
    assert.equal(htmlDocApiRes.status, 200);
    const htmlDocApiJson = await htmlDocApiRes.json();
    assert.match(htmlDocApiJson.previewUrl, /^\/api\/html-preview\?id=bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb&preview_token=[0-9a-f]{64}&rev=4$/);

    const extractedPreviewToken = new URL(htmlDocApiJson.previewUrl, server.origin).searchParams.get("preview_token");
    assert.notEqual(extractedPreviewToken, server.token, "previewToken must be distinct from the Canvas auth token");

    assert.equal((await fetch(`${server.origin}/api/html-preview?id=${htmlDocId}`)).status, 403);
    assert.equal((await fetch(`${server.origin}/api/html-preview?id=${htmlDocId}&preview_token=${"0".repeat(64)}`)).status, 403);
    assert.equal((await fetch(`${server.origin}/api/html-preview?id=${htmlDocId}&preview_token=${server.token}`)).status, 403);

    assert.equal((await fetch(`${server.origin}/api/noodle`, {
        headers: { [canvasTokenHeader]: extractedPreviewToken },
    })).status, 403);
    assert.equal((await fetch(`${server.origin}/api/doc?id=${specDocId}&type=document`, {
        headers: { [canvasTokenHeader]: extractedPreviewToken },
    })).status, 403);
    assert.equal((await fetch(`${server.origin}/api/select`, {
        method: "POST",
        headers: { [canvasTokenHeader]: extractedPreviewToken, "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "overview" }),
    })).status, 403);

    const previewHttpRes = await fetch(`${server.origin}${htmlDocApiJson.previewUrl}`);
    assert.equal(previewHttpRes.status, 200);
    assert.equal(previewHttpRes.headers.get("content-type"), "text/html; charset=utf-8");
    assert.equal(previewHttpRes.headers.get("content-security-policy"), htmlPreviewCsp);
    assert.equal(previewHttpRes.headers.get("referrer-policy"), "no-referrer");
    assert.equal(previewHttpRes.headers.get("cache-control"), "no-store");
    assert.equal(previewHttpRes.headers.get("x-content-type-options"), "nosniff");
    const previewBodyText = await previewHttpRes.text();
    assert.ok(previewBodyText.startsWith("<!DOCTYPE html><!DOCTYPE HTML PUBLIC"), "Controlled HTML5 doctype must precede legacy quirks-mode doctypes");
    assert.doesNotMatch(previewBodyText, new RegExp(server.token));
});

test("headless Chromium verifies full-bleed HTML allow-scripts opaque sandbox + Preview/Code toggle, Doodle pan/zoom/fit controls, and text-selection-to-chat handoff", async (t) => {
    const chromeBin = await resolveBrowserBinary();
    if (!chromeBin || typeof WebSocket !== "function") {
        t.skip("Chromium binary or WebSocket unavailable");
        return;
    }

    const homeDocId = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
    const htmlDocId = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
    const doodleDocId = "cccccccc-cccc-cccc-cccc-cccccccccccc";
    const specDocId = "dddddddd-dddd-dddd-dddd-dddddddddddd";

    // Local HTTP sink to verify external navigation/fetch is blocked inside the preview iframe.
    let exfilNavigationHits = 0;
    const exfilServer = createHttpServer((_req, res) => {
        exfilNavigationHits++;
        res.writeHead(200, { "Content-Type": "text/plain" });
        res.end("exfil");
    });
    await new Promise((resolve, reject) => {
        exfilServer.once("error", reject);
        exfilServer.listen(0, "127.0.0.1", resolve);
    });
    t.after(() => new Promise((resolve) => exfilServer.close(() => resolve())));
    const exfilOrigin = `http://127.0.0.1:${exfilServer.address().port}`;

    const interactiveHtmlSource = [
        `<!--><script>window.__earlyCommentFetch = fetch("${exfilOrigin}/comment-bypass").then(() => true, () => false);</script>-->`,
        "<!DOCTYPE html>",
        '<html lang="en" data-theme="dark">',
        "<head>",
        '  <meta charset="utf-8">',
        "  <style>:root { --kpi-color: rgb(9, 105, 218); } body { margin: 0; } #kpi { color: var(--kpi-color); }</style>",
        "</head>",
        '<body class="dashboard-body">',
        '  <h1 id="kpi">Booting</h1>',
        "  <script>",
        "    (async () => {",
        '      const el = document.getElementById("kpi");',
        '      el.textContent = "Interactive Metrics Ready";',
        "      const earlyCommentBypassed = await window.__earlyCommentFetch;",
        "      let parentBlocked = false;",
        "      try { void window.parent.document.title; } catch { parentBlocked = true; }",
        "      let fetchBlocked = false;",
        `      try { await fetch("${exfilOrigin}/blocked"); } catch { fetchBlocked = true; }`,
        "      const baseURI = String(document.baseURI || '');",
        "      const baseURIHasNoCanvasHashToken = !baseURI.includes('#token=');",
        `      try { window.location.href = "${exfilOrigin}/self-nav-leak?secret=1"; } catch {}`,
        "      window.parent.postMessage({",
        '        type: "noodle-html-probe",',
        "        kpiText: el.textContent,",
        "        kpiColor: getComputedStyle(el).color,",
        "        compatMode: document.compatMode,",
        "        htmlTheme: document.documentElement.getAttribute('data-theme'),",
        "        bodyClass: document.body.className,",
        "        origin: window.origin,",
        "        baseURIHasNoCanvasHashToken,",
        "        earlyCommentBypassed,",
        "        parentBlocked,",
        "        fetchBlocked,",
        '      }, "*");',
        "    })();",
        "  </script>",
        "</body>",
        "</html>",
    ].join("\n");

    const targetChangeWaiters = new Set();
    let server;
    const waitForServerTarget = (predicate, label = "server target update") => {
        const current = server?.getEffectiveTarget();
        if (predicate(current)) return Promise.resolve(current);
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                targetChangeWaiters.delete(check);
                reject(new Error(`Timed out waiting for ${label}`));
            }, 5000);
            const check = (updated) => {
                if (predicate(updated)) {
                    clearTimeout(timer);
                    targetChangeWaiters.delete(check);
                    resolve(updated);
                }
            };
            targetChangeWaiters.add(check);
        });
    };

    server = await startNoodleCanvasServer({
        initialTarget: resolveDocContext(noodleUrl),
        onActiveTargetChanged: (updatedTarget) => {
            for (const waiter of [...targetChangeWaiters]) {
                waiter(updatedTarget);
            }
        },
        apiClient: {
            fetchNoodleOverview: async () => ({
                owner: "example-org",
                number: 42,
                ownerType: "organization",
                noodle: {
                    id: "noodle-layer2",
                    number: 42,
                    title: "Layer 2 Overview",
                    overview_document_id: homeDocId,
                    html_url: "https://noodles.github.com/example-org/42",
                    owner: { login: "example-org" },
                },
                docs: [
                    { id: htmlDocId, type: "html", title: "Metrics Dashboard", position: 0 },
                    { id: doodleDocId, type: "doodle", title: "Architecture Doodle", position: 1 },
                    { id: specDocId, type: "document", title: "Handoff Spec", position: 2 },
                ],
                decisions: [{ id: "dec-1", title: "Sandbox Policy", status: "resolved" }],
                statusUpdates: [],
                agentParticipations: [],
                starred_document_ids: [],
            }),
            fetchDoc: async (_target, id, pageType) => {
                if (id === htmlDocId || pageType === "html") {
                    return {
                        kind: "html",
                        document: { id: htmlDocId, title: "Metrics Dashboard", html: interactiveHtmlSource, base_sequence: "4" },
                    };
                }
                if (id === doodleDocId || pageType === "doodle" || pageType === "corkboard") {
                    return {
                        kind: "doodle",
                        document: {
                            id: doodleDocId,
                            title: "Architecture Doodle",
                            shapes: [
                                { id: "s1", kind: "rounded", label: "Canvas UI", box: { x: 40, y: 60, width: 160, height: 70 } },
                                { id: "s2", kind: "database", label: "Target Store", box: { x: 300, y: 60, width: 160, height: 80 } },
                            ],
                            connectors: [
                                { id: "c1", source: { shape_id: "s1" }, target: { shape_id: "s2" }, label: "persists" },
                            ],
                        },
                    };
                }
                return {
                    kind: "document",
                    document: {
                        id,
                        title: id === specDocId ? "Handoff Spec" : "Layer 2 Overview",
                        markdown: [
                            "## Handoff Architecture",
                            "",
                            "Prefix context before **auto-populate the chat context** and suffix context after.",
                        ].join("\n"),
                        base_sequence: "1",
                    },
                };
            },
            fetchDecision: async (_target, id) => ({
                kind: "decision",
                decision: { id, title: "Sandbox Policy", status: "resolved", markdown: "Keep allow-scripts without allow-same-origin." },
            }),
            fetchAgentParticipations: async () => ({ agentParticipations: [] }),
        },
    });
    t.after(() => server.close());

    const { sendCdp, sessionId: cdpSession } = await openHeadlessChromiumPage(t, chromeBin, server.url);

    // Step 1 & 2: Verify HTML full-bleed opaque-origin script execution + Preview/Code toggle, and Doodle pan/zoom/fit controls.
    const htmlAndDoodleRes = await sendCdp("Runtime.evaluate", {
        awaitPromise: true,
        returnByValue: true,
        expression: `
            (async () => {
                const waitFor = async (predicate, label = "UI condition") => {
                    const deadline = performance.now() + 5000;
                    while (!predicate()) {
                        if (performance.now() > deadline) {
                            throw new Error(\`Timed out waiting for \${label}\`);
                        }
                        await new Promise((resolve) => requestAnimationFrame(resolve));
                    }
                };

                await waitFor(() => document.getElementById("sync-status")?.hidden && document.querySelector(".doc-title"), "initial home load");

                // Install probe listener BEFORE navigating to the HTML Doc (deterministic handoff, zero setTimeout).
                const waitNextHtmlProbe = () => new Promise((resolve, reject) => {
                    const onMsg = (ev) => {
                        if (ev.data && ev.data.type === "noodle-html-probe") {
                            window.removeEventListener("message", onMsg);
                            resolve(ev.data);
                        }
                    };
                    window.addEventListener("message", onMsg);
                });

                const firstProbePromise = waitNextHtmlProbe();
                document.querySelector(\`#sidebar-pages-group [data-select-id="${htmlDocId}"]\`).click();
                const firstProbe = await firstProbePromise;
                await waitFor(() => document.getElementById("sync-status")?.hidden, "HTML sync idle");

                const iframe = document.querySelector("iframe.html-preview-frame");
                const contentContainer = document.getElementById("content-container");
                const mainPane = document.getElementById("main-pane");
                const headerRect = document.getElementById("page-header-frame").getBoundingClientRect();
                const paneRect = mainPane.getBoundingClientRect();
                const iframeRect = iframe.getBoundingClientRect();
                const containerCs = window.getComputedStyle(contentContainer);

                let parentCannotReadIframe = false;
                try {
                    parentCannotReadIframe = iframe.contentDocument === null;
                } catch {
                    parentCannotReadIframe = true;
                }

                const htmlChecks = {
                    probe: firstProbe,
                    sandboxAttr: iframe.getAttribute("sandbox"),
                    hasNoSrcdoc: !iframe.hasAttribute("srcdoc"),
                    srcPath: iframe.getAttribute("src"),
                    parentCannotReadIframe,
                    isFullBleed: mainPane.classList.contains("is-full-bleed") && contentContainer.classList.contains("is-full-bleed"),
                    containerMaxWidth: containerCs.maxWidth,
                    containerPaddingTop: containerCs.paddingTop,
                    duplicateDocTitleExists: Boolean(contentContainer.querySelector(".doc-title")),
                    headerTitle: document.getElementById("page-header-title").textContent,
                    fillsPaneWidth: Math.abs(iframeRect.width - paneRect.width) <= 2,
                    fillsBelowHeader: Math.abs(iframeRect.top - headerRect.bottom) <= 2 && Math.abs(iframeRect.bottom - paneRect.bottom) <= 2,
                    initialFrameRev: iframe.getAttribute("data-frame-rev"),
                };

                // Toggle to Code view with keyboard focus, verify focus stays on Code button and raw HTML source renders, then toggle back to Preview.
                const initialCodeBtn = document.querySelector('[data-html-view-mode="code"]');
                initialCodeBtn.focus();
                initialCodeBtn.click();
                await waitFor(() => Boolean(document.querySelector(".html-code-view")), "HTML code view");
                const codeViewText = document.querySelector(".html-code-content")?.textContent || "";
                const codeBtnAfterToggle = document.querySelector('[data-html-view-mode="code"]');
                const codeBtnPressed = codeBtnAfterToggle?.getAttribute("aria-pressed");
                const codeFocusPreserved = document.activeElement === codeBtnAfterToggle;

                const secondProbePromise = waitNextHtmlProbe();
                document.querySelector('[data-html-view-mode="preview"]').click();
                const secondProbe = await secondProbePromise;
                const remountedRev = document.querySelector("iframe.html-preview-frame")?.getAttribute("data-frame-rev");

                // Navigate to Doodle page and verify full-bleed viewport + zoom in/out/wheel/drag-pan/reset/fit.
                document.querySelector(\`#sidebar-pages-group [data-select-id="${doodleDocId}"]\`).click();
                await waitFor(() => document.getElementById("doodle-viewport") && document.getElementById("sync-status")?.hidden, "Doodle load");

                const doodleVp = document.getElementById("doodle-viewport");
                const readDoodleState = () => ({
                    zoom: Number(doodleVp.getAttribute("data-zoom")),
                    panX: Number(doodleVp.getAttribute("data-pan-x")),
                    panY: Number(doodleVp.getAttribute("data-pan-y")),
                    readout: document.getElementById("doodle-zoom-reset")?.textContent,
                    cameraTransform: document.getElementById("doodle-camera")?.getAttribute("transform"),
                });

                const initialDoodle = readDoodleState();
                const doodleNoDuplicateTitle = !contentContainer.querySelector(".doc-title");

                // Click Zoom In (+)
                document.getElementById("doodle-zoom-in").click();
                const afterZoomIn = readDoodleState();

                // Click Zoom Out (-) twice (from 125% -> 100% -> 75%)
                document.getElementById("doodle-zoom-out").click();
                document.getElementById("doodle-zoom-out").click();
                const afterZoomOut = readDoodleState();

                // Ctrl + Wheel zoom at cursor focal point
                const vpRect = doodleVp.getBoundingClientRect();
                doodleVp.dispatchEvent(new WheelEvent("wheel", {
                    deltaY: -80,
                    ctrlKey: true,
                    clientX: vpRect.left + 200,
                    clientY: vpRect.top + 150,
                    bubbles: true,
                    cancelable: true,
                }));
                const afterWheelZoom = readDoodleState();

                // Pointer drag-to-pan (+90px X, -45px Y)
                doodleVp.dispatchEvent(new PointerEvent("pointerdown", {
                    pointerId: 7,
                    button: 0,
                    clientX: vpRect.left + 250,
                    clientY: vpRect.top + 200,
                    bubbles: true,
                    cancelable: true,
                }));
                const panningActiveDuringDrag = doodleVp.classList.contains("is-panning");
                doodleVp.dispatchEvent(new PointerEvent("pointermove", {
                    pointerId: 7,
                    clientX: vpRect.left + 340,
                    clientY: vpRect.top + 155,
                    bubbles: true,
                }));
                doodleVp.dispatchEvent(new PointerEvent("pointerup", {
                    pointerId: 7,
                    button: 0,
                    clientX: vpRect.left + 340,
                    clientY: vpRect.top + 155,
                    bubbles: true,
                }));
                const panningClearedAfterDrag = !doodleVp.classList.contains("is-panning");
                const afterDragPan = readDoodleState();

                // Reset zoom to 100%
                document.getElementById("doodle-zoom-reset").click();
                const afterReset = readDoodleState();

                // Modified shortcut (Cmd/Ctrl+F) is NOT hijacked by Fit to view
                const cmdFEvent = new KeyboardEvent("keydown", {
                    key: "f",
                    metaKey: true,
                    bubbles: true,
                    cancelable: true,
                });
                doodleVp.dispatchEvent(cmdFEvent);
                const cmdFNotPrevented = !cmdFEvent.defaultPrevented;

                // Fit to view restores fitted zoom & centered pan
                document.getElementById("doodle-zoom-fit").click();
                const afterFit = readDoodleState();

                // Zoom in once, and verify parent window.location.href kept #token=... untouched (no history.replaceState)
                document.getElementById("doodle-zoom-in").click();
                const zoomedBeforeBgRefresh = readDoodleState();

                return {
                    parentLocationHref: window.location.href,
                    htmlChecks,
                    codeViewHasDoctype: codeViewText.includes("<!DOCTYPE html>"),
                    codeBtnPressed,
                    codeFocusPreserved,
                    secondProbeOk: secondProbe.kpiText === "Interactive Metrics Ready",
                    remountedRev,
                    doodleNoDuplicateTitle,
                    initialDoodle,
                    afterZoomIn,
                    afterZoomOut,
                    afterWheelZoom,
                    panningActiveDuringDrag,
                    panningClearedAfterDrag,
                    afterDragPan,
                    afterReset,
                    cmdFNotPrevented,
                    afterFit,
                    zoomedBeforeBgRefresh,
                };
            })()
        `,
    }, cdpSession);

    assert.equal(htmlAndDoodleRes.exceptionDetails, undefined);
    const v = htmlAndDoodleRes.result.value;

    // HTML assertions
    assert.equal(v.parentLocationHref, server.url, "window.location.href must remain untouched so Tauri ExtensionCanvas readiness succeeds immediately");
    assert.equal(exfilNavigationHits, 0, "Parent frame-src 'self' + HTTP CSP must block external iframe self-navigation and fetch");
    assert.deepEqual(v.htmlChecks.probe, {
        type: "noodle-html-probe",
        kpiText: "Interactive Metrics Ready",
        kpiColor: "rgb(9, 105, 218)",
        compatMode: "CSS1Compat",
        htmlTheme: "dark",
        bodyClass: "dashboard-body",
        origin: "null",
        baseURIHasNoCanvasHashToken: true,
        earlyCommentBypassed: false,
        parentBlocked: true,
        fetchBlocked: true,
    });
    assert.equal(v.htmlChecks.sandboxAttr, "allow-scripts");
    assert.equal(v.htmlChecks.hasNoSrcdoc, true);
    assert.match(v.htmlChecks.srcPath, /^\/api\/html-preview\?id=bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb&preview_token=[0-9a-f]{64}/);
    assert.doesNotMatch(v.htmlChecks.srcPath, new RegExp(server.token));
    assert.equal(v.htmlChecks.parentCannotReadIframe, true);
    assert.equal(v.htmlChecks.isFullBleed, true);
    assert.equal(v.htmlChecks.containerMaxWidth, "none");
    assert.equal(v.htmlChecks.containerPaddingTop, "0px");
    assert.equal(v.htmlChecks.duplicateDocTitleExists, false);
    assert.equal(v.htmlChecks.headerTitle, "Metrics Dashboard");
    assert.equal(v.htmlChecks.fillsPaneWidth, true);
    assert.equal(v.htmlChecks.fillsBelowHeader, true);
    assert.equal(v.codeViewHasDoctype, true);
    assert.equal(v.codeBtnPressed, "true");
    assert.equal(v.codeFocusPreserved, true);
    assert.equal(v.secondProbeOk, true);
    assert.ok(Number(v.remountedRev) > Number(v.htmlChecks.initialFrameRev));

    // Doodle assertions
    assert.equal(v.doodleNoDuplicateTitle, true);
    assert.equal(v.initialDoodle.zoom, 1);
    assert.equal(v.afterZoomIn.zoom, 1.25);
    assert.equal(v.afterZoomIn.readout, "125%");
    assert.equal(v.afterZoomOut.zoom, 0.75);
    assert.equal(v.afterZoomOut.readout, "75%");
    assert.ok(v.afterWheelZoom.zoom > v.afterZoomOut.zoom);
    assert.equal(v.panningActiveDuringDrag, true);
    assert.equal(v.panningClearedAfterDrag, true);
    assert.ok(Math.abs((v.afterDragPan.panX - v.afterWheelZoom.panX) - 90) <= 0.1);
    assert.ok(Math.abs((v.afterDragPan.panY - v.afterWheelZoom.panY) - (-45)) <= 0.1);
    assert.equal(v.afterReset.zoom, 1);
    assert.equal(v.afterReset.readout, "100%");
    assert.equal(v.cmdFNotPrevented, true);
    assert.deepEqual(v.afterFit, v.initialDoodle);

    // Broadcast an SSE background refresh while viewing the unchanged Doodle (arming fetch observer BEFORE broadcast) and verify pan/zoom is preserved!
    const bgRefreshObserverPromise = sendCdp("Runtime.evaluate", {
        awaitPromise: true,
        returnByValue: true,
        expression: `
            (async () => {
                const origFetch = window.fetch.bind(window);
                let sawOverviewRefresh = false;
                window.fetch = async (input, init) => {
                    const res = await origFetch(input, init);
                    if (String(input).startsWith("/api/noodle")) {
                        sawOverviewRefresh = true;
                    }
                    return res;
                };
                window.__noodleBgRefreshReady = true;
                const deadline = performance.now() + 5000;
                try {
                    while (!sawOverviewRefresh) {
                        if (performance.now() > deadline) throw new Error("Timed out waiting for /api/noodle refresh start");
                        await new Promise((resolve) => requestAnimationFrame(resolve));
                    }
                    while (!document.getElementById("sync-status")?.hidden) {
                        if (performance.now() > deadline) throw new Error("Timed out waiting for background refresh completion");
                        await new Promise((resolve) => requestAnimationFrame(resolve));
                    }
                    await new Promise((resolve) => requestAnimationFrame(resolve));
                    return Number(document.getElementById("doodle-viewport")?.getAttribute("data-zoom"));
                } finally {
                    window.fetch = origFetch;
                }
            })()
        `,
    }, cdpSession);
    await sendCdp("Runtime.evaluate", {
        awaitPromise: true,
        returnByValue: true,
        expression: `
            (async () => {
                while (!window.__noodleBgRefreshReady) {
                    await new Promise((r) => requestAnimationFrame(r));
                }
                delete window.__noodleBgRefreshReady;
                return true;
            })()
        `,
    }, cdpSession);
    server.broadcastEvent({ type: "refresh" });
    const bgRefreshRes = await bgRefreshObserverPromise;
    assert.equal(bgRefreshRes.exceptionDetails, undefined);
    assert.equal(bgRefreshRes.result.value, 1.25);

    // Step 3: Navigate to Markdown Doc, verify layout returns to 700px, select passage -> floating pill -> Add to chat -> server state + header chip -> clear!
    const selectionStep1 = await sendCdp("Runtime.evaluate", {
        awaitPromise: true,
        returnByValue: true,
        expression: `
            (async () => {
                const waitFor = async (predicate, label = "selection condition") => {
                    const deadline = performance.now() + 5000;
                    while (!predicate()) {
                        if (performance.now() > deadline) {
                            throw new Error(\`Timed out waiting for \${label}\`);
                        }
                        await new Promise((resolve) => requestAnimationFrame(resolve));
                    }
                };

                document.querySelector(\`#sidebar-pages-group [data-select-id="${specDocId}"]\`).click();
                await waitFor(() => document.querySelector(".doc-title")?.textContent === "Handoff Spec" && document.getElementById("sync-status")?.hidden, "Spec doc load");

                const containerCs = window.getComputedStyle(document.getElementById("content-container"));
                const strong = document.querySelector(".markdown-body strong");
                const range = document.createRange();
                range.selectNodeContents(strong);
                const sel = window.getSelection();
                sel.removeAllRanges();
                sel.addRange(range);

                const pill = document.getElementById("selection-handoff-pill");
                await waitFor(() => pill && !pill.hidden, "floating selection pill visible");
                const pillRect = pill.getBoundingClientRect();
                const strongRect = strong.getBoundingClientRect();
                const pillVisibleAboveOrNearSelection = pillRect.width > 60 && pillRect.height > 20 && Math.abs(pillRect.bottom - strongRect.top) < 40;

                // Verify entering edit mode via seamless click-to-edit hides the selection pill and selecting inside .is-editing never shows it.
                document.querySelector(".doc-title").click();
                await waitFor(() => Boolean(document.getElementById("wysiwyg-editor-surface")), "enter edit mode");
                const editSurface = document.getElementById("wysiwyg-editor-surface");
                const editStrong = editSurface.querySelector("strong");
                const editRange = document.createRange();
                editRange.selectNodeContents(editStrong);
                sel.removeAllRanges();
                sel.addRange(editRange);
                await new Promise((resolve) => requestAnimationFrame(resolve));
                const hiddenDuringEdit = pill.hidden;
                document.getElementById("cancel-edit-btn").click();
                await waitFor(() => !document.getElementById("wysiwyg-editor-surface"), "exit edit mode");

                // Re-select in read mode, test fallback Copy Markdown quote when navigator.clipboard.writeText rejects, then click "Add to chat"
                const readStrong = document.querySelector(".markdown-body strong");
                const readRange = document.createRange();
                readRange.selectNodeContents(readStrong);
                sel.removeAllRanges();
                sel.addRange(range);
                sel.removeAllRanges();
                sel.addRange(readRange);
                await waitFor(() => !pill.hidden, "pill visible again in read mode");

                const origClipboardWrite = navigator.clipboard?.writeText;
                if (navigator.clipboard) {
                    navigator.clipboard.writeText = async () => { throw new Error("Denied in webview"); };
                }
                const origExecCommand = document.execCommand;
                document.execCommand = (cmd) => cmd === "copy" ? true : origExecCommand.call(document, cmd);
                try {
                    document.getElementById("selection-copy-quote-btn").click();
                    await waitFor(() => document.getElementById("selection-copy-quote-btn")?.classList.contains("is-copied"), "copy fallback confirmation");
                } finally {
                    document.execCommand = origExecCommand;
                    if (navigator.clipboard && origClipboardWrite) {
                        navigator.clipboard.writeText = origClipboardWrite;
                    }
                }
                const fallbackCopyPreservedPillAndRange = !pill.hidden && sel.toString() === "auto-populate the chat context";

                document.getElementById("selection-add-to-chat-btn").click();
                const chip = document.getElementById("header-selection-chip");
                await waitFor(() => chip && !chip.hidden && document.getElementById("sync-status")?.hidden, "header chip attached");

                // Ensure native selection is collapsed/cleared and CSS Custom Highlight persists!
                sel.removeAllRanges();
                const readHighlightText = () => {
                    const hl = window.CSS?.highlights?.get?.("noodle-selected-passage");
                    if (!hl || hl.size === 0) return null;
                    return [...hl].map((r) => r.toString()).join("");
                };
                const highlightAfterAttach = readHighlightText();

                // Verify highlight persists across background refresh!
                document.getElementById("refresh-btn").click();
                await waitFor(() => document.getElementById("sync-status")?.hidden, "refresh after attach");
                const highlightAfterRefresh = readHighlightText();

                return {
                    restoredMaxWidth: containerCs.maxWidth,
                    pillVisibleAboveOrNearSelection,
                    hiddenDuringEdit,
                    fallbackCopyPreservedPillAndRange,
                    pillHiddenAfterAttach: pill.hidden,
                    chipLabel: document.getElementById("header-selection-chip-label")?.textContent,
                    highlightAfterAttach,
                    highlightAfterRefresh,
                };
            })()
        `,
    }, cdpSession);

    assert.equal(selectionStep1.exceptionDetails, undefined);
    const s1 = selectionStep1.result.value;
    assert.equal(s1.restoredMaxWidth, "700px");
    assert.equal(s1.pillVisibleAboveOrNearSelection, true);
    assert.equal(s1.hiddenDuringEdit, true);
    assert.equal(s1.fallbackCopyPreservedPillAndRange, true);
    assert.equal(s1.pillHiddenAfterAttach, true);
    assert.equal(s1.chipLabel, 'Selected: "auto-populate the chat context"');
    assert.equal(s1.highlightAfterAttach, "auto-populate the chat context");
    assert.equal(s1.highlightAfterRefresh, "auto-populate the chat context");

    const targetAfterAttach = await waitForServerTarget((tgt) => Boolean(tgt?.selectedPassage));
    assert.deepEqual(targetAfterAttach.selectedPassage, {
        quote: "auto-populate the chat context",
        prefix: "itecture\n\nPrefix context before ",
        suffix: " and suffix context after.",
    });

    // Click the header chip clear button (×) and verify UI chip, CSS.highlights, and server selectedPassage all clear!
    const clearedServerPromise = waitForServerTarget((tgt) => tgt?.locator?.document_id === specDocId && !tgt?.selectedPassage);
    const selectionStep2 = await sendCdp("Runtime.evaluate", {
        awaitPromise: true,
        returnByValue: true,
        expression: `
            (async () => {
                const chip = document.getElementById("header-selection-chip");
                document.getElementById("clear-selection-chip-btn").click();
                const deadline = performance.now() + 5000;
                while (!chip.hidden) {
                    if (performance.now() > deadline) throw new Error("Timed out waiting for chip clear");
                    await new Promise((resolve) => requestAnimationFrame(resolve));
                }
                return {
                    chipHidden: chip.hidden,
                    hasHighlight: Boolean(window.CSS?.highlights?.has?.("noodle-selected-passage")),
                };
            })()
        `,
    }, cdpSession);

    assert.equal(selectionStep2.exceptionDetails, undefined);
    assert.equal(selectionStep2.result.value.chipHidden, true);
    assert.equal(selectionStep2.result.value.hasHighlight, false);
    const clearedTarget = await clearedServerPromise;
    assert.equal(clearedTarget.selectedPassage, undefined);
    assert.equal(clearedTarget.locator.document_id, specDocId);

    // Also verify selecting text inside a Decision detail view attaches selectedPassage to the decision target!
    const decisionAttachPromise = waitForServerTarget((tgt) => tgt?.activeSelection?.kind === "decision" && Boolean(tgt?.selectedPassage));
    const decisionSelectionStep = await sendCdp("Runtime.evaluate", {
        awaitPromise: true,
        returnByValue: true,
        expression: `
            (async () => {
                const waitFor = async (predicate, label) => {
                    const deadline = performance.now() + 5000;
                    while (!predicate()) {
                        if (performance.now() > deadline) throw new Error(\`Timed out waiting for \${label}\`);
                        await new Promise((resolve) => requestAnimationFrame(resolve));
                    }
                };
                document.getElementById("nav-decisions-btn").click();
                await waitFor(() => document.querySelector('button.feed-card[data-select-kind="decision"]'), "decisions list");
                document.querySelector('button.feed-card[data-select-kind="decision"]').click();
                await waitFor(() => document.querySelector(".doc-title")?.textContent === "Sandbox Policy" && document.getElementById("sync-status")?.hidden, "decision detail");

                const p = document.querySelector(".markdown-body p");
                const range = document.createRange();
                range.selectNodeContents(p);
                const sel = window.getSelection();
                sel.removeAllRanges();
                sel.addRange(range);

                const pill = document.getElementById("selection-handoff-pill");
                await waitFor(() => !pill.hidden, "decision selection pill");
                document.getElementById("selection-add-to-chat-btn").click();
                await waitFor(() => !document.getElementById("header-selection-chip").hidden, "decision header chip");
                return document.getElementById("header-selection-chip-label").textContent;
            })()
        `,
    }, cdpSession);
    assert.equal(decisionSelectionStep.exceptionDetails, undefined);
    assert.match(decisionSelectionStep.result.value, /^Selected: "Keep allow-scripts without allow…"/);
    const decisionTarget = await decisionAttachPromise;
    assert.equal(decisionTarget.readTool, "noodle_get_decision");
    assert.deepEqual(decisionTarget.selectedPassage, {
        quote: "Keep allow-scripts without allow-same-origin.",
        prefix: "",
        suffix: "",
    });
});

test("fetchDecision fetches sub-decisions?has_markdown=true and renders Opened/Reopened/Decided vocabulary, N entries, and unified blank slates", async () => {
    const decisionId = "12345678-1234-4321-8765-123456789abc";
    const apiRequests = [];
    let subDecisionsStatus = 200;
    let subDecisionsHeaders = {};

    const client = createNoodleApiClient({
        authResolver: { resolveToken: async () => "dec-token-xyz" },
        fetchImpl: async (url, options) => {
            const parsed = new URL(url);
            apiRequests.push({ method: options.method || "GET", pathAndQuery: `${parsed.pathname}${parsed.search}` });
            if (parsed.pathname === `/orgs/example-org/workstreams/42/decisions/${decisionId}`) {
                return new Response(JSON.stringify({
                    id: decisionId,
                    title: "Cache Eviction Strategy",
                    status: "pending",
                    owner: { login: "juliekang" },
                    author: { login: "arirose" },
                    target_date: "2026-12-20",
                    markdown: "Initial proposal: use **LRU** across regional nodes.",
                }), { status: 200, headers: { "Content-Type": "application/json" } });
            }
            if (parsed.pathname === `/orgs/example-org/workstreams/42/decisions/${decisionId}/sub-decisions`) {
                assert.equal(parsed.searchParams.get("has_markdown"), "true");
                if (subDecisionsStatus !== 200) {
                    return new Response("Unavailable", { status: subDecisionsStatus, headers: subDecisionsHeaders });
                }
                return new Response(JSON.stringify([
                    { id: "entry-reopen", kind: "reopen", title: "Memory pressure under burst load", author: { login: "evi-liu" }, created_at: "2026-12-09T14:00:00Z", markdown: "Reopening after **OOM spikes**." },
                    { id: "entry-resolve", kind: "resolution", title: "Ship LRU first", author: { login: "juliekang" }, created_at: "2026-12-08T10:00:00Z", markdown: "Approved LRU with `256MB` cap." },
                    { id: "entry-update", kind: "update", title: "Untitled update", author: { login: "hubot" }, created_at: "2026-12-10T09:30:00Z", markdown: "Added **W-TinyLFU** benchmarks." },
                ]), { status: 200, headers: { "Content-Type": "application/json" } });
            }
            return new Response("Not found", { status: 404 });
        },
    });

    const orgTarget = resolveDocContext(noodleUrl);
    const result = await client.fetchDecision(orgTarget, decisionId);
    assert.equal(result.entries.length, 3);
    assert.deepEqual(apiRequests, [
        { method: "GET", pathAndQuery: "/users/example-org" },
        { method: "GET", pathAndQuery: `/orgs/example-org/workstreams/42/decisions/${decisionId}` },
        { method: "GET", pathAndQuery: `/orgs/example-org/workstreams/42/decisions/${decisionId}/sub-decisions?has_markdown=true` },
    ]);

    assert.equal(decisionStatusLabel("pending", false), "Opened");
    assert.equal(decisionStatusLabel("pending", true), "Reopened");
    assert.equal(decisionStatusLabel("resolved", false), "Decided");
    assert.equal(renderDecisionStatusBadge("pending", { reopened: true }), '<span class="status-badge status-pending">Reopened</span>');
    assert.equal(isReopenedDecision(result.decision, [{ id: "1", kind: "resolution" }, { id: "2", kind: "reopen" }, { id: "3", kind: "update" }]), true);
    assert.equal(isReopenedDecision(result.decision, [
        { id: "newest", kind: "reopen", createdAt: "2026-12-09T14:00:00Z" },
        { id: "older", kind: "resolution", createdAt: "2026-12-08T10:00:00Z" },
    ]), true);
    const camelSortedHtml = renderDecisionDetailHtml(
        { ...result.decision, markdown: "- [ ] Opening task" },
        [
            { id: "newest", kind: "reopen", createdAt: "2026-12-09T14:00:00Z", markdown: "- [x] Later task" },
            { id: "older", kind: "resolution", createdAt: "2026-12-08T10:00:00Z", markdown: "- [ ] Earlier task" },
        ],
    );
    assert.ok(camelSortedHtml.indexOf('data-entry-id="older"') < camelSortedHtml.indexOf('data-entry-id="newest"'));
    assert.match(camelSortedHtml, /id="task-item-label-0"/);
    assert.match(camelSortedHtml, /id="decision-entry-0-task-0"/);
    assert.match(camelSortedHtml, /id="decision-entry-1-task-0"/);
    assert.equal(isReopenedDecision({ id: decisionId, status: "pending", latest_status_entry: { id: "entry-reopen" } }), true);
    assert.equal(isReopenedDecision({ id: decisionId, status: "pending", latest_status_entry: { id: decisionId } }), false);
    assert.equal(normalizeDecisionEntryKind("resolution"), "resolution");
    assert.equal(formatDecisionEntryTransition("reopen").badgeLabel, "Reopened");

    const detailHtml = renderDecisionDetailHtml(result.decision, result.entries);
    assert.match(detailHtml, /<header class="doc-header">[\s\S]*?status-badge status-pending">Reopened<\/span>/);
    const resolveIdx = detailHtml.indexOf('data-entry-id="entry-resolve"');
    const reopenIdx = detailHtml.indexOf('data-entry-id="entry-reopen"');
    const updateIdx = detailHtml.indexOf('data-entry-id="entry-update"');
    assert.ok(resolveIdx > -1 && reopenIdx > resolveIdx && updateIdx > reopenIdx);
    assert.match(detailHtml, /@juliekang[\s\S]*?recorded a decision[\s\S]*?status-resolved">Decided<\/span>[\s\S]*?<code>256MB<\/code>/);
    assert.match(detailHtml, /@evi-liu[\s\S]*?reopened this decision[\s\S]*?status-pending">Reopened<\/span>[\s\S]*?<strong>OOM spikes<\/strong>/);
    assert.doesNotMatch(detailHtml, /Untitled update/);
    assert.match(detailHtml, /@hubot[\s\S]*?added an update[\s\S]*?<strong>W-TinyLFU<\/strong>/);

    subDecisionsStatus = 403;
    subDecisionsHeaders = {};
    assert.deepEqual((await client.fetchDecision(orgTarget, decisionId)).entries, []);

    for (const [status, headers] of [
        [403, { "X-RateLimit-Remaining": "0" }],
        [503, {}],
    ]) {
        subDecisionsStatus = status;
        subDecisionsHeaders = headers;
        const degradedDecision = await client.fetchDecision(orgTarget, decisionId);
        assert.equal(degradedDecision.entries, null);
        assert.equal(degradedDecision.sub_decisions, null);
    }
    assert.match(
        renderDecisionDetailHtml(result.decision, null),
        /class="error-banner"[\s\S]*?Decision entries are temporarily unavailable\./,
    );

    assert.equal(formatDecisionEntriesSummary({ sub_decision_count: 0 }), "");
    assert.equal(formatDecisionEntriesSummary({ sub_decision_count: 1 }), "2 entries");
    assert.equal(formatDecisionEntriesSummary({ subDecisionCount: 3 }), "4 entries");
    const listHtml = renderDecisionsListHtml({
        decisions: [
            { id: "d-open", title: "Fresh Question", status: "pending", sub_decision_count: 0 },
            { id: "d-reopen", title: "Revisited Question", status: "pending", sub_decision_count: 3, latest_status_entry: { id: "sub-reopen-9" } },
            { id: "d-decided", title: "Final Call", status: "resolved", sub_decision_count: 1 },
        ],
    });
    assert.match(listHtml, /data-select-id="d-open"[\s\S]*?>Opened<\/span>/);
    assert.doesNotMatch(listHtml, /1 entries|0 sub-decision/);
    assert.match(listHtml, /data-select-id="d-reopen"[\s\S]*?>Reopened<\/span>[\s\S]*?>4 entries<\/span>/);
    assert.match(listHtml, /data-select-id="d-decided"[\s\S]*?>Decided<\/span>[\s\S]*?>2 entries<\/span>/);

    assert.match(renderDecisionsListHtml({ decisions: [] }), /class="blank-slate"[\s\S]*?<h2 class="blank-slate-title">No decisions yet<\/h2>/);
    assert.match(renderUpdatesListHtml({ statusUpdates: [] }), /class="blank-slate"[\s\S]*?<p class="blank-slate-title">No updates yet<\/p>/);
    assert.match(renderSectionViewHtml({ section: { id: "sec-1", title: "Roadmap", markdown: "Overview." }, overview: { docs: [] } }), /class="blank-slate is-outlined section-empty-pages"[\s\S]*?<h2 class="blank-slate-title">Build your section<\/h2>/);
    assert.match(renderBlankSlateHtml({ title: "Custom", outlined: true }), /class="blank-slate is-outlined"/);
});

test("Doodle multi-line tspan wrapping, clamping, and opaque/text shape contrast rules work deterministically", () => {
    assert.ok(estimateDoodleTextWidth("WWWW", 12, 500) > estimateDoodleTextWidth("iiii", 12, 500));
    const wrapped = wrapDoodleLabelLines("Phase 1\nAuthentication & Session Token Validation Service", { maxWidthPx: 110, maxHeightPx: 90, fontSize: 12 });
    assert.equal(wrapped[0], "Phase 1");
    assert.ok(wrapped.length >= 3);
    for (const line of wrapped) assert.ok(estimateDoodleTextWidth(line, 12, 500) <= 110.5);

    const clamped = wrapDoodleLabelLines("supercalifragilisticexpialidocious_microservice_endpoint_handler_v2", { maxWidthPx: 90, maxHeightPx: 32, fontSize: 12, lineHeight: 16 });
    assert.equal(clamped.length, 2);
    assert.match(clamped[1], /…$/);

    const boardHtml = renderDoodleHtml({
        shapes: [
            { id: "dark-sec", kind: "section", label: "Core Backend Services & Storage Cluster", box: { x: 0, y: 0, width: 220, height: 300 }, fill: "#1e293b" },
            { id: "opaque-rect-in-dark-sec", kind: "rectangle", label: "Multi-word Authentication Gateway Service", box: { x: 20, y: 60, width: 130, height: 70 } },
            { id: "opaque-sticky-in-dark-sec", kind: "sticky", label: "Follow up on token rotation", box: { x: 20, y: 150, width: 130, height: 70 } },
            { id: "text-in-dark-sec", kind: "text", label: "Internal VPC boundary", box: { x: 30, y: 240, width: 140, height: 36 } },
            { id: "text-outside-with-fill-prop", kind: "text", fill: "#1e293b", label: "Canvas callout note\nSecond line", box: { x: 300, y: 60, width: 150, height: 50 } },
            { id: "diamond-wrap", kind: "diamond", fill: "#1e293b", label: "Token signature valid?", box: { x: 300, y: 150, width: 140, height: 100 } },
        ],
        connectors: [],
    });

    assert.match(boardHtml, /data-shape-id="dark-sec"[\s\S]*?<text x="110" y="20"[^>]*fill="#f0f6fc"[^>]*><tspan x="110" dy="0">/);
    assert.match(boardHtml, /data-shape-id="opaque-rect-in-dark-sec"[\s\S]*?fill="var\(--bg-default\)"[\s\S]*?<text[^>]*fill="var\(--fg-default\)"[^>]*><tspan[^>]*>Multi-word<\/tspan><tspan/);
    assert.match(boardHtml, /data-shape-id="opaque-sticky-in-dark-sec"[\s\S]*?<rect[^>]*fill="var\(--bg-default\)"\s*\/>[\s\S]*?fill="var\(--bg-attention-subtle\)"[\s\S]*?<text[^>]*fill="var\(--fg-default\)"/);
    assert.match(boardHtml, /data-shape-id="text-in-dark-sec"[\s\S]*?<text[^>]*fill="#f0f6fc"/);
    assert.match(boardHtml, /data-shape-id="text-outside-with-fill-prop"[\s\S]*?<text[^>]*fill="var\(--fg-default\)"[^>]*><tspan[^>]*>Canvas callout note<\/tspan><tspan[^>]*>Second line<\/tspan><\/text>/);
    assert.match(boardHtml, /data-shape-id="diamond-wrap"[\s\S]*?<text[^>]*fill="#f0f6fc"[^>]*><tspan/);
});

test("shared /api/* route dispatcher enforces methods, Content-Type, doc-metadata rename, expectedTargetUrl guards, and focus refresh throttling", async (t) => {
    assert.equal(focusRefreshCooldownMs, 2000);
    let fakeNow = 10_000;
    let idle = true;
    let hidden = false;
    let refreshCount = 0;
    const focusCtrl = createFocusRefreshController({
        isIdle: () => idle,
        isDocumentHidden: () => hidden,
        onRefresh: () => { refreshCount++; },
        now: () => fakeNow,
    });
    assert.equal(focusCtrl.onWindowFocus(), false);
    focusCtrl.markRefreshCompleted();
    fakeNow += 1999;
    assert.equal(focusCtrl.onWindowFocus(), false);
    fakeNow += 1;
    idle = false;
    assert.equal(focusCtrl.onWindowFocus(), false);
    idle = true;
    hidden = true;
    assert.equal(focusCtrl.onVisibilityChange(), false);
    hidden = false;
    assert.equal(focusCtrl.onVisibilityChange(), true);
    assert.equal(refreshCount, 1);

    const mutatedEvents = [];
    const activeTargetUpdates = [];
    const server = await startNoodleCanvasServer({
        initialTarget: resolveDocContext(docUrl),
        apiClient: {
            updateNoodleDocTitle: async (_target, id, { title }) => ({ id, title: title.trim() }),
            starDoc: async (_target, id) => ({ starred_document_ids: [id] }),
        },
        onActiveTargetChanged: (tgt) => activeTargetUpdates.push(tgt),
        onNoodleMutated: (tgt) => mutatedEvents.push(tgt.url),
    });
    t.after(() => server.close());

    const staleUrl = "https://noodles.github.com/example-org/999";
    const authHeaders = { [canvasTokenHeader]: server.token, "Content-Type": "application/json" };

    // 404 for removed/unknown routes, 405 for unsupported method, 415 for missing JSON Content-Type
    assert.equal((await fetch(`${server.origin}/api/sections/sec-1`, { method: "PATCH", headers: authHeaders, body: "{}" })).status, 404);
    assert.equal((await fetch(`${server.origin}/api/doc-metadata`, { method: "POST", headers: authHeaders, body: "{}" })).status, 405);
    assert.equal((await fetch(`${server.origin}/api/doc-metadata`, { method: "PATCH", headers: { [canvasTokenHeader]: server.token }, body: "{}" })).status, 415);

    // 409 expectedTargetUrl guard on /api/doc-metadata and /api/starred-docs
    assert.equal((await fetch(`${server.origin}/api/doc-metadata`, {
        method: "PATCH",
        headers: authHeaders,
        body: JSON.stringify({ id: "12345678-1234-1234-1234-123456789abc", title: "Stale", expectedTargetUrl: staleUrl }),
    })).status, 409);
    assert.equal((await fetch(`${server.origin}/api/starred-docs/doc-1?expectedTargetUrl=${encodeURIComponent(staleUrl)}`, {
        method: "PUT",
        headers: { [canvasTokenHeader]: server.token },
    })).status, 409);

    // Valid /api/doc-metadata rename updates activeSelection title and emits mutation callback
    const renameRes = await fetch(`${server.origin}/api/doc-metadata`, {
        method: "PATCH",
        headers: authHeaders,
        body: JSON.stringify({ id: "12345678-1234-1234-1234-123456789abc", title: "  Streamlined Spec  ", expectedTargetUrl: docUrl }),
    });
    assert.equal(renameRes.status, 200);
    assert.equal((await renameRes.json()).document.title, "Streamlined Spec");
    assert.equal(activeTargetUpdates.at(-1)?.activeSelection?.title, "Streamlined Spec");
    assert.equal(mutatedEvents.length, 1);
});

test("headless Chromium verifies thin transparent scrollbar, 16x16 +/... icons, 16px Starred spacing, flat context/more menus, inline rename, decision timeline, Doodle wrapping, and focus auto-refresh", async (t) => {
    const chromeBin = await resolveBrowserBinary();
    if (!chromeBin || typeof WebSocket !== "function") {
        t.skip("Chromium binary or WebSocket unavailable");
        return;
    }

    const overviewDocId = "00000000-0000-4000-8000-000000000001";
    const pageDocId = "11111111-1111-4111-8111-111111111111";
    const doodleDocId = "22222222-2222-4222-8222-222222222222";
    const secId = "33333333-3333-4333-8333-333333333333";
    const decisionId = "66666666-6666-4666-8666-666666666666";

    let overviewFetchCount = 0;
    const recordedMutations = [];
    const stateStore = {
        starredIds: [pageDocId],
        docs: [
            { id: pageDocId, type: "document", title: "API Spec", parent_id: null, position: 0 },
            { id: doodleDocId, type: "corkboard", title: "Auth Flow", parent_id: null, position: 1 },
            { id: secId, type: "section", title: "Core Infra", status: "planned", color: "blue", position: 2 },
        ],
        docBodies: new Map([
            [overviewDocId, {
                id: overviewDocId,
                title: "Polish Noodle",
                markdown: [
                    "# Welcome",
                    "",
                    "- [ ] Level 0 task with a deliberately long multi-word description that wraps cleanly onto a second visual line inside the document container without spilling underneath the checkbox",
                    "  - [x] Level 1 nested task",
                    "    - [ ] Level 2 nested task",
                    "      - [ ] Level 3 nested task",
                ].join("\n"),
                base_sequence: "1",
            }],
            [pageDocId, { id: pageDocId, title: "API Spec", markdown: Array.from({ length: 24 }, (_, idx) => `## Paragraph ${idx + 1}\n\nInitial spec line ${idx + 1}.`).join("\n\n"), base_sequence: "10" }],
            [secId, { id: secId, type: "section", title: "Core Infra", markdown: "", base_sequence: "2" }],
        ]),
    };

    let decisionEntriesUnavailable = false;
    const coldDecisionId = "99999999-8888-4777-8666-555555555555";
    const server = await startNoodleCanvasServer({
        initialTarget: resolveDocContext(noodleUrl),
        apiClient: {
            fetchNoodleOverview: async () => {
                overviewFetchCount++;
                return {
                    owner: "example-org",
                    number: 42,
                    ownerType: "organization",
                    noodle: { id: "noodle-polish-42", number: 42, title: "Polish Noodle", overview_document_id: overviewDocId, html_url: "https://noodles.github.com/example-org/42" },
                    docs: stateStore.docs.map((d) => ({ ...d })),
                    decisions: [
                        { id: decisionId, title: "Scrollbar Styling", status: "pending", sub_decision_count: 2, latest_status_entry: { id: "sub-2" }, author: { login: "evi-liu" } },
                        ...(decisionEntriesUnavailable
                            ? [{ id: coldDecisionId, title: "Rate-Limited Decision", status: "pending", sub_decision_count: 1, author: { login: "arirose" } }]
                            : []),
                    ],
                    statusUpdates: [],
                    agentParticipations: [],
                    starred_document_ids: [...stateStore.starredIds],
                };
            },
            fetchDoc: async (_target, id, pageType) => {
                if (pageType === "corkboard" || pageType === "doodle") {
                    return {
                        kind: "doodle",
                        document: {
                            id,
                            title: "Auth Flow",
                            shapes: [
                                { id: "sec-dark", kind: "section", label: "Protected Edge Zone", box: { x: 0, y: 0, width: 260, height: 220 }, fill: "#1e293b" },
                                { id: "rect-default", kind: "rectangle", label: "Session Token Verifier Service", box: { x: 30, y: 50, width: 120, height: 70 } },
                                { id: "text-note", kind: "text", fill: "#1e293b", label: "Public ingress traffic", box: { x: 320, y: 70, width: 120, height: 40 } },
                            ],
                            connectors: [],
                        },
                    };
                }
                return { kind: pageType === "section" ? "section" : "document", document: { ...(stateStore.docBodies.get(id) || { id, title: "Doc", markdown: "", base_sequence: "1" }) } };
            },
            fetchDecision: async (_target, id) => ({
                kind: "decision",
                decision: {
                    id,
                    title: id === coldDecisionId ? "Rate-Limited Decision" : "Scrollbar Styling",
                    status: "pending",
                    author: { login: "evi-liu" },
                    markdown: "Initial question about scrollbar track.",
                },
                entries: decisionEntriesUnavailable
                    ? null
                    : [
                        { id: "sub-1", kind: "resolution", title: "Adopt thin scrollbars", author: { login: "juliekang" }, created_at: "2026-12-09T10:00:00Z", markdown: "Resolved." },
                        { id: "sub-2", kind: "reopen", title: "Verify dark mode thumb", author: { login: "arirose" }, created_at: "2026-12-10T11:00:00Z", markdown: "Reopened to verify scrollbar track in dark mode." },
                    ],
            }),
            fetchAgentParticipations: async () => ({ agentParticipations: [] }),
            starDoc: async (_target, id) => {
                recordedMutations.push({ op: "star", id });
                if (!stateStore.starredIds.includes(id)) stateStore.starredIds.push(id);
                return { starred_document_ids: [...stateStore.starredIds] };
            },
            unstarDoc: async (_target, id) => {
                recordedMutations.push({ op: "unstar", id });
                stateStore.starredIds = stateStore.starredIds.filter((x) => x !== id);
                return { starred_document_ids: [...stateStore.starredIds] };
            },
            updateNoodleDocTitle: async (_target, id, { title }) => {
                recordedMutations.push({ op: "rename", id, title });
                const row = stateStore.docs.find((d) => d.id === id);
                if (row) row.title = title;
                const body = stateStore.docBodies.get(id);
                if (body) body.title = title;
                return { id, title };
            },
            createDoc: async (_target, opts) => {
                const created = { id: "77777777-7777-4777-8777-777777777777", type: "document", title: opts.title || "Untitled", parent_id: opts.parent_document_id || null, position: 99 };
                recordedMutations.push({ op: "createDoc", parent_id: created.parent_id });
                stateStore.docs.push(created);
                stateStore.docBodies.set(created.id, { ...created, markdown: "", base_sequence: "1" });
                return created;
            },
        },
    });
    t.after(() => server.close());

    const { sendCdp, sessionId } = await openHeadlessChromiumPage(t, chromeBin, server.url);
    await sendCdp("Emulation.setDeviceMetricsOverride", { width: 1100, height: 720, deviceScaleFactor: 1, mobile: false }, sessionId);

    // Phase A + B: Scrollbar (light & dark), 16x16 +/... icons, 16px Starred spacing, Decisions timeline, BlankSlate, and Doodle wrapping/contrast
    const uiChecks = await sendCdp("Runtime.evaluate", {
        awaitPromise: true,
        returnByValue: true,
        expression: `
            (async () => {
                const waitFor = async (pred, label) => {
                    const deadline = performance.now() + 5000;
                    while (!pred()) {
                        if (performance.now() > deadline) throw new Error("Timed out waiting for " + label);
                        await new Promise((r) => requestAnimationFrame(r));
                    }
                };
                await waitFor(() => document.getElementById("create-root-page-btn") && document.getElementById("sync-status")?.hidden, "initial load");

                const sidebarNav = document.getElementById("sidebar-nav");
                const lightCs = window.getComputedStyle(sidebarNav);
                const lightScrollbar = [lightCs.scrollbarWidth, lightCs.scrollbarColor];
                document.documentElement.setAttribute("data-color-mode", "dark");
                const darkCs = window.getComputedStyle(sidebarNav);
                const darkScrollbar = [darkCs.scrollbarWidth, darkCs.scrollbarColor];
                document.documentElement.removeAttribute("data-color-mode");

                const rootPlusBtn = document.getElementById("create-root-page-btn");
                const rootPlusRect = rootPlusBtn.getBoundingClientRect();
                const rootPlusSvgRect = rootPlusBtn.querySelector("svg").getBoundingClientRect();
                const rowAddSvgRect = document.querySelector(".nav-row-add-btn svg").getBoundingClientRect();
                const rowMoreSvgRect = document.querySelector(".nav-row-more-btn svg").getBoundingClientRect();
                const starredToPagesGap = Math.round(
                    document.getElementById("sidebar-pages-group").getBoundingClientRect().top -
                    document.getElementById("sidebar-starred-group").getBoundingClientRect().bottom,
                );

                // Sidebar resize clamp at 200px (never enters compact-rail)
                const sidebarEl = document.getElementById("sidebar");
                const resizerEl = document.getElementById("sidebar-resizer");
                resizerEl.dispatchEvent(new PointerEvent("pointerdown", { button: 0, clientX: 240, bubbles: true }));
                window.dispatchEvent(new PointerEvent("pointermove", { clientX: 40, bubbles: true }));
                window.dispatchEvent(new PointerEvent("pointerup", { clientX: 40, bubbles: true }));
                const clampedSidebarState = {
                    cssVar: document.documentElement.style.getPropertyValue("--sidebar-width"),
                    width: Math.round(sidebarEl.getBoundingClientRect().width),
                    ariaNow: resizerEl.getAttribute("aria-valuenow"),
                    hasCompactRail: sidebarEl.classList.contains("compact-rail"),
                };
                resizerEl.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));

                // Nested task-list 24px step offsets, multi-line hanging indent, & WYSIWYG round-trip
                const mdBody = document.querySelector(".markdown-body");
                const mdLeft = Math.round(mdBody.getBoundingClientRect().left);
                const taskCheckboxOffsets = [...mdBody.querySelectorAll("input.task-list-item-checkbox")]
                    .map((cb) => Math.round(cb.getBoundingClientRect().left) - mdLeft);
                const lineRects = [...document.getElementById("task-item-label-0").getClientRects()];
                const taskWrappedLineOffsets = lineRects.slice(0, 2).map((r) => Math.round(r.left) - mdLeft);

                document.querySelector(".doc-title").click();
                await waitFor(() => Boolean(document.getElementById("wysiwyg-editor-surface")), "enter overview edit");
                const editorSurface = document.getElementById("wysiwyg-editor-surface");
                const editorCb0 = editorSurface.querySelector("input.task-list-item-checkbox");
                editorCb0.checked = true;
                editorCb0.dispatchEvent(new Event("change", { bubbles: true }));
                const { serializeEditableDomToMarkdown } = await import("/assets/viewer-editor.mjs");
                const wysiwygRoundTripMd = serializeEditableDomToMarkdown(editorSurface.innerHTML);
                document.getElementById("cancel-edit-btn").click();
                await waitFor(() => !document.getElementById("wysiwyg-editor-surface"), "cancel overview edit");

                document.getElementById("nav-decisions-btn").click();
                await waitFor(() => document.querySelector('button.feed-card[data-select-kind="decision"]'), "decisions list");
                const card = document.querySelector('button.feed-card[data-select-kind="decision"]');
                const listBadgeText = card.querySelector(".status-badge")?.textContent;
                const listEntriesText = card.querySelector(".decision-entries-count")?.textContent;
                card.click();
                await waitFor(() => document.querySelectorAll(".decision-timeline-entry").length === 2, "decision timeline");
                const detailHeaderBadge = document.querySelector(".decision-article .doc-meta .status-badge")?.textContent;
                const timelineBadges = [...document.querySelectorAll(".decision-entry-header .status-badge")].map((el) => el.textContent.trim());
                const { resolveBestPassageRangeInContainers } = await import("/assets/viewer-app.mjs");
                const bestTimelineRange = resolveBestPassageRangeInContainers(
                    document.querySelectorAll(".markdown-body"),
                    { quote: "scrollbar track", prefix: "verify ", suffix: " in dark mode." },
                    document,
                );
                const bestPassageEntryId = bestTimelineRange?.startContainer?.parentElement?.closest(".decision-timeline-entry")?.getAttribute("data-entry-id") || null;

                document.getElementById("nav-updates-btn").click();
                await waitFor(() => document.querySelector(".blank-slate-title")?.textContent === "No updates yet", "updates blank slate");

                document.querySelector(\`#sidebar-pages-group [data-select-id="${doodleDocId}"]\`).click();
                await waitFor(() => document.getElementById("doodle-svg"), "doodle svg");
                const rectText = document.querySelector('[data-shape-id="rect-default"] text');

                return {
                    lightScrollbar,
                    darkScrollbar,
                    rootPlusBtnSize: [Math.round(rootPlusRect.width), Math.round(rootPlusRect.height)],
                    rootPlusSvgSize: [Math.round(rootPlusSvgRect.width), Math.round(rootPlusSvgRect.height)],
                    rowAddSvgSize: [Math.round(rowAddSvgRect.width), Math.round(rowAddSvgRect.height)],
                    rowMoreSvgSize: [Math.round(rowMoreSvgRect.width), Math.round(rowMoreSvgRect.height)],
                    starredToPagesGap,
                    clampedSidebarState,
                    taskCheckboxOffsets,
                    taskWrappedLineCount: lineRects.length,
                    taskWrappedLineOffsets,
                    wysiwygRoundTripMd,
                    listBadgeText,
                    listEntriesText,
                    detailHeaderBadge,
                    timelineBadges,
                    bestPassageEntryId,
                    rectTspanCount: rectText?.querySelectorAll("tspan").length || 0,
                    rectFillAttr: rectText?.getAttribute("fill"),
                    outsideTextFillAttr: document.querySelector('[data-shape-id="text-note"] text')?.getAttribute("fill"),
                };
            })()
        `,
    }, sessionId);

    assert.equal(uiChecks.exceptionDetails, undefined);
    const ui = uiChecks.result.value;
    assert.equal(ui.lightScrollbar[0], "thin");
    assert.match(ui.lightScrollbar[1], /rgba\(0,\s*0,\s*0,\s*0\)|transparent/);
    assert.equal(ui.darkScrollbar[0], "thin");
    assert.match(ui.darkScrollbar[1], /rgba\(0,\s*0,\s*0,\s*0\)|transparent/);
    assert.deepEqual(ui.rootPlusBtnSize, [28, 28]);
    assert.deepEqual(ui.rootPlusSvgSize, [16, 16]);
    assert.deepEqual(ui.rowAddSvgSize, [16, 16]);
    assert.deepEqual(ui.rowMoreSvgSize, [16, 16]);
    assert.equal(ui.starredToPagesGap, 16);
    assert.deepEqual(ui.clampedSidebarState, {
        cssVar: "200px",
        width: 200,
        ariaNow: "200",
        hasCompactRail: false,
    });
    assert.deepEqual(ui.taskCheckboxOffsets, [0, 24, 48, 72]);
    assert.ok(ui.taskWrappedLineCount >= 2);
    assert.deepEqual(ui.taskWrappedLineOffsets, [24, 24]);
    assert.match(ui.wysiwygRoundTripMd, /^- \[x\] Level 0 task[\s\S]*\n  - \[x\] Level 1 nested task\n    - \[ \] Level 2 nested task\n      - \[ \] Level 3 nested task/m);
    assert.equal(ui.listBadgeText, "Reopened");
    assert.equal(ui.listEntriesText, "3 entries");
    assert.equal(ui.detailHeaderBadge, "Reopened");
    assert.deepEqual(ui.timelineBadges, ["Decided", "Reopened"]);
    assert.equal(ui.bestPassageEntryId, "sub-2");
    assert.ok(ui.rectTspanCount >= 2);
    assert.equal(ui.rectFillAttr, "var(--fg-default)");
    assert.equal(ui.outsideTextFillAttr, "var(--fg-default)");

    // Phase C: Flat contextmenu + "..." menu for Page & Section rows (Unstar, Rename Escape + Enter, Section Rename & Add page)
    const menuCheck = await sendCdp("Runtime.evaluate", {
        awaitPromise: true,
        returnByValue: true,
        expression: `
            (async () => {
                const waitFor = async (pred, label) => {
                    const deadline = performance.now() + 5000;
                    while (!pred()) {
                        if (performance.now() > deadline) throw new Error("Timed out waiting for " + label);
                        await new Promise((r) => requestAnimationFrame(r));
                    }
                };
                const menu = document.getElementById("sidebar-context-menu");

                // 1. Right-click Starred row -> Remove from Starred
                document.querySelector(\`[data-starred-item][data-select-id="${pageDocId}"]\`)
                    .dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 60, clientY: 140 }));
                await waitFor(() => !menu.hidden, "starred contextmenu open");
                const pageActions = [...menu.querySelectorAll("[data-menu-action]")].map((b) => b.textContent.trim());
                menu.querySelector('[data-menu-action="toggle-star"]').click();
                await waitFor(() => !document.getElementById("sidebar-starred-group"), "starred group removed");

                // 2. Page "..." -> Rename -> Escape cancels -> Rename -> Enter commits
                document.querySelector(\`[data-row-menu-kind="doc"][data-row-menu-id="${pageDocId}"]\`).click();
                await waitFor(() => !menu.hidden, "page more menu open");
                menu.querySelector('[data-menu-action="rename"]').click();
                await waitFor(() => Boolean(document.getElementById("sidebar-inline-rename-input")), "page rename input");
                const cancelInput = document.getElementById("sidebar-inline-rename-input");
                cancelInput.value = "Aborted";
                cancelInput.dispatchEvent(new Event("input", { bubbles: true }));
                cancelInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
                await waitFor(() => !document.getElementById("sidebar-inline-rename-input"), "escape cancelled");
                const titleAfterCancel = document.querySelector(\`#sidebar-pages-group [data-select-id="${pageDocId}"] .nav-item-title\`)?.textContent;

                document.querySelector(\`[data-row-menu-kind="doc"][data-row-menu-id="${pageDocId}"]\`).click();
                await waitFor(() => !menu.hidden, "reopen page menu");
                menu.querySelector('[data-menu-action="rename"]').click();
                await waitFor(() => Boolean(document.getElementById("sidebar-inline-rename-input")), "page rename input 2");
                const saveInput = document.getElementById("sidebar-inline-rename-input");
                saveInput.value = "API Spec v2";
                saveInput.dispatchEvent(new Event("input", { bubbles: true }));
                saveInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true, cancelable: true }));
                saveInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", isComposing: true, bubbles: true, cancelable: true }));
                const imeKeptInputOpen = Boolean(document.getElementById("sidebar-inline-rename-input"));
                saveInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
                await waitFor(() => document.querySelector(\`#sidebar-pages-group [data-select-id="${pageDocId}"] .nav-item-title\`)?.textContent === "API Spec v2" && document.getElementById("sync-status")?.hidden, "page rename saved");

                // 3. Right-click Section row -> flat menu items -> Rename section -> Add page in section
                document.querySelector(\`[data-section-row-id="${secId}"]\`)
                    .dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 80, clientY: 240 }));
                await waitFor(() => !menu.hidden, "section contextmenu open");
                const sectionActions = [...menu.querySelectorAll("[data-menu-action]")].map((b) => b.textContent.trim());
                menu.querySelector('[data-menu-action="rename"]').click();
                await waitFor(() => Boolean(document.getElementById("sidebar-inline-rename-input")), "section rename input");
                const secInput = document.getElementById("sidebar-inline-rename-input");
                secInput.value = "Core Platform";
                secInput.dispatchEvent(new Event("input", { bubbles: true }));
                secInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
                await waitFor(() => document.querySelector(\`[data-section-row-id="${secId}"] .nav-section-title\`)?.textContent === "Core Platform" && document.getElementById("sync-status")?.hidden, "section rename saved");

                document.querySelector(\`[data-row-menu-kind="section"][data-row-menu-id="${secId}"]\`).click();
                await waitFor(() => !menu.hidden, "section more menu open");
                menu.querySelector('[data-menu-action="add-page"]').click();
                await waitFor(() => document.querySelector('#sidebar-pages-group [data-select-id="77777777-7777-4777-8777-777777777777"]') && document.getElementById("sync-status")?.hidden, "child page created in section");

                // 4. Copy link restores focus to trigger; pointer-clicking another sidebar action while renaming succeeds on first click
                const secMoreBtn = document.querySelector(\`[data-row-menu-kind="section"][data-row-menu-id="${secId}"]\`);
                secMoreBtn.click();
                await waitFor(() => !menu.hidden, "section menu for copy link");
                menu.querySelector('[data-menu-action="copy-link"]').click();
                await waitFor(() => menu.hidden, "copy-link closed menu");
                const copyLinkRestoredTrigger = document.activeElement?.getAttribute("data-row-menu-id") === "${secId}";

                document.querySelector(\`[data-row-menu-kind="doc"][data-row-menu-id="${pageDocId}"]\`).click();
                await waitFor(() => !menu.hidden, "page menu before intra-sidebar click");
                menu.querySelector('[data-menu-action="rename"]').click();
                await waitFor(() => Boolean(document.getElementById("sidebar-inline-rename-input")), "rename input active");
                const activeRenameInput = document.getElementById("sidebar-inline-rename-input");
                const targetSectionMore = document.querySelector(\`[data-row-menu-kind="section"][data-row-menu-id="${secId}"]\`);
                targetSectionMore.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
                activeRenameInput.blur();
                targetSectionMore.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
                targetSectionMore.click();
                await waitFor(() => !menu.hidden && !document.getElementById("sidebar-inline-rename-input"), "first click opened section menu while cancelling rename");
                closeMenu: {
                    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
                }
                await waitFor(() => menu.hidden, "section menu closed");

                return { pageActions, sectionActions, titleAfterCancel, copyLinkRestoredTrigger, imeKeptInputOpen };
            })()
        `,
    }, sessionId);

    assert.equal(menuCheck.exceptionDetails, undefined);
    assert.deepEqual(menuCheck.result.value, {
        pageActions: ["Remove from Starred", "Rename", "Add subpage", "Copy link", "Open in browser"],
        sectionActions: ["Rename", "Add page", "Copy link", "Open in browser"],
        titleAfterCancel: "API Spec",
        copyLinkRestoredTrigger: true,
        imeKeptInputOpen: true,
    });
    assert.deepEqual(recordedMutations, [
        { op: "unstar", id: pageDocId },
        { op: "rename", id: pageDocId, title: "API Spec v2" },
        { op: "rename", id: secId, title: "Core Platform" },
        { op: "createDoc", parent_id: secId },
    ]);

    // Phase D: Throttled focus & visibilitychange auto-refresh (skips within 2000ms, while editing, or while menu open; preserves scrollTop when idle)
    const selectSpecStep = await sendCdp("Runtime.evaluate", {
        awaitPromise: true,
        returnByValue: true,
        expression: `
            (async () => {
                const waitFor = async (pred) => {
                    const deadline = performance.now() + 5000;
                    while (!pred()) {
                        if (performance.now() > deadline) throw new Error("timeout");
                        await new Promise((r) => requestAnimationFrame(r));
                    }
                };
                document.querySelector(\`#sidebar-pages-group [data-select-id="${pageDocId}"]\`).click();
                await waitFor(() => document.querySelector(".doc-title")?.textContent === "API Spec v2" && document.getElementById("sync-status")?.hidden);
                const mainPane = document.getElementById("main-pane");
                mainPane.scrollTop = 260;
                return mainPane.scrollTop;
            })()
        `,
    }, sessionId);
    const savedScrollTop = selectSpecStep.result.value;
    assert.ok(savedScrollTop > 100);

    stateStore.docBodies.set(pageDocId, {
        id: pageDocId,
        title: "API Spec v2",
        markdown: Array.from({ length: 24 }, (_, idx) => `## Paragraph ${idx + 1}\n\nExternally updated spec line ${idx + 1}.`).join("\n\n"),
        base_sequence: "11",
    });
    const countBeforeFocus = overviewFetchCount;

    const focusGuardsAndIdleRefresh = await sendCdp("Runtime.evaluate", {
        awaitPromise: true,
        returnByValue: true,
        expression: `
            (async () => {
                const waitFor = async (pred, label) => {
                    const deadline = performance.now() + 5000;
                    while (!pred()) {
                        if (performance.now() > deadline) throw new Error("Timed out waiting for " + label);
                        await new Promise((r) => requestAnimationFrame(r));
                    }
                };
                // 1. Immediate focus (< 2000ms) is throttled
                window.dispatchEvent(new Event("focus"));
                await new Promise((r) => requestAnimationFrame(r));
                const throttledSkipped = !document.querySelector(".markdown-body")?.textContent?.includes("Externally updated");

                // 2. Editing skips focus refresh even after +3000ms and disables sidebar Rename for the edited doc
                document.querySelector(".doc-title").click();
                await waitFor(() => Boolean(document.getElementById("wysiwyg-editor-surface")), "enter edit");
                const menu = document.getElementById("sidebar-context-menu");
                document.querySelector(\`[data-row-menu-kind="doc"][data-row-menu-id="${pageDocId}"]\`).click();
                await waitFor(() => !menu.hidden, "menu open while editing");
                const renameDisabledWhileEditing = menu.querySelector('[data-menu-action="rename"]')?.disabled === true;
                document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
                await waitFor(() => menu.hidden, "close menu while editing");
                const realNow = Date.now;
                Date.now = () => realNow() + 3000;
                try {
                    window.dispatchEvent(new Event("focus"));
                    await new Promise((r) => requestAnimationFrame(r));
                } finally {
                    Date.now = realNow;
                }
                document.getElementById("cancel-edit-btn").click();
                await waitFor(() => !document.getElementById("wysiwyg-editor-surface"), "cancel edit");

                // 3. Open sidebar menu skips focus/visibility refresh
                document.querySelector(\`[data-row-menu-kind="doc"][data-row-menu-id="${pageDocId}"]\`).click();
                await waitFor(() => !menu.hidden, "menu open");
                Date.now = () => realNow() + 3000;
                try {
                    window.dispatchEvent(new Event("focus"));
                    document.dispatchEvent(new Event("visibilitychange"));
                    await new Promise((r) => requestAnimationFrame(r));
                } finally {
                    Date.now = realNow;
                }
                document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
                await waitFor(() => menu.hidden, "menu closed");
                const busySkipped = !document.querySelector(".markdown-body")?.textContent?.includes("Externally updated");

                // 4. Idle focus after +3000ms refreshes in place while preserving scrollTop!
                document.getElementById("main-pane").scrollTop = ${savedScrollTop};
                Date.now = () => realNow() + 3000;
                try {
                    window.dispatchEvent(new Event("focus"));
                    await waitFor(() => document.querySelector(".markdown-body")?.textContent?.includes("Externally updated spec line 1."), "idle focus refresh");
                } finally {
                    Date.now = realNow;
                }
                return {
                    throttledSkipped,
                    busySkipped,
                    renameDisabledWhileEditing,
                    scrollTopAfterRefresh: document.getElementById("main-pane").scrollTop,
                };
            })()
        `,
    }, sessionId);

    assert.equal(focusGuardsAndIdleRefresh.exceptionDetails, undefined);
    assert.deepEqual(focusGuardsAndIdleRefresh.result.value, {
        throttledSkipped: true,
        busySkipped: true,
        renameDisabledWhileEditing: true,
        scrollTopAfterRefresh: savedScrollTop,
    });
    assert.equal(overviewFetchCount, countBeforeFocus + 1);

    // Phase E: Rate-limited / unavailable sub-decisions preserve already-loaded timeline entries on refresh and show unavailable banner + Error sync status on cold open.
    decisionEntriesUnavailable = true;
    const degradedDecisionCheck = await sendCdp("Runtime.evaluate", {
        awaitPromise: true,
        returnByValue: true,
        expression: `
            (async () => {
                const waitFor = async (pred, label) => {
                    const deadline = performance.now() + 5000;
                    while (!pred()) {
                        if (performance.now() > deadline) throw new Error("Timed out waiting for " + label);
                        await new Promise((r) => requestAnimationFrame(r));
                    }
                };
                document.getElementById("nav-decisions-btn").click();
                await waitFor(() => document.querySelector(\`button.feed-card[data-select-id="${decisionId}"]\`), "decisions list");
                document.querySelector(\`button.feed-card[data-select-id="${decisionId}"]\`).click();
                await waitFor(
                    () => document.querySelectorAll(".decision-timeline-entry").length === 2 &&
                        !document.getElementById("sync-status")?.hidden &&
                        document.getElementById("sync-label")?.textContent === "Error",
                    "cached timeline preserved with Error sync status",
                );
                document.getElementById("refresh-btn").click();
                await waitFor(
                    () => document.querySelectorAll(".decision-timeline-entry").length === 2 &&
                        !document.getElementById("sync-status")?.hidden &&
                        document.getElementById("sync-label")?.textContent === "Error",
                    "refresh keeps cached timeline and Error sync status",
                );
                document.getElementById("nav-decisions-btn").click();
                await waitFor(() => document.querySelector(\`button.feed-card[data-select-id="${coldDecisionId}"]\`), "cold decision card");
                document.querySelector(\`button.feed-card[data-select-id="${coldDecisionId}"]\`).click();
                await waitFor(
                    () => document.querySelector(".decision-timeline .error-banner")?.textContent?.includes("temporarily unavailable") &&
                        !document.getElementById("sync-status")?.hidden &&
                        document.getElementById("sync-label")?.textContent === "Error",
                    "cold decision shows unavailable banner and Error sync status",
                );
                return {
                    syncHidden: document.getElementById("sync-status").hidden,
                    syncLabel: document.getElementById("sync-label").textContent,
                    bannerText: document.querySelector(".decision-timeline .error-banner")?.textContent?.trim() || "",
                };
            })()
        `,
    }, sessionId);
    assert.equal(degradedDecisionCheck.exceptionDetails, undefined);
    assert.equal(degradedDecisionCheck.result.value.syncHidden, false);
    assert.equal(degradedDecisionCheck.result.value.syncLabel, "Error");
    assert.match(degradedDecisionCheck.result.value.bannerText, /Decision entries are temporarily unavailable\./);
});

test("noodles.github.com URLs are required and preserved across REST coordinates, active selections, and viewer links", async (t) => {
    const acmeTarget = resolveDocContext("https://noodles.github.com/acme/1");
    const docId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const secId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

    assert.equal(acmeTarget.noodleUrl, "https://noodles.github.com/acme/1");
    assert.deepEqual(extractTargetCoordinates(acmeTarget), {
        owner: "acme",
        number: 1,
        documentId: undefined,
    });
    assert.deepEqual(extractTargetCoordinates({ locator: { url: "https://noodles.github.com/octo-org/1", document_id: docId } }), {
        owner: "octo-org",
        number: 1,
        documentId: docId,
    });
    for (const invalidTarget of [
        null,
        {},
        { noodleUrl: "https://github.com/planning-tracking/noodles/acme/1" },
        { noodleUrl: "https://github.com/orgs/acme/planning/workstreams/1" },
        { locator: { url: "https://github.com/planning-tracking/noodles/acme/1" } },
        { noodleUrl: "https://evil.example/acme/1" },
        { noodleUrl: "https://user@noodles.github.com/acme/1" },
        { noodleUrl: "https://noodles.github.com/acme/9007199254740992" },
    ]) {
        assert.throws(() => extractTargetCoordinates(invalidTarget), (err) => {
            assert.ok(err instanceof NoodleApiError);
            assert.equal(err.status, 400);
            return true;
        });
    }

    const docSelectionTarget = buildActiveTarget(acmeTarget, { kind: "doc", id: docId, pageType: "document", title: "Spec" });
    assert.equal(docSelectionTarget.noodleUrl, "https://noodles.github.com/acme/1");
    assert.equal(docSelectionTarget.url, `https://noodles.github.com/acme/1/documents/${docId}`);
    assert.deepEqual(docSelectionTarget.locator, { url: "https://noodles.github.com/acme/1", document_id: docId });

    const decisionSelectionTarget = buildActiveTarget(acmeTarget, { kind: "decision", id: "dec-1", title: "API" });
    assert.equal(decisionSelectionTarget.noodleUrl, "https://noodles.github.com/acme/1");
    assert.deepEqual(decisionSelectionTarget.locator, { url: "https://noodles.github.com/acme/1", decision_id: "dec-1" });

    assert.equal(
        resolveNoodleWebUrl({ noodle: { id: "n1", title: "Roadmap" }, noodleUrl: "https://noodles.github.com/acme/1/" }),
        "https://noodles.github.com/acme/1",
    );
    assert.equal(
        resolveNoodleWebUrl({
            noodle: { html_url: "https://github.com/planning-tracking/noodles/acme/1" },
            noodleUrl: "https://noodles.github.com/acme/1",
        }),
        "https://noodles.github.com/acme/1",
    );
    assert.equal(
        resolveNoodleWebUrl({
            noodle: { html_url: "https://noodles.github.com/octo-org/1" },
        }, { documentId: docId }),
        `https://noodles.github.com/octo-org/1/documents/${docId}`,
    );
    assert.equal(
        resolveNoodleWebUrl({ noodle: { html_url: "" }, noodleUrl: "https://noodles.github.com/acme/1?view=list#top" }, { documentId: docId }),
        `https://noodles.github.com/acme/1/documents/${docId}`,
    );
    assert.equal(
        resolveNoodleWebUrl({ noodle: { html_url: "javascript:alert(1)" }, noodleUrl: "https://noodles.github.com/acme/1" }),
        "https://noodles.github.com/acme/1",
    );
    assert.equal(resolveNoodleWebUrl(null), "https://noodles.github.com");

    const server = await startNoodleCanvasServer({
        initialTarget: resolveDocContext(`https://noodles.github.com/acme/1/documents/${docId}`),
        apiClient: {
            fetchNoodleOverview: async () => ({
                owner: "acme",
                number: 1,
                ownerType: "organization",
                // Omit Noodle html_url and supply a non-noodles Doc html_url to verify header and sidebar links stay on noodles.github.com.
                noodle: {
                    id: "noodle-acme-1",
                    number: 1,
                    title: "Acme Plan",
                    overview_document_id: null,
                },
                docs: [
                    {
                        id: docId,
                        type: "document",
                        title: "Architecture",
                        parent_id: null,
                        position: 0,
                        html_url: `https://github.com/planning-tracking/noodles/acme/1/documents/${docId}`,
                    },
                    { id: secId, type: "section", title: "Rollout", parent_id: null, position: 1 },
                ],
                decisions: [{ id: "dec-1", title: "Storage Engine", status: "pending" }],
                statusUpdates: [],
                agentParticipations: [],
                starred_document_ids: [],
            }),
            fetchDoc: async (_target, id, pageType) => ({
                kind: pageType === "section" ? "section" : "document",
                document: { id, title: id === secId ? "Rollout" : "Architecture", markdown: "# Content", base_sequence: "1" },
            }),
            fetchDecision: async (_target, id) => ({
                kind: "decision",
                decision: { id, title: "Storage Engine", status: "pending", markdown: "Details." },
                entries: [],
            }),
            fetchAgentParticipations: async () => ({ agentParticipations: [] }),
        },
    });
    t.after(() => server.close());

    const parsedUrl = new URL(server.url);
    const token = new URLSearchParams(parsedUrl.hash.slice(1)).get("token");

    const okOverview = await (await fetch(`${server.origin}/api/noodle`, {
        headers: { [canvasTokenHeader]: token },
    })).json();
    assert.equal(okOverview.noodleUrl, "https://noodles.github.com/acme/1");
    assert.equal(okOverview.targetUrl, `https://noodles.github.com/acme/1/documents/${docId}`);

    const chromeBin = await resolveBrowserBinary();
    if (!chromeBin || typeof WebSocket !== "function") {
        return;
    }

    const { sendCdp, sessionId } = await openHeadlessChromiumPage(t, chromeBin, server.url);
    const loadedHrefsCheck = await sendCdp("Runtime.evaluate", {
        awaitPromise: true,
        returnByValue: true,
        expression: `
            (async () => {
                const waitFor = async (pred, label) => {
                    const deadline = performance.now() + 5000;
                    while (!pred()) {
                        if (performance.now() > deadline) throw new Error("Timed out waiting for " + label);
                        await new Promise((r) => requestAnimationFrame(r));
                    }
                };
                await waitFor(() => document.querySelector(".doc-title")?.textContent === "Architecture" && document.getElementById("sync-status")?.hidden, "doc view");
                const docHref = document.getElementById("external-link")?.getAttribute("href");

                let sidebarOpenUrl = null;
                const origOpen = window.open;
                window.open = (targetUrl) => {
                    sidebarOpenUrl = targetUrl;
                    return null;
                };
                try {
                    document.querySelector(\`[data-row-menu-kind="doc"][data-row-menu-id="${docId}"]\`).click();
                    const menu = document.getElementById("sidebar-context-menu");
                    await waitFor(() => !menu.hidden, "doc sidebar menu");
                    menu.querySelector('[data-menu-action="open-browser"]').click();
                } finally {
                    window.open = origOpen;
                }

                document.getElementById("noodle-home-btn").click();
                await waitFor(() => document.querySelector(".doc-title")?.textContent === "Acme Plan" && document.getElementById("sync-status")?.hidden, "home view");
                const homeHref = document.getElementById("external-link")?.getAttribute("href");

                document.querySelector('[data-select-kind="section"]').click();
                await waitFor(() => document.querySelector(".doc-title")?.textContent === "Rollout" && document.getElementById("sync-status")?.hidden, "section view");
                const sectionHref = document.getElementById("external-link")?.getAttribute("href");

                document.getElementById("nav-decisions-btn").click();
                await waitFor(() => document.querySelector(".doc-title")?.textContent === "Decisions", "decisions list");
                const decisionsHref = document.getElementById("external-link")?.getAttribute("href");

                return { docHref, sidebarOpenUrl, homeHref, sectionHref, decisionsHref };
            })()
        `,
    }, sessionId);
    assert.equal(loadedHrefsCheck.exceptionDetails, undefined);
    assert.deepEqual(loadedHrefsCheck.result.value, {
        docHref: `https://noodles.github.com/acme/1/documents/${docId}`,
        sidebarOpenUrl: `https://noodles.github.com/acme/1/documents/${docId}`,
        homeHref: "https://noodles.github.com/acme/1",
        sectionHref: `https://noodles.github.com/acme/1/documents/${secId}`,
        decisionsHref: "https://noodles.github.com/acme/1",
    });
});
