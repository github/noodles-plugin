import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import test from "node:test";

const exec = promisify(execFile);
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

async function fixture(t) {
    const directory = await mkdtemp(join(tmpdir(), "noodles-setup-"));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const bin = join(directory, "bin");
    const home = join(directory, "home");
    await mkdir(bin);
    await mkdir(home);
    for (const name of ["sh", "awk", "grep", "mktemp", "unzip", "tar", "gzip", "find",
        "mkdir", "cp", "chmod", "rm", "dirname", "stat", "id", "ls", "cat", "cmp", "mv"]) {
        const { stdout } = await exec("sh", ["-c", `command -v ${name}`]);
        await symlink(stdout.trim(), join(bin, name));
    }
    const { stdout: checksumPath } = await exec("sh", ["-c", "command -v sha256sum || command -v shasum"]);
    await symlink(checksumPath.trim(), join(bin, checksumPath.trim().endsWith("/shasum") ? "shasum" : "sha256sum"));
    const env = {
        ...process.env,
        PATH: bin,
        HOME: home,
        CODEX_HOME: join(home, ".codex"),
        FIXTURES: directory,
        TEST_OS: "Darwin",
        TEST_ARCH: "arm64",
        OS: "",
        GH_TOKEN: "",
        GITHUB_TOKEN: "",
    };
    const command = async (name, body) => writeFile(join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o700 });
    await command("uname", '[ "$1" = -s ] && echo "$TEST_OS" || echo "$TEST_ARCH"');
    await command("curl", `
case "$*" in *releases/latest*) echo https://github.com/cli/cli/releases/tag/v1.2.3; exit;; esac
while [ "$#" -gt 0 ]; do
  case "$1" in https:*) source="\${1##*/}";; -o) shift; destination="$1";; esac
  shift
done
cp "$FIXTURES/$source" "$destination"
`);
    return { directory, bin, home, env, command };
}

test("GitHub CLI installer uses existing gh, Homebrew, or winget without downloading", async (t) => {
    for (const [name, os, expected] of [
        ["gh", "Darwin", "gh version 2.81.0"],
        ["brew", "Darwin", "install gh"],
        ["winget", "MINGW64_NT", "install --id GitHub.cli --exact"],
    ]) {
        await t.test(name, async (t) => {
            const f = await fixture(t);
            await f.command(name, name === "gh" ? "echo 'gh version 2.81.0'" :
                `case "$1" in list) exit 1;; esac; printf '%s\\n' "$*"`);
            const { stdout } = await exec("sh", [join(root, "setup/install-gh.sh")], {
                env: { ...f.env, TEST_OS: os },
            });
            assert.match(stdout, new RegExp(expected));
        });
    }
});

