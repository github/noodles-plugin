# Noodles plugin

Use GitHub Noodles with your coding agent to read project context, refine a
spec, or implement a change from a Doc.

## Prerequisites

- A supported host: Copilot CLI, Copilot App, Claude Code, Codex, or Pi.
- GitHub.com credentials with access to the Noodle and any linked repositories.

### Authorization

Follow the on-screen authorization prompt. To update access:

- **Copilot App:** With Noodles enabled, open **Settings > Accounts**, choose
  **Account actions > Update authorization** for your GitHub account, and
  follow the prompt.
- **GitHub CLI:** To update the active `gh` OAuth credential, use a shell
  without `GH_TOKEN` or `GITHUB_TOKEN` set and run:

  ```sh
  gh auth refresh --hostname github.com --scopes write:noodles
  ```

  Follow the prompt. Pi can use this credential, and you can paste it into
  Claude Code with `gh auth token --hostname github.com`.
- **Copilot CLI:** `/login` does not request the Noodles scope. After
  refreshing the `gh` credential above, start Copilot in the same shell:

  ```sh
  (token="$(gh auth token --hostname github.com)" && COPILOT_GITHUB_TOKEN="$token" copilot)
  ```

  This uses the refreshed credential instead of a stored Copilot sign-in.
  See [Copilot CLI authentication](https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/authenticate-copilot-cli)
  for credential precedence.
