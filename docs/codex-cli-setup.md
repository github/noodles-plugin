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
3. Only if `noodles-remote` uses `GITHUB_PAT` (`Bearer Token Env Var`
   in `codex mcp list`, including the entry from step 2): agent shells
   inherit it by default, so a routine `env` check could reveal it.
   Before the first launch, have the user privately add this to their
   Codex `config.toml`:

   ```toml
   [shell_environment_policy.filters]
   GITHUB_PAT = "exclude"
   ```

   If `[shell_environment_policy]` already uses `exclude` or
   `include_only`, add `"GITHUB_PAT"` to its `exclude` list instead:
   mixing the two forms stops Codex from loading. Don't use a `-c`
   override, which replaces existing exclusions. This applies to every
   launch below, including `fork`, and affects only agent-run shell
   commands. If the user can't add it, use a private method that already
   works or a supported client, not a plaintext header. If the entry
   uses another working credential method, skip this step, including
   the relaunch below, and go to step 4.

   For an environment-based credential, launch from the same private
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
