#!/bin/sh
set -eu

case "${1:-}:$#" in :0|--upgrade:1) ;; *) echo "usage: install-gh.sh [--upgrade]" >&2; exit 2 ;; esac
setup_dir="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
existing=
for candidate in "$(command -v gh || :)" "$HOME/.local/bin/gh" "$HOME/.local/bin/gh.exe"; do
  if [ -n "$candidate" ] && [ -x "$candidate" ]; then
    existing="$candidate"
    break
  fi
done
if [ "$#" = 0 ]; then
  if gh="$(sh "$setup_dir/gh-auth.sh" executable 2>/dev/null)"; then
    exec "$gh" --version
  fi
  if [ -n "$existing" ]; then
    echo "An older GitHub CLI is installed. Approve an update to 2.81.0 or newer, or use a browser token." >&2
    exit 1
  fi
fi

os="$(uname -s)"
case "$os" in
  Darwin)
    if command -v brew >/dev/null 2>&1 && brew --version >/dev/null 2>&1; then
      if brew list --versions gh >/dev/null 2>&1; then
        if [ "$#" = 1 ]; then
          exec brew upgrade gh
        fi
      elif [ -z "$existing" ]; then
        exec brew install gh
      fi
    fi
    platform=macOS; extension=zip; executable=gh
    ;;
  MINGW*|MSYS*|CYGWIN*)
    if command -v winget >/dev/null 2>&1 && winget --version >/dev/null 2>&1; then
      if [ "$#" = 1 ]; then
        if [ -z "$existing" ]; then
          exec winget install --id GitHub.cli --exact
        fi
        if winget list --id GitHub.cli --exact --accept-source-agreements --disable-interactivity 2>/dev/null |
          grep -Fq 'GitHub.cli'; then
          if winget upgrade --id GitHub.cli --exact; then
            exit 0
          fi
        fi
      elif [ -z "$existing" ]; then
        exec winget install --id GitHub.cli --exact
      fi
    fi
    platform=windows; extension=zip; executable=gh.exe
    ;;
  Linux) platform=linux; extension=tar.gz; executable=gh ;;
  *) echo "Unsupported operating system: $os" >&2; exit 1 ;;
esac

case "$(uname -m)" in
  x86_64|amd64|AMD64) architecture=amd64 ;;
  arm64|aarch64|ARM64) architecture=arm64 ;;
  *) echo "Unsupported CPU architecture." >&2; exit 1 ;;
esac

extractor=tar
if [ "$extension" = zip ]; then
  extractor=unzip
fi
for tool in curl awk mktemp "$extractor"; do
  command -v "$tool" >/dev/null 2>&1 || { echo "Missing required tool: $tool" >&2; exit 1; }
done
if command -v sha256sum >/dev/null 2>&1; then
  checksum=sha256sum
elif command -v shasum >/dev/null 2>&1; then
  checksum=shasum
else
  echo "A SHA-256 checker (sha256sum or shasum) is required." >&2
  exit 1
fi

version="$(curl -fsSLI -o /dev/null -w '%{url_effective}' https://github.com/cli/cli/releases/latest)"
version="${version##*/tag/v}"
case "$version" in
  ''|*[!0-9.]*) echo "Couldn't look up the latest GitHub CLI version." >&2; exit 1 ;;
esac
archive="gh_${version}_${platform}_${architecture}.${extension}"
directory="$(mktemp -d)"
trap 'rm -rf -- "$directory"' EXIT
trap 'exit 1' HUP INT TERM
cd "$directory"
base="https://github.com/cli/cli/releases/download/v${version}"
curl -fsSL "$base/$archive" -o "$archive"
curl -fsSL "$base/gh_${version}_checksums.txt" -o checksums.txt
entry="$(awk -v file="$archive" '$2 == file' checksums.txt)"
[ -n "$entry" ] || { echo "No checksum found for $archive." >&2; exit 1; }
if [ "$checksum" = sha256sum ]; then
  printf '%s\n' "$entry" | sha256sum -c -
else
  printf '%s\n' "$entry" | shasum -a 256 -c -
fi
if [ "$extension" = zip ]; then
  unzip -q "$archive"
else
  tar -xzf "$archive"
fi
binary="$(find "$directory" -type f -name "$executable" -print)"
[ -n "$binary" ] && [ -f "$binary" ] || { echo "Expected GitHub CLI executable not found." >&2; exit 1; }
mkdir -p "$HOME/.local/bin"
cp "$binary" "$HOME/.local/bin/$executable"
chmod +x "$HOME/.local/bin/$executable"
"$HOME/.local/bin/$executable" --version
