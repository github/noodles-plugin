# Noodles setup for Claude Code

For the Claude Code terminal or IDE, not a
[Claude Desktop tab](claude-desktop-setup.md). Follow the
[shared setup guidance](setup-auth.md) and Claude Code's native
permissions. Run commands with no secret output yourself, with approval.
Claude can read its integrated terminal, so have the user run
[user-run commands](setup-auth.md#who-runs-each-command) in a terminal
outside Claude. Don't use the integrated terminal, `!`, or `@terminal`
for that output, or change Claude's settings to hide it.

Only the user can run slash commands such as `/mcp`, `/reload-plugins`,
and `/plugin configure`. Ask for one at a time and what it shows (never
a token).

1. Run `claude plugin list` and ask the user to check `/mcp`. If the
   plugin is missing, use
   the [README install commands](../README.md#claude-code) with the
   user's approved marketplace source. If that source requires Git
   sign-in, follow the [GitHub CLI troubleshooting steps](setup-auth.md#use-github-cli-if-chosen)
   before retrying.
2. If just installed, ask the user to run `/reload-plugins`. Choose how to save the token:
   - **Stored GitHub CLI login:** this saves the full CLI token, which
     carries every scope on that login (often `repo`, `read:org`, and
     more), not only `write:noodles`. Before asking for approval, show
     the user the `Token scopes:` line from `gh auth status` and offer a
     narrower browser-created token instead. Only if they choose the CLI
     token, and `gh auth status` confirms the intended account and
     `write:noodles`, you can run this yourself with approval in Bash
     or zsh (requires `jq` and Claude Code v2.1.285 or newer). The token
     goes to Claude's credential store without being printed. If token
     retrieval fails or yields no token, Claude is not invoked:

     ```bash
     (
       set +x
       set -o pipefail
       unset noodles_config_json
       noodles_config_json=$(
         env -u GH_TOKEN -u GITHUB_TOKEN -u GH_DEBUG -u DEBUG gh auth token --hostname github.com |
           jq -eRc 'select(length > 0) | {github_token: .}'
       ) &&
         printf '%s\n' "$noodles_config_json" |
           claude plugin configure noodles@github-noodles --values-stdin
     )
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
   same directory to keep the conversation. Verify a read, then
   [finish the original request](setup-auth.md#finish-the-original-request);
   if the read fails, [troubleshoot the connection](setup-auth.md#troubleshoot-the-connection).
