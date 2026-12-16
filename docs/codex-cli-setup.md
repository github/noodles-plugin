# Noodles setup for Codex CLI (experimental)

This is for a terminal session, not [ChatGPT desktop](chatgpt-app-setup.md).
Use the [shared setup guidance](setup-auth.md). Codex onboarding is not
fully supported; use a supported client if blocked.

1. Check `codex plugin list` and `codex mcp list`. If the plugin is
   missing and this Codex version exposes native plugin commands, add
   the user's approved marketplace with `codex plugin marketplace add SOURCE`
   (replace `SOURCE` with the quoted source) and install with
   `codex plugin add noodles@github-noodles`. The default source is
   `github/noodles-plugin`. Don't substitute another source if a
   private clone fails or a local folder is inaccessible.

   Codex's default sandbox blocks these and `codex mcp add`: they write
   to the Codex profile outside the workspace, and a Git source needs
   network access. Request escalation for each one; if the shell tool
   accepts `sandbox_permissions`, set it to `require_escalated` with a
   short justification. Treat `Read-only file system` or a network
   error as a reason to escalate, not as a refusal.
2. If the server is **not already registered**, you can register it
   with Codex's native command to read a bearer token from the process
   environment, without saving the token in `config.toml`:

   ```sh
   codex mcp add noodles-remote --url https://api.githubcopilot.com/mcp/x/noodles --bearer-token-env-var GITHUB_PAT
   ```

   Do not use `mcp add` to replace an existing entry; it can discard
   settings. Reuse an existing working credential method. If changing
   it is necessary, get approval and have the user edit only the Noodles
   entry in their private profile using the
   [Codex MCP configuration reference](https://developers.openai.com/codex/mcp).
3. For an environment-based credential, launch from the same private
   user terminal where the credential is available. If the user chooses
   their stored GitHub CLI token and uses a POSIX shell, they can run
   the following after confirming the account and scope:

   ```sh
   (
     set +x
     unset GH_TOKEN GITHUB_TOKEN GH_DEBUG DEBUG
     if token="$(gh auth token --hostname github.com 2>/dev/null)" && [ -n "$token" ]; then
       GITHUB_PAT="$token" codex --no-daemon
     else
       printf '%s\n' 'No GitHub CLI token retrieved; Codex was not started.' >&2
       exit 1
     fi
   )
   ```

   For a classic token or another shell, have the user load `GITHUB_PAT`
   privately from their credential manager and run `codex --no-daemon`
   only after confirming the variable is nonempty without printing it.
   Don't paste a literal token into the shell or run a token prompt in
   agent tooling. Open a fresh session or use
   `codex --no-daemon fork --last "continue"` in place of `codex --no-daemon`
   to resume from a copy of the previous conversation.
4. Verify a read in the new session. If it fails, use
   [shared recovery](setup-auth.md#troubleshoot-the-connection).

## Duplicate configuration keys

Only if the error specifically identifies `[mcp_servers.noodles-remote]`,
have the user close clients and editors that can write that profile,
then privately reconcile the duplicate Noodles entries in its
`config.toml`, keeping one entry and preserving custom settings. Don't
print the config, choose by recency, or rewrite unrelated entries.
There's no lock shared with other writers: closing them reduces, but does
not eliminate, the chance of a conflicting edit. If the duplicates are
ambiguous or writes cannot be paused, stop and refer the user to Codex's
configuration guidance. Recheck with `codex mcp list` after the edit.
