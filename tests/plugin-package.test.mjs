import assert from "node:assert/strict";
import { exec as execShell, execFile } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import test from "node:test";
import { checkPluginVersions, setPluginVersion } from "../scripts/plugin-version.mjs";

const exec = promisify(execFile);
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const canvasManifest = "com.github.copilot/extensions/noodle-doc/manifest.json";

async function readJSON(path) {
    return JSON.parse(await readFile(join(root, path), "utf8"));
}

test("plugin manifests expose the skill, Canvas, and hosted MCP server", async () => {
    const portable = await readJSON("plugin.json");
    const claude = await readJSON(".claude-plugin/plugin.json");
    assert.equal(portable.$schema, "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json");
    assert.equal(portable.logo, "assets/logo.svg");
    const logoSvg = await readFile(join(root, "assets/logo.svg"), "utf8");
    assert.match(logoSvg, /<svg[^>]*viewBox="0 0 24 24"/);
    assert.match(logoSvg, /M1 5\.50025C3\.5 11\.5 4 2\.00047 8\.955 4\.09083/);
    assert.deepEqual(portable.extensions["com.github.copilot"].extensions, ["./com.github.copilot/extensions"]);
    assert.equal("mcpServers" in portable, false);
    assert.equal("skills" in portable, false);
    assert.equal(claude.skills, "./skills/");
    assert.equal(claude.mcpServers, "./mcp/claude.mcp.json");
    const remote = {
        type: "streamable-http",
        url: "https://api.githubcopilot.com/mcp/x/noodles",
    };
    assert.deepEqual(await readJSON("mcp.json"), {
        $schema: "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json",
        mcpServers: { "noodles-remote": remote },
    });
    assert.deepEqual(await readJSON(claude.mcpServers), {
        mcpServers: {
            "noodles-remote": {
                ...remote,
                type: "http",
                headersHelper: "node mcp/claude-headers-helper.mjs",
            },
        },
    });
});

test("Claude headers helper runs the configured command with GITHUB_PAT", async () => {
    const config = await readJSON("mcp/claude.mcp.json");
    const { stdout } = await promisify(execShell)(config.mcpServers["noodles-remote"].headersHelper, {
        cwd: root,
        env: { ...process.env, GITHUB_PAT: "test-pat" },
    });
    assert.deepEqual(JSON.parse(stdout), { Authorization: "Bearer test-pat" });
});

test("Claude headers helper falls back to gh and rejects an empty or failed lookup", {
    skip: process.platform === "win32",
}, async (t) => {
    const directory = await mkdtemp(join(tmpdir(), "noodles-auth-test-"));
    t.after(() => rm(directory, { recursive: true, force: true }));
    await writeFile(join(directory, "gh"), `#!/bin/sh
[ "$*" = "auth token --hostname github.com" ] || exit 2
case "$GH_RESULT" in
    valid) printf 'test-gh-token\\n' ;;
    empty) printf '  \\n' ;;
    failed) printf 'test-partial-output\\n'; exit 1 ;;
esac
`, { mode: 0o700 });
    const run = (pat, ghResult) => exec(process.execPath, ["mcp/claude-headers-helper.mjs"], {
        cwd: root,
        env: { ...process.env, PATH: directory, GITHUB_PAT: pat, GH_RESULT: ghResult },
    });
    assert.deepEqual(JSON.parse((await run("test-pat", "valid")).stdout), { Authorization: "Bearer test-pat" });
    assert.deepEqual(JSON.parse((await run("", "valid")).stdout), { Authorization: "Bearer test-gh-token" });
    for (const result of ["empty", "failed"]) {
        await assert.rejects(run("", result), { code: 1, stdout: "", stderr: /Noodles MCP: Set GITHUB_PAT/ });
    }
});

test("Claude headers helper exits without writing a header if gh is missing", async (t) => {
    const directory = await mkdtemp(join(tmpdir(), "noodles-auth-no-gh-"));
    t.after(() => rm(directory, { recursive: true, force: true }));
    await assert.rejects(exec(process.execPath, ["mcp/claude-headers-helper.mjs"], {
        cwd: root,
        env: { ...process.env, PATH: directory, GITHUB_PAT: "" },
    }), { code: 1, stdout: "", stderr: /Noodles MCP: Set GITHUB_PAT/ });
});

test("marketplaces resolve to the plugin root with matching versions", async () => {
    const version = await checkPluginVersions(root);
    for (const [path, source] of [
        [".github/plugin/marketplace.json", "."],
        [".claude-plugin/marketplace.json", "./"],
    ]) {
        const marketplace = await readJSON(path);
        assert.equal(marketplace.name, "github-noodles");
        assert.equal(marketplace.plugins.length, 1);
        assert.equal(marketplace.plugins[0].name, "noodles");
        assert.equal(marketplace.plugins[0].source, source);
        assert.equal(marketplace.plugins[0].version, version);
    }
});

