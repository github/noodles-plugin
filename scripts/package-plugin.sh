#!/bin/sh
set -eu

root="$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)"
output="${1:?usage: scripts/package-plugin.sh OUTPUT_DIRECTORY}"
mkdir -p "$output"
output="$(CDPATH= cd -- "$output" && pwd)"
version="$(cd "$root" && node scripts/plugin-version.mjs --print)"
bundle_name="noodles-plugin_${version}"
build_root="$(mktemp -d "${TMPDIR:-/tmp}/noodles-plugin.XXXXXXXX")"
bundle_dir="$build_root/$bundle_name"

cleanup() {
  rm -rf -- "$build_root"
}
trap cleanup EXIT HUP INT TERM

mkdir -p \
  "$bundle_dir/.github/plugin" \
  "$bundle_dir/.claude-plugin"
cp "$root/plugin.json" "$root/mcp.json" "$root/README.md" "$root/LICENSE" "$bundle_dir/"
cp -R "$root/assets" "$root/docs" "$root/setup" "$root/skills" "$root/mcp" "$root/com.github.copilot" "$bundle_dir/"
cp "$root/.github/plugin/marketplace.json" "$bundle_dir/.github/plugin/"
cp "$root/.claude-plugin/plugin.json" "$root/.claude-plugin/marketplace.json" \
  "$bundle_dir/.claude-plugin/"

tar -C "$build_root" -czf "$output/$bundle_name.tar.gz" "$bundle_name"
(
  cd "$build_root"
  zip -qr "$bundle_name.zip" "$bundle_name"
  mv "$bundle_name.zip" "$output/"
)

(
  cd "$output"
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$bundle_name.tar.gz" "$bundle_name.zip" > checksums.txt
  else
    shasum -a 256 "$bundle_name.tar.gz" "$bundle_name.zip" > checksums.txt
  fi
)
