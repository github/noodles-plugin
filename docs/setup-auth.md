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

Run commands whose output contains no secret yourself, with host
approval. Show and explain one native command at a time (for example,
`gh --version`, `gh auth status --active --hostname github.com`,
package installs, or `claude plugin list` and `codex mcp list`). Don't
substitute scripts, wrappers, or config edits; if native commands or
settings can't do a step, explain the manual step.

Hand a command to the user only if it would reveal a credential, needs
a private prompt, starts the client session they'll use, or the host
can't run it. Run `gh auth login` and `gh auth refresh` yourself, with
network access and approval. Their one-time code isn't a credential: it
only approves the sign-in your waiting `gh` process started, so relay it
with <https://github.com/login/device>. Never ask the user for a code or
token. If network access or escalation is unavailable or declined, or
the host can't keep the command waiting, give the user the command for
a private terminal.

A private terminal is one the agent can't read: outside the client,
unless the client guide says its integrated terminal is private.

`gh auth token` prints the token even with `env -u`, so never run it in
agent tooling with its output visible. The only exception is a client
guide's pipeline that sends it straight into the client's credential
store and prints nothing secret.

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
2. Run `gh` auth commands yourself with network access, as in
   [who runs each command](#who-runs-each-command). In a POSIX shell,
   prefix each with `env -u GH_TOKEN -u GITHUB_TOKEN -u GH_DEBUG -u DEBUG`;
   elsewhere, unset those variables first. Token variables override the
   stored login (and `gh auth refresh` can't update them); debug
   variables can log credentials. For user-run commands, also turn off
   shell tracing. Confirm the account and scopes with
   `gh auth status --active --hostname github.com` (never `--show-token`).
   Without network access (for example, in a sandbox) it reports a valid
   token as invalid: on a DNS or connection error, rerun it with network
   access, escalating if sandboxed, before treating the login as invalid.
3. If signed out, run
   `env -u GH_TOKEN -u GITHUB_TOKEN -u GH_DEBUG -u DEBUG gh auth login --hostname github.com --scopes write:noodles`.
   If signed in but missing the scope, run
   `env -u GH_TOKEN -u GITHUB_TOKEN -u GH_DEBUG -u DEBUG gh auth refresh --hostname github.com --scopes write:noodles`.
   Without a terminal, `gh` prints a code and URL and waits; it doesn't
   need Enter. Allow several minutes (or use a supported background
   session), relay both, and wait for the user's reply. Then check the
   exit status and rerun the status check. Don't force a Git protocol:
   if prompted, have the user keep their preference (check with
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

Verify access with a read of the requested Noodle; a saved credential
or listed server isn't proof. Report failures without credentials.

After the read succeeds, continue the original request: setup is a step
toward it, not the end. For example, create the requested page with
`noodle_create_doc` once and share its link, following the skill's write
approval rules. Setup approval doesn't authorize unrelated work, pushes,
or PRs.

Only if setup needs a new session (for example, the client must
restart), give the user a credential-free prompt that restates the
original request and its Noodle and Doc URLs. If resuming
with `claude --continue` or `codex --no-daemon fork --last`, confirm
it's the intended conversation before continuing.