test("GitHub CLI binary downloads select OS and architecture and verify checksums", async (t) => {
    for (const [os, arch, platform, cpu] of [
        ["Darwin", "arm64", "macOS", "arm64"],
        ["Darwin", "x86_64", "macOS", "amd64"],
        ["Linux", "aarch64", "linux", "arm64"],
        ["Linux", "x86_64", "linux", "amd64"],
        ["MINGW64_NT", "AMD64", "windows", "amd64"],
        ["MINGW64_NT", "ARM64", "windows", "arm64"],
    ]) {
        await t.test(`${os} ${arch}`, async (t) => {
            const f = await fixture(t);
            if (platform === "macOS") {
                await rm(join(f.bin, "sha256sum"), { force: true });
                if (!(await stat(join(f.bin, "shasum")).catch(() => null))) {
                    const { stdout } = await exec("sh", ["-c", "command -v shasum"]);
                    await symlink(stdout.trim(), join(f.bin, "shasum"));
                }
                // A broken Homebrew executable must not prevent the binary fallback.
                await f.command("brew", "exit 1");
            }
            const executable = platform === "windows" ? "gh.exe" : "gh";
            await mkdir(join(f.directory, "release", "bin"), { recursive: true });
            await writeFile(join(f.directory, "release", "bin", executable),
                "#!/bin/sh\necho 'gh version 2.100.0'\n", { mode: 0o700 });
            const archive = `gh_1.2.3_${platform}_${cpu}.${platform === "linux" ? "tar.gz" : "zip"}`;
            if (platform === "linux") {
                await exec("tar", ["-czf", join(f.directory, archive), "release"], { cwd: f.directory });
            } else {
                await exec("zip", ["-qr", join(f.directory, archive), "release"], { cwd: f.directory });
            }
            const hash = createHash("sha256").update(await readFile(join(f.directory, archive))).digest("hex");
            const checksums = join(f.directory, "gh_1.2.3_checksums.txt");
            const run = () => exec("sh", [join(root, "setup/install-gh.sh")], {
                env: { ...f.env, TEST_OS: os, TEST_ARCH: arch },
            });
            await writeFile(checksums, `${"0".repeat(64)}  ${archive}\n`);
            await assert.rejects(run());
            await assert.rejects(stat(join(f.home, ".local/bin", executable)), { code: "ENOENT" });
            await writeFile(checksums, "unrelated entry\n");
            await assert.rejects(run(), /No checksum found/);
            await writeFile(checksums, `${hash}  ${archive}\n`);
            assert.match((await run()).stdout, /gh version 2\.100\.0/);
            await rm(join(f.directory, archive));
            await rm(checksums);
            assert.equal((await run()).stdout.trim(), "gh version 2.100.0");
        });
    }
});

test("old GitHub CLI stops before auth; an approved update uses the package manager", async (t) => {
    const f = await fixture(t);
    await f.command("gh", `[ "$1" = --version ] || exit 55; echo 'gh version 2.80.0'`);
    await f.command("brew", `printf '%s\\n' "$*"`);
    const setup = (script, ...args) => exec("sh", [join(root, `setup/${script}`), ...args], { env: f.env });
    await assert.rejects(setup("gh-auth.sh", "status"), /2\.81\.0 or newer/);
    await assert.rejects(setup("install-gh.sh"), /Approve an update/);
    assert.equal((await setup("install-gh.sh", "--upgrade")).stdout.trim(), "upgrade gh");
    await f.command("gh", `
if [ "$1" = --version ]; then echo 'gh version 2.81.0'; exit; fi
[ "$*" = "auth status --active --hostname github.com --json hosts --jq $9" ] || exit 55
echo 'ready active-account'
`);
    assert.equal((await setup("gh-auth.sh", "status")).stdout.trim(), "ready active-account");
    await assert.rejects(exec("sh", [join(root, "setup/gh-auth.sh"), "status"],
        { env: { ...f.env, GH_TOKEN: "mock_secret" } }), /environment credential is set/);
});

test("GitHub CLI binary update replaces an unsupported user-local install", async (t) => {
    const f = await fixture(t);
    const localBin = join(f.home, ".local/bin");
    await mkdir(localBin, { recursive: true });
    await writeFile(join(localBin, "gh"), "#!/bin/sh\necho 'gh version 2.80.0'\n", { mode: 0o700 });
    await f.command("brew", "case \"$1\" in list) exit 1;; esac; echo unexpected");
    await mkdir(join(f.directory, "release", "bin"), { recursive: true });
    await writeFile(join(f.directory, "release", "bin", "gh"),
        "#!/bin/sh\necho 'gh version 2.100.0'\n", { mode: 0o700 });
    const archive = "gh_1.2.3_macOS_arm64.zip";
    await exec("zip", ["-qr", join(f.directory, archive), "release"], { cwd: f.directory });
    const hash = createHash("sha256").update(await readFile(join(f.directory, archive))).digest("hex");
    await writeFile(join(f.directory, "gh_1.2.3_checksums.txt"), `${hash}  ${archive}\n`);
    const { stdout } = await exec("sh", [join(root, "setup/install-gh.sh"), "--upgrade"], { env: f.env });
    assert.match(stdout, /gh version 2\.100\.0/);
    assert.match(await readFile(join(localBin, "gh"), "utf8"), /2\.100\.0/);
});

