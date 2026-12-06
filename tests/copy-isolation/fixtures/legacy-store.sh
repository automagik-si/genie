#!/bin/sh
# legacy-store.sh SCRATCH TEAM_HOME WISHES_ROOT SLUG (C6, C17): the store layout of genie-dsh
# 0.2.3 (dev 96ed73b): an all-refs bare store <team home>/genie-objects/<hash>.git (<hash> =
# the first 16 hex of sha256 of the project's real path), filled by transport with every
# head and tag of a full clone, and one open wish copy <wishes root>/<project>/<SLUG> that
# borrows from it through objects/info/alternates, exactly as cloneForWish made it.
. "$(dirname "$0")/lib.sh"
scratch "${1:?scratch dir}"
home=${2:?team home}; wishes=${3:?wishes root}; slug=${4:?slug}
mk_remote_project
git -C "$PROJECT" tag v0 dev
mkdir -p "$home/genie-objects" "$wishes"
home=$(cd "$home" && pwd -P); wishes=$(cd "$wishes" && pwd -P)
key=$(printf '%s' "$PROJECT" | sha256sum | cut -c1-16)
store="$home/genie-objects/$key.git"
temp="$home/genie-objects/.initializing-fixture"
git init --bare --quiet --template= --object-format=sha1 "$temp"
git -C "$temp" config gc.pruneExpire never
git -C "$temp" config gc.auto 0
git -C "$temp" fetch --quiet --no-tags --no-recurse-submodules --no-auto-gc --prune -- "$PROJECT" '+refs/heads/*:refs/heads/*' '+refs/tags/*:refs/tags/*'
mv "$temp" "$store"
copy="$wishes/$(basename "$PROJECT")/$slug"
mkdir -p "$(dirname "$copy")"
git init --quiet --template= --object-format=sha1 "$copy"
printf '%s\n' "$store/objects" > "$copy/.git/objects/info/alternates"
git -C "$copy" remote add origin "$PROJECT"
git -C "$copy" fetch --quiet --no-tags --no-recurse-submodules --no-auto-gc -- "$store" '+refs/heads/*:refs/remotes/origin/*' '+refs/tags/*:refs/tags/*' '+refs/tags/*:refs/genie-borrowed/tags/*'
git -C "$copy" checkout --quiet -b "wish/$slug" "$BASE"
git -C "$copy" config user.name Genie
git -C "$copy" config user.email genie@localhost
git -C "$copy" config remote.origin.pushurl /dev/null/genie-wish-copies-push-nowhere
git -C "$copy" config credential.helper ''
say_upstream
say PROJECT "$PROJECT"
say LEGACY_STORE "$store"
say STORE_KEY "$key"
say COPY "$copy"
say BRANCH "wish/$slug"
