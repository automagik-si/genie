#!/bin/sh
# agent-own-shallow.sh COPY UPSTREAM_URL (agent step, C8): in the wish's copy the agent merges
# a --depth 1 fetch of the project's own remote's newer dev (strategy ours, so no conflict)
# and commits on top, leaving the copy shallow at that commit. Prints ROOT and HEAD.
. "$(dirname "$0")/lib.sh"
copy=${1:?copy}; url=${2:?upstream url}
git -C "$copy" fetch -q --depth 1 "$url" dev
root=$(git -C "$copy" rev-parse FETCH_HEAD)
git -C "$copy" merge -q -s ours --allow-unrelated-histories --no-edit -m "merge newer dev" FETCH_HEAD
put "$copy" agent.txt "agent $(token)"
head=$(snap "$copy" "agent work on newer dev")
grep -qx "$root" "$copy/.git/shallow"
say ROOT "$root"
say HEAD "$head"
