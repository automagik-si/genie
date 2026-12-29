#!/usr/bin/env bash
# Installs an older Genie as a person would, updates it to the newest version of a
# channel, goes back, and updates again. Real releases, real signatures, no GitHub login.
#   update-there-and-back.sh <start version> [dev|stable]
# HOME must be empty or a throw-away: everything is installed there.
set -euo pipefail
START="${1:?start version}" CHANNEL="${2:-dev}"
RAW=https://raw.githubusercontent.com/automagik-si/genie
# A Genie from before this version accepts a signature of main only.
READS_DEV_SINCE=6.261226.1
[[ -n "${GENIE_UPDATE_TEST_HOME:-}" && "$HOME" == "$GENIE_UPDATE_TEST_HOME" ]] ||
  { echo "refusing: set GENIE_UPDATE_TEST_HOME to the throw-away HOME this runs in" >&2; exit 2; }
unset GENIE_HOME GENIE_VERSION GENIE_CHANNEL GH_TOKEN GITHUB_TOKEN
export PATH="$HOME/.local/bin:$PATH"

step() { printf '\n== %s\n' "$*"; }
fail() { echo "FAILED: $*" >&2; exit 1; }
at_least() { [[ "$(printf '%s\n%s\n' "$1" "$2" | sort -t. -k1,1n -k2,2n -k3,3n | tail -1)" == "$1" ]]; }
have() { genie --version | grep -oE '[0-9]+\.[0-9]+\.[0-9]+' | head -1; }
expect() { local got; got="$(have)"; [[ "$got" == "$1" ]] || fail "$2: expected $1, got $got"; echo "ok: $2: $got"; }
named_by() { curl -fsSL --retry 5 "$RAW/$1/.well-known/v2/$([[ $CHANNEL == stable ]] && echo latest || echo dev).json" | jq -er .version; }
install_version() { curl -fsSL --retry 5 "$RAW/main/install.sh" | GENIE_VERSION="$1" bash; }
fingerprint() { (cd "$HOME" && shasum -a 256 .claude/settings.json .claude/CLAUDE.md .claude/skills/my-own/SKILL.md .agents/skills/my-own/SKILL.md); }
work_is_there() {
  [[ "$(fingerprint)" == "$MINE" ]] || fail "$1: a file of the person was changed"
  (cd "$HOME/project" && genie task list --json) | grep -q 'before the update' || fail "$1: the task is gone"
  [[ "$(cat "$HOME/project/notes.txt")" == mine ]] || fail "$1: the project was changed"
  [[ -f "$HOME/.claude/skills/wish/SKILL.md" ]] || fail "$1: the wish skill is missing"
  echo "ok: $1: own files, own skill, task and Genie's skills are there"
}
# Updates until nothing newer comes; sets HOPS to the versions it passed.
update_all_the_way() {
  HOPS=""; local before after i
  for i in 1 2 3 4; do
    before="$(have)"; genie update "--$CHANNEL"; after="$(have)"
    [[ "$after" == "$before" ]] && return 0
    HOPS="${HOPS:+$HOPS }$after"
  done
  fail "still updating after 4 rounds: $HOPS"
}

BY_MAIN="$(named_by main)"; BY_DEV="$(named_by dev)"
TARGET="$BY_DEV"; at_least "$BY_DEV" "$BY_MAIN" || TARGET="$BY_MAIN"
step "$(uname -sm): $START -> $CHANNEL (main names $BY_MAIN, dev names $BY_DEV)"
[[ "$TARGET" == "$BY_DEV" && "$BY_MAIN" != "$BY_DEV" ]] || echo "note: this run does not go past main's version"

step "who signed $TARGET"
case "$(uname -sm)" in "Darwin arm64") P=darwin-arm64 ;; "Linux x86_64") P=linux-x64-glibc ;; *) fail "no platform" ;; esac
curl -fsSL --retry 5 "https://github.com/automagik-si/genie/releases/download/v$TARGET/genie-$TARGET-$P.tar.gz.$CHANNEL.delivery.json.sigstore.json" |
  jq -er '.verificationMaterial.certificate.rawBytes // .verificationMaterial.x509CertificateChain.certificates[0].rawBytes' |
  openssl base64 -d -A | openssl x509 -inform DER -noout -text | grep -oE '[a-z-]+\.yml@refs/heads/[a-z]+' | sort -u | tee "$HOME/signer"
SIGNER="$(sed -n 's#.*@refs/heads/##p' "$HOME/signer" | sort -u)"
[[ "$TARGET" == "$BY_MAIN" || "$SIGNER" == dev ]] || fail "expected a signature from dev, got: $SIGNER"

step "a person's own files"
mkdir -p "$HOME/.claude/skills/my-own" "$HOME/.agents/skills/my-own" "$HOME/.codex" "$HOME/project"
echo '{"theme":"dark"}' > "$HOME/.claude/settings.json"; echo 'my rules' > "$HOME/.claude/CLAUDE.md"
for d in .claude .agents; do printf -- '---\nname: my-own\ndescription: mine\n---\nmine\n' > "$HOME/$d/skills/my-own/SKILL.md"; done
MINE="$(fingerprint)"
echo mine > "$HOME/project/notes.txt"
(cd "$HOME/project" && git init -q -b dev && git config user.name t && git config user.email t@example.com && git add -A && git commit -qm start)

step "install $START"
install_version "$START"; expect "$START" install
(cd "$HOME/project" && genie init && genie task create --title 'before the update')
work_is_there "on $START"

step "update"
update_all_the_way; expect "$TARGET" "after the update"
# Only a Genie that takes dev's signature gets there in one step.
if at_least "$START" "$READS_DEV_SINCE"; then WANT="$TARGET"; elif [[ "$SIGNER" == dev ]]; then WANT="$BY_MAIN $TARGET"; else WANT="$TARGET"; fi
[[ "$HOPS" == "$WANT" ]] || fail "expected the steps '$WANT', got '$HOPS'"
echo "ok: steps: $START -> $HOPS"
work_is_there "on $TARGET"; genie doctor || fail doctor

step "back to $START"
install_version "$START"; expect "$START" "after going back"; work_is_there "back on $START"

step "and forward again"
update_all_the_way; expect "$TARGET" "after the second update"; work_is_there "again on $TARGET"
printf '\nPASSED %s: %s -> %s, back, and again\n' "$(uname -sm)" "$START" "$HOPS"
