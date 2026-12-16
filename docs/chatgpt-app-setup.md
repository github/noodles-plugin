# Noodles setup for ChatGPT desktop (experimental)

Use this only for the ChatGPT desktop app's **local** Codex sessions.
Hosted ChatGPT and the [Codex CLI](codex-cli-setup.md) use different
setup; if you can't tell whether this is a desktop chat or a terminal
`codex` session, ask. Use the [shared setup guidance](setup-auth.md); if the desktop
app's version does not expose the necessary controls, use a supported
client.

Run setup commands yourself through the app's approval whenever their
output contains no secret. Only for commands the
[shared guidance](setup-auth.md#who-runs-each-command) hands to the
user, have them open the app's integrated terminal with Ctrl+`, then
paste and run the exact command there. The app's agent can't read
that terminal's output, so the user can stay in the app. Never ask them
to paste its output, token, or sign-in code into chat; ask them to reply
when it's done.

Don't operate the app's own settings with computer use or screen
control; the app blocks it. Do the setup with the `codex` CLI instead.
It shares MCP configuration with the desktop app on the same machine
and profile. Leave only the credential entry and server restart below
to the user. If a step needs the user, send them its exact steps in the
same turn and wait, rather than ending setup as blocked. Stop only for
a failed privacy check, or when the user declines both escalation and
running the command in the integrated terminal.

1. First confirm that the agent's shell runs on the app's machine and
   uses its profile (the same `CODEX_HOME`, `~/.codex` by default). A
   terminal on another host does not configure the app. Then run
   `codex plugin list` and `codex mcp list`. If `noodles-remote` already
   has a credential (`Auth` shows `Bearer token` or OAuth, or
   `Bearer Token Env Var` names a variable) and a read works, skip to
   [finish the original request](setup-auth.md#finish-the-original-request);
   don't register it again or save another header. Otherwise, with
   approval, add any missing pieces yourself, one at a time:

   ```sh
   codex plugin marketplace add SOURCE
   codex plugin add noodles@github-noodles
   codex mcp add noodles-remote --url https://api.githubcopilot.com/mcp/x/noodles
   ```

   These commands write to the Codex profile, which is outside the
   workspace, and a Git source also needs network access. `gh` status
   checks need network access too, and sign-in also saves its login
   outside the workspace. The
   app's default sandbox blocks both: the commands fail with
   `Read-only file system` or a network error. Request escalation for
   each command; if the shell tool accepts `sandbox_permissions`, set it
   to `require_escalated` with a one-line justification. That request is
   the user's approval prompt. A sandbox error is not a refusal, so don't
   switch to asking the user to configure settings. Only if the user
   declines escalation, give them the same commands for the integrated
   terminal.

   Replace `SOURCE` with the approved marketplace source, quoted. Run
   `codex mcp add` if `noodles-remote` isn't listed, or if
   `codex mcp list` shows it with no credential (`Bearer Token Env Var`
   is `-` and `Auth` isn't `Bearer token` or OAuth), as it does right
   after the plugin installs. That same-name entry takes precedence over the
   plugin's bundled server, so the header below is saved on it. Don't
   run it on an entry that already has a credential: it replaces that
   entry. It adds the server without a credential and prints
   `Added global MCP server 'noodles-remote'`. It then tries OAuth and
   exits with `Dynamic client registration not supported`. That error is
   expected: the server is saved, so confirm with `codex mcp list` and
   continue. Don't retry the command or run `codex mcp login`.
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
   After they choose one, send these steps and wait. In the app, open
   **Settings > MCP servers** (in some versions,
   **Settings > Integrations > Plugins > MCPs**). Select `noodles-remote`
   and confirm its URL is exactly
   `https://api.githubcopilot.com/mcp/x/noodles`. Under headers, save one
   `Authorization` header with value `Bearer YOUR_TOKEN` (a space after
   `Bearer`), editing an existing header rather than adding a second.
   Don't assume the app inherits a terminal's `GITHUB_PAT`. If Settings
   shows `noodles-remote` as provided by the plugin and won't save a
   header, recheck that step 1 added the same-name entry, then restart
   the app. If headers still can't be saved, say so and use a supported
   client; don't edit `config.toml` for the user.
4. Ask the user to select **Restart** for the server. If the current
   chat still lacks the tools, give them the prompt from
   [finish the original request](setup-auth.md#finish-the-original-request)
   and have them paste it into a new local chat. Recheck
   `codex mcp list` and that `config.toml` is still `600`, then verify a
   read and finish the original request. If the read fails, use
   [shared recovery](setup-auth.md#troubleshoot-the-connection); for a
   confirmed duplicate Noodles entry in the local profile, see
   [duplicate configuration keys](codex-cli-setup.md#duplicate-configuration-keys).
