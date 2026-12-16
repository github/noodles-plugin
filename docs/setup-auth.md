# Guide a user through Noodles setup

Use this guide when the user or their handoff asks for setup, or when
Noodles tools are missing for a Noodles task. Get consent before
changing anything, as described below. Identify the
active client, surface (terminal, IDE, or desktop tab), and machine
where its MCP runs. Ask if unclear: a `claude` or `codex` executable or a
browser sign-in does not identify the client. A remote terminal cannot
configure a desktop profile on another machine.

Start with read-only checks and skip completed steps. Explain the exact
next command or setting and get consent before installing or upgrading
software, changing credentials, or writing to a user profile. Follow the
host's actual approval rules. Preserve the user's marketplace source
(including an approved local checkout); if it is inaccessible, do not
silently replace it. Do not locate or execute scripts from a plugin cache.
If you cannot act, give exact user-terminal or UI steps for that client,
then resume at the blocked step when the user returns.

## Who runs each command

Prefer to run setup commands yourself, through the host's approval, when
their output contains no secret. Show one native command at a time and
say what it does. For example: `gh --version`,
`gh auth status --active --hostname github.com`, package manager
installs, and client checks such as `claude plugin list`,
`codex plugin list`, or `codex mcp list`. Don't write ad hoc shell
scripts, wrapper functions, or config-file edits in their place; if a
native command or the client's settings can't do a step, explain the
manual step.

Hand a command to the user only when it would reveal a credential,
needs a private prompt, starts the client session they'll use, or the
host can't run it. The one-time code that `gh auth login` and
`gh auth refresh` print isn't a credential: it only approves the
sign-in that the waiting `gh` process started, and the token goes to
that process. Run these commands yourself, with network access and
approval, and relay the code and <https://github.com/login/device>.
Relay only a code from a sign-in you started; never ask the user for a
code or token. If the host can't grant network access, the user
declines escalation, or the host can't keep the command running while
the user approves, give the user the command for a private terminal.

A private terminal is one whose output the agent can't read. Use the
client guide to choose one. An integrated terminal is private only if
the client guide says the agent can't read it. Otherwise, use a
terminal outside the client.

Unsetting variables (for example, with `env -u`) doesn't change what a
command prints: `gh auth token` always outputs the token, so never run
it in agent tooling with its output visible. The only exception is a
client guide's pipeline that sends the token straight into the client's
own credential storage and prints nothing secret.

## Choose a credential

The Noodles MCP is `https://api.githubcopilot.com/mcp/x/noodles`. Confirm
that URL before entering a bearer token. Use `write:noodles` for edits,
or `read:noodles` for read-only access where available. `repo` may also be
needed for linked private resources.

