# Noodles setup for the ChatGPT desktop app

Use this runbook only for the ChatGPT desktop app's local Codex sessions.
The [Codex CLI](codex-cli-setup.md) and hosted ChatGPT are different
harnesses. Read this entire file before executing anything.

**Before proceeding:** if the user says the active session is in Codex
CLI, stop using this runbook and follow the
[Codex CLI runbook](codex-cli-setup.md) instead, even if an earlier
message or handoff pointed here. For an unknown active client, use the
[fallback](setup-fallback.md) to identify it; do not assume the desktop
app because the client uses Codex or a browser to sign in.

## Rules

- Execute on the desktop machine and in the profile used by the app.
  An empty workspace is not an installation blocker.
- Request the app's command approval for installation and credential
  writes. If the tool exposes `sandbox_permissions`, use
  `require_escalated` with a justification for those commands; this tool
  request is the approval request, not a separate chat question. If the
  host has no command-approval prompt, don't assume a prompt is required
  or invent an escalation capability: follow the host's actual permissions
  and approval rules. Honor explicit restrictions and denials.
- Use only the user's approved marketplace source. Replace `SOURCE` below
  with that source as one quoted shell argument, or
  `github/noodles-plugin` only if no source was specified.
- Run packaged scripts, not handwritten TOML edits or copied regexes.
  Never print `config.toml` or run `codex mcp get --json`: they reveal
  credentials. Don't use `codex mcp login` or `codex mcp add` for this
  bearer-token server.
- Wait for installation commands to finish before asking a token question.
  Use a numbered chat message and end the turn, not an asynchronous
  question card that may disappear when a background task finishes.
- If execution is unavailable or not allowed, give the user the
  user-terminal steps below rather than asking them to figure out how to
  enable the plugin. Don't repeatedly ask for denied access.

## 1. Inspect and install

Run these read-only checks:

```sh
codex plugin list
codex mcp list
```

These listings mask credentials. Don't infer failure from unrelated
catalog warnings if the local plugin row is present.

If both the plugin and Noodles tools work, continue the task. If a token
is configured but tools aren't available, go to step 4, not a new sign-in.
If `duplicate key` explicitly identifies the `noodles-remote` table, use
the repair action below. For other or unidentified conflicts, stop
without changing `config.toml`.

For a missing plugin, request command approval and run:

```sh
codex plugin marketplace add SOURCE && codex plugin add noodles@github-noodles
```

Locate the installed configuration script:

```sh
cache="$(/bin/ls -dt "${CODEX_HOME:-$HOME/.codex}"/plugins/cache/github-noodles/noodles/*/ 2>/dev/null | /usr/bin/head -n 1)"
if [ -z "$cache" ] || [ ! -d "$cache" ]; then echo "Noodles plugin cache not found." >&2; exit 1; fi
s="${cache%/}/setup/codex-config.sh"
if [ ! -f "$s" ]; then echo "Noodles config script not found in the installed plugin." >&2; exit 1; fi
```

Resolve `s` again in each new shell; variables may not persist. If the
installed version lacks the script, update from the same source, or use
`SOURCE/setup/codex-config.sh` when `SOURCE` is the user's local checkout.
If configuration cannot load, that local script can also repair it.
Never reconstruct a missing script from memory.

If the server isn't registered, request command approval and run:

```sh
cache="$(/bin/ls -dt "${CODEX_HOME:-$HOME/.codex}"/plugins/cache/github-noodles/noodles/*/ 2>/dev/null | /usr/bin/head -n 1)"
if [ -z "$cache" ] || [ ! -d "$cache" ]; then echo "Noodles plugin cache not found." >&2; exit 1; fi
s="${cache%/}/setup/codex-config.sh"
if [ ! -f "$s" ]; then echo "Noodles config script not found in the installed plugin." >&2; exit 1; fi
sh "$s" add-server
```

`add-server` preserves an existing token. Only for a confirmed duplicate
Noodles table, run the same command with `repair` instead of `add-server`.
Repair keeps the last entry if it can do so without dropping earlier
custom settings. Repeat the checks; a retained token isn't necessarily
valid. Stop on unsupported TOML or permission failures, not another edit.

On Windows the script stops because it can't verify Windows ACLs. Use
the app's supported server and private credential controls if available.
Before saving, confirm the Codex profile directory and any replacement
config restrict access to the intended user; otherwise stop. Do not
try the shell writer in another shell to bypass this check.

