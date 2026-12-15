# Noodles setup fallback

Use this when the harness is unknown, its expected controls are missing,
local execution is unavailable, or a policy blocks the specific runbook.
Don't borrow another harness's approval flags, settings paths, credential
storage, or restart commands.

## 1. Identify the actual client

Determine the app, active surface (terminal, Code, Chat, or Cowork), and
where its MCP client runs. The user's current client takes precedence
over a pasted handoff or an earlier client choice. If still ambiguous,
ask one short question using the host's supported question mechanism;
otherwise use a plain chat question and wait. Don't offer token choices
before the client is known.

Route known clients:

| Client | Instructions |
| --- | --- |
| Claude Code terminal or IDE | [Claude Code](claude-code-setup.md) |
| Claude Desktop, including local Code, Chat, and Cowork | [Claude Desktop](claude-desktop-setup.md) |
| ChatGPT desktop app local Codex session | [ChatGPT app](chatgpt-app-setup.md) |
| Codex terminal | [Codex CLI](codex-cli-setup.md) |
| Copilot CLI or Copilot App | [README install steps](../README.md#copilot-cli-and-copilot-app) and [authorization](../README.md#authorization) |
| Pi | [Pi adapter instructions](pi.md) |

Don't infer the harness solely from `claude` or `codex` being installed.
Hosted ChatGPT is not the ChatGPT desktop app's local Codex session.

## 2. Respect source and access boundaries

- Use the user's exact marketplace source. A local path that is
  inaccessible from this host is a real blocker, not permission to
  download a different source or upload the folder elsewhere.
- A missing project repository isn't a blocker for user-level setup.
  But a cloud agent cannot configure a user's laptop by writing files
  into its cloud home directory.
- Request installation, credential, and filesystem changes through the
  host's documented approval mechanism, if available and allowed.
  Never bypass a denial or invent an escalation capability.
- If tools or explicit policy say approval is unavailable, say so and
  give the exact supported manual next step. Don't claim a permission
  setting exists or will fix the problem without evidence.
- An absent approval prompt alone doesn't prove local execution is
  forbidden. Follow the host's actual permissions and approval rules;
  if execution is unavailable or denied, give the user commands for
  their own machine rather than retrying or merely naming the plugin.

## 3. Choose a supported connection

For an unknown host, inspect its own documented plugin/MCP capabilities
before proposing commands. The server is:

```text
https://api.githubcopilot.com/mcp/x/noodles
```

It needs a GitHub token with `write:noodles` for editing. A plugin
installation alone does not supply that credential. Do not assume OAuth
client registration works because the server advertises OAuth metadata.
Do not invent a client ID, secret, or `headersHelper`.

If the UI supports a private static bearer credential, give the
same two choices: **GitHub CLI** or **browser token**. Wait for the
answer. Explain the broader permissions a CLI token may grant, the
narrower browser-token option, and the host's storage before asking.
The CLI branch requires `gh` 2.81.0 or newer and uses the shared
[OS/Homebrew/winget/download logic](setup-auth.md#install-github-cli),
then sign-in and scope checks. If commands can't run here, give the user
the exact command for their own machine, using the approved plugin
folder's installer when available. They retrieve a CLI token only in
their separate terminal, never through chat.

The browser branch uses the
[browser-token instructions](setup-auth.md#create-a-browser-token) without
installing `gh`. For a known client, use its runbook's private token-entry
steps even when the agent cannot execute commands. Only give UI steps if
that client actually supports them; don't substitute another client's UI.
Never ask for the token in chat or put it in a URL. Never share a personal
token through an organization-wide connector.

If the host has neither supported bearer-token entry nor the plugin
configuration needed by the handoff, say it cannot complete this setup
on that surface. Direct the user to one of the supported local harnesses.
Do not install an unrequested proxy or bridge.

## 4. Give an actionable handoff, then verify

When only the user can proceed, send a single message containing:

1. What succeeded and the specific blocked action.
2. The exact commands or UI steps for this harness, with the user's
   marketplace path filled in. Use the matching runbook; don't provide
   a link alone or ask them to redo completed steps.
3. The safe token-entry location and the correct reload/restart steps.
4. A request to reply `done` after that user-only action.

If the host is still unknown, identify it before giving speculative steps.
Once the user returns, verify that Noodles tools are available and a
read-only request succeeds. Saved configuration, a successful installer,
or a token-shaped value is not proof of a working connection.
If the read still fails after one reload, use
[shared credential recovery](setup-auth.md#recover-after-one-reload).

Setup authorization never authorizes a push or pull request. Preserve the
handoff's repository and branch approval requirements.
