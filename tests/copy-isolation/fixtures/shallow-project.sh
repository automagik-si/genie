#!/bin/sh
# shallow-project.sh SCRATCH (C9): the project is a --depth 1 clone of its remote.
. "$(dirname "$0")/lib.sh"
scratch "${1:?scratch dir}"
mk_upstream
git clone -q -b dev --depth 1 "$UPSTREAM_URL" "$S/project"
PROJECT=$(cd "$S/project" && pwd -P)
[ "$(git -C "$PROJECT" rev-parse --is-shallow-repository)" = true ] || { echo "fixture: not shallow" >&2; exit 1; }
say_upstream
say PROJECT "$PROJECT"
say SHALLOW_ROOT "$(cat "$PROJECT/.git/shallow")"
