#!/bin/sh
# local-project.sh SCRATCH (C10, C11, C16, C18): no remote; dev with one commit and a
# branch `feature` at it.
. "$(dirname "$0")/lib.sh"
scratch "${1:?scratch dir}"
mk_local_project
say PROJECT "$PROJECT"
say BASE "$BASE"
