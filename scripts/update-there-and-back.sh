#!/usr/bin/env bash
# Installs an older Genie as a person would, updates it to one exact version signed
# from dev, goes back, and updates again. Real releases and real signatures.
#   update-there-and-back.sh <start version> <expected version> <dev|stable>
# It says PASSED only when the channel gave out exactly the expected version and that
# version is signed from dev. Everything is installed in HOME, which must be a throw-away.
# With LOGIN_TOKEN set, `gh` is logged in, as on a developer's own computer.
set -euo pipefail
START="${1:?start version}" VERSION="${2:?expected version}" CHANNEL="${3:?dev or stable}"
[[ "$CHANNEL" == dev || "$CHANNEL" == stable ]] || { echo "channel: dev or stable" >&2; exit 2; }
RAW=https://raw.githubusercontent.com/automagik-si/genie
# A Genie from before this version accepts a signature of main only.
READS_DEV_SINCE=6.261226.1
[[ -n "${GENIE_UPDATE_TEST_HOME:-}" && "$HOME" == "$GENIE_UPDATE_TEST_HOME" && -z "$(ls -A "$HOME")" ]] ||
  { echo "refusing: HOME must be an empty throw-away, named in GENIE_UPDATE_TEST_HOME" >&2; exit 2; }
# Nothing may lead out of that home, or make this run easier than a person's.
for name in $(compgen -e | grep -E '^(GENIE_|CLAUDE|CODEX|XDG_)|^(GH|GITHUB)_(ENTERPRISE_)?TOKEN$|^GH_(HOST|REPO|CONFIG_DIR)$'); do
  [[ "$name" == GENIE_UPDATE_TEST_HOME ]] || unset "$name"
done
if [[ -n "${LOGIN_TOKEN:-}" ]]; then export GH_TOKEN="$LOGIN_TOKEN"; LOGIN=yes; unset LOGIN_TOKEN; else LOGIN=no; fi
export PATH="$HOME/.local/bin:$PATH"

