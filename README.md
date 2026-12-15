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

**Agents: identify your current harness, then read its entire runbook.**
Use only that harness's install, approval, token-storage, and reload steps.
The presence of a CLI executable does not identify the active app.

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

For agent-assisted private configuration through
`claude plugin configure --values-stdin`, use the
[Claude Code runbook](docs/claude-code-setup.md). The masked dialog is the
fallback when that flag is unavailable.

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

Agents: follow the [Codex CLI runbook](docs/codex-cli-setup.md) in a
terminal, or the [ChatGPT app runbook](docs/chatgpt-app-setup.md) in the app.
Do not mix their token-entry or restart instructions.

The file-based setup saves tokens in plain text in the user-level
`config.toml`. The full `gh` token may carry broader permissions, such
as `repo` and `read:org`. To use a narrower classic PAT, choose
[setup without GitHub CLI](#without-the-github-cli) or the
[app settings](#chatgpt-desktop-app). Don't switch an existing credential
method without approval.

Codex doesn't ask for a token, and `codex mcp login` doesn't work with this
server. The setup command below needs the GitHub CLI installed and signed
in. Without it, use the [ChatGPT desktop app](#chatgpt-desktop-app)
settings in that app, or [enter a token in the Codex CLI](#without-the-github-cli).
For manual setup after signing in with `write:noodles`, install the
plugin and run its packaged script. Replace the marketplace source with
your local folder if that's what you're testing:

```sh
codex plugin marketplace add github/noodles-plugin && codex plugin add noodles@github-noodles
s="$(ls -dt "${CODEX_HOME:-$HOME/.codex}"/plugins/cache/github-noodles/noodles/*/ | head -n 1)setup/codex-config.sh" && test -f "$s" && sh "$s" save-token
```

The config writer stops on Windows because it cannot verify ACLs on the
directory and replacement file. Use the harness's supported controls only
if you can verify private storage. Git Bash does not bypass this check.

In the ChatGPT desktop app, reload `noodles-remote` from the **MCPs** tab
as in step 5 of [ChatGPT desktop app](#chatgpt-desktop-app). Hosted
ChatGPT chat doesn't read this local configuration. In the CLI, restart
from a terminal:

```sh
codex --no-daemon fork --last "continue"
```

`fork` copies your last conversation, so it
works while that conversation is still open in another window, which
`resume` doesn't allow. If you have no earlier Codex conversation, run
`codex --no-daemon` instead of the final `fork` command. `--no-daemon`
starts a fresh Codex process instead of reusing Codex's background server,
which may still have the old settings.

The script doesn't print the token and stops if `gh` returns none.
To explicitly rotate an existing static token, add `--replace-existing`
to `save-token` (or `save-token-stdin` for a PAT).
Never paste the token into a Codex chat. Run `codex mcp list` to check that
`noodles-remote` shows `Bearer token`.

As a manual opt-in alternative **for a server that isn't already
registered**, to keep the token out of `config.toml`, use
`codex mcp add noodles-remote --url https://api.githubcopilot.com/mcp/x/noodles --bearer-token-env-var GITHUB_PAT`.
Do not use `mcp add` to replace an existing entry: it can discard that
server's settings. Start Codex like this from a terminal:

```sh
GITHUB_PAT="$(gh auth token --hostname github.com)" codex --no-daemon
```

This doesn't work in the ChatGPT desktop app or the Codex IDE extension,
which don't receive your terminal's environment.

#### Without the GitHub CLI

In the ChatGPT desktop app, use its [settings](#chatgpt-desktop-app). For
the Codex CLI, install the plugin, then have the user run this in their own
terminal. It asks for the token without showing it and saves it in
`config.toml`:

```sh
bash -c 'set +x; s="$(ls -dt "${CODEX_HOME:-$HOME/.codex}"/plugins/cache/github-noodles/noodles/*/ | head -n 1)setup/codex-config.sh"; test -f "$s" || exit 1; IFS= read -r -s -p "GitHub token (hidden): " t; printf "\n"; printf "%s\n" "$t" | sh "$s" save-token-stdin'
```

Agents: this command reads from the keyboard, so you can't run it for the
user.

#### ChatGPT desktop app

Without the GitHub CLI, enter the token in the app's settings instead of
running the setup command. First install the plugin:

```sh
codex plugin marketplace add github/noodles-plugin && codex plugin add noodles@github-noodles
```

Register the server with the installed plugin's script if it isn't listed:

```sh
s="$(ls -dt "${CODEX_HOME:-$HOME/.codex}"/plugins/cache/github-noodles/noodles/*/ | head -n 1)setup/codex-config.sh" && test -f "$s" && sh "$s" add-server
```

Then:

1. Get a token with `write:noodles`: create a
   [classic token](https://github.com/settings/tokens/new?scopes=write:noodles&description=Noodles)
   in your browser (also select `repo` for linked private issues or pull
   requests), use one you already have, or run
   `gh auth token --hostname github.com` in your own terminal if you have
   the GitHub CLI.
2. In the ChatGPT desktop app, open **Settings**. Under **Integrations**,
   select **Plugins**, then switch to the **MCPs** tab.
3. Click the gear icon next to `noodles-remote`.
4. Under **Headers**, add a header. Name it `Authorization`. Set its
   value to `Bearer YOUR_TOKEN`: the word `Bearer`, a space, and then the
   token you copied in place of `YOUR_TOKEN`. Click **Save**.
5. Still on the **MCPs** tab, turn `noodles-remote` off and back on, then
   click the refresh icon that appears to reload it.

Use the same steps to replace the token later.

Agents in the ChatGPT desktop app: follow the
[ChatGPT app runbook](docs/chatgpt-app-setup.md). Never ask for a token in chat.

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
- **Codex:** run the setup command in [Codex](#codex). If you use
  `GITHUB_PAT` instead, start Codex with `--no-daemon` from the terminal
  where it's set. Without that flag, Codex may reuse a background server
  that started without the variable. In the ChatGPT desktop app, you can
  set the header in settings instead; see
  [ChatGPT desktop app](#chatgpt-desktop-app).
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
s="$(ls -dt "${CODEX_HOME:-$HOME/.codex}"/plugins/cache/github-noodles/noodles/*/ | head -n 1)setup/codex-config.sh" && test -f "$s" && sh "$s" repair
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