async function copyVersionManifests(directory) {
    for (const path of [
        "plugin.json",
        ".claude-plugin/plugin.json",
        ".github/plugin/marketplace.json",
        ".claude-plugin/marketplace.json",
        canvasManifest,
    ]) {
        const destination = join(directory, path);
        await mkdir(dirname(destination), { recursive: true });
        await writeFile(destination, await readFile(join(root, path)));
    }
}

test("version updates keep every plugin manifest in lockstep", async (t) => {
    const directory = await mkdtemp(join(tmpdir(), "noodles-version-test-"));
    t.after(() => rm(directory, { recursive: true, force: true }));
    await copyVersionManifests(directory);
    for (const version of ["0.0.0", "10.20.30"]) {
        await setPluginVersion(version, directory);
        assert.equal(await checkPluginVersions(directory), version);
        assert.equal(JSON.parse(await readFile(join(directory, canvasManifest), "utf8")).version, version);
    }
    for (const version of ["v9.8.7", "00.1.1", "0.01.1", "1.0.01"]) {
        await assert.rejects(setPluginVersion(version, directory), /MAJOR\.MINOR\.PATCH/);
    }
});

test("release packaging is architecture-neutral and complete", async (t) => {
    const output = await mkdtemp(join(tmpdir(), "noodles-package-test-"));
    const caller = await mkdtemp(join(tmpdir(), "noodles-package-caller-"));
    t.after(() => rm(output, { recursive: true, force: true }));
    t.after(() => rm(caller, { recursive: true, force: true }));
    await copyVersionManifests(caller);
    await setPluginVersion("9.9.9", caller);
    const version = await checkPluginVersions(root);
    const bundle = `noodles-plugin_${version}`;
    // Rebuilding into the same directory must drop files removed since the last build.
    await exec("zip", ["-q", join(output, `${bundle}.zip`), "plugin.json"], { cwd: caller });
    await exec(join(root, "scripts/package-plugin.sh"), [output], { cwd: caller });
    await assert.rejects(stat(join(output, "noodles-plugin_9.9.9.tar.gz")), { code: "ENOENT" });
    const { stdout: tarListing } = await exec("tar", ["-tzf", join(output, `${bundle}.tar.gz`)]);
    const { stdout: zipListing } = await exec("unzip", ["-Z1", join(output, `${bundle}.zip`)]);

    const files = (listing) => listing.trim().split("\n").filter((path) => !path.endsWith("/")).sort();
    assert.deepEqual(files(zipListing), files(tarListing));
    assert.deepEqual(files(tarListing), [
        "LICENSE", "README.md", "assets/logo.svg", "docs/pi.md", "plugin.json", "mcp.json",
        "mcp/claude.mcp.json", "mcp/claude-headers-helper.mjs",
        ".claude-plugin/plugin.json", ".claude-plugin/marketplace.json", ".github/plugin/marketplace.json",
        "skills/noodles/SKILL.md",
        ...(await readdir(join(root, "skills/noodles/reference"))).map((name) => `skills/noodles/reference/${name}`),
        "com.github.copilot/extensions/noodle-doc/manifest.json",
        "com.github.copilot/extensions/noodle-doc/Fraunces-variable.woff2",
        "com.github.copilot/extensions/noodle-doc/OFL.txt",
        "com.github.copilot/extensions/noodle-doc/viewer.css",
        ...["extension", "canvas", "doc-context", "target-store", "github-auth", "noodle-api", "http-server", "viewer-html", "viewer-app", "viewer-editor", "markdown-render"].map((name) =>
            `com.github.copilot/extensions/noodle-doc/${name}.mjs`),
    ].map((path) => `${bundle}/${path}`).sort());
    for (const path of ["mcp.json", "mcp/claude.mcp.json"]) {
        const { stdout } = await exec("tar", ["-xOzf", join(output, `${bundle}.tar.gz`), `${bundle}/${path}`]);
        assert.deepEqual(JSON.parse(stdout), await readJSON(path));
        const { stdout: zipped } = await exec("unzip", ["-p", join(output, `${bundle}.zip`), `${bundle}/${path}`]);
        assert.deepEqual(JSON.parse(zipped), await readJSON(path));
    }

    const checksums = await readFile(join(output, "checksums.txt"), "utf8");
    assert.match(checksums, new RegExp(`${bundle}\\.tar\\.gz`));
    assert.match(checksums, new RegExp(`${bundle}\\.zip`));
});

test("the skill links to each packaged reference", async () => {
    const directory = join(root, "skills/noodles");
    const skill = await readFile(join(directory, "SKILL.md"), "utf8");
    const links = [...skill.matchAll(/\]\(reference\/([^#)]+)(?:#[^)]+)?\)/g)];
    assert.deepEqual(new Set(links.map(([, name]) => name)), new Set(await readdir(join(directory, "reference"))));
});
