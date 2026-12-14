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

**Agents in Codex or the ChatGPT desktop app:** skip this section and
follow the [Codex agent runbook](#codex-agent-runbook) exactly.

For other hosts, these are the general rules. The install commands and
token steps are in your host's section below, so read both this section
and yours:

- [Copilot CLI and Copilot App](#copilot-cli-and-copilot-app)
- [Claude Code](#claude-code), including Claude Desktop's local **Code** tab
- [Codex](#codex), including the ChatGPT desktop app and its
  [settings steps](#chatgpt-desktop-app)
- [Pi](#pi)

Follow only the section for your host, OS, and shell. Prefer asking the
user to **approve setup in the host** over asking them to paste commands.
Only install or edit configuration on the machine and in the user profile
the host actually uses.

When Noodles is missing, set it up before the user's task, in the same
turn. Don't end your turn by reporting which setup steps you haven't done
yet: do the next one. Read-only checks such as `gh --version` and
`codex mcp list` don't need approval. Your turn should end only with an
approval prompt, the token question below, or a step only the user
can do, such as browser sign-in or a restart. If you can't run commands
at all, say why (for example, a read-only or cloud session), then send
the remaining install commands followed by the token question. Never end
with only a status report.

Check what's already configured and skip completed steps. Explain what
will change, then use the host's approval mechanism for installation,
credential changes, and configuration writes. To ask for approval, run the
command so the host shows its approval prompt; don't end your turn by
describing commands you could have requested. Don't assume approval is
unavailable: request it (in Codex, by running the command with escalated
sandbox permissions) and treat it as unavailable only if the host rejects
the request or says approvals are off. Group related steps when
they can share one approval. If the sandbox blocks setup, request
permission to run outside it if supported; don't ask the user to disable
it. Leave browser consent, masked settings fields, and restarts to the
user. For hosted chat without local access, use the host's connector UI
only if it supports the required authentication.

Before any token step, finish installing the plugin and check whether
`gh --version` works. Then ask the user how to provide a GitHub token with
the `write:noodles` permission, and wait for their answer. Use a choice
prompt only if it waits for the answer before your turn continues, such
as Claude Code's question prompt. Otherwise, make the two options below a
short numbered list at the end of your message and end your turn; the
user replies with a number. Don't describe either option's
steps until they choose. Don't choose for them, don't assume they know
what a token is, and never ask them to paste a token into chat.

Ask only after every earlier setup command has finished and you've
checked its result. If the user says a question disappeared, ask again as
a numbered chat message.

If `gh` works, the options are:

1. **Use the GitHub CLI to set up the token automatically (recommended)**
2. **Create a token in your browser and enter it in settings**

If it doesn't, option 1 is
**Install the GitHub CLI and set up the token automatically**.

After the user chooses option 1, do its steps yourself: request approval
for each command and run it, outside the sandbox if it needs network
access or writes outside the workspace. Don't send the user commands to
run unless the host refused approval or a step must happen in their
browser. After they choose option 2, send its steps in a new message, word
for word, with every link. Don't refer to steps in an earlier message:
some hosts hide the question after it's answered.

**Option 1, `gh` works:** check that the login has the `write:noodles`
scope, then request approval for your host's GitHub CLI setup. If the
scope is missing, refresh it with the sign-in steps below.

**Option 1, `gh` missing:** If `gh` might already be installed but
missing from your `PATH`, say so. Otherwise install it with approval:

- **macOS with Homebrew** (`brew --version` works): `brew install gh`.
- **macOS without Homebrew:** request approval to run the command below
  yourself. Don't send the user
  to the macOS download on <https://cli.github.com>: it's a bare binary
  with no installer, and macOS blocks it when opened from Finder. The
  command downloads the release for the Mac's architecture, checks its
  checksum, and installs `gh` in `~/.local/bin`:

  ```sh
  (set -e; v="$(curl -fsSLI -o /dev/null -w '%{url_effective}' https://github.com/cli/cli/releases/latest | sed -n 's|.*/tag/v||p')"; [ -n "$v" ] || { echo "Couldn't look up the latest GitHub CLI version." >&2; exit 1; }; a="$(uname -m)"; case "$a" in x86_64) a=amd64;; esac; f="gh_${v}_macOS_${a}.zip"; d="$(mktemp -d)"; cd "$d"; curl -fsSLO "https://github.com/cli/cli/releases/download/v${v}/$f"; curl -fsSLO "https://github.com/cli/cli/releases/download/v${v}/gh_${v}_checksums.txt"; s="$(awk -v f="$f" '$2 == f' "gh_${v}_checksums.txt")"; [ -n "$s" ] || { echo "No checksum found for $f." >&2; exit 1; }; printf '%s\n' "$s" | shasum -a 256 -c -; unzip -q "$f"; mkdir -p "$HOME/.local/bin"; cp "${f%.zip}/bin/gh" "$HOME/.local/bin/gh"; chmod +x "$HOME/.local/bin/gh"; "$HOME/.local/bin/gh" --version)
  ```

  If `~/.local/bin` isn't on the `PATH`, use `~/.local/bin/gh` in place
  of `gh` in every later command, including the sign-in and setup
  commands.
- **Windows:** if `winget --version` works, `winget install --id GitHub.cli`.
  Otherwise, have them open <https://cli.github.com>, click
  **Download for Windows**, and run the installer.
- **Linux:** have them open <https://cli.github.com> and follow the
  instructions for their distribution.

Then sign them in without a terminal. Request approval to run
`gh auth login --hostname github.com --web --git-protocol https --scopes write:noodles`
yourself (use `gh auth refresh --hostname github.com --scopes write:noodles`
if they're already signed in without the scope). Without a terminal, it
prints a one-time code and <https://github.com/login/device>, then waits
until the user approves. Keep it running, in the background if your host
would otherwise block until it exits. Send the user the code and the
link, open the link for them (`open` on macOS, `start` on Windows), and
tell them to enter the code and approve. The code only works for this
sign-in and isn't a token, so it's safe to show. When the command exits,
continue with the GitHub CLI setup for your host.

One sign-in is enough: `--scopes write:noodles` already requests the
scope, so don't follow `gh auth login` with `gh auth refresh`. Refresh only
if a scope check that succeeded shows `write:noodles` missing. If the
check itself fails, for example with a DNS or network error in the
sandbox, rerun the same check outside the sandbox instead of signing in
again.

If you can't keep the command running, on macOS write it to a temporary
`.command` file and `open` it, which runs it in a new Terminal window.
Otherwise, give them the command to run in a terminal.

**Option 2:** send this, replacing the last step with your host's steps
for entering the token, numbered and copied in full (for example, steps
2–5 of [ChatGPT desktop app](#chatgpt-desktop-app)):

> 1. Open
>    <https://github.com/settings/tokens/new?scopes=write:noodles&description=Noodles>.
>    Sign in to GitHub if asked. The `write:noodles` box is already
>    checked. Also check `repo` if you need linked private issues or pull
>    requests.
> 2. Scroll down, click **Generate token**, and copy the token it shows.
>    GitHub shows it only once.
> 3. *(your host's steps for entering the token)*
>
> Don't paste the token into this chat. Tell me when you've saved it.

Then wait for them to say they've saved the token, and continue setup.

Never ask for or print a token in chat. Only use `gh auth token` inside a
command that passes it to the host without exposing it in output, logs, or
command arguments. If `GH_TOKEN` or `GITHUB_TOKEN` is set, `gh auth refresh`
can't update that credential. Don't silently switch credential sources.

If approval, local access, or interactive sign-in isn't available, explain
what's blocked and give the remaining commands and clicks in one message,
including how to restart. If approvals are off, say the user can turn them
on in the host's approval or permission setting and ask again. Copy each
command in full, with the user's marketplace source filled in. Don't ask
the user to redo successful steps, summarize the steps, or just send them
a link to this README.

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

**Never run `! gh auth token` in Claude Code:** shell-command output is
added to the session history. Do not paste the token into chat.

Agents in local Claude Code, including Claude Desktop's local **Code**
tab: after installing and
[checking the scope](#noodles-tools-fail-with-403-insufficient-scope-or-resource-not-accessible),
ask for approval to configure the token on stdin if
`claude plugin configure --values-stdin` is available. In a POSIX shell:

```sh
(
  set +x
  t="$(gh auth token --hostname github.com)" || exit 1
  case "$t" in ''|*[!A-Za-z0-9_]*) exit 1 ;; esac
  printf '{"github_token":"%s"}\n' "$t" |
    claude plugin configure noodles@github-noodles --values-stdin
)
```

Otherwise use the masked dialog above, including `/reload-plugins` when
needed. This doesn't configure Claude Chat or Cowork, which use their own
connector settings.

Run the same `/plugin configure` command to replace the token later.

After saving the token, restart Claude Code so it loads `noodles-remote`.
To keep your conversation, exit and run `claude --continue` in the same
directory. Use `/mcp` to check the connection.

### Codex

Agents in Codex, including the ChatGPT desktop app: follow the
[Codex agent runbook](#codex-agent-runbook) below exactly. It replaces
[Agent-assisted setup](#agent-assisted-setup) for Codex.

#### Codex agent runbook

Before running anything, read this whole runbook, from here to
**End of the Codex agent runbook**. It's about 150 lines, so don't read
only part of it. Do these steps in order, in the same turn as the user's
request, before their task. Run only the commands in this runbook. Other
commands in this README, such as the scope checks under
[Troubleshooting](#troubleshooting), aren't part of setup.

Rules for every step:

- **Commands:** run each command exactly as written. The only change you
  may make is replacing `SOURCE` with the marketplace source the user
  named, or `github/noodles-plugin` if they didn't name one. Never change
  `config.toml` any other way: no edit tool, `sed`, `echo`, `>>`,
  `codex mcp add`, or `codex mcp remove`. Never run
  `codex mcp get --json` or print `config.toml`, because both show the
  token.
- **Approval:** there is no separate approval tool. Requesting escalated
  execution *is* the approval request: run each command marked
  *(approval)* with escalated permissions (in Codex, set
  `sandbox_permissions` to `require_escalated` and give a one-line
  justification), and the app shows the user the prompt. Do this
  immediately, without first telling the user what you're about to do or
  deciding whether approval is available. Only after the escalated call
  returns may you conclude anything: if it was refused without the user
  seeing a prompt, send message A; if the user denied it, say which step
  they denied. Either way, end your turn.
- **Messages:** send messages A–F word for word, filling in only the
  parts in angle brackets. Put nothing after them, and end your turn.
  Never ask the user to paste a token into chat.
- **Failures:** if a command fails, send
  `Setup step <number> failed: <the last error line>. I stopped so nothing else changes.`
  and end your turn. Never include a line that contains `Bearer`, `gho_`,
  or `ghp_`. Don't retry another way.
- **When the user replies** (`1`, `2`, `done`, or `retry`), start again at
  step 1. Completed steps are detected and skipped.

**Step 1. Check** (read-only, no approval):

```sh
codex mcp list 2>&1 | grep -E 'noodles-remote|duplicate key|rror'; gh="$(command -v gh || ls "$HOME/.local/bin/gh" 2>/dev/null)"; echo "gh: ${gh:-missing}"; uname -s
```

Use the first rule that matches:

1. Output mentions `duplicate key`: go to step 6.
2. There's no `noodles-remote` row: go to step 2. Don't send message B
   yet.
3. The `noodles-remote` row ends with `Bearer token`: if the Noodles tools
   are available in this chat, setup is done, so do the user's task. If
   they aren't, send message F.
4. The user hasn't answered message B yet: send message B.
5. They replied `1`: go to step 3. Steps 3–5 handle every GitHub CLI
   state, including not signed in, an expired or revoked login, and a
   missing scope, so don't check `gh` any other way.
6. They replied `2`: send message E.

**Step 2. Install the plugin** *(approval)*. When it finishes, go back to
step 1:

```sh
codex plugin marketplace add SOURCE && codex plugin add noodles@github-noodles && (umask 077; f="${CODEX_HOME:-$HOME/.codex}/config.toml"; touch "$f" && { grep -Eq '^[[:space:]]*\[mcp_servers\.("noodles-remote"|noodles-remote)\][[:space:]]*$' "$f" || printf '\n[mcp_servers.noodles-remote]\nurl = "https://api.githubcopilot.com/mcp/x/noodles"\n' >> "$f"; }) && codex mcp list
```

**Step 3. Install the GitHub CLI** if step 1 printed `gh: missing`;
otherwise go to step 4. If `uname -s` printed `Darwin`, run this
*(approval)*, then go to step 4:

```sh
(set -e; v="$(curl -fsSLI -o /dev/null -w '%{url_effective}' https://github.com/cli/cli/releases/latest | sed -n 's|.*/tag/v||p')"; [ -n "$v" ] || { echo "Couldn't look up the latest GitHub CLI version." >&2; exit 1; }; a="$(uname -m)"; case "$a" in x86_64) a=amd64;; esac; f="gh_${v}_macOS_${a}.zip"; d="$(mktemp -d)"; cd "$d"; curl -fsSLO "https://github.com/cli/cli/releases/download/v${v}/$f"; curl -fsSLO "https://github.com/cli/cli/releases/download/v${v}/gh_${v}_checksums.txt"; s="$(awk -v f="$f" '$2 == f' "gh_${v}_checksums.txt")"; [ -n "$s" ] || { echo "No checksum found for $f." >&2; exit 1; }; printf '%s\n' "$s" | shasum -a 256 -c -; unzip -q "$f"; mkdir -p "$HOME/.local/bin"; cp "${f%.zip}/bin/gh" "$HOME/.local/bin/gh"; chmod +x "$HOME/.local/bin/gh"; "$HOME/.local/bin/gh" --version)
```

On any other system, send message C.

**Step 4. Sign in to GitHub** *(approval)*. Run this in the background
or with a long timeout, so it keeps waiting while the user approves:

```sh
gh="$(command -v gh || echo "$HOME/.local/bin/gh")"; if "$gh" auth status --hostname github.com 2>&1 | grep -q "write:noodles"; then echo "Noodles scope: OK"; elif "$gh" auth status --hostname github.com >/dev/null 2>&1; then "$gh" auth refresh --hostname github.com --scopes write:noodles; else "$gh" auth login --hostname github.com --web --git-protocol https --scopes write:noodles; fi
```

If it prints `Noodles scope: OK`, go to step 5. If it prints a one-time
code, run `open https://github.com/login/device` (`start` on Windows) and
send message D. When the command exits successfully, go to step 5.
Never start a second sign-in while the first one is still waiting.

**Step 5. Save the token** *(approval)*. When it finishes, go to step 1:

```sh
(set +x; umask 077 && gh="$(command -v gh || echo "$HOME/.local/bin/gh")" && d="${CODEX_HOME:-$HOME/.codex}" && t="$("$gh" auth token --hostname github.com)" && [ -n "$t" ] && touch "$d/config.toml" && awk '/^[[:space:]]*\[/{s=($0 ~ /^[[:space:]]*\[mcp_servers\.("noodles-remote"|noodles-remote)(\..*)?\][[:space:]]*$/)} !s' "$d/config.toml" > "$d/config.toml.tmp" && mv "$d/config.toml.tmp" "$d/config.toml" && chmod 600 "$d/config.toml" && printf '\n[mcp_servers.noodles-remote]\nurl = "https://api.githubcopilot.com/mcp/x/noodles"\nhttp_headers = { Authorization = "Bearer %s" }\n' "$t" >> "$d/config.toml") && codex mcp list
```

**Step 6. Repair `config.toml`** *(approval)*. This keeps the newest
`noodles-remote` entry. Then go to step 1:

```sh
f="${CODEX_HOME:-$HOME/.codex}/config.toml"; cp -p "$f" "$f.bak" && awk -v n="$(grep -Ec '^[[:space:]]*\[mcp_servers\.("noodles-remote"|noodles-remote)\][[:space:]]*$' "$f")" '/^[[:space:]]*\[/{if($0 ~ /^[[:space:]]*\[mcp_servers\.("noodles-remote"|noodles-remote)\][[:space:]]*$/)k++; s=($0 ~ /^[[:space:]]*\[mcp_servers\.("noodles-remote"|noodles-remote)(\..*)?\][[:space:]]*$/) && k<n} !s' "$f.bak" > "$f.tmp" && mv "$f.tmp" "$f" && chmod 600 "$f" && rm "$f.bak" && codex mcp list
```

**Messages:**

- **A (approvals off):**
  > Setup needs to change files in your home folder (`~/.codex`), which
  > requires your approval, but this chat can't ask for it. Change this
  > chat's permissions to a setting that asks for approval, then reply
  > `retry`.
- **B (token question):**
  > Noodles is installed. To connect it, I need a GitHub token with the
  > `write:noodles` permission. Reply with 1 or 2:
  >
  > 1. Use the GitHub CLI to set up the token for me. I'll install the
  >    GitHub CLI first if needed.
  > 2. I'll create a token in my browser and enter it in settings.
- **C (install the GitHub CLI yourself):**
  > Install the GitHub CLI from <https://cli.github.com>, then reply
  > `done`.
- **D (sign-in code):**
  > I opened <https://github.com/login/device>. Enter the code
  > `<code>` and approve access. The code only works for this sign-in and
  > isn't a token. Reply `done` when GitHub says you're connected.
- **E (browser token)**, in the ChatGPT desktop app:
  > 1. Open
  >    <https://github.com/settings/tokens/new?scopes=write:noodles&description=Noodles>.
  >    Sign in to GitHub if asked. The `write:noodles` box is already
  >    checked. Also check `repo` if you need linked private issues or
  >    pull requests.
  > 2. Scroll down, click **Generate token**, and copy the token it
  >    shows. GitHub shows it only once.
  > 3. In the ChatGPT desktop app, open **Settings**. Under
  >    **Integrations**, select **Plugins**, then switch to the **MCPs**
  >    tab.
  > 4. Click the gear icon next to `noodles-remote`.
  > 5. Under **Headers**, add a header. Name it `Authorization`. Set its
  >    value to `Bearer YOUR_TOKEN`: the word `Bearer`, a space, and then
  >    the token you copied in place of `YOUR_TOKEN`. Click **Save**.
  > 6. Turn `noodles-remote` off and back on, then click the refresh icon
  >    that appears.
  >
  > Don't paste the token into this chat. Reply `done` when you've saved
  > it.

  In the Codex CLI, send steps 1–2, then the
  [hidden-input command](#without-the-github-cli) for the user to run in
  their own terminal.
- **F (reload):**
  > Noodles is set up. In the ChatGPT desktop app, open **Settings** >
  > **Plugins** > **MCPs**, turn `noodles-remote` off and back on, and
  > click the refresh icon. Then start a new chat and send your request
  > again.

  In the Codex CLI, tell the user to run
  `codex --no-daemon fork --last "continue"` in a terminal instead.

**End of the Codex agent runbook.**

Saving the token in plain text in `config.toml` is the supported setup.
Tell the user, but don't refuse because of it or switch to the
`GITHUB_PAT` option below unless they ask for it.

Codex doesn't ask for a token, and `codex mcp login` doesn't work with this
server. The setup command below needs the GitHub CLI installed and signed
in. Without it, use the [ChatGPT desktop app](#chatgpt-desktop-app)
settings in that app, or [enter a token in the Codex CLI](#without-the-github-cli).
Check your token's scopes with the GitHub CLI steps under
[Claude Code](#claude-code). The command installs the plugin and saves your
`gh` token in Codex's user configuration. Agents: run it on the same host
as Codex, outside the sandbox if needed. If you can't get approval, give
the user the command to run in a terminal.

```sh
codex plugin marketplace add github/noodles-plugin && codex plugin add noodles@github-noodles && (set +x; umask 077 && d="${CODEX_HOME:-$HOME/.codex}" && mkdir -p "$d" && t="$(gh auth token --hostname github.com)" && [ -n "$t" ] && touch "$d/config.toml" && awk '/^[[:space:]]*\[/{s=($0 ~ /^[[:space:]]*\[mcp_servers\.("noodles-remote"|noodles-remote)(\..*)?\][[:space:]]*$/)} !s' "$d/config.toml" > "$d/config.toml.tmp" && mv "$d/config.toml.tmp" "$d/config.toml" && chmod 600 "$d/config.toml" && printf '\n[mcp_servers.noodles-remote]\nurl = "https://api.githubcopilot.com/mcp/x/noodles"\nhttp_headers = { Authorization = "Bearer %s" }\n' "$t" >> "$d/config.toml")
```

On Windows, use Git Bash, not PowerShell, for this command. Verify that
Windows file permissions protect `config.toml` before saving a token;
`chmod 600` alone is not a Windows access control.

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

The setup command doesn't print the token and stops if `gh` returns none.
Run the credential-saving part again to replace the token after it changes.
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

#### Without the GitHub CLI

In the ChatGPT desktop app, use its [settings](#chatgpt-desktop-app). For
the Codex CLI, install the plugin, then have the user run this in their own
terminal. It asks for the token without showing it and saves it in
`config.toml`:

```sh
(set +x; umask 077 && d="${CODEX_HOME:-$HOME/.codex}" && mkdir -p "$d" && printf 'GitHub token: ' && IFS= read -rs t && echo && [ -n "$t" ] && touch "$d/config.toml" && awk '/^[[:space:]]*\[/{s=($0 ~ /^[[:space:]]*\[mcp_servers\.("noodles-remote"|noodles-remote)(\..*)?\][[:space:]]*$/)} !s' "$d/config.toml" > "$d/config.toml.tmp" && mv "$d/config.toml.tmp" "$d/config.toml" && chmod 600 "$d/config.toml" && printf '\n[mcp_servers.noodles-remote]\nurl = "https://api.githubcopilot.com/mcp/x/noodles"\nhttp_headers = { Authorization = "Bearer %s" }\n' "$t" >> "$d/config.toml") && codex --no-daemon fork --last "continue"
```

Agents: this command reads from the keyboard, so you can't run it for the
user.

#### ChatGPT desktop app

Without the GitHub CLI, enter the token in the app's settings instead of
running the setup command. First install the plugin:

```sh
codex plugin marketplace add github/noodles-plugin && codex plugin add noodles@github-noodles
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
[Codex agent runbook](#codex-agent-runbook). Never ask for the token in chat.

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

The token connects but lacks the `write:noodles` scope. If you use the
GitHub CLI, check the scopes of your `gh` login without showing the token:

```sh
gh auth status --active --hostname github.com --json hosts --jq '(.hosts["github.com"] // [])[] | {state, scopes}'
```

Agents: if the active login is missing `write:noodles`, ask for approval
to refresh it. The user completes consent in their browser. If the host
can't support the interactive prompt, give them the command to run in
their terminal:

```sh
gh auth refresh --hostname github.com --scopes write:noodles
```

This replaces the `gh` token, so pass the new one to your host as in
[Noodles tools are missing](#noodles-tools-are-missing). Codex keeps the
old token in `config.toml` until you save the new one, so restarting alone
doesn't help. In local Codex, use `codex mcp list` to identify how the
server gets its token. If it's stored in `config.toml`, ask for approval to
rerun just the credential-saving part of [Codex setup](#codex), then have
the user restart their host. If `Bearer Token Env Var` is `GITHUB_PAT`,
the user needs to relaunch from the terminal that supplies it.

For a manual CLI fallback, use the matching command below:

If the token is saved in `config.toml`, this refreshes the scope, saves the
new token, and continues the conversation in a new session:

```sh
gh auth refresh --hostname github.com --scopes write:noodles && (set +x; umask 077 && d="${CODEX_HOME:-$HOME/.codex}" && mkdir -p "$d" && t="$(gh auth token --hostname github.com)" && [ -n "$t" ] && touch "$d/config.toml" && awk '/^[[:space:]]*\[/{s=($0 ~ /^[[:space:]]*\[mcp_servers\.("noodles-remote"|noodles-remote)(\..*)?\][[:space:]]*$/)} !s' "$d/config.toml" > "$d/config.toml.tmp" && mv "$d/config.toml.tmp" "$d/config.toml" && chmod 600 "$d/config.toml" && printf '\n[mcp_servers.noodles-remote]\nurl = "https://api.githubcopilot.com/mcp/x/noodles"\nhttp_headers = { Authorization = "Bearer %s" }\n' "$t" >> "$d/config.toml") && codex --no-daemon fork --last "continue"
```

If they use `GITHUB_PAT`, this refreshes the scope and continues the
conversation with the new token, without changing Codex's config:

```sh
gh auth refresh --hostname github.com --scopes write:noodles && (set +x; t="$(gh auth token --hostname github.com)" && [ -n "$t" ] && GITHUB_PAT="$t" codex --no-daemon fork --last "continue")
```

If the scope is already listed, Codex still has an old token: give the
matching command without the `gh auth refresh ... &&` part.

If you use a personal access token instead of `gh`, check its scopes at
<https://github.com/settings/tokens>.

### Codex reports a duplicate key in `config.toml`

If a `codex` command fails with `duplicate key` at
`[mcp_servers.noodles-remote]`, `config.toml` has more than one
`noodles-remote` entry, and every `codex` command fails until it's fixed.
This keeps the last entry, which holds the newest token, removes the
others, and saves the old file as `config.toml.bak`. It prints only the
section names, not their values:

```sh
f="${CODEX_HOME:-$HOME/.codex}/config.toml"; cp -p "$f" "$f.bak" && awk -v n="$(grep -Ec '^[[:space:]]*\[mcp_servers\.("noodles-remote"|noodles-remote)\][[:space:]]*$' "$f")" '/^[[:space:]]*\[/{if($0 ~ /^[[:space:]]*\[mcp_servers\.("noodles-remote"|noodles-remote)\][[:space:]]*$/)k++; s=($0 ~ /^[[:space:]]*\[mcp_servers\.("noodles-remote"|noodles-remote)(\..*)?\][[:space:]]*$/) && k<n} !s' "$f.bak" > "$f.tmp" && mv "$f.tmp" "$f" && chmod 600 "$f" && grep -n '^[[:space:]]*\[' "$f"
```

Once `codex mcp list` works again, delete the backup, which also holds the
token: `rm "${CODEX_HOME:-$HOME/.codex}/config.toml.bak"`. Then reload
`noodles-remote` as in step 5 of [ChatGPT desktop app](#chatgpt-desktop-app).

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