test("failed winget upgrade falls back to the verified user-local binary", async (t) => {
    const f = await fixture(t);
    const localBin = join(f.home, ".local/bin");
    await mkdir(localBin, { recursive: true });
    await writeFile(join(localBin, "gh.exe"), "#!/bin/sh\necho 'gh version 2.80.0'\n", { mode: 0o700 });
    await f.command("winget", `
if [ "$1" = --version ]; then echo "winget 1"; exit; fi
exit 1
`);
    await mkdir(join(f.directory, "release", "bin"), { recursive: true });
    await writeFile(join(f.directory, "release", "bin", "gh.exe"),
        "#!/bin/sh\necho 'gh version 2.100.0'\n", { mode: 0o700 });
    const archive = "gh_1.2.3_windows_amd64.zip";
    await exec("zip", ["-qr", join(f.directory, archive), "release"], { cwd: f.directory });
    const hash = createHash("sha256").update(await readFile(join(f.directory, archive))).digest("hex");
    await writeFile(join(f.directory, "gh_1.2.3_checksums.txt"), `${hash}  ${archive}\n`);
    const { stdout } = await exec("sh", [join(root, "setup/install-gh.sh"), "--upgrade"], {
        env: { ...f.env, TEST_OS: "MINGW64_NT", TEST_ARCH: "AMD64" },
    });
    assert.match(stdout, /gh version 2\.100\.0/);
    assert.match(await readFile(join(localBin, "gh.exe"), "utf8"), /2\.100\.0/);
});

test("winget upgrades only a package it reports as installed", async (t) => {
    const f = await fixture(t);
    const localBin = join(f.home, ".local/bin");
    await mkdir(localBin, { recursive: true });
    await writeFile(join(localBin, "gh.exe"), "#!/bin/sh\necho 'gh version 2.80.0'\n", { mode: 0o700 });
    await f.command("winget", `
case "$1" in
  --version) echo "winget 1";;
  list) echo "GitHub CLI GitHub.cli 2.80.0 winget";;
  upgrade) echo "upgrade --id GitHub.cli --exact";;
esac
`);
    const { stdout } = await exec("sh", [join(root, "setup/install-gh.sh"), "--upgrade"], {
        env: { ...f.env, TEST_OS: "MINGW64_NT", TEST_ARCH: "AMD64" },
    });
    assert.match(stdout, /upgrade --id GitHub\.cli --exact/);
});

test("GitHub CLI auth commands ignore inherited HTTP debug settings", async (t) => {
    const f = await fixture(t);
    const marker = join(f.directory, "debug-values");
    await f.command("gh", `
if [ "$1" = --version ]; then echo 'gh version 2.81.0'; exit; fi
printf '%s|%s' "\${GH_DEBUG:-}" "\${DEBUG:-}" > "$DEBUG_MARKER"
`);
    await exec("sh", [join(root, "setup/gh-auth.sh"), "login"], {
        env: { ...f.env, GH_DEBUG: "api", DEBUG: "api", DEBUG_MARKER: marker },
    });
    assert.equal(await readFile(marker, "utf8"), "|");
});

test("GitHub CLI discovery skips an old executable earlier on PATH", async (t) => {
    const f = await fixture(t);
    await f.command("gh", "echo 'gh version 2.80.0'");
    const later = join(f.directory, "later bin");
    await mkdir(later);
    const gh = join(later, "gh");
    await writeFile(gh, "#!/bin/sh\necho 'gh version 2.81.0'\n", { mode: 0o700 });
    const localBin = join(f.home, ".local/bin");
    await mkdir(localBin, { recursive: true });
    await writeFile(join(localBin, "gh"), "#!/bin/sh\necho 'gh version 2.100.0'\n", { mode: 0o700 });
    const { stdout } = await exec("sh", [join(root, "setup/gh-auth.sh"), "executable"], {
        env: { ...f.env, PATH: `${f.bin}:${later}` },
    });
    assert.equal(stdout.trim(), gh);
});

