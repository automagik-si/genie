#!/bin/sh
# advance.sh SCRATCH [FILE]: the upstream built by a previous builder in SCRATCH gets one more
# commit on dev (a.txt by default; keep.txt never changes). Prints TIP.
. "$(dirname "$0")/lib.sh"
scratch "${1:?scratch dir}"
advance_upstream "${2:-a.txt}"
say TIP "$TIP"
