# Noodles setup for Claude Code

Use this for the Claude Code terminal or IDE, not a
[Claude Desktop tab](claude-desktop-setup.md). Follow the
[shared setup guidance](setup-auth.md) and Claude Code's native
permissions.

Claude can read its integrated terminal. When the
[shared guidance](setup-auth.md#who-runs-each-command) says the user
should run a command, have them use a separate terminal outside Claude,
not the integrated terminal or a `!` command.

1. Check `claude plugin list` and `/mcp`. If the plugin is missing, use
   the [README install commands](../README.md#claude-code) with the
   user's approved marketplace source. If that source requires Git
   sign-in, follow the [GitHub CLI troubleshooting steps](setup-auth.md#use-github-cli-if-chosen)
   before retrying.
2. If just installed, run `/reload-plugins`. Have the user type
   `/plugin configure noodles@github-noodles` directly into Claude Code
   (or use the IDE's plugin configuration dialog) and paste the raw
   token into the masked **GitHub token** field. Claude Code uses its
   credential store when available and saves a copy, so rerun
   configuration if the token changes. This plugin uses `userConfig`,
   not `GITHUB_PAT`. Do not run `! gh auth token`: its output becomes
   part of the conversation.
3. If `/mcp` still doesn't show the server after saving, restart the
   client. In the terminal, exit and run `claude --continue` in the
   same directory to keep the conversation. Verify a read before
   continuing; if it fails, [troubleshoot the connection](setup-auth.md#troubleshoot-the-connection).
