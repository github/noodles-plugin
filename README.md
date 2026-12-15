# Noodles plugin

Use GitHub Noodles with your coding agent to read project context, refine a
spec, or implement a change from a Doc.

## Prerequisites

- A supported host: Copilot CLI, Copilot App, Claude Code, or Pi.
- GitHub.com credentials with access to the Noodle and any linked repositories.

### Authorization

Noodles requires the `noodles` (`read:noodles` / `write:noodles`) OAuth scope,
so an existing GitHub sign-in can work for standard GitHub tools while
`noodles-remote` or Noodle Canvas asks to re-authenticate. Follow the on-screen
authorization prompt, or update access:

- **Copilot App:** Enable **Settings > Experimental > Noodles** (following your
  preview invite instructions if the toggle is not yet visible) and complete
  the prompt. If **Noodles** is already enabled or `noodles-remote` still
  reports `re-authentication required` while your account appears signed in,
  open **Settings > Accounts**, choose **Account actions > Update
  authorization** for your GitHub account, and complete the prompt. Signing in
  on the `noodles-remote` row under **Customize > Installed** reuses your
  existing account token, so update account authorization in **Settings >
  Accounts** to add the scope.
- **GitHub CLI:** To update the active `gh` OAuth credential, use a shell
  without `GH_TOKEN` or `GITHUB_TOKEN` set and run:

  ```sh
  gh auth refresh --hostname github.com --scopes write:noodles
  ```

  Follow the prompt. Pi can use this credential, and you can paste it into
  Claude Code as described below.
- **Copilot CLI:** `/login` does not request the Noodles scope. After
  refreshing the `gh` credential above, start Copilot in the same shell:

  ```sh
  (token="$(gh auth token --hostname github.com)" && COPILOT_GITHUB_TOKEN="$token" copilot)
  ```

  This uses the refreshed credential instead of a stored Copilot sign-in.
  See [Copilot CLI authentication](https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/authenticate-copilot-cli)
  for credential precedence.
- **Personal access token:** Update your
  [classic token](https://github.com/settings/tokens) with `write:noodles`
  for reading and editing Noodles. `read:noodles` grants read-only access,
  but the token editor may only offer `write:noodles`. Classic tokens are not
  supported for Copilot CLI sign-in.
- **Organization SAML SSO:** For Noodles in an SSO-protected organization,
  complete SAML SSO at <https://noodles.github.com> (or authorize your classic
  token for SSO).

The `repo` scope may also be needed for linked issues and pull requests.

## Install

### Copilot CLI and Copilot App

```sh
copilot plugin marketplace add github/noodles-plugin
copilot plugin install noodles@github-noodles
```

Restart your session and check that `noodles-remote` is connected:

```sh
copilot mcp list
```

In Copilot App, add `github/noodles-plugin` in the marketplace settings under
**Customize**, then search for `noodles@github-noodles` and click **Install**
([adding plugins](https://docs.github.com/en/copilot/how-tos/github-copilot-app/customize-github-copilot-app#adding-plugins)).
Check the connection under **Customize > Installed**.

### Claude Code

```sh
claude plugin marketplace add https://github.com/github/noodles-plugin.git && claude plugin install noodles@github-noodles
```

In Claude Code, run `/plugin configure noodles@github-noodles` and enter a
GitHub token with `write:noodles` in the masked field. If you installed the
plugin during this session, run `/reload-plugins` first.

To copy your stored GitHub CLI token, use a separate terminal with both
`GH_TOKEN` and `GITHUB_TOKEN` unset. Follow [Authorization](#authorization)
if you need to add `write:noodles`, then run `gh auth token --hostname github.com`
in that same terminal. If you use an environment token instead, it must
already have `write:noodles`; `gh auth refresh` cannot update it. You can also
create a [classic token with `write:noodles`](https://github.com/settings/tokens/new?scopes=write:noodles&description=Noodles).

Paste the token only into the masked field, never into chat. If you used
`GITHUB_PAT` before, configure the token once using the same command.
Claude Code saves a copy of the token, so rerun `/plugin configure noodles@github-noodles`
whenever the token value changes.

Use `/mcp` in Claude Code to check the connection. If `noodles-remote` is
missing after you save the token, restart Claude Code and check again. To
keep your conversation, exit and run `claude --continue` in the same directory.

### Pi

Pi uses manual configuration through a community adapter. See
[Pi setup](docs/pi.md).

## First use

Paste a Noodle URL and describe the task.

```text
Use this Noodle as context and help me plan the next implementation step:
https://noodles.github.com/<owner>/<number>
```

Append `/documents/<Doc ID>` to open or share a specific Doc:
`https://noodles.github.com/<owner>/<number>/documents/<Doc ID>`.

### Noodle / Doc Canvas

In Copilot App, ask to open a Noodle or Doc URL alongside chat. Browse its
Pages, Doodles, and Decisions; the agent can follow your selection. To
reopen the last URL you opened in this session, omit the URL.

The local viewer uses your Copilot App GitHub sign-in, with `GH_TOKEN`,
`GITHUB_TOKEN`, and `gh auth token` for `github.com` as fallbacks.

## Update

Update a Copilot installation through the registered marketplace:

```sh
copilot plugin update noodles@github-noodles
```

In [Claude Code](https://code.claude.com/docs/en/plugins/install#update-plugins-now),
run `claude plugin update noodles@github-noodles`. Restart the host session
to load the updated definition. For Pi, follow the
[checkout and adapter update steps](docs/pi.md#update).

## License

This project is licensed under the [MIT License](LICENSE).

Maintained by GitHub's Noodles team.
