# Shared GitHub authorization steps

This is a helper for the harness runbooks, not a standalone setup flow.
Return to the calling runbook after the requested action. It decides when
to ask the token question, where to store the token, and how to reload.
The active client and the credential source are separate choices. If
the active client is unknown, identify it with the
[setup router](../README.md#agent-assisted-setup) before offering token
options. Keep both choices when resuming after consent or token entry.

## Common decision tree

Every harness follows these branches; only its approval, token-entry,
and reload mechanisms differ:

1. If a Noodles read succeeds, keep the existing setup. If configuration
   exists but tools need reloading, follow the harness's reload step.
2. Finish installation and registration, then offer **GitHub CLI** or
   **browser token** and wait. If fetching an internal marketplace first
   requires GitHub authentication, explain that dependency and get the
   user's choice before installing or signing in.
3. Before the user chooses, explain that the full GitHub CLI token may
   include broader permissions (such as `repo` and `read:org`). A classic
   browser token can be limited to `write:noodles` unless linked private
   resources require `repo`. State where this harness stores the token.
4. **GitHub CLI:** detect a supported `gh`, otherwise use the OS/package-manager/
   binary branches below. Check the active account and its scope, sign in
   or refresh only if required, then return to the harness's token-storage step.
5. **Browser-created token:** don't install `gh`. Send token creation and
   the active client's private entry steps together, then wait. For Codex
   CLI, use the hidden terminal prompt in its runbook.
6. Reload that harness once and verify a Noodles read. Don't claim success
   from installation or configuration status alone.

## Rules

- Use the calling harness's approval mechanism. There is no universal
  approval tool or escalation flag.
- Run on the machine and in the user profile that actually runs the MCP
  client. Credentials saved by a remote workspace stay on that host.
- Never print a token, put one in command arguments, or ask for one in
  chat. Disable shell tracing before reading a token.
- The auth helper refuses to continue when `GH_TOKEN` or `GITHUB_TOKEN` is
  set, without printing its value. Ask the user whether to update that
  credential outside chat or use a stored GitHub CLI login in a shell
  without those variables. Don't silently switch sources.
- A failed network check does not prove a missing login or scope. Report
  the error without credentials; request the host's network permission if
  supported. Don't start a second sign-in to fix DNS or network access.

## Install GitHub CLI

**GitHub CLI 2.81.0 or newer is required for the CLI option.** Resolve
`PLUGIN_ROOT` to the approved checkout or installed plugin, then run
`sh "PLUGIN_ROOT/setup/gh-auth.sh" executable` to find a supported `gh`.
It checks `PATH` and `~/.local/bin`.

Request approval and run the installation yourself where the harness
supports it. Don't send the user to Finder to open a bare macOS binary.

All four harnesses use the same installer and branching logic:

| Environment | Action |
| --- | --- |
| Supported `gh` on `PATH` or in `~/.local/bin` | Reuse it; do not reinstall |
| Older installed `gh` | Offer an approved `--upgrade` or the browser-token option |
| macOS with working Homebrew | `brew install gh` |
| macOS without Homebrew | Download the architecture-matched official zip |
| Windows with working winget | `winget install --id GitHub.cli --exact` |
| Windows without winget | Download the architecture-matched official zip |
| Linux | Download the architecture-matched official tarball |
| Unsupported OS/CPU or missing download tools | Stop with a specific error; use fallback |

The binary path verifies the official release checksum before extraction,
installs only to `~/.local/bin`, and cleans up its temporary download.
Don't install Homebrew or winget just to install GitHub CLI.

Resolve `PLUGIN_ROOT` to the actual local folder containing this runbook's
`setup/` directory: the user's approved checkout or the installed plugin.
Request approval and run (with the resolved, quoted path):

```sh
sh "PLUGIN_ROOT/setup/install-gh.sh"
```

Don't copy or retype the install script into a shell command. If the
script isn't available locally, use the fallback's official installer
instructions rather than silently fetching a different plugin source.

On Windows, run the script in Git Bash; don't paste POSIX shell commands
into PowerShell. If Git Bash isn't available, request approval to run
winget directly when available, otherwise give the user the official
Windows installer at <https://cli.github.com>. Before saving a Codex token,
follow the harness runbook: the shell writer stops on Windows because it
cannot verify the ACLs of both the directory and replacement file.

For an explicitly approved update, run
`sh "PLUGIN_ROOT/setup/install-gh.sh" --upgrade`. This uses Homebrew or
winget where applicable, or installs a checksum-verified current binary
in the user profile. Check `gh-auth.sh executable` again before sign-in.
A winget installation may need a new terminal before `PATH` updates.

If installation isn't possible through the host, use the
[fallback runbook](setup-fallback.md). Don't repeat successful steps.

## Authenticate before installing a private marketplace

Before marketplace files are available,
`PLUGIN_ROOT/setup/gh-auth.sh` does not exist. Don't try to run it from an
uninstalled package. If the approved GitHub marketplace is private and
Git cannot clone it, ask whether the user wants GitHub CLI authentication;
don't silently switch to another source.

Use an existing GitHub CLI 2.81.0 or newer, if available. Otherwise, with
the user's approval, install it using a working Homebrew on macOS, winget
on Windows, or the official downloads at <https://cli.github.com> for
other environments. After installation, locate it with `command -v gh`
or check `~/.local/bin/gh`; use the actual path below if it's not on
`PATH`.

Check the active account and scopes:

```sh
GH="$(command -v gh || printf '%s' "$HOME/.local/bin/gh")"
"$GH" auth status --active --hostname github.com
```

If needed, sign in with `"$GH" auth login --hostname github.com --web
--git-protocol https --scopes write:noodles`, or add the scope to the
intended existing account with `"$GH" auth refresh --hostname github.com
--scopes write:noodles`. Then configure Git to use that login:

```sh
"$GH" auth setup-git --hostname github.com
```

Retry cloning only the same approved marketplace. After installation,
use its packaged helpers for subsequent auth checks and installation.

## Authenticate before installing a private marketplace

Before marketplace files are available,
`PLUGIN_ROOT/setup/gh-auth.sh` does not exist. Don't try to run it from an
uninstalled package. If the approved GitHub marketplace is private and
Git cannot clone it, ask whether the user wants GitHub CLI authentication;
don't silently switch to another source.

Use an existing GitHub CLI 2.81.0 or newer, if available. Otherwise, with
the user's approval, install it using a working Homebrew on macOS, winget
on Windows, or the official downloads at <https://cli.github.com> for
other environments. After installation, locate it with `command -v gh`
or check `~/.local/bin/gh`; use the actual path below if it's not on
`PATH`.

Check the active account and scopes:

```sh
GH="$(command -v gh || printf '%s' "$HOME/.local/bin/gh")"
"$GH" --version
"$GH" auth status --active --hostname github.com
```

For a public marketplace, sign in or refresh with `write:noodles`:

```sh
"$GH" auth login --hostname github.com --web --git-protocol https --scopes write:noodles
# For an existing account that lacks the scope:
"$GH" auth refresh --hostname github.com --scopes write:noodles
```

For a **private** marketplace, include `repo` because Git needs access to
the repository:

```sh
"$GH" auth login --hostname github.com --web --git-protocol https --scopes write:noodles,repo
# For an existing account:
"$GH" auth refresh --hostname github.com --scopes write:noodles,repo
```

Then configure Git to use that login:

```sh
"$GH" auth setup-git --hostname github.com
```

Retry cloning only the same approved marketplace. After installation,
use its packaged helpers for subsequent auth checks and installation.

## Sign in with `write:noodles`

Run this with the calling harness's approval. It checks the active
GitHub.com account using structured output and prints only a status and,
for successful checks, the active login name:

```sh
sh "PLUGIN_ROOT/setup/gh-auth.sh" status
```

Use the result:

1. `ready <login>`: return to the harness runbook without another sign-in.
2. `missing-scope <login>`: after confirming that is the intended account,
   request approval for `sh "PLUGIN_ROOT/setup/gh-auth.sh" refresh`.
3. `signed-out` or `invalid-credential`: request approval for
   `sh "PLUGIN_ROOT/setup/gh-auth.sh" login`.
4. `check-failed`, `unknown`, or a failed command: stop. If network
   permission is the issue, request it where supported and retry only the
   check. Never interpret a failed check as a missing login or scope.

Keep the login or refresh command running while the user completes browser
consent. Relay the one-time device code and
<https://github.com/login/device>; open the page with the host's supported
browser-opening mechanism. The code is not a token. End the message with:

> Enter this one-time code on GitHub and approve access. Don't send me a
> token. Reply `done` when GitHub says you're connected.

After `done`, resume the original process and check its exit status. Don't
launch another login while it is waiting. A successful login already
requested the scope; don't immediately refresh it again. If the harness
cannot keep a process alive, give the user that exact sign-in command to
run in their own terminal instead.

Only when Git needs authorization to fetch the approved marketplace,
request approval for `sh "PLUGIN_ROOT/setup/gh-auth.sh" setup-git`. This
changes Git's credential helper; it isn't needed for a local marketplace.

## Recover after one reload

If tools are still missing after the harness's reload, or a read fails,
check the connection error and confirm which credential the server uses.
`Bearer token` in a listing only means a credential is configured.

- **401 / rejected token:** confirm the source and account, then offer
  approved replacement through the same harness. Do not silently switch
  from a PAT or environment credential to `gh`.
- **403 / insufficient scope / resource not accessible:** check that the
  configured credential belongs to the intended account, includes the
  required scope, and has access to the Noodle and any linked private
  repository. A scoped `gh` login does not prove which token the harness
  uses. Refresh or replace it only if the diagnosis calls for it.
- **Connection, permissions, or missing tools without an auth error:**
  report the blocker and use the [fallback](setup-fallback.md). Don't
  cycle through reloads or sign-ins.

## Create a browser token

After the user chooses the browser option, send these steps followed by
the calling runbook's token-entry steps, in the same new message:

> 1. Open
>    <https://github.com/settings/tokens/new?scopes=write:noodles&description=Noodles>.
>    Sign in if asked. The `write:noodles` scope is selected. Also select
>    `repo` if you need linked private issues or pull requests.
> 2. Click **Generate token** and copy the token. GitHub shows it only
>    once.
>
> Don't paste the token into chat.

Don't send these instructions before the choice, or refer the user to
steps hidden in an earlier message.
