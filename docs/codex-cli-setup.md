# Noodles setup for Codex CLI (experimental)

This is for a terminal session, not [ChatGPT desktop](chatgpt-app-setup.md).
If you can't tell whether the user started `codex` in a terminal or is
in a ChatGPT desktop chat, ask; the guides differ. Use the
[shared setup guidance](setup-auth.md). Codex onboarding is not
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
2. Check `codex mcp list`. Installing the plugin lists a bundled
   `noodles-remote` with no credential: `Bearer Token Env Var` is `-`
   and `Auth` isn't `Bearer token` or OAuth. In that case, or if it isn't
   listed, register a same-name entry. It takes precedence over the
   bundled one and reads a bearer token from the process environment,
   without saving the token in `config.toml`:

   ```sh
   codex mcp add noodles-remote --url https://api.githubcopilot.com/mcp/x/noodles --bearer-token-env-var GITHUB_PAT
   ```

   `codex mcp remove noodles-remote` restores the bundled entry. If the
   listed entry already has a credential, don't use `mcp add`: it
   replaces that entry and can discard settings. Reuse an existing
   working credential method. If changing it is necessary, get approval
   and have the user edit only the Noodles entry in their private
   profile using the
   [Codex MCP configuration reference](https://developers.openai.com/codex/mcp).
   Never run `codex mcp get --json`; it can print credentials.
3. If `Bearer Token Env Var` isn't `GITHUB_PAT` and another credential
   works, skip to step 4. Otherwise agent shells inherit `GITHUB_PAT`,
   so an `env` check could reveal it. Before launching, have the user
   privately add this to their Codex `config.toml`:

   ```toml
   [shell_environment_policy.filters]
   GITHUB_PAT = "exclude"
   ```

   If `[shell_environment_policy]` already uses `exclude` or
   `include_only`, add `"GITHUB_PAT"` to its `exclude` list instead:
   mixing the forms stops Codex from loading, and a `-c` override
   replaces existing exclusions. The filter affects only agent shells
   and covers every launch below, including `fork`. If the user can't
   add it, use a working private method or a supported client, not a
   plaintext header.

   Launch from the private terminal where the credential is available.
   For the stored GitHub CLI token in a POSIX shell, after confirming
   the account and scope, the user can run:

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
4. Verify a read in the new session, then
   [finish the original request](setup-auth.md#finish-the-original-request).
   If the read fails, use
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
