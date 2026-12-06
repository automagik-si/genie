#!/bin/sh
# sentinels.sh PROJECT SCRATCH [SSH_COMMAND] (C12, C19): writes sentinel values into PROJECT's
# local config. Never carried: http.extraHeader, credential.https://x.helper,
# url.<s>.insteadOf, and an include file (which sets credential.username). Carried (the
# allowlist): credential.helper (two values, in order), credential.useHttpPath,
# credential.username and core.sshCommand (SSH_COMMAND, else a sentinel string).
# Prints CARRIED and OTHER as comma lists, HELPERS in order.
. "$(dirname "$0")/lib.sh"
project=${1:?project}; scratch "${2:?scratch dir}"
r=$(token)
other_header="SENTINEL-EXTRAHEADER-$r"
other_credurl="SENTINEL-CREDURL-$r"
other_insteadof="SENTINEL-INSTEADOF-$r"
other_include="SENTINEL-INCLUDE-$r"
helper1="SENTINEL-HELPER1-$r"
helper2="SENTINEL-HELPER2-$r"
user="SENTINEL-USER-$r"
ssh=${3:-SENTINEL-SSHCMD-$r}
git -C "$project" config http.extraHeader "Authorization: Bearer $other_header"
git -C "$project" config "credential.https://x.helper" "$other_credurl"
git -C "$project" config "url.https://nowhere.invalid/.insteadOf" "$other_insteadof:"
printf '[credential]\n\tusername = %s\n' "$other_include" > "$S/include-$r.cfg"
git -C "$project" config include.path "$S/include-$r.cfg"
git -C "$project" config --add credential.helper "$helper1"
git -C "$project" config --add credential.helper "$helper2"
git -C "$project" config credential.useHttpPath true
git -C "$project" config credential.username "$user"
git -C "$project" config core.sshCommand "$ssh"
case "$ssh" in *SENTINEL-*) carried_ssh=$(printf '%s' "$ssh" | sed 's/.*\(SENTINEL-[A-Z]*-[0-9a-f]*\).*/\1/') ;; *) carried_ssh= ;; esac
say CARRIED "$helper1,$helper2,$user${carried_ssh:+,$carried_ssh}"
say OTHER "$other_header,$other_credurl,$other_insteadof,$other_include"
say HELPERS "$helper1,$helper2"
say USERNAME "$user"
say SSH_COMMAND "$ssh"
