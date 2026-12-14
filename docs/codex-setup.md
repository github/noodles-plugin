# Noodles setup for Codex agents

This runbook is for agents in Codex, including the ChatGPT desktop app.
It is the only setup procedure for Codex. Don't use the setup commands in
`README.md`.

Before running anything, read this whole file, through
**End of the Codex agent runbook**. Don't read only part of it. Do these
steps in order, in the same turn as the user's request, before their task. Run only the commands in this runbook. Other
commands in `README.md`, such as its scope checks, aren't part of setup.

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
- **Messages:** send messages A–G word for word, filling in only the
  parts in angle brackets. Put nothing after them, and end your turn.
  Never ask the user to paste a token into chat.
- **Failures:** if a command fails, send
  `Setup step <number> failed: <the last error line>. I stopped so nothing else changes.`
  and end your turn. Never include a line that contains `Bearer`, `gho_`,
  or `ghp_`. Don't retry another way.
- **Plain-text token:** steps 5 and E save the token in plain text in
  `config.toml`. That's the supported setup, so don't refuse or choose a
  different method because of it.
- **When the user replies** (`1`, `2`, `done`, or `retry`), start again at
  step 1. Remember whether they chose `1` or `2`. Completed steps are detected and skipped.

**Step 1. Check** (read-only, no approval):

```sh
codex plugin list 2>&1 | grep -E 'noodles@github-noodles|duplicate key|rror'; codex mcp list 2>&1 | grep -E 'noodles-remote|duplicate key|rror'; gh="$(command -v gh || ls "$HOME/.local/bin/gh" 2>/dev/null)"; echo "gh: ${gh:-missing}"; uname -s
```

Use the first rule that matches:

1. Output mentions `duplicate key`: go to step 6.
2. The `noodles@github-noodles` row says `installed` and the
   `noodles-remote` row ends with `Bearer token`: if the Noodles tools are
   available in this chat, setup is done, so do the user's task. If they
   aren't, send message F.
3. The user chose `1` (in reply to message B or G): go to step 3. Steps
   3–5 handle every GitHub CLI state, including not signed in, an expired
   or revoked login, and a missing scope, so don't check `gh` any other
   way.
4. There's no `noodles@github-noodles` row that says `installed`, or no
   `noodles-remote` row: go to step 2. Don't send message B yet.
5. The user hasn't answered message B yet: send message B.
6. They chose `2`: send message E.

**Step 2. Install the plugin** *(approval)*. When it finishes, go back to
step 1. If it fails with a `git clone` error that mentions `Username`,
`password`, `git-credential`, or `Authentication failed`, Git can't sign in
to GitHub to download the plugin: send message G instead of the failure
message.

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
gh="$(command -v gh || echo "$HOME/.local/bin/gh")"; if "$gh" auth status --hostname github.com 2>&1 | grep -q "write:noodles"; then echo "Noodles scope: OK"; elif "$gh" auth status --hostname github.com >/dev/null 2>&1; then "$gh" auth refresh --hostname github.com --scopes write:noodles; else "$gh" auth login --hostname github.com --web --git-protocol https --scopes write:noodles; fi && "$gh" auth setup-git --hostname github.com
```

This also lets Git use the GitHub CLI to sign in to GitHub. If it prints
a one-time code, run `open https://github.com/login/device` (`start` on
Windows) and send message D. When the command exits successfully, go to
step 2 if step 1 showed no `noodles@github-noodles` row that says
`installed`; otherwise go to step 5.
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
  [hidden-input command](../README.md#without-the-github-cli) for the user to run in
  their own terminal.
- **F (reload):**
  > Noodles is set up. In the ChatGPT desktop app, open **Settings** >
  > **Plugins** > **MCPs**, turn `noodles-remote` off and back on, and
  > click the refresh icon. Then start a new chat and send your request
  > again.

  In the Codex CLI, tell the user to run
  `codex --no-daemon fork --last "continue"` in a terminal instead.
- **G (GitHub sign-in needed to install):**
  > Installing Noodles from GitHub needs a GitHub sign-in that Git can
  > use, and this computer doesn't have one. Reply `1` and I'll install
  > the GitHub CLI, sign you in, and finish setup.

**End of the Codex agent runbook.**
