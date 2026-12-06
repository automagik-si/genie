#!/bin/sh
# local-shallow.sh SCRATCH (C14): a --depth 1 clone whose remote was removed: local mode, shallow.
. "$(dirname "$0")/lib.sh"
scratch "${1:?scratch dir}"
mk_upstream
git clone -q -b dev --depth 1 "$UPSTREAM_URL" "$S/project"
git -C "$S/project" remote remove origin
PROJECT=$(cd "$S/project" && pwd -P)
[ -z "$(git -C "$PROJECT" remote)" ] && [ "$(git -C "$PROJECT" rev-parse --is-shallow-repository)" = true ] || exit 1
say PROJECT "$PROJECT"
