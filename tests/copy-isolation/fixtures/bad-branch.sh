#!/bin/sh
# bad-branch.sh SCRATCH (C2): a full clone with 50 local branches; one of them, `broken`,
# is at a commit whose tree object was deleted from the project.
. "$(dirname "$0")/lib.sh"
scratch "${1:?scratch dir}"
mk_remote_project
i=1
while [ "$i" -le 48 ]; do git -C "$PROJECT" branch "topic-$i" dev; i=$((i + 1)); done
broken=$(commit_on "$PROJECT" dev broken.txt "broken $(token)" broken)
git -C "$PROJECT" branch broken "$broken"
tree=$(git -C "$PROJECT" rev-parse "$broken^{tree}")
drop_object "$PROJECT" "$tree"
say_upstream
say PROJECT "$PROJECT"
say BROKEN "$broken"
say MISSING_TREE "$tree"
say LOCAL_BRANCHES "$(git -C "$PROJECT" for-each-ref --format=x refs/heads | wc -l | tr -d ' ')"
