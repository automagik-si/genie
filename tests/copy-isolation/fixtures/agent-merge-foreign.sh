#!/bin/sh
# agent-merge-foreign.sh COPY FOREIGN_URL (agent step, C7, C19): in the wish's copy the agent
# merges a --depth 1 fetch of another repository and commits on top, leaving the copy
# shallow at the foreign tip. Prints ROOT (the shallow root) and HEAD.
. "$(dirname "$0")/lib.sh"
copy=${1:?copy}; url=${2:?foreign url}
git -C "$copy" fetch -q --depth 1 "$url" main
root=$(git -C "$copy" rev-parse FETCH_HEAD)
git -C "$copy" merge -q --allow-unrelated-histories --no-edit -m "merge foreign history" FETCH_HEAD
put "$copy" agent.txt "agent $(token)"
head=$(snap "$copy" "agent work on foreign history")
grep -qx "$root" "$copy/.git/shallow"
say ROOT "$root"
say HEAD "$head"
