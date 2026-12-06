#!/bin/sh
# move-branch.sh REPO BRANCH (C10, C16): BRANCH in REPO moves to a new commit no copy has
# (on top of BRANCH, or of HEAD when REPO has no BRANCH yet). Prints MOVED.
. "$(dirname "$0")/lib.sh"
repo=${1:?repo}; branch=${2:?branch}
from=$(git -C "$repo" rev-parse --verify --quiet "refs/heads/$branch" || git -C "$repo" rev-parse HEAD)
moved=$(commit_on "$repo" "$from" moved.txt "moved $(token)" "moved elsewhere")
git -C "$repo" update-ref "refs/heads/$branch" "$moved"
say MOVED "$moved"
