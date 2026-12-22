#!/usr/bin/env bash
# Installs the pinned cosign release for the release workflows.
#
# A transient HTTP error here fails a signing or publishing job after the release
# tag is already pushed, which orphans the tag (#3263), so the download is
# retried. The check is not: a retry only repeats a download that did not
# complete, and bytes that do not match the pinned digest are refused at once.
#
# Exit codes: 1 download failed, 2 unsupported platform, 3 digest mismatch.
#
# The digests are sha256 of the sigstore/cosign v2.4.1 release assets. They match
# that release's cosign_checksums.txt, and each downloaded binary verified against
# its .sig with release/release-cosign.pub (sha256 f4cea466e5e887a45da5031757fa1d
# 32655d83420639dc1758749b744179f126, the digest sigstore/cosign-installer pins).
# Changing COSIGN_VERSION means redoing that for all four.
set -euo pipefail

COSIGN_VERSION='v2.4.1'
DOWNLOAD_ATTEMPTS=5

# fetch_verified <url> <sha256> <dest>
fetch_verified() {
  local url="$1" expected="$2" dest="$3" tmp="$3.download" actual attempt=1 delay=5
  # --speed-limit ends a stalled transfer and --max-time a crawling one, so five
  # attempts end inside the shortest job timeout.
  while true; do
    rm -f "$tmp"
    if curl --fail --silent --show-error --location --connect-timeout 20 --speed-limit 1024 --speed-time 30 \
      --max-time 120 --output "$tmp" "$url"; then
      break
    fi
    rm -f "$tmp"
    if ((attempt == DOWNLOAD_ATTEMPTS)); then
      printf '::error::cosign download failed after %s attempts: %s\n' "$attempt" "$url" >&2
      return 1
    fi
    printf 'cosign download attempt %s failed; retrying in %ss\n' "$attempt" "$delay" >&2
    sleep "$delay"
    attempt=$((attempt + 1))
    delay=$((delay * 2))
  done
  if command -v sha256sum >/dev/null 2>&1; then
    actual="$(sha256sum "$tmp")"
  else
    actual="$(shasum -a 256 "$tmp")"
  fi
  actual="${actual%% *}"
  if [[ "$actual" != "$expected" ]]; then
    rm -f "$tmp"
    printf '::error::cosign digest mismatch: expected %s, got %s\n' "$expected" "$actual" >&2
    return 3
  fi
  mv "$tmp" "$dest"
}

main() {
  local platform asset digest dir="${HOME:?}/.cosign"
  platform="$(uname -s)/$(uname -m)"
  case "$platform" in
    Linux/x86_64) asset=linux-amd64 digest=8b24b946dd5809c6bd93de08033bcf6bc0ed7d336b7785787c080f574b89249b ;;
    Linux/aarch64) asset=linux-arm64 digest=3b2e2e3854d0356c45fe6607047526ccd04742d20bd44afb5be91fa2a6e7cb4a ;;
    Darwin/x86_64) asset=darwin-amd64 digest=666032ca283da92b6f7953965688fd51200fdc891a86c19e05c98b898ea0af4e ;;
    Darwin/arm64) asset=darwin-arm64 digest=13343856b69f70388c4fe0b986a31dde5958e444b41be22d785d3dc5e1a9cc62 ;;
    *)
      printf '::error::no pinned cosign digest for %s\n' "$platform" >&2
      return 2
      ;;
  esac
  mkdir -p "$dir"
  fetch_verified "https://github.com/sigstore/cosign/releases/download/${COSIGN_VERSION}/cosign-${asset}" \
    "$digest" "$dir/cosign"
  chmod +x "$dir/cosign"
  if [[ -n "${GITHUB_PATH:-}" ]]; then printf '%s\n' "$dir" >>"$GITHUB_PATH"; fi
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then
  main "$@"
fi
