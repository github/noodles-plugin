#!/bin/sh
# Manages the noodles-remote entry in Codex's config.toml without printing the token.
#   add-server  add the entry without a token if it's missing
#   save-token  replace every noodles-remote entry with one that uses the gh token
#   repair      keep only the last noodles-remote entry (fixes "duplicate key")
set -eu
set +x
umask 077

d="${CODEX_HOME:-$HOME/.codex}"
f="$d/config.toml"
url="https://api.githubcopilot.com/mcp/x/noodles"
mkdir -p "$d"
touch "$f"

# Prints config.toml without noodles-remote tables, keeping the last one if $1 is "keep-last".
filter() {
  awk -v mode="$1" '
    function is_header(line) { return line ~ /^[[:space:]]*[[]mcp_servers[.]("noodles-remote"|noodles-remote)[]][[:space:]]*$/ }
    function is_table(line) { return line ~ /^[[:space:]]*[[]mcp_servers[.]("noodles-remote"|noodles-remote)([.].*)?[]][[:space:]]*$/ }
    NR == FNR { if (is_header($0)) total++; next }
    /^[[:space:]]*[[]/ {
      if (is_header($0)) seen++
      skip = is_table($0) && !(mode == "keep-last" && seen == total)
    }
    !skip
  ' "$f" "$f"
}

replace() {
  cat > "$f.tmp"
  mv "$f.tmp" "$f"
  chmod 600 "$f"
}

case "${1:-}" in
  add-server)
    if ! awk '/^[[:space:]]*[[]mcp_servers[.]("noodles-remote"|noodles-remote)[]][[:space:]]*$/ { found = 1 } END { exit !found }' "$f"; then
      printf '\n[mcp_servers.noodles-remote]\nurl = "%s"\n' "$url" >> "$f"
    fi
    ;;
  save-token)
    gh="$(command -v gh || echo "$HOME/.local/bin/gh")"
    t="$("$gh" auth token --hostname github.com)"
    [ -n "$t" ] || { echo "The GitHub CLI returned no token." >&2; exit 1; }
    case "$t" in *[!A-Za-z0-9_]*) echo "The GitHub CLI returned an unexpected token format." >&2; exit 1;; esac
    { filter drop-all; printf '\n[mcp_servers.noodles-remote]\nurl = "%s"\nhttp_headers = { Authorization = "Bearer %s" }\n' "$url" "$t"; } | replace
    ;;
  repair)
    filter keep-last | replace
    ;;
  *)
    echo "usage: codex-config.sh add-server|save-token|repair" >&2
    exit 2
    ;;
esac

codex mcp list
