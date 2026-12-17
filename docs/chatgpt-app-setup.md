# Noodles setup for ChatGPT desktop (experimental)

Only for **local** Codex sessions in ChatGPT desktop, not hosted ChatGPT
or the [Codex CLI](codex-cli-setup.md); ask if unclear. Follow the
[shared setup guidance](setup-auth.md); use a supported client if the
app's version lacks the controls below.

Run commands with no secret output yourself, with approval. Do the setup
with the `codex` CLI, which shares the app's local profile; the app blocks
computer use and screen control of its settings. Leave only credential
entry and server restart to the user. For other
[user-run commands](setup-auth.md#who-runs-each-command), have them use
the integrated terminal (Ctrl+`), which the agent can't read. Send exact
steps in the same turn and ask them to reply when done, without pasting
output, tokens, or codes. Don't end setup as blocked or send the user to
another session instead. Stop only for a failed privacy check (step 2,
which gates credential entry; step 1's commands save no credential, so
they don't wait for it), or when escalation is unavailable or declined
and the user won't run the command there.

1. Confirm the shell runs on the app's machine and uses its profile
   (same `CODEX_HOME`, default `~/.codex`); a terminal on another host
   doesn't configure the app. Run `codex plugin list` and
   `codex mcp list`. A credential exists if `Auth` shows `Bearer token`
   or OAuth, or `Bearer Token Env Var` names a variable. Any other value
   (such as `Unknown`, `Not logged in`, or `-`) means no credential. The
   plugin's bundled entry never has one, so a listed, enabled
   `noodles-remote` at the right URL can still need `codex mcp add`. If a
   credential exists and a read works, skip to
   [finish the original request](setup-auth.md#finish-the-original-request).
   Otherwise, with approval, add only missing pieces, one at a time:

   ```sh
   codex plugin marketplace add SOURCE
   codex plugin add noodles@github-noodles
   codex mcp add noodles-remote --url https://api.githubcopilot.com/mcp/x/noodles
   ```

   The sandbox blocks profile writes outside the workspace and network
   access (Git sources and `gh` status and sign-in), so these fail with
   `Read-only file system` or a network error. Request escalation for
   each; if the shell tool accepts `sandbox_permissions`, set it to
   `require_escalated` with a one-line justification. That request is
   the user's approval prompt. Run each check or command before
   concluding you can't: a sandbox error isn't a refusal, so don't
   switch to asking the user to configure settings. Only if escalation
   is unavailable or declined, give the same commands for the
   integrated terminal.

   Replace `SOURCE` with the approved marketplace source, quoted. Run
   `codex mcp add` only if `noodles-remote` is missing or has no
   credential, as right after the plugin installs; on an entry with a
   credential it replaces that entry. It saves only the server URL, not a
   credential, so it doesn't wait for the step 2 privacy check. The
   same-name entry overrides the bundled server, so the header below is
   saved on it. After
   `Added global MCP server 'noodles-remote'`, the OAuth error
   `Dynamic client registration not supported` is expected. Confirm with
   `codex mcp list` and continue; don't retry or run `codex mcp login`.
2. The app saves the header in plaintext in `config.toml`, where agent
   tools running as the user can read it, so a Doc with injected
   instructions could try to get an agent to reveal it. Tell the user
   this before they choose a credential, and recommend a
   [classic token](https://github.com/settings/tokens/new?scopes=write:noodles&description=Noodles)
   with only `write:noodles` and an expiration date over the broader
   GitHub CLI token. Never read the profile's contents (for example with
   `cat` or `grep`) or run `codex mcp get --json`, which prints header
   values. Then confirm the profile is
   private before they enter one. Check permissions without reading the
   file's contents: on macOS or Linux, run
   `ls -lde "${CODEX_HOME:-$HOME/.codex}" "${CODEX_HOME:-$HOME/.codex}/config.toml"`
   (on Linux, `ls -ld`, plus `getfacl` on both paths if either shows a
   `+`). `config.toml` must belong to the user, with no group or other
   access and no extra ACL entries; Codex creates it as `600`. The
   directory must belong to the user and not be writable by group or
   others; a readable `755` directory is fine, because it exposes only
   file names. If the file is too open, run `chmod 600` on it yourself
   with approval (escalated, since it's outside the workspace), then
   recheck. Don't hand this to the user or require `chmod 700` on the
   directory. On Windows, run `icacls` on the file, which must grant
   access only to the user, SYSTEM, and Administrators. If you can't
   confirm privacy, stop before credential entry and explain why.
3. Only if step 1 found no working credential, the user enters one.
   Wait until step 1's `codex mcp add` has succeeded (before that,
   Settings shows the plugin's entry with no header control) and they've
   chosen a credential, then send these steps and wait. In the app, open
   **Settings > MCP servers** (in some versions,
   **Settings > Integrations > Plugins > MCPs**). Select `noodles-remote`
   and confirm its URL is exactly
   `https://api.githubcopilot.com/mcp/x/noodles`. Under headers, save one
   `Authorization` header with value `Bearer YOUR_TOKEN` (a space after
   `Bearer`), editing an existing header rather than adding a second.
   Don't assume the app inherits a terminal's `GITHUB_PAT`. If Settings
   shows `noodles-remote` as provided by the plugin and won't save a
   header, run step 1's `codex mcp add` now if it hasn't run, then
   restart the app. If headers still can't be saved, say so and use a
   supported client; don't edit `config.toml` for the user.
4. Ask the user to select **Restart** for the server. If the current
   chat still lacks the tools, give them the prompt from
   [finish the original request](setup-auth.md#finish-the-original-request)
   and have them paste it into a new local chat. Recheck
   `codex mcp list` and that `config.toml` is still `600`, then verify a
   read and finish the original request. If the read fails, use
   [shared recovery](setup-auth.md#troubleshoot-the-connection); for a
   confirmed duplicate Noodles entry in the local profile, see
   [duplicate configuration keys](codex-cli-setup.md#duplicate-configuration-keys).
