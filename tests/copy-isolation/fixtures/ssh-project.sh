#!/bin/sh
# ssh-project.sh SCRATCH (C12, C19): a full clone whose origin is ssh://fixture/up, served by a
# fake ssh (core.sshCommand). For every upload-pack it serves it records its environment in
# SSH_LOG/env.<pid>, then runs git upload-pack on the local upstream; once SSH_MODE holds
# `fail`, it instead writes STDERR_SENTINEL to stderr (and SSH_LOG/failed.<pid>) and exits
# 128, a synthetic transport failure. The fake ssh lives under a directory whose name is a
# sentinel, so its path is one too. Also prints sentinels.sh's lines.
. "$(dirname "$0")/lib.sh"
scratch "${1:?scratch dir}"
mk_remote_project
r=$(token)
sshdir="$S/SENTINEL-SSH-$r"
stderr_sentinel="SENTINEL-STDERR-$r"
mkdir -p "$sshdir" "$S/ssh-log"
printf 'serve\n' > "$S/ssh-mode"
cat > "$sshdir/fake-ssh" <<FAKE
#!/bin/sh
# git probes the ssh variant with -G first: answer as OpenSSH does.
[ "\$1" = -G ] && exit 0
for arg; do last=\$arg; done
case "\$last" in
  *upload-pack*) ;;
  *) echo "fake ssh: refusing \$last" >&2; exit 1 ;;
esac
if [ "\$(cat "$S/ssh-mode")" = fail ]; then
  printf 'fatal: %s\n' "$stderr_sentinel" > "$S/ssh-log/failed.\$\$"
  printf 'fatal: %s\n' "$stderr_sentinel" >&2
  exit 128
fi
env > "$S/ssh-log/env.\$\$"
exec git upload-pack "$S/up.git"
FAKE
chmod +x "$sshdir/fake-ssh"
git -C "$PROJECT" remote set-url origin ssh://fixture/up
say_upstream
say PROJECT "$PROJECT"
say REMOTE_URL ssh://fixture/up
say SSH_LOG "$S/ssh-log"
say SSH_MODE "$S/ssh-mode"
say STDERR_SENTINEL "$stderr_sentinel"
"$FIXTURES/sentinels.sh" "$PROJECT" "$S" "$sshdir/fake-ssh"