For clients that accept a bearer token, offer the user a
[classic personal access token](https://github.com/settings/tokens/new?scopes=write:noodles&description=Noodles)
or their stored GitHub CLI OAuth token. Explain that the latter can have
broader permissions and how the client stores the token before they
choose. `gh` stores its token in the system keyring when available but
can fall back to a plaintext file; `gh auth status` shows which
(`(keyring)` or a file path). Mention a plaintext fallback before the
user relies on that login. A browser-created token does not require `gh`.

The user enters the credential privately in the client's own control or
loads it into their own terminal environment. Never ask for a token in
chat, put it in a command argument or URL, or share a personal token
through an organization-wide connector. Don't read back a secret or
paste full client config or unredacted debug logs into chat.

## Use GitHub CLI, if chosen

1. Check `gh --version`. If missing or too old for the required commands,
   ask before installing or upgrading. Use the
   [official installation instructions](https://github.com/cli/cli#installation)
   for the user's OS and existing package manager. On Windows with
   `winget`, use `winget install --id GitHub.cli --exact` or
   `winget upgrade --id GitHub.cli --exact` as appropriate. Let the user
   review any source or package agreements; for a non-interactive run,
   add `--disable-interactivity --accept-source-agreements
   --accept-package-agreements` only with their explicit consent. Open a
   new terminal if `PATH` did not refresh. Do not replace a user-local
   `gh` symlink or overwrite its target; use the manager that owns it or
   ask the user to choose a separate installation.
2. Run `gh auth status`, `gh auth login`, and `gh auth refresh`
   yourself, as described in [who runs each command](#who-runs-each-command).
   In a POSIX shell, prefix each one with
   `env -u GH_TOKEN -u GITHUB_TOKEN -u GH_DEBUG -u DEBUG` rather than
   writing a script: `GH_TOKEN` and `GITHUB_TOKEN` override the stored
   login (and `gh auth refresh` can't update them), and the debug
   variables can log credentials. A private terminal is only for
   commands the user runs; there, have them turn off shell tracing and
   unset the same variables first. Run
   `gh auth status --active --hostname github.com` (without `--show-token`)
   to confirm the intended account and check its scopes. These commands
   need network access. Without it (for example, in a sandbox), the status
   check reports a valid token as invalid. If it shows a DNS or connection
   error, rerun it with network access, escalating where the host
   sandboxes commands, before treating the login as invalid.
3. If signed out, run
   `env -u GH_TOKEN -u GITHUB_TOKEN -u GH_DEBUG -u DEBUG gh auth login --hostname github.com --scopes write:noodles`.
   If signed in but missing the scope, run
   `env -u GH_TOKEN -u GITHUB_TOKEN -u GH_DEBUG -u DEBUG gh auth refresh --hostname github.com --scopes write:noodles`.
   In other shells, unset the same variables first. Without a terminal,
   `gh` prints the one-time code and URL, then waits; it doesn't need
   Enter. Allow it several minutes (or use a background session the host
   supports), send the user the code and URL, and wait for their reply.
   Then check the command's exit status and rerun the status check. If
   network access or escalation is unavailable or declined, or the host
   stops the command before approval, give the user the same command for
   a private terminal. Do not force a Git protocol:
   if prompted, have the user keep their existing preference (check with
   `gh config get git_protocol --host github.com`) or choose one.
4. If a private GitHub marketplace still cannot clone, check that Git is
   using the intended account and protocol. For HTTPS only, discuss
   `gh auth setup-git --hostname github.com` before running it: it
   changes Git's credential helper. For SSH, troubleshoot the existing
   SSH setup instead. Retry the same approved source.

If the user needs to copy the stored token into a private client field,
only they should run `gh auth token --hostname github.com` in a private
terminal, not in agent tooling or a terminal whose output is
shared with the conversation. Stop if retrieval fails or yields no token.

## Troubleshoot the connection

- **Read-only or missing capability:** Use only the tools provided by the
  `noodles-remote` server, not another GitHub connector or app that also
  exposes GitHub or Noodles tools. Don't conclude that access is
  read-only from tool lists, capability labels, or connector metadata.
  To check write access, make the approved write once and report its
  exact error, without credentials. If it fails, use the bullets below.
- **Plugin installed but no tools, or 401:** Check that the right profile
  has a credential and uses the expected server URL. Use that client's
  reload instructions once; don't repeat sign-in just to reload.
- **403 or 404:** Check the credential the client actually uses, its
  Noodles scope, the account's access to the target, and organization
  [SSO](https://noodles.github.com). A working GitHub CLI login does not
  prove a client is using that token. Also check `repo` for linked
  private resources. Get approval before replacing credentials.
- **OAuth registration error or missing private bearer control:** Don't
  invent OAuth client credentials or install a proxy. If the surface
  cannot connect with the required credential, name the limitation and
  direct the user to a supported client.

## Finish the original request

Confirm the Noodles tools are available and make a read-only call to the
requested Noodle. A saved credential or a server listed in settings
doesn't establish that it works. Report failures without credentials.

After the read succeeds, continue with the user's original request.
Setup is a step toward it, not the end. For example, create the
requested page with `noodle_create_doc` once and share its link,
following the skill's approval rules for writes.

If setup needs a new session, first give the user a short prompt to
paste there that restates the original request and destination
(Noodle and Doc URLs) and contains no credentials. Where the client can
resume a conversation (`claude --continue`,
`codex --no-daemon fork --last`), it keeps the original request; check
it's the intended conversation before continuing.

Setup approval does not authorize unrelated work, pushes, or PRs.
