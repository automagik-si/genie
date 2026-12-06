#!/bin/sh
# upstream-missing.sh SCRATCH (C13 iii): a full clone; then the upstream's dev gets a commit
# with a new file whose blob is deleted from the upstream (the project never had it).
. "$(dirname "$0")/lib.sh"
scratch "${1:?scratch dir}"
mk_remote_project
advance_upstream new.txt
oid=$(git -C "$S/seed" rev-parse "$TIP:new.txt")
drop_object "$UPSTREAM" "$oid"
say_upstream
say PROJECT "$PROJECT"
say TIP "$TIP"
say OID "$oid"