const endpoint = "https://api.githubcopilot.com/mcp/x/noodles";
const noodles = (header = "[mcp_servers.noodles-remote]") => `${header}\nurl = "${endpoint}"\n`;
const other = '[mcp_servers.other]\nurl = "keep"\n';

async function codexFixture(t) {
    const f = await fixture(t);
    f.env.TEST_OS = process.platform === "darwin" ? "Darwin" : "Linux";
    await f.command("codex", `
[ "$*" = "mcp list" ] && [ -f "$CODEX_HOME/config.toml" ] || exit 2
[ "$CODEX_HOME" != "$HOME/.codex" ] || exit 3
[ "\${REJECT_CANDIDATE:-}" != yes ] || { cat "$CODEX_HOME/config.toml" >&2; exit 1; }
`);
    await mkdir(f.env.CODEX_HOME, { mode: 0o700 });
    const file = join(f.env.CODEX_HOME, "config.toml");
    await writeFile(file, "", { mode: 0o600 });
    const run = (action, { token = "", replace = false, env = {} } = {}) => new Promise((resolve, reject) => {
        const args = ["-x", join(root, "setup/codex-config.sh"), action];
        if (replace) args.push("--replace-existing");
        const child = execFile("sh", args, { env: { ...f.env, ...env } }, (error, stdout, stderr) => {
            if (error) reject(Object.assign(error, { stdout, stderr }));
            else resolve({ stdout, stderr });
        });
        child.stdin.end(`${token}\n`);
    });
    return { ...f, file, run };
}

test("Codex registration and token rotation preserve table spelling, headers and tool restrictions", async (t) => {
    const { file, run } = await codexFixture(t);
    const heading = `[ "mcp_servers" . 'noodles-remote' ] # keep this comment`;
    const custom = `disabled_tools = [
  "write", # ] in a comment
  'other#tool',
]
"enabled_tools" = ["read]",
  "list",
]
startup_timeout_sec = 10
`;
    const initial = `${noodles(heading)}${custom}http_headers = { "X-Test" = "value, with comma" }\n${other}`;
    await writeFile(file, initial);
    await run("add-server");
    assert.equal(await readFile(file, "utf8"), initial);
    const token = "github_pat_mock_secret";
    const output = await run("save-token-stdin", { token });
    assert.ok(!`${output.stdout}${output.stderr}`.includes(token));
    const saved = await readFile(file, "utf8");
    assert.equal(saved, initial.replace('"value, with comma" }', `"value, with comma", Authorization = "Bearer ${token}" }`));
    assert.equal((await stat(file)).mode & 0o777, 0o600);
    await assert.rejects(run("save-token-stdin", { token: "next" }), /Confirm replacement/);
    await assert.rejects(run("save-token-stdin", { token: 'bad"token' }), /unexpected format/);
    await assert.rejects(run("save-token-stdin"), /No token was supplied/);
    assert.equal(await readFile(file, "utf8"), saved);
    await run("save-token-stdin", { token: "next", replace: true });
    assert.equal(await readFile(file, "utf8"), saved.replace(token, "next"));
});

test("targeted Codex repair keeps the last entry and refuses unrelated or destructive repairs", async (t) => {
    const { file, run } = await codexFixture(t);
    const last = `${noodles()}http_headers = { Authorization = "Bearer saved" }\ndisabled_tools = [\n  "write",\n]\n`;
    await writeFile(file, `${noodles("[mcp_servers.noodles-remote] # old")}${other}${last}`);
    await run("repair");
    assert.equal(await readFile(file, "utf8"), `${other}${last}`);
    for (const [initial, error] of [
        [`${other}${other}${last}`, /No duplicate noodles-remote/],
        [`${noodles()}disabled_tools = ["write"]\n${last}`, /custom settings/],
        [`${noodles()}${last.replace(endpoint, "https://other.invalid")}`, /unexpected Noodles endpoint/],
        [`${noodles().replace(endpoint, "https://other.invalid")}${last}`, /unexpected Noodles endpoint/],
        [`[mcp_servers.noodles-remote]\n${last}`, /unambiguous endpoint/],
    ]) {
        await writeFile(file, initial);
        await assert.rejects(run("repair"), error);
        assert.equal(await readFile(file, "utf8"), initial);
    }
});