- **Personal access token:** Update your
  [classic token](https://github.com/settings/tokens) with `write:noodles`
  for reading and editing Noodles. `read:noodles` grants read-only access,
  but the token editor may only offer `write:noodles`. Classic tokens are not
  supported for Copilot CLI sign-in.

The `repo` scope may also be needed for linked issues and pull requests.

## Install

### Agent-assisted setup

**Agents: identify the active client before opening a setup runbook.**
Use the user's current client, even if a pasted handoff names another one.
If you cannot distinguish a Codex terminal session from the ChatGPT desktop
app, ask which one the user is in and wait. A `codex` executable, shared
config, or browser sign-in does not identify the client.

Read only the matching runbook in full. If the user supplied an accessible
local marketplace checkout, read its runbook rather than a cached copy.
Name the client when offering token choices and keep it through token
entry and restart. Choosing a browser token does not change the client.

| Harness | Runbook |
| --- | --- |
| Claude Code terminal or IDE | [Claude Code](docs/claude-code-setup.md) |
| Claude Desktop (local Code, Chat, or Cowork) | [Claude Desktop](docs/claude-desktop-setup.md) |
| ChatGPT desktop app local Codex sessions | [ChatGPT app](docs/chatgpt-app-setup.md) |
| Codex CLI in a terminal | [Codex CLI](docs/codex-cli-setup.md) |
| Other, unknown, hosted-only, or missing required controls | [Fallback](docs/setup-fallback.md) |

All four runbooks share the same [authorization decision tree](docs/setup-auth.md):
choose GitHub CLI or browser token; for the CLI path, reuse an existing
installation or install for the detected OS using Homebrew, winget, or a
checksum-verified binary download. Browser-token entry and reload are
specific to each harness. Codex escalation flags do not apply to Claude.

Preserve the user's marketplace source, including local paths. Never
print a token or ask for one in chat. Complete setup before the Noodle
task, and verify a Noodles read rather than assuming saved configuration
means connected. Setup permission does not approve any push or PR.

For Copilot, use [its install steps](#copilot-cli-and-copilot-app) and
[authorization](#authorization). For Pi, use [Pi setup](docs/pi.md).

### Copilot CLI and Copilot App

```sh
copilot plugin marketplace add github/noodles-plugin
copilot plugin install noodles@github-noodles
```

Restart your session and check that `noodles-remote` is connected:

```sh
copilot mcp list
```

In Copilot App, add `github/noodles-plugin` in the marketplace settings under
**Customize**, then search for `noodles@github-noodles` and click **Install**
([adding plugins](https://docs.github.com/en/copilot/how-tos/github-copilot-app/customize-github-copilot-app#adding-plugins)).
Check the connection under **Customize > Installed**.

### Claude Code

Agents: follow the [Claude Code runbook](docs/claude-code-setup.md), or
the [Claude Desktop runbook](docs/claude-desktop-setup.md) in that app.
The following is a manual installation reference, not a second runbook.

```sh
claude plugin marketplace add https://github.com/github/noodles-plugin.git && claude plugin install noodles@github-noodles
```

Then start Claude Code and run `/plugin configure noodles@github-noodles` to
enter a GitHub token. If Claude Code was already running when you installed
the plugin, run `/reload-plugins` first; until then, `/plugin configure`
doesn't know about the plugin. The VS Code extension asks for the token
after install. Claude Code saves the token in your system's secure
credential store, or in `~/.claude/.credentials.json` (readable only by
your user) if no credential store is available. Use a token with the
`write:noodles` scope:

- **GitHub CLI:** In a separate terminal outside Claude Code, check your
  login and its scopes:

  ```sh
  gh auth status --active --hostname github.com
  ```

  Use GitHub CLI 2.81.0 or newer; update it or use a browser token if
  needed. The CLI token can grant broader access than a PAT limited to
  `write:noodles`. If you're not signed in, run
  `gh auth login --hostname github.com --scopes write:noodles`, which signs
  you in and adds the scope in one browser approval. If you're signed in but
  the `Token scopes:` line doesn't include `write:noodles`, add it and
  approve the request in your browser:

  ```sh
  gh auth refresh --hostname github.com --scopes write:noodles
  ```

  If `GH_TOKEN` or `GITHUB_TOKEN` is set, `gh` reports and prints that token
  instead. `gh auth refresh` can't change it, so either give that token the
  scope or unset the variable and refresh your stored login.

  Then run `gh auth token --hostname github.com` in the same terminal.
- **Personal access token:** create a
  [classic token with `write:noodles`](https://github.com/settings/tokens/new?scopes=write:noodles&description=Noodles)
  and copy it. Also select `repo` if you need access to linked private issues
  or pull requests.

To paste without adding the token to the conversation, type
`/plugin configure noodles@github-noodles` directly into Claude Code and
wait for the configuration dialog. Paste only into its masked **GitHub
token** field and save. This field is configuration input, not a chat
message.

**Never run `! gh auth token` in Claude Code:** shell-command output is
added to the session history. Do not paste the token into chat.

To enter a token privately in your own terminal instead, use
[terminal token entry](docs/claude-code-setup.md#enter-the-token-in-a-terminal).
It requires `claude plugin configure --values-stdin`. The masked dialog
still works when that flag is unavailable.

Run the same `/plugin configure` command to replace the token later.

After saving the token, restart Claude Code so it loads `noodles-remote`.
To keep your conversation, exit and run `claude --continue` in the same
directory. Use `/mcp` to check the connection.

### Claude Desktop

Follow the [Claude Desktop runbook](docs/claude-desktop-setup.md). Its
local Code tab uses Claude plugin configuration; Chat and Cowork use
connector settings. A terminal installation does not connect every tab.
Use the [fallback](docs/setup-fallback.md) if the active surface cannot
load the requested local plugin or accept a private bearer credential.

### Codex

The file-based setup saves tokens in plain text in the user-level
`config.toml`. The full `gh` token may carry broader permissions, such
as `repo` and `read:org`, than a classic PAT limited to `write:noodles`.
Don't switch an existing credential method without approval.

#### Codex CLI

Follow the [Codex CLI runbook](docs/codex-cli-setup.md) for installation,
GitHub CLI or browser-token setup, and restart. Both credential options
work in the terminal.

As a manual opt-in alternative **for a server that isn't already
registered**, to keep the token out of `config.toml`, use
`codex mcp add noodles-remote --url https://api.githubcopilot.com/mcp/x/noodles --bearer-token-env-var GITHUB_PAT`.
Do not use `mcp add` to replace an existing entry: it can discard that
server's settings. Start Codex like this from a terminal:

```sh
GITHUB_PAT="$(gh auth token --hostname github.com)" codex --no-daemon
```

This passes the variable only to that invocation of Codex.

### ChatGPT desktop app

Follow the [ChatGPT app runbook](docs/chatgpt-app-setup.md) only for an
active local session in the desktop app. Its settings and reload
instructions apply only to that app, not the terminal or hosted ChatGPT.

### Pi

Pi uses a community adapter. Follow [Pi setup](docs/pi.md); ask for
approval before installing the adapter or merging entries into the user's
existing configuration.

## Troubleshooting

A missing token and a token without the Noodles scope fail differently.
Agents: work out which case applies before suggesting a fix, and never ask
for or print a token in chat.

### Noodles tools are missing

The server rejects requests without a token (HTTP 401), so its tools don't
appear. Supply a token for your host, then restart it:

- **Claude Code:** run `/reload-plugins` if you just installed the plugin,
  then `/plugin configure noodles@github-noodles`, then restart with
  `claude --continue`.
- **Codex CLI:** follow [terminal setup and restart](docs/codex-cli-setup.md).
  If you use `GITHUB_PAT`, start Codex with `--no-daemon` from the terminal
  where it's set so it doesn't reuse a server started without the variable.
- **ChatGPT desktop app:** use the [app settings](#chatgpt-desktop-app)
  to save the header and reload.
- **Copilot CLI and Copilot App:** follow [Authorization](#authorization).

### Noodles tools fail with 403, "Insufficient scope", or "Resource not accessible"

A 403 can mean insufficient scope or missing access to the requested
Noodle or linked repository. First verify which credential the harness
uses and which account it belongs to. A scoped `gh` login does not prove
that Codex's stored token is stale or that it came from `gh`.

Follow [shared credential recovery](docs/setup-auth.md#recover-after-one-reload).
If your setup uses GitHub CLI, use version 2.81.0 or newer and check the
active account with the [shared status command](docs/setup-auth.md#sign-in-with-writenoodles).
Check a classic PAT's scopes at <https://github.com/settings/tokens>.
Only replace the configured credential with approval and reload once.
For an environment credential, update that same environment outside
chat instead of automatically saving a new token to `config.toml`.

### Codex reports a duplicate key in `config.toml`

If a `codex` command fails with `duplicate key` at
`[mcp_servers.noodles-remote]`, `config.toml` has more than one
`noodles-remote` entry, and every `codex` command fails until it's fixed.
Use the packaged repair script. It keeps the last Noodles entry and
removes the others without printing credentials, provided earlier entries
don't contain custom settings and the candidate passes Codex validation.
Do not run it for an unrelated or unidentified duplicate. The last entry
isn't necessarily a working token; verify after reloading:

```sh
cache="$(/bin/ls -dt "${CODEX_HOME:-$HOME/.codex}"/plugins/cache/github-noodles/noodles/*/ 2>/dev/null | /usr/bin/head -n 1)"
if [ -z "$cache" ] || [ ! -d "$cache" ]; then echo "Noodles plugin cache not found." >&2; exit 1; fi
s="${cache%/}/setup/codex-config.sh"
if [ ! -f "$s" ]; then echo "Noodles config script not found in the installed plugin." >&2; exit 1; fi
sh "$s" repair
```

If the plugin hasn't installed yet, run `sh setup/codex-config.sh repair`
from the user's approved local plugin checkout. Then follow the matching
[Codex CLI](docs/codex-cli-setup.md) or
[ChatGPT app](docs/chatgpt-app-setup.md) runbook to reload and verify.

## First use

Paste a Noodle URL and describe the task.

```text
Use this Noodle as context and help me plan the next implementation step:
https://github.com/planning-tracking/noodles/<owner>/<noodle-number>
```

Redirect links at `https://noodles.github.com/<owner>/<number>` and legacy
`https://github.com/orgs/<organization>/planning/workstreams/<number>` links
also work. Personal links use
`https://github.com/users/<username>/planning/workstreams/<number>`.
All formats accept `/documents/<Doc ID>` for a shared Doc.

### Noodle / Doc Canvas

In Copilot App, ask to open a Noodle or Doc URL alongside chat. Browse its
Pages, Doodles, and Decisions; the agent can follow your selection. To
reopen the last URL you opened in this session, omit the URL.

The local viewer uses your Copilot App GitHub sign-in, with `GH_TOKEN`,
`GITHUB_TOKEN`, and `gh auth token` for `github.com` as fallbacks.

## Update

Update a Copilot installation through the registered marketplace:

```sh
copilot plugin update noodles@github-noodles
```

In [Claude Code](https://code.claude.com/docs/en/plugins/install#update-plugins-now),
run `claude plugin update noodles@github-noodles`. Restart the host session
to load the updated definition. For Pi, follow the
[checkout and adapter update steps](docs/pi.md#update).

## License

This project is licensed under the [MIT License](LICENSE).

Maintained by GitHub's Noodles team.
