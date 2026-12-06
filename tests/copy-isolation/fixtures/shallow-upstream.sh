#!/bin/sh
# shallow-upstream.sh SCRATCH (C9 upstream): a complete project whose remote is itself a
# --depth 1 bare repository: the base cannot come with its history from there.
. "$(dirname "$0")/lib.sh"
scratch "${1:?scratch dir}"
mk_upstream
git clone -q --bare --depth 1 -b dev "$UPSTREAM_URL" "$S/shallow-up.git"
[ "$(git -C "$S/shallow-up.git" rev-parse --is-shallow-repository)" = true ] ||
  { echo "fixture: not shallow" >&2; exit 1; }
git clone -q -b dev "$UPSTREAM_URL" "$S/project"
git -C "$S/project" remote set-url origin "file://$S/shallow-up.git"
PROJECT=$(cd "$S/project" && pwd -P)
[ "$(git -C "$PROJECT" rev-parse --is-shallow-repository)" = false ] || { echo "fixture: project shallow" >&2; exit 1; }
say SEED "$S/seed"
say UPSTREAM_URL "file://$S/shallow-up.git"
say PROJECT "$PROJECT"
say BASE "$BASE"
