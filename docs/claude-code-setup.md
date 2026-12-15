# Noodles setup for Claude Code

Use this runbook for the Claude Code terminal and IDE integrations.
Claude Desktop has its [own runbook](claude-desktop-setup.md), even when
using its Code tab. Read this entire file before starting.

## Rules

- Use Claude Code's native command permission mechanism for installs,
  credential changes, and writes outside the workspace. Do not use Codex
  parameters such as `sandbox_permissions` or `require_escalated`.
- Use the marketplace source the user supplied, including a local folder.
  Replace `SOURCE` below with that source, quoted as one shell argument.
  Only if none was supplied, use
  `https://github.com/github/noodles-plugin.git`.
- Work on the actual Claude Code host, not another machine. Skip completed
  steps. An empty project does not prevent user-level plugin installation.
- Never print or request a token in chat, run `! gh auth token`, or put a
  token into a command argument. Never write Codex configuration.
- If an operation is denied or unavailable, use the
  [fallback runbook](setup-fallback.md); do not claim setup succeeded.

## 1. Check and install

Check `claude plugin list` and the session's available Noodles tools.
If the plugin and tools work, continue the user's task.
If the token was already saved but tools haven't loaded, try step 4
before asking for another token or sign-in.

If the plugin is missing, request command permission and run:

```sh
claude plugin marketplace add SOURCE && claude plugin install noodles@github-noodles
```

Wait for completion. If a GitHub source cannot be cloned because Git
lacks credentials, explain that installation needs GitHub access. Get the
user's choice before installing GitHub CLI, then follow
[shared authorization](setup-auth.md) to sign in and authorize Git. Retry
the same approved source, never substitute GitHub for a local folder.

## 2. Ask how to authorize

If Noodles tools are already usable, skip this step. Otherwise finish all
installation commands, then ask with a blocking question tool, or a
numbered chat message if no blocking question is available:

> To connect Noodles, choose how to provide a GitHub token with
> `write:noodles`:
>
> GitHub CLI uses your full CLI token, which may have other permissions.
> A browser token can be limited to `write:noodles`. Claude stores either
> in its secure credential store when available.
>
> 1. Use GitHub CLI to set it up for me; install the CLI if needed.
> 2. Create a token in my browser and enter it privately in my terminal
>    or in Claude Code's masked plugin configuration.
>
> Don't paste a token into chat.

Wait for the answer. Preserve it across turns; don't ask again after
browser sign-in.

## 3. Configure the token

**Option 1:** run the install and sign-in actions in
[shared authorization](setup-auth.md) with Claude Code's permissions.
Once sign-in succeeds, check
`claude plugin configure --help` for `--values-stdin`.

If supported, request command permission and run this using the same
approved plugin root used for authorization. If the user prefers their
own terminal, give them the applicable authorization commands and this
command with the actual plugin path. It passes the selected account's
token directly to Claude Code, never through chat or argv:

```sh
sh "PLUGIN_ROOT/setup/gh-auth.sh" configure-claude
```

If the flag is unavailable, have the user obtain the token in a separate
terminal outside Claude Code, then use the masked dialog below. The user
can resolve the supported CLI path with
`sh "PLUGIN_ROOT/setup/gh-auth.sh" executable`, then run
`"GH_PATH" auth token --hostname github.com` in that terminal. Replace
`GH_PATH` with the actual returned, quoted path; the token is shown only in
the user's terminal. Never run this with visible output in the agent
session.

**Option 2:** send [Create a browser token](setup-auth.md#create-a-browser-token)
and the user's preferred entry steps below together in a fresh message.
Neither method needs GitHub CLI.

### Enter the token in a terminal

If `claude plugin configure --help` lists `--values-stdin`, give the user
this command to run in their own Bash-capable terminal, outside the
Claude Code conversation and using the same local Claude profile. Do not
run the hidden prompt on their behalf.

```sh
bash -c '
  set +x
  IFS= read -r -s -p "GitHub token (hidden): " token || exit 1
  printf "\n" >&2
  case "$token" in
    ""|*[!A-Za-z0-9_]*)
      printf "%s\n" "No token entered or unexpected token format." >&2
      exit 1
      ;;
  esac
  printf "{\"github_token\":\"%s\"}\n" "$token" |
    claude plugin configure noodles@github-noodles --values-stdin >/dev/null 2>&1 ||
    { printf "%s\n" "Could not save the Noodles token. Use the masked plugin dialog." >&2; exit 1; }
  printf "%s\n" "Noodles token saved."
'
```

Paste the raw token (without `Bearer`) only into the hidden prompt. The
command sets the plugin's `github_token` option; the plugin supplies the
MCP header. Reply `done` after it succeeds, without including the token.

### Enter the token in the masked dialog

Use the dialog if the user prefers it or `--values-stdin` isn't available:

1. In Claude Code, run `/reload-plugins` if the plugin was just installed.
2. Type `/plugin configure noodles@github-noodles` directly into Claude
   Code. Wait for the configuration dialog, not a chat response.
3. Paste the token only into its masked **GitHub token** field and save.
   In the IDE integration, use its plugin configuration dialog instead.
4. Reply `done` without including the token.

Claude Code stores the value in the OS credential store, or in its
user-readable-only credentials file when secure storage is unavailable.
Do not set `GITHUB_PAT` as a substitute for this plugin's `userConfig`.

## 4. Reload and verify

After saving succeeds, ask the user to restart Claude Code. In the
terminal, exit and run `claude --continue` in the same directory; in an IDE,
restart the Claude Code session. Use `/mcp` to check the connection.

Configuration saved is not the same as tools available. Confirm that a
Noodles read tool is exposed and successfully reads the user's requested
Noodle before continuing the task. If the current session cannot reload,
give the restart instruction and end the turn rather than claiming the
page was added.

If that one restart doesn't restore a working read, follow
[shared credential recovery](setup-auth.md#recover-after-one-reload).
Ask before replacing an existing token.
