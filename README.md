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

Follow only the section for the host you are running in. Agents: identify
your host first, and don't run another host's commands. If you can't run
the install yourself, or a command fails, copy that section's commands
verbatim into one message for the user to paste into a single terminal,
followed by how to restart you. Don't just link to this README. Never ask
for or print a GitHub token in chat. Commands that fetch the token, such as
`gh auth token` inside `$(...)`, are safe to show because they run in the
user's terminal.

Agents: before giving token steps, check for the GitHub CLI with
`gh --version`. If it's found, use the GitHub CLI steps. If it isn't, ask
the user to confirm in their own terminal, since your `PATH` may differ.
Then offer to [install the GitHub CLI](https://cli.github.com) or to create a
[classic token with `write:noodles`](https://github.com/settings/tokens/new?scopes=write:noodles&description=Noodles).
Also select `repo` if you need access to linked private issues or pull requests.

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
  gh auth status --hostname github.com
  ```

  If you're not signed in, run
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

**Never run `! gh auth token` in Claude Code or ask Claude to retrieve the
token:** shell-command output is added to the session history. Do not paste
the token into the chat input, even if Claude asks for it.

Run the same `/plugin configure` command to replace the token later.

After saving the token, restart Claude Code so it loads `noodles-remote`.
To keep your conversation, exit and run `claude --continue` in the same
directory. Use `/mcp` to check the connection.

Agents in Claude Code: give the user these steps in one message, in order:
`/reload-plugins` if the plugin was installed during this session, the token
steps above, `/plugin configure noodles@github-noodles`, then restart with
`claude --continue`.

### Codex

Codex doesn't ask for a token, and `codex mcp login` doesn't work with this
server. The setup command below needs the GitHub CLI installed and signed
in (see the `gh --version` check under [Install](#install)). Check your
token's scopes with the GitHub CLI steps under [Claude Code](#claude-code).
Then run this in a terminal, not in a Codex chat. It installs the plugin, saves your `gh` token in Codex's config, and
continues your last Codex conversation in a new session:

```sh
codex plugin marketplace add github/noodles-plugin && codex plugin add noodles@github-noodles && (umask 077 && d="${CODEX_HOME:-$HOME/.codex}" && mkdir -p "$d" && t="$(gh auth token --hostname github.com)" && [ -n "$t" ] && codex mcp remove noodles-remote && touch "$d/config.toml" && chmod 600 "$d/config.toml" && printf '\n[mcp_servers.noodles-remote]\nurl = "https://api.githubcopilot.com/mcp/x/noodles"\nhttp_headers = { Authorization = "Bearer %s" }\n' "$t" >> "$d/config.toml") && codex --no-daemon fork --last "continue"
```

On Windows, run it in Git Bash. `fork` copies your last conversation, so it
works while that conversation is still open in another window, which
`resume` doesn't allow. If you have no earlier Codex conversation, run
`codex --no-daemon` instead of the final `fork` command. `--no-daemon`
starts a fresh Codex process instead of reusing Codex's background server,
which may still have the old settings.

The command doesn't print the token and stops if `gh` returns none. Codex
stores the token in plain text in `config.toml`; the command restricts that
file to your user. Run the command again to replace the token after it changes.
Never paste the token into a Codex chat. Run `codex mcp list` to check that
`noodles-remote` shows `Bearer token`.

To keep the token out of `config.toml`, replace everything after
`codex plugin add noodles@github-noodles` with
`codex mcp add noodles-remote --url https://api.githubcopilot.com/mcp/x/noodles --bearer-token-env-var GITHUB_PAT`.
Then always start Codex like this, from a terminal:

```sh
GITHUB_PAT="$(gh auth token --hostname github.com)" codex --no-daemon
```

This doesn't work in the ChatGPT desktop app or the Codex IDE extension,
which don't receive your terminal's environment.

Agents in Codex: your sandbox can't write Codex's config, and `gh` can fail
there even when the user's login works. Don't run these commands or `gh`
checks yourself. Instead, copy the setup command above verbatim into your
reply as a code block for the user to paste into a terminal. Don't just point
to this README. The command contains no token: `gh auth token` runs only in
the user's terminal, so showing the command in chat is safe.

### Pi

Pi uses manual configuration through a community adapter. See
[Pi setup](docs/pi.md).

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
  that started without the variable.
- **Copilot CLI and Copilot App:** follow [Authorization](#authorization).

### Noodles tools fail with 403, "Insufficient scope", or "Resource not accessible"

The token connects but lacks the `write:noodles` scope. If you use the
GitHub CLI (see [Install](#install) to check), check the scopes of your `gh`
login. This prints a masked token, so it's safe to run in the harness with
`!` where supported:

```sh
! gh auth status --hostname github.com
```

In Codex, run `gh auth status --hostname github.com` in your own terminal
instead, because `gh` can fail inside Codex's sandbox.

Agents: if `Token scopes:` doesn't include `write:noodles`, give the user
this command to run in a separate terminal, because it opens a browser
prompt:

```sh
gh auth refresh --hostname github.com --scopes write:noodles
```

This replaces the `gh` token, so pass the new one to your host as in
[Noodles tools are missing](#noodles-tools-are-missing). Codex keeps the
old token in `config.toml` until you save the new one, so restarting alone
doesn't help. Agents in Codex: give the user the single command below that
matches how they set up Codex, quoted verbatim. If you don't know, ask, or
have them run `codex mcp list`: a `Bearer Token Env Var` of `GITHUB_PAT`
means they use `GITHUB_PAT`; `-` means the token is saved in `config.toml`.

If the token is saved in `config.toml`, this refreshes the scope, saves the
new token, and continues the conversation in a new session:

```sh
gh auth refresh --hostname github.com --scopes write:noodles && (umask 077 && d="${CODEX_HOME:-$HOME/.codex}" && mkdir -p "$d" && t="$(gh auth token --hostname github.com)" && [ -n "$t" ] && codex mcp remove noodles-remote && touch "$d/config.toml" && chmod 600 "$d/config.toml" && printf '\n[mcp_servers.noodles-remote]\nurl = "https://api.githubcopilot.com/mcp/x/noodles"\nhttp_headers = { Authorization = "Bearer %s" }\n' "$t" >> "$d/config.toml") && codex --no-daemon fork --last "continue"
```

If they use `GITHUB_PAT`, this refreshes the scope and continues the
conversation with the new token, without changing Codex's config:

```sh
gh auth refresh --hostname github.com --scopes write:noodles && (t="$(gh auth token --hostname github.com)" && [ -n "$t" ] && GITHUB_PAT="$t" codex --no-daemon fork --last "continue")
```

If the scope is already listed, Codex still has an old token: give the
matching command without the `gh auth refresh ... &&` part.

If you use a personal access token instead of `gh`, check its scopes at
<https://github.com/settings/tokens>.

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
