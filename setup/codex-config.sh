#!/bin/sh
set +x
set -eu
umask 077

fail() { printf '%s\n' "$*" >&2; exit 1; }

action="${1:-}"
replace="${2:-}"
case "$action:$replace:$#" in
  add-server::1|repair::1|save-token::1|save-token-stdin::1) ;;
  save-token:--replace-existing:2|save-token-stdin:--replace-existing:2) ;;
  *) fail "usage: codex-config.sh add-server|repair|save-token|save-token-stdin [--replace-existing]" ;;
esac

os="$(uname -s)"
case "$os" in
  Darwin|Linux) ;;
  *) fail "Cannot verify Windows or unsupported filesystem permissions; use the harness's supported manual setup." ;;
esac
[ "${OS:-}" != Windows_NT ] || fail "Cannot verify Windows ACLs; use the harness's supported manual setup."

if [ "$os" = Linux ]; then
  wsl=no
  case "${WSL_INTEROP:-}${WSL_DISTRO_NAME:-}" in ?*) wsl=yes ;; esac
  if [ "$wsl" = no ] && [ -r /proc/version ] && grep -qi microsoft /proc/version; then
    wsl=yes
  fi
fi

setup_dir="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
d="${CODEX_HOME:-$HOME/.codex}"
case "$d" in /*) ;; *) fail "CODEX_HOME must be an absolute path." ;; esac
mkdir -p -m 700 "$d"
[ ! -L "$d" ] || fail "Refusing to replace config in a symlinked Codex directory."
d="$(CDPATH= cd -- "$d" && pwd -P)"
if [ "${wsl:-no}" = yes ]; then
  filesystem="$(stat -f -c %T "$d" 2>/dev/null)" ||
    fail "Could not verify the WSL filesystem for CODEX_HOME."
  case "$filesystem" in
    9p|v9fs|wslfs|*drvfs*) fail "Cannot verify Windows drive ACLs for CODEX_HOME." ;;
  esac
fi
f="$d/config.toml"
[ ! -L "$f" ] || fail "Refusing to replace a symlinked config.toml."
if [ -e "$f" ] && [ ! -f "$f" ]; then
  fail "Codex config.toml is not a regular file."
fi

# The directory must belong to this user and must not be writable by others.
private_location() {
  info="$(stat -c '%u %a' "$1" 2>/dev/null || stat -f '%u %Lp' "$1")" ||
    fail "Could not verify Codex configuration permissions."
  [ "${info%% *}" = "$(id -u)" ] || fail "Codex configuration is not owned by the current user."
  case "${info#* }" in
    *[2367]?|*?[2367]) fail "Codex configuration is writable by other users." ;;
  esac
  # POSIX ACLs on Linux are limited by the mode's group mask; macOS ACLs are not.
  if [ "$os" = Darwin ]; then
    permissions="$(LC_ALL=C /bin/ls -lde "$1")"
    case "$permissions" in
      *'
'*|??????????+*) fail "Cannot verify extended ACLs for Codex configuration." ;;
    esac
  fi
}
private_location "$d"
if [ -f "$f" ]; then
  private_location "$f"
  chmod 600 "$f" || fail "Could not restrict config.toml permissions."
  private_location "$f"
fi

stage="$(mktemp -d "$d/.noodles-config.XXXXXXXX")"
trap 'rm -rf -- "$stage"' EXIT
trap 'exit 1' HUP INT TERM
chmod 700 "$stage"
private_location "$stage"
create_private_file() { : > "$1"; chmod 600 "$1"; }
original="$stage/original"
create_private_file "$original"
if [ -f "$f" ]; then
  cat "$f" > "$original"
  existed=yes
else
  existed=no
fi

case "$action" in
  save-token)
    gh="$(sh "$setup_dir/gh-auth.sh" executable)"
    result="$(sh "$setup_dir/gh-auth.sh" status)"
    case "$result" in ready\ ?*) ;; *) fail "The active GitHub CLI account does not have confirmed Noodles access." ;; esac
    t="$("$gh" auth token --hostname github.com --user "${result#ready }" 2>/dev/null)" ||
      fail "Could not read the selected GitHub CLI token."
    ;;
  save-token-stdin)
    IFS= read -r t || fail "No token was entered."
    ;;
esac
tokenfile="$stage/token"
case "$action" in
  save-token|save-token-stdin)
    case "$t" in
      '') fail "No token was supplied." ;;
      *[!A-Za-z0-9_]*) fail "The token has an unexpected format." ;;
    esac
    create_private_file "$tokenfile"
    printf '%s\n' "$t" > "$tokenfile"
    unset t
    ;;
esac

candidate="$stage/config.toml"
create_private_file "$candidate"
LC_ALL=C awk -v action="$action" -v replace="$replace" -v tokenfile="$tokenfile" \
  -f "$setup_dir/codex-config.awk" "$original" > "$candidate" ||
  fail "Noodles setup stopped; config.toml was not changed."
[ -s "$candidate" ] || {
  [ "$action" = add-server ] && exit 0
  fail "No configuration was produced; config.toml was not changed."
}

# Let Codex parse the candidate before publishing it, without logging config contents.
(cd "$stage" && CODEX_HOME="$stage" codex mcp list >/dev/null 2>&1) ||
  fail "Codex rejected the staged configuration; config.toml was not changed."

if [ "$existed" = yes ]; then
  [ ! -L "$f" ] && cmp -s "$original" "$f" ||
    fail "config.toml changed during setup; retry with other config editors closed."
  cmp -s "$original" "$candidate" && exit 0
else
  [ ! -e "$f" ] && [ ! -L "$f" ] ||
    fail "config.toml appeared during setup; retry with other config editors closed."
fi
mv -f "$candidate" "$f"
printf '%s\n' "Updated the Noodles entry in config.toml."
