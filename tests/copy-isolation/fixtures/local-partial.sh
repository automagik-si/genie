#!/bin/sh
# local-partial.sh SCRATCH (C14): a --filter=blob:none clone whose remote was removed: local
# mode, partial (its promisor pack and extensions.partialClone stay).
. "$(dirname "$0")/lib.sh"
scratch "${1:?scratch dir}"
mk_upstream
git clone -q -b dev --filter=blob:none "$UPSTREAM_URL" "$S/project"
git -C "$S/project" remote remove origin
PROJECT=$(cd "$S/project" && pwd -P)
[ -z "$(git -C "$PROJECT" remote)" ] || exit 1
ls "$PROJECT"/.git/objects/pack/*.promisor >/dev/null
say PROJECT "$PROJECT"