test("Codex writer refuses ambiguous or non-Noodles authentication and protects the original on failure", async (t) => {
    const f = await codexFixture(t);
    const { file, run } = f;
    for (const [initial, error] of [
        [`mcp_servers = { noodles-remote = { url = "${endpoint}" } }\n`, /Inline or dotted/],
        [`notes = """\n[mcp_servers.noodles-remote]\n"""\n`, /Multiline TOML/],
        [`${noodles().replace(endpoint, "https://other.invalid")}`, /unexpected Noodles endpoint/],
        [`${noodles()}bearer_token_env_var = "GITHUB_PAT"\n`, /different authentication/],
        [`${noodles()}disabled_tools = [\n  "write",\n${other}`, /Unsupported Noodles tool filter/],
        [`${noodles()}disabled_tools = [\n  "write",\n`, /Unterminated Noodles tool filter/],
    ]) {
        await writeFile(file, initial);
        await assert.rejects(run("save-token-stdin", { token: "secret", replace: true }), error);
        assert.equal(await readFile(file, "utf8"), initial);
    }
    await writeFile(file, other);
    const saved = await readFile(file, "utf8");
    const oldTemporaryFile = `${file}.tmp`;
    await writeFile(oldTemporaryFile, "existing file", { mode: 0o644 });
    await assert.rejects(run("save-token-stdin", { token: "noodles_secret", env: { REJECT_CANDIDATE: "yes" } }),
        (error) => /Codex rejected/.test(error.stderr) && !`${error.stdout}${error.stderr}`.includes("noodles_secret"));
    await assert.rejects(run("add-server", { env: { TEST_OS: "MINGW64_NT", OS: "Windows_NT" } }), /Windows/);
    assert.equal(await readFile(oldTemporaryFile, "utf8"), "existing file");
    await rm(join(f.bin, "awk"));
    await f.command("awk", "echo 'partial output'; exit 3");
    await assert.rejects(run("add-server"), /config.toml was not changed/);
    assert.equal(await readFile(file, "utf8"), saved);
    assert.deepEqual((await readdir(f.env.CODEX_HOME)).sort(), ["config.toml", "config.toml.tmp"]);
});

test("Codex writer tightens an existing config even when the token is unchanged", async (t) => {
    const { file, run } = await codexFixture(t);
    const config = `${noodles()}http_headers = { Authorization = "Bearer existing" }\n`;
    await writeFile(file, config);
    await chmod(file, 0o644);
    await run("save-token-stdin", { token: "existing", replace: true });
    assert.equal(await readFile(file, "utf8"), config);
    assert.equal((await stat(file)).mode & 0o777, 0o600);
});

test("Codex writer refuses a Windows-mounted filesystem under WSL", async (t) => {
    const f = await codexFixture(t);
    await rm(join(f.bin, "stat"));
    await f.command("stat", `
if [ "$1" = -f ] && [ "$2" = -c ]; then echo "$TEST_FILESYSTEM"; exit; fi
exec /usr/bin/stat "$@"
`);
    for (const filesystem of ["drvfs", "9p", "v9fs", "wslfs"]) {
        await assert.rejects(f.run("add-server", {
            env: { WSL_INTEROP: "test", TEST_OS: "Linux", TEST_FILESYSTEM: filesystem },
        }), /Windows drive ACLs/);
        assert.equal(await readFile(f.file, "utf8"), "");
    }
});
