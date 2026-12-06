#!/bin/sh
# drop-object.sh REPO OID (C13 ii): deletes one loose object from REPO, or fails if it is not loose.
. "$(dirname "$0")/lib.sh"
drop_object "${1:?repo}" "${2:?oid}"
say DROPPED "$2"