step() { printf '\n== %s\n' "$*"; }
fail() { echo "FAILED: $*" >&2; exit 1; }
at_least() { [[ "$(printf '%s\n%s\n' "$1" "$2" | sort -t. -k1,1n -k2,2n -k3,3n | tail -1)" == "$1" ]]; }
have() { genie --version | grep -oE '[0-9]+\.[0-9]+\.[0-9]+' | head -1; }
expect() { local got; got="$(have)"; [[ "$got" == "$1" ]] || fail "$2: expected $1, got $got"; echo "ok: $2: $got"; }
named_by() { curl -fsSL --retry 5 "$RAW/$1/.well-known/v2/$([[ $CHANNEL == stable ]] && echo latest || echo dev).json" | jq -er .version; }
install_version() { curl -fsSL --retry 5 "$RAW/$2/install.sh" | GENIE_VERSION="$1" bash; }
tasks() { (cd "$HOME/project" && genie task list --json); }
signer() {
  local platform
  case "$(uname -sm)" in "Darwin arm64") platform=darwin-arm64 ;; "Linux x86_64") platform=linux-x64-glibc ;; *) fail "no platform" ;; esac
  curl -fsSL --retry 5 "https://github.com/automagik-si/genie/releases/download/v$1/genie-$1-$platform.tar.gz.$CHANNEL.delivery.json.sigstore.json" |
    jq -er '.verificationMaterial.certificate.rawBytes // .verificationMaterial.x509CertificateChain.certificates[0].rawBytes' |
    openssl base64 -d -A | openssl x509 -inform DER -noout -text |
    grep -oE 'automagik-si/genie/\.github/workflows/[a-z-]+\.yml@refs/heads/[a-z]+' | sed 's#.*/workflows/##' | sort -u | tr '\n' ' '
}
OWN=(.zshrc .claude/settings.json .claude/CLAUDE.md .claude/skills/my-own/SKILL.md .agents/skills/my-own/SKILL.md .claude/workflows/my-own.js .codex/config.toml project/notes.txt)
fingerprint() { (cd "$HOME" && shasum -a 256 "${OWN[@]}"); }
# Everything that must hold while Genie <version> is installed; <tasks...> must be on the board.
all_is_well() {
  local version="$1" title skill name home count=0; shift
  expect "$version" version
  [[ "$(fingerprint)" == "$MINE" ]] || fail "on $version: one of the person's files was changed"
  for title in "$@"; do tasks | grep -qF "$title" || fail "on $version: the task '$title' is gone"; done
  [[ "$(jq -er .ref "$HOME/.genie/skills-install.json")" == "v$version" ]] || fail "on $version: the skills are of another version"
  for skill in "$HOME"/.genie/skills/*/; do
    name="$(basename "$skill")"; [[ -f "$skill/SKILL.md" ]] || continue; count=$((count + 1))
    for home in .claude .agents; do diff -r "$skill" "$HOME/$home/skills/$name" || fail "on $version: ~/$home/skills/$name is not the delivered one"; done
  done
  ((count >= 5)) || fail "on $version: only $count skills delivered"
  [[ "$(genie config get budgets.maxEscalationsPerGroup)" == 1 ]] || fail "on $version: the person's setting is gone"
  (cd "$HOME/project" && genie doctor) || fail "on $version: doctor"
  echo "ok: on $version: the person's files, setting and tasks are there, and $count skills of this version"
}
# Updates until nothing newer comes, and checks the versions it passed.
update_all_the_way() {
  local hops="" before after i log="$HOME/update.log"
  for i in 1 2 3 4; do
    before="$(have)"; genie update "--$CHANNEL" 2>&1 | tee "$log"; after="$(have)"
    [[ "$after" == "$before" ]] && break
    hops="${hops:+$hops }$after"
    if [[ "$LOGIN" == yes ]] && grep -E 'gh (release download|attestation cross-check) unavailable' "$log"; then fail "gh was to be used and was not"; fi
  done
  [[ "$hops" == "$WANT" ]] || fail "expected the steps '$WANT', got '$hops'"
  echo "ok: steps: $START -> $hops"
}

step "$(uname -sm): $START -> $VERSION on the $CHANNEL channel, gh logged in: $LOGIN"
BY_MAIN="$(named_by main)"; BY_DEV="$(named_by dev)"
echo "main names $BY_MAIN, dev names $BY_DEV"
[[ "$BY_DEV" == "$VERSION" ]] || fail "dev names $BY_DEV, not $VERSION"
at_least "$BY_MAIN" "$VERSION" && fail "main names $BY_MAIN: an update could take that one"
SIGNED="$(signer "$VERSION")"; echo "signed by: $SIGNED"
[[ "$SIGNED" == *"release-publish.yml@refs/heads/dev"* && "$SIGNED" != *"heads/main"* ]] || fail "$VERSION is not signed from dev"
if at_least "$START" "$READS_DEV_SINCE"; then WANT="$VERSION"; else WANT="$BY_MAIN $VERSION"; fi
[[ "$LOGIN" == no ]] || gh --version

step "a person's own files"
mkdir -p "$HOME"/.claude/{skills/my-own,workflows} "$HOME/.agents/skills/my-own" "$HOME/.codex" "$HOME/project"
echo 'alias mine=true' > "$HOME/.zshrc"
echo '{"theme":"dark"}' > "$HOME/.claude/settings.json"; echo 'my rules' > "$HOME/.claude/CLAUDE.md"
echo '// mine' > "$HOME/.claude/workflows/my-own.js"; echo 'model = "mine"' > "$HOME/.codex/config.toml"
for d in .claude .agents; do printf -- '---\nname: my-own\ndescription: mine\n---\nmine\n' > "$HOME/$d/skills/my-own/SKILL.md"; done
echo mine > "$HOME/project/notes.txt"
MINE="$(fingerprint)"
(cd "$HOME/project" && git init -q -b dev && git config user.name t && git config user.email t@example.com && git add -A && git commit -qm start)

step "install $START with main's installer"
install_version "$START" main
config="$HOME/.genie/config.json"; [[ -f "$config" ]] || echo '{}' > "$config"
changed="$(jq '.budgets.maxEscalationsPerGroup = 1' "$config")"; printf '%s\n' "$changed" > "$config"
(cd "$HOME/project" && genie init && genie task create --title 'made before the update')
all_is_well "$START" 'made before the update'
echo 'EDITED BY THE PERSON' >> "$HOME/.claude/skills/review/SKILL.md"

step "update"
update_all_the_way
grep -rqF 'EDITED BY THE PERSON' "$HOME/.genie/state-backups" || fail "the person's edit of a skill was not kept"
(cd "$HOME/project" && genie task create --title 'made after the update')
all_is_well "$VERSION" 'made before the update' 'made after the update'

step "back to $START with dev's installer"
install_version "$START" dev
all_is_well "$START" 'made before the update' 'made after the update'

step "and forward again"
update_all_the_way
all_is_well "$VERSION" 'made before the update' 'made after the update'
grep -rqF 'EDITED BY THE PERSON' "$HOME/.genie/state-backups" || fail "the kept edit is gone"
printf '\nPASSED %s: %s -> %s, back, and again; %s channel, signed from dev, gh logged in: %s\n' "$(uname -sm)" "$START" "$WANT" "$CHANNEL" "$LOGIN"
