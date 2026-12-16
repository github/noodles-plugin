# Noodles setup for Claude Code

Use this for the Claude Code terminal or IDE, not a
[Claude Desktop tab](claude-desktop-setup.md). Follow the
[shared setup guidance](setup-auth.md) and Claude Code's native
permissions.

Keep the user in Claude when possible. Run commands with no secret in
their output yourself, with approval. Claude Code's VS Code extension
can read the integrated terminal's recent commands and output, so
before the user runs a command there that the
[shared guidance](setup-auth.md#who-runs-each-command) hands to them,
offer to block that
access. With approval, add this rule to `~/.claude/settings.json`
(merge it with any existing rules):

```json
{
  "permissions": {
    "deny": ["mcp__claude-vscode__getTerminalCommands"]
  }
}
```

This also blocks Claude from reading that terminal for other tasks
until the rule is removed. Don't use a `!` command or `@terminal`
mention for that output. Without the rule, or outside VS Code, have
the user run those commands in a separate terminal.

1. Check `claude plugin list` and `/mcp`. If the plugin is missing, use
   the [README install commands](../README.md#claude-code) with the
   user's approved marketplace source. If that source requires Git
   sign-in, follow the [GitHub CLI troubleshooting steps](setup-auth.md#use-github-cli-if-chosen)
   before retrying.
2. If just installed, run `/reload-plugins`. Choose how to save the token:
   - **Stored GitHub CLI login:** this saves the full CLI token, which
     carries every scope on that login (often `repo`, `read:org`, and
     more), not only `write:noodles`. Before asking for approval, show
     the user the `Token scopes:` line from `gh auth status` and offer a
     narrower browser-created token instead. Only if they choose the CLI
     token, and `gh auth status` confirms the intended account and
     `write:noodles`, you can run this yourself with approval in a POSIX
     shell (requires `jq` and Claude Code v2.1.285 or newer). The token
     goes straight into Claude's credential store and is never printed:

     ```sh
     env -u GH_TOKEN -u GITHUB_TOKEN -u GH_DEBUG -u DEBUG gh auth token --hostname github.com | jq -Rc '{github_token: .}' | claude plugin configure noodles@github-noodles --values-stdin
     ```

     If it fails, report the error without retrying in another form.
   - **Browser-created token (least privilege) or no supported pipe:**
     the user creates a [classic token with only `write:noodles`](https://github.com/settings/tokens/new?scopes=write:noodles&description=Noodles)
     (adding `repo` only if they need linked private issues or pull
     requests), then types
     `/plugin configure noodles@github-noodles` directly into Claude Code
     (or uses the IDE's plugin configuration dialog) and pastes the raw
     token into the masked **GitHub token** field.

   Claude Code uses its credential store when available and saves a
   copy, so configure it again if the token changes. This plugin uses
   `userConfig`, not `GITHUB_PAT`. Do not run `! gh auth token`: its
   output becomes part of the conversation.
3. If `/mcp` still doesn't show the server after saving, restart the
   client. In the terminal, exit and run `claude --continue` in the
   same directory to keep the conversation. Verify a read before
   continuing; if it fails, [troubleshoot the connection](setup-auth.md#troubleshoot-the-connection).
