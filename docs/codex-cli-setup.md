# Noodles setup for the Codex CLI

Use this runbook for interactive Codex sessions started in a terminal.
Read this entire file first. If the user identifies the active client as
Codex CLI, follow these terminal steps even if an earlier handoff named
a different client. Keep this choice through sign-in and restart.

## Rules

- Use the terminal host's command approval. When its tool supports
  `sandbox_permissions: require_escalated`, requesting that execution is
  the approval request for writes outside the workspace. Honor explicit
  restrictions; don't request forbidden escalation.
- Replace `SOURCE` with the user's marketplace source, quoted as one
  shell argument. Default to `github/noodles-plugin` only if none was
  supplied. Never substitute GitHub for an approved local source.
- Don't write TOML yourself, print `config.toml`, run
  `codex mcp get --json`, or use `codex mcp login`/`codex mcp add`.
  Use the packaged configuration script.
- Never request a token in chat or visible command arguments. Token
  entry from a user terminal is different from answering the agent.
- An empty project does not prevent user-level setup. A remote terminal
  configures only the host and user profile it runs in.
- On missing tools or denied access, use [fallback](setup-fallback.md).

## 1. Check and install

Run `codex plugin list` and `codex mcp list`. If Noodles is installed and a
Noodles read succeeds, setup is complete.

For a `duplicate key` error, proceed to targeted repair below only when
the error identifies the `noodles-remote` table. Stop on unrelated or
unidentified duplicates without rewriting the profile.

If the plugin is missing, request command approval and run:

```sh
codex plugin marketplace add SOURCE && codex plugin add noodles@github-noodles
```

If a GitHub clone requires Git authentication, ask whether to use GitHub
CLI to sign in before retrying. Since the plugin scripts aren't installed
yet, use the [marketplace bootstrap steps](setup-auth.md#authenticate-before-installing-a-private-marketplace).
Then retry the same source. Don't require GitHub authentication for a
local marketplace.

If the server isn't registered, register it with approval:

```sh
cache="$(/bin/ls -dt "${CODEX_HOME:-$HOME/.codex}"/plugins/cache/github-noodles/noodles/*/ 2>/dev/null | /usr/bin/head -n 1)"
if [ -z "$cache" ] || [ ! -d "$cache" ]; then echo "Noodles plugin cache not found." >&2; exit 1; fi
s="${cache%/}/setup/codex-config.sh"
if [ ! -f "$s" ]; then echo "Noodles config script not found in the installed plugin." >&2; exit 1; fi
sh "$s" add-server
```

For a confirmed duplicate Noodles table, run this command with `repair`
instead of `add-server`, then repeat the checks. It keeps the last entry
only if it can preserve earlier custom settings. If the installed script isn't available,
use `SOURCE/setup/codex-config.sh` from the user's local checkout, or
update the plugin from the same source. Don't invent another config edit.
Resolve `s` in every new shell.

On Windows the shell writer stops because it can't verify the directory
and replacement file ACLs. Use supported manual configuration only
after verifying that storage is private; otherwise stop and use the
[fallback](setup-fallback.md). Don't bypass the check with Git Bash.

## 2. Ask how to authorize

Skip this step if a token is configured; go to step 4. Otherwise wait for
installation to finish, then ask and wait:

> Noodles is installed in Codex CLI. To connect it, reply with 1 or 2:
>
> Both options save a token in your user-level `config.toml` in plain text.
> The full GitHub CLI token can grant broader access; a browser token can
> be limited to `write:noodles` unless you need linked private resources.
>
> 1. Use GitHub CLI to set up the token for me; install the CLI if needed.
> 2. Create a token in my browser and enter it privately in my terminal.
>
> Don't paste a token into chat.

Use a blocking question tool only if it truly waits for the answer.
Otherwise end the turn with the numbered message. Preserve the choice
after `done`; don't restart sign-in or ask again.

## 3. Save the token

Both options set the MCP `Authorization` header from the terminal. Use
the same user and `CODEX_HOME` as the Codex session. The commands below
look up the installed script. For an approved local checkout, set `s` to
that checkout's `setup/codex-config.sh` instead. Give the user the actual
quoted path, not a placeholder.

**Option 1:** follow [shared authorization](setup-auth.md) to confirm the
active GitHub CLI account has `write:noodles`. Then request command
approval and run this, or give the user the applicable authorization and
save commands if they prefer to run them in their own terminal:

```sh
cache="$(/bin/ls -dt "${CODEX_HOME:-$HOME/.codex}"/plugins/cache/github-noodles/noodles/*/ 2>/dev/null | /usr/bin/head -n 1)"
if [ -z "$cache" ] || [ ! -d "$cache" ]; then echo "Noodles plugin cache not found." >&2; exit 1; fi
s="${cache%/}/setup/codex-config.sh"
if [ ! -f "$s" ]; then echo "Noodles config script not found in the installed plugin." >&2; exit 1; fi
sh "$s" save-token
```

**Option 2:** send the
[browser-token steps](setup-auth.md#create-a-browser-token), followed by
this command in the same message. The **user** runs it in a separate
terminal; the agent must not run a hidden prompt on their behalf. It
needs Bash on a supported POSIX host and does not require `gh`:

```sh
bash -c '
  set +x
  set -eu
  cache="$(/bin/ls -dt "${CODEX_HOME:-$HOME/.codex}"/plugins/cache/github-noodles/noodles/*/ 2>/dev/null | /usr/bin/head -n 1)"
  if [ -z "$cache" ] || [ ! -d "$cache" ]; then
    printf "%s\n" "Noodles plugin cache not found; no token was requested." >&2
    exit 1
  fi
  s="${cache%/}/setup/codex-config.sh"
  if [ ! -f "$s" ]; then
    printf "%s\n" "Noodles config script not found; no token was requested." >&2
    exit 1
  fi
  IFS= read -r -s -p "GitHub token (hidden): " token || exit 1
  printf "\n" >&2
  printf "%s\n" "$token" | sh "$s" save-token-stdin
'
```

Paste the raw token (without `Bearer`) only into the hidden prompt,
never into the Codex conversation. The script writes the header to the
user-level `config.toml` in plaintext with restricted file permissions.
After the command succeeds, reply `done` without the token.

The script updates authorization without replacing other server settings.
For explicitly approved replacement of an existing static header, add
`--replace-existing` to `save-token` or `save-token-stdin`. It won't
replace other credential methods. Don't run `codex mcp add` afterward.

## 4. Restart and verify

After saving the token, continue with the terminal restart below. Do not
repeat authorization just to restart.

Check `codex mcp list` for the configured server. It should show `Bearer
token`, but that alone does not prove the token works.

Have the user run in their own terminal, not inside the agent's tool:

```sh
codex --no-daemon fork --last "continue"
```

This starts a fresh process with a copy of the conversation. If there is
no prior conversation, use `codex --no-daemon` instead.

In the new session, confirm Noodles tools are exposed and make a
read-only call to the requested Noodle before continuing the task.
If it fails, report the specific error without credentials, then use
[shared credential recovery](setup-auth.md#recover-after-one-reload).
Return to step 3 only for an approved replacement; don't repeatedly reload.
