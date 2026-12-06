#!/bin/sh
# remote-project.sh SCRATCH: a full clone of a file:// upstream (C3, C5, C8, C11, C13-ii, C16).
. "$(dirname "$0")/lib.sh"
scratch "${1:?scratch dir}"
mk_remote_project
say_upstream
say PROJECT "$PROJECT"
