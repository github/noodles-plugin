#!/bin/sh
set +x
unset GH_DEBUG DEBUG 2>/dev/null || :
set -eu

fail() { printf '%s\n' "$*" >&2; exit 1; }

supported() {
  "$1" --version 2>/dev/null | LC_ALL=C awk '
    NR == 1 && $1 == "gh" && $2 == "version" {
      n = split($3, v, ".")
      if (n >= 2 && v[1] ~ /^[0-9]+$/ && v[2] ~ /^[0-9]+$/)
        supported = v[1] > 2 || (v[1] == 2 && v[2] >= 81)
    }
    END { exit !supported }'
}

gh=
find_supported() {
  for candidate in "$@"; do
    if [ -f "$candidate" ] && [ -x "$candidate" ] && supported "$candidate"; then
      gh="$candidate"
      return 0
    fi
  done
  return 1
}

remaining="${PATH-}:"
while [ -n "$remaining" ]; do
  directory="${remaining%%:*}"
  remaining="${remaining#*:}"
  case "$directory" in
    /*) ;;
    *) directory="$PWD/${directory:-.}" ;;
  esac
  if find_supported "$directory/gh" "$directory/gh.exe"; then
    break
  fi
done
[ -n "$gh" ] || find_supported "$HOME/.local/bin/gh" "$HOME/.local/bin/gh.exe" ||
  fail "GitHub CLI 2.81.0 or newer is required. Install or update it, or use a browser token."

if [ "${1:-}" = executable ]; then
  printf '%s\n' "$gh"
  exit
fi

[ -z "${GH_TOKEN:-}${GITHUB_TOKEN:-}" ] ||
  fail "A GitHub environment credential is set. Use the browser-token option or explicitly choose a shell without that credential."

status() {
  "$gh" auth status --active --hostname github.com --json hosts --jq '
    (.hosts["github.com"] // []) as $accounts |
    if ($accounts | length) == 0 then "signed-out"
    elif ($accounts | length) != 1 or $accounts[0].active != true then "unknown"
    else $accounts[0] |
      if .state == "success" then
        if ((.scopes // "") | split(",") | map(gsub("^\\s+|\\s+$"; "")) | index("write:noodles")) != null
        then "ready \(.login)" else "missing-scope \(.login)" end
      elif .state == "error" and ((.error // "") | startswith("HTTP 401:")) then "invalid-credential"
      else "check-failed" end
    end' 2>/dev/null
}

case "${1:-}" in
  status)
    status || fail "Could not check the active GitHub CLI account."
    ;;
  login)
    exec "$gh" auth login --hostname github.com --web --git-protocol https --scopes write:noodles
    ;;
  refresh)
    exec "$gh" auth refresh --hostname github.com --scopes write:noodles
    ;;
  setup-git)
    exec "$gh" auth setup-git --hostname github.com
    ;;
  configure-claude)
    result="$(status)" || fail "Could not check the active GitHub CLI account."
    case "$result" in ready\ ?*) ;; *) fail "The active GitHub CLI account does not have confirmed Noodles access." ;; esac
    t="$("$gh" auth token --hostname github.com --user "${result#ready }" 2>/dev/null)" ||
      fail "Could not read the selected GitHub CLI token."
    case "$t" in ''|*[!A-Za-z0-9_]*) fail "The token has an unexpected format." ;; esac
    printf '{"github_token":"%s"}\n' "$t" |
      claude plugin configure noodles@github-noodles --values-stdin >/dev/null 2>&1 ||
      fail "Claude Code could not save the Noodles token. Use its masked configuration dialog."
    ;;
  *)
    fail "usage: gh-auth.sh executable|status|login|refresh|setup-git|configure-claude"
    ;;
esac
