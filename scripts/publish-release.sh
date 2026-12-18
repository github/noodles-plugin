#!/usr/bin/env bash
set -eo pipefail

assets=(dist/noodles-plugin_*.tar.gz dist/noodles-plugin_*.zip dist/checksums.txt)
if [[ "$GITHUB_REF_TYPE" == branch ]]; then
  ref="refs/tags/$TAG"
  remote="$GITHUB_SERVER_URL/$GITHUB_REPOSITORY.git"
  if existing_ref="$(git ls-remote --exit-code "$remote" "$ref")"; then
    if [[ "$GITHUB_RUN_ATTEMPT" == 1 || "$existing_ref" != "$GITHUB_SHA"$'\t'"$ref" ]]; then
      echo "$TAG already exists; skipping release."
      exit 0
    fi
    release_state="$(gh api --paginate --slurp "repos/$GITHUB_REPOSITORY/releases?per_page=100" \
      | jq -r --arg tag "$TAG" '
        [.[][] | select(.tag_name == $tag)]
        | if any(.[]; .draft == false) then "published"
          elif length == 0 then "missing"
          elif length == 1 and .[0].author.login == "github-actions[bot]" then "retry-draft"
          else "other-draft"
          end')"
    case "$release_state" in
      published)
        echo "$TAG is already published; skipping release."
        exit 0
        ;;
      retry-draft)
        gh release upload "$TAG" "${assets[@]}" --repo "$GITHUB_REPOSITORY" --clobber
        gh release edit "$TAG" --repo "$GITHUB_REPOSITORY" --draft=false
        exit 0
        ;;
      missing) ;;
      *)
        echo "Cannot safely resume a draft for $TAG; leaving existing releases unchanged." >&2
        exit 1
        ;;
    esac
  elif [[ $? != 2 ]]; then
    exit 1
  elif ! gh api --method POST "repos/$GITHUB_REPOSITORY/git/refs" \
    -f ref="$ref" -f sha="$GITHUB_SHA"; then
    if git ls-remote --exit-code "$remote" "$ref"; then
      echo "$TAG already exists; skipping release."
      exit 0
    fi
    exit 1
  fi
fi
gh release create "$TAG" "${assets[@]}" \
  --repo "$GITHUB_REPOSITORY" \
  --verify-tag \
  --generate-notes \
  --title "$TAG"