If Git cannot clone a GitHub marketplace without signing in, explain the
bootstrap dependency and ask whether to use the GitHub CLI flow below
before installation. Use the
[marketplace bootstrap steps](setup-auth.md#authenticate-before-installing-a-private-marketplace).
A local source does not need this GitHub clone.

### If only the user can run commands

Give the user commands to run in a separate terminal on the desktop, in
the app's user profile. First provide `codex plugin list` and
`codex mcp list` if those checks haven't succeeded; ask them to share
only the output of those commands, not configuration contents or tokens.
If the checks identify a Noodles duplicate, give the targeted `repair`
action above instead of installation. Stop on other or unidentified
duplicates.

For a missing plugin, give the installation command above with `SOURCE`
replaced by the user's exact quoted marketplace path or approved source.
For a missing server, give the `add-server` command above. If the
installed script isn't available and the source is a local checkout,
use `sh "SOURCE/setup/codex-config.sh" add-server` with the actual path
in place of `SOURCE`. Do not send a literal placeholder or substitute
another marketplace. Ask the user to report success or a credential-free
error, then continue with the token question only if needed.

If the user chooses the CLI token option and the agent cannot execute
commands, provide the exact applicable commands from
[shared authorization](setup-auth.md), with `PLUGIN_ROOT` replaced by
the approved local checkout or installed plugin. After confirming the
account and scope, give the `save-token` command above for the user's
terminal, or the corresponding local script path if needed. Never
include a token in the command or ask the user to share it. For the
browser option, give the private app settings steps below. Resume with
reload and a read-only Noodles check.

## 2. Ask the token question

If a token is already saved, skip to step 4. Otherwise, after installation
and server registration finish, send this and wait:

> Noodles is installed in the ChatGPT desktop app. To connect it, reply
> with 1 or 2:
>
> Both options save a token in your user-level `config.toml` in plain text.
> The full GitHub CLI token can grant broader access; a browser token can
> be limited to `write:noodles` unless you need linked private resources.
>
> 1. Use GitHub CLI to set up the token for me; install the CLI if needed.
> 2. Create a token in my browser and enter it in ChatGPT settings.
>
> Don't paste a token into chat.

Keep the answer across turns. After `done`, resume the pending sign-in
process or check the saved configuration; don't start over with another
token question.

## 3. Authorize and save

**Option 1:** follow [shared authorization](setup-auth.md) with the app's
command approval. After confirming the active account and scope, request
approval and run:

```sh
cache="$(/bin/ls -dt "${CODEX_HOME:-$HOME/.codex}"/plugins/cache/github-noodles/noodles/*/ 2>/dev/null | /usr/bin/head -n 1)"
if [ -z "$cache" ] || [ ! -d "$cache" ]; then echo "Noodles plugin cache not found." >&2; exit 1; fi
s="${cache%/}/setup/codex-config.sh"
if [ ! -f "$s" ]; then echo "Noodles config script not found in the installed plugin." >&2; exit 1; fi
sh "$s" save-token
```

The script updates authorization without discarding server settings.
For explicitly approved replacement of an existing static header, add
`--replace-existing` to `save-token`. It won't replace other credential
methods. Do not run `codex mcp add` afterward or change unrelated config.

**Option 2:** send the
[browser-token steps](setup-auth.md#create-a-browser-token) followed by
all these steps in the same new message:

1. Open ChatGPT **Settings**. Under **Integrations**, choose **Plugins**,
   then the **MCPs** tab.
2. Click the gear beside `noodles-remote`.
   Check its URL is exactly `https://api.githubcopilot.com/mcp/x/noodles`
   before entering a credential.
3. Under **Headers**, add `Authorization` with value `Bearer YOUR_TOKEN`:
   `Bearer`, a space, then the copied token. Click **Save**.
4. Don't send the token in chat. Reply `done` when saved.

Do not use a terminal environment variable for the app: it does not
inherit a shell's `GITHUB_PAT`.

## 4. Reload and verify

Ask the user to open **Settings > Plugins > MCPs**, turn
`noodles-remote` off and on, then click the refresh icon. If the current
chat still lacks the tools, start a new local chat with the original task.
Do not tell the user to run `codex --no-daemon fork` to reload the app.

Use `codex mcp list` to check saved configuration without exposing it.
`Bearer token` is a configuration check, not an end-to-end success check.
Before resuming the task, verify that the session exposes Noodles tools
and successfully reads the requested Noodle.

On failure, name the failed action and a credential-free error. Don't
reload repeatedly: follow
[shared credential recovery](setup-auth.md#recover-after-one-reload) and
return to step 3 only for an approved replacement. In the app, update
the existing Authorization header rather than adding a second one.
