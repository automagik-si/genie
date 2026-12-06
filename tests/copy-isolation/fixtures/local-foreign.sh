#!/bin/sh
# local-foreign.sh SCRATCH (C7, C19): a local-mode project plus another repository
# foreign.git whose history the wish's agent imports.
. "$(dirname "$0")/lib.sh"
scratch "${1:?scratch dir}"
mk_local_project
mk_foreign
say PROJECT "$PROJECT"
say BASE "$BASE"
say FOREIGN_URL "$FOREIGN_URL"
