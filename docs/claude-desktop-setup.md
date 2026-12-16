# Noodles setup for Claude Desktop

Identify the active tab and where it runs before following the
[shared setup guidance](setup-auth.md). A local Code installation does
not configure Chat or Cowork, and does not configure a remote session.

Claude can read its integrated terminal, and this guide doesn't document
a way to block that in Claude Desktop. To keep the user in the app, run
commands with no secret in their output yourself and prefer the
no-output token pipeline or masked configuration in the Claude Code
flow below. Only for commands the
[shared guidance](setup-auth.md#who-runs-each-command) hands to the user,
have them use a separate terminal outside Claude.

## Local Code

Use the [Claude Code install and masked configuration flow](claude-code-setup.md).
If your version has a plugin browser, you can add the same approved
marketplace there. If `/plugin configure` is unavailable, use the
plugin's **Configure** control if offered. Start a new local Code
session in the same project rather than using `claude --continue` to
reload the desktop app.

## Chat or Cowork

Check whether a Noodles connector is already available in the active tab
before adding one. Under **Settings > Connectors**, use the
[Noodles server URL](setup-auth.md#choose-a-credential) only if the
client supports a private static bearer credential for a custom
connector. In a private header field, enter `Authorization` with value
`Bearer YOUR_TOKEN` (a space after `Bearer`). If only OAuth is offered,
or the tab cannot load the approved local plugin, explain the limitation
and use a supported client. A connector does not install the plugin.

In either surface, verify a read in the new or reloaded session, then
[finish the original request](setup-auth.md#finish-the-original-request).
A new session doesn't have the original request, so give the user the
prompt described there first. If the read fails, use
[shared recovery](setup-auth.md#troubleshoot-the-connection).
