#!/bin/sh
# partial-project.sh SCRATCH (C1): the project is a --filter=blob:none clone of the upstream,
# so the blobs of every commit before the tip are missing from it.
. "$(dirname "$0")/lib.sh"
scratch "${1:?scratch dir}"
mk_upstream
git clone -q -b dev --filter=blob:none "$UPSTREAM_URL" "$S/project"
PROJECT=$(cd "$S/project" && pwd -P)
old=$(git -C "$S/seed" rev-parse "dev~2:a.txt")
if GIT_NO_LAZY_FETCH=1 git -C "$PROJECT" cat-file -e "$old" 2>/dev/null; then
  echo "fixture: the partial clone holds an old blob" >&2; exit 1
fi
say_upstream
say PROJECT "$PROJECT"
say MISSING_IN_PROJECT "$old"
