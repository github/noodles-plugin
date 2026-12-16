# Noodles setup for ChatGPT desktop (experimental)

Use this only for the ChatGPT desktop app's **local** Codex sessions.
Hosted ChatGPT and the [Codex CLI](codex-cli-setup.md) use different
setup. Use the [shared setup guidance](setup-auth.md); if the desktop
app's version does not expose the necessary controls, use a supported
client.

1. In the desktop app, open **Settings > Integrations > Plugins > MCPs**
   to check for `noodles-remote`. If the plugin is missing, use the
   app's plugin controls where available and keep the approved
   marketplace source. If using a local CLI to install, first verify
   that it operates on the same machine and profile as the app. A
   terminal installation on another host does not configure the app.
2. If the app supports private headers, open the settings gear next to
   `noodles-remote` and verify the URL is exactly
   `https://api.githubcopilot.com/mcp/x/noodles`. After the user chooses
   a credential, have them save one `Authorization` header with value
   `Bearer YOUR_TOKEN` (a space after `Bearer`). This can save a token
   in plaintext in the local Codex profile: confirm the profile is
   private first, including its access controls on Windows. Do not
   assume the app inherits a terminal's `GITHUB_PAT`, or add a second
   header when updating an existing one.
3. Use the app's MCP refresh control (toggle the server off and on if
   needed) or start a new local chat if the current one lacks the
   tools. Verify a read. If it fails, use
   [shared recovery](setup-auth.md#troubleshoot-the-connection); for a
   confirmed duplicate Noodles entry in the local profile, see
   [duplicate configuration keys](codex-cli-setup.md#duplicate-configuration-keys).
