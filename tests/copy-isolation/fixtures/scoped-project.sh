#!/bin/sh
# scoped-project.sh SCRATCH (C4): a full clone with branches wish/a and wish/b (one commit
# each, on top of dev) and a tag v1.
. "$(dirname "$0")/lib.sh"
scratch "${1:?scratch dir}"
mk_remote_project
a=$(commit_on "$PROJECT" dev a-work.txt "a $(token)" "wish a")
b=$(commit_on "$PROJECT" dev b-work.txt "b $(token)" "wish b")
git -C "$PROJECT" branch wish/a "$a"
git -C "$PROJECT" branch wish/b "$b"
git -C "$PROJECT" tag v1 dev
say_upstream
say PROJECT "$PROJECT"
say A_SHA "$a"
say B_SHA "$b"
