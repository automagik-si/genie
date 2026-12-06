#!/bin/sh
# given-missing.sh SCRATCH (C13 i): a full clone with a branch wish/given whose one new blob
# was deleted from the project.
. "$(dirname "$0")/lib.sh"
scratch "${1:?scratch dir}"
mk_remote_project
given=$(commit_on "$PROJECT" dev given.txt "given $(token)" "given work")
git -C "$PROJECT" branch wish/given "$given"
oid=$(git -C "$PROJECT" rev-parse "$given:given.txt")
drop_object "$PROJECT" "$oid"
say_upstream
say PROJECT "$PROJECT"
say GIVEN wish/given
say OID "$oid"
