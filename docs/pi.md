# Configure Pi

Pi connects to Noodles through the community
[`pi-mcp-adapter`](https://github.com/nicobailon/pi-mcp-adapter).

## Prerequisites

- Pi, Git, and GitHub CLI
- GitHub.com credentials authorized for the Noodles you use
- Docker only if you use the optional GitHub server example below

Authenticate GitHub CLI with the Noodles scope, then check the
[authorization guidance](../README.md#authorization):

```sh
gh auth login --hostname github.com --scopes write:noodles
```

## Install

Clone the plugin and install the adapter:

```sh
git clone https://github.com/github/noodles-plugin.git ~/.local/share/noodles-plugin && pi install npm:pi-mcp-adapter
```

The community adapter runs with your user permissions. Review it before
installation, as recommended by
[Pi package guidance](https://pi.dev/docs/latest/packages).

## Configure MCP servers

Add `noodles-remote` to the adapter's
[shared configuration](https://github.com/nicobailon/pi-mcp-adapter/blob/main/docs/configuration.md#file-layout)
at `~/.config/mcp/mcp.json`.
The optional `github` entry below adds native Issue and pull request tools
if you don't already have them.

```json
{
  "mcpServers": {
    "noodles-remote": {
      "url": "https://api.githubcopilot.com/mcp/x/noodles",
      "auth": "bearer",
      "bearerToken": "!gh auth token --hostname github.com",
      "directTools": true,
      "toolPrefix": "none",
      "lifecycle": "eager"
    },
    "github": {
      "command": "docker",
      "args": [
        "run",
        "-i",
        "--rm",
        "-e",
        "GITHUB_PERSONAL_ACCESS_TOKEN",
        "ghcr.io/github/github-mcp-server"
      ],
      "env": {
        "GITHUB_PERSONAL_ACCESS_TOKEN": "!gh auth token --hostname github.com"
      },
      "directTools": true,
      "toolPrefix": "none",
      "lifecycle": "eager"
    }
  }
}
```

The adapter [reads your token from GitHub CLI](https://github.com/nicobailon/pi-mcp-adapter/blob/main/docs/auth.md#headers-bearer-tokens-and-secret-commands)
when it connects.

## Load the Skill

Merge the Skill path into the `skills` array in
`~/.pi/agent/settings.json`:

```json
{
  "skills": [
    "~/.local/share/noodles-plugin/skills"
  ]
}
```

Restart Pi and use a natural prompt with a Noodle URL:

```text
Use this Noodle as context and help me plan the next implementation step:
https://github.com/planning-tracking/noodles/<owner>/<number>
```

## Update

Update the skill from the checkout used above, then restart Pi:

```sh
git -C ~/.local/share/noodles-plugin pull --ff-only
```

To update the adapter separately, run `pi update npm:pi-mcp-adapter`.
