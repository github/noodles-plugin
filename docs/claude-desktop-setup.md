# Noodles setup for Claude Desktop

Read this whole file. First identify the active tab and where its tools
execute. Claude Desktop's local **Code** tab and **Chat/Cowork** do not use
the same setup. Do not assume that installing the `claude` CLI configures
every tab.

Use Claude Desktop's native command or action approval mechanism. Never
use Codex escalation parameters or write `~/.codex/config.toml`. Preserve
the user's marketplace source, especially a local folder. Never print or
ask for a token in chat.

## Local Code tab

1. Check the available Noodles tools. If a read of the requested Noodle
   succeeds, setup is complete. Otherwise check `claude plugin list` on
   the machine running the local Code session.
   If a token was already saved, try step 6 before asking for another.
2. If the plugin is missing, request native permission and run:

   ```sh
   claude plugin marketplace add SOURCE && claude plugin install noodles@github-noodles
   ```

   Replace `SOURCE` with the user's quoted marketplace source; if none
   was supplied, use `https://github.com/github/noodles-plugin.git`.
   Wait until installation finishes. If CLI execution is unavailable,
   use the Code tab's **+ > Add plugins** (or **Plugins > Browse
   plugins/Manage plugins**) browser and add that same marketplace.
   Don't silently fetch GitHub instead of the supplied local folder.
3. Ask the user, and wait:

   > To connect Noodles, reply with 1 or 2:
   >
   > GitHub CLI uses your full CLI token, which may have other
   > permissions. A browser token can be limited to `write:noodles`.
   > Local Code uses Claude's secure credential store when available.
   >
   > 1. Use GitHub CLI to set up the token for me; install it if needed.
   > 2. Create a token in my browser and enter it in the plugin's masked
   >    configuration field.
   >
   > Don't paste a token into chat.

4. **Option 1:** follow [shared authorization](setup-auth.md), using
   Desktop's native approvals. Check
   `claude plugin configure --help`. If `--values-stdin` is supported,
   request permission and run from the approved plugin root:

   ```sh
   sh "PLUGIN_ROOT/setup/gh-auth.sh" configure-claude
   ```

   Otherwise, the user obtains the token in a separate terminal, outside
   the conversation. Resolve the CLI path with
   `sh "PLUGIN_ROOT/setup/gh-auth.sh" executable`, then have the user run
   `"GH_PATH" auth token --hostname github.com` in that terminal. Replace
   `GH_PATH` with the actual returned, quoted path. The token must not
   appear in the agent's tool output or conversation.
5. **Option 2:** send the
   [browser-token steps](setup-auth.md#create-a-browser-token), then these
   instructions in the same new message: reload the plugin if just
   installed, open its configuration with
   `/plugin configure noodles@github-noodles` in the local Code session
   where supported, and paste only into the masked **GitHub token**
   field. If that command isn't exposed in the app version, use its
   plugin's **Configure** control. If neither exists, use the fallback;
   never ask for the token in chat.
6. After configuration, ask the user to start a new local Code session in
   the same project. Do not tell them to run `claude --continue` to reload
   the Desktop app. Check the session's MCP connection and make a
   read-only Noodles call before continuing the task.

For SSH or cloud Code sessions, the remote filesystem and credentials may
differ from this Mac's. Use the [fallback](setup-fallback.md) if the local
marketplace cannot be reached; don't configure the wrong machine.

## Chat or Cowork

1. Check whether a Noodles connector is already available in this tab.
   Test it with a read-only call to the requested Noodle.
2. If missing, have the user open **Settings > Connectors** and inspect
   the custom connector options. Use server URL
   `https://api.githubcopilot.com/mcp/x/noodles`.
3. If the UI supports a private static credential (API key or
   `Authorization` header), offer the same two choices as in the local
   Code flow: GitHub CLI (install if needed), or a browser token. Wait
   for the user's choice before sending its steps. First explain that
   the full CLI token may grant broader access than a browser token
   limited to `write:noodles`, and that either token will be saved in the
   connector.
   **CLI:** follow [shared authorization](setup-auth.md), including the
   OS/Homebrew/winget/binary installer branches. Execute only if this
   surface can run approved commands on the user's actual machine.
   Otherwise give the user those exact commands for their own terminal,
   through the fallback. They retrieve the token using the executable
   path reported by `sh "PLUGIN_ROOT/setup/gh-auth.sh" executable`; don't
   assume `gh` is on `PATH` after a binary install. Never run token
   retrieval with visible output in the conversation.
   **Browser:** send the
   [browser-token steps](setup-auth.md#create-a-browser-token).
   For either choice, tell the user to enter
   `Authorization: Bearer YOUR_TOKEN` in the connector's credential
   control, not chat. If there are separate name, prefix, and value
   fields, use `Authorization`, `Bearer`, and the token. Never put a
   personal token into an organization-wide shared connector.
4. If the UI offers only OAuth and reports unsupported client
   registration, stop: this Noodles connection needs a bearer credential,
   not a fabricated OAuth client ID or secret. Use the
   [fallback runbook](setup-fallback.md).
5. Reload or start a new conversation in this tab and verify a Noodles
   read. A working connector is not proof that the local marketplace
   plugin was installed. If the handoff also requires that plugin and
   this tab cannot load it from the supplied local folder, report that
   limitation and direct the user to the local Code tab. Don't upload the
   folder elsewhere or substitute a GitHub marketplace.

The local Code setup does not establish a Chat/Cowork connector, and a
Chat/Cowork connector does not configure Claude Code's `userConfig`.

In either surface, after one reload use
[shared credential recovery](setup-auth.md#recover-after-one-reload)
if the read still fails. Don't switch credentials without approval.
