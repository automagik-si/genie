# Shared helpers for the copy-isolation fixture builders (POSIX sh, sourced, never run).
# Every builder takes the scratch directory as $1, builds real repositories there with
# real git and file:// remotes (no network), and prints KEY=VALUE lines the runner reads.
# The builders isolate themselves from the machine's git configuration; the code under
# test does not (global and system config apply to it as git applies them).
set -eu

export GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null GIT_TERMINAL_PROMPT=0
export GIT_AUTHOR_NAME=fixture GIT_AUTHOR_EMAIL=fixture@example.invalid
export GIT_COMMITTER_NAME=fixture GIT_COMMITTER_EMAIL=fixture@example.invalid
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_OBJECT_DIRECTORY GIT_ALTERNATE_OBJECT_DIRECTORIES 2>/dev/null || true

FIXTURES=$(cd "$(dirname "$0")" && pwd -P)

scratch() {
  mkdir -p "$1"
  S=$(cd "$1" && pwd -P)
}

say() { printf '%s=%s\n' "$1" "$2"; }

# A short random token, for sentinels and unique contents.
token() { od -An -N6 -tx1 /dev/urandom | tr -d ' \n'; }

# put REPO FILE CONTENT: writes one line into a file of a work tree.
put() { printf '%s\n' "$3" > "$1/$2"; }

# snap REPO MESSAGE: commits everything in the work tree, prints the new commit.
snap() {
  git -C "$1" add -A
  git -C "$1" commit -q -m "$2"
  git -C "$1" rev-parse HEAD
}

# The upstream every remote-bound fixture shares: $S/seed (a work tree on dev) pushed to
# $S/up.git, three commits: keep.txt never changes, a.txt changes in each. The bare
# repository serves partial clones and any SHA, and keeps pushed objects loose (so a
# builder can delete one).
mk_upstream() {
  git init -q -b dev "$S/seed"
  put "$S/seed" keep.txt keep
  put "$S/seed" a.txt one
  snap "$S/seed" one >/dev/null
  put "$S/seed" a.txt two
  snap "$S/seed" two >/dev/null
  put "$S/seed" a.txt three
  BASE=$(snap "$S/seed" three)
  git init -q --bare -b dev "$S/up.git"
  git -C "$S/up.git" config uploadpack.allowFilter true
  git -C "$S/up.git" config uploadpack.allowAnySHA1InWant true
  git -C "$S/up.git" config receive.unpackLimit 100000
  git -C "$S/seed" push -q "$S/up.git" dev
  UPSTREAM="$S/up.git"
  UPSTREAM_URL="file://$S/up.git"
}

# advance_upstream [FILE]: one more commit on the upstream's dev; sets TIP.
advance_upstream() {
  file=${1:-a.txt}
  n=$(git -C "$S/seed" rev-list --count HEAD)
  put "$S/seed" "$file" "advance $n $(token)"
  TIP=$(snap "$S/seed" "advance $n")
  git -C "$S/seed" push -q "$S/up.git" dev
}

say_upstream() {
  say SEED "$S/seed"
  say UPSTREAM "$UPSTREAM"
  say UPSTREAM_URL "$UPSTREAM_URL"
  say BASE "$BASE"
}

# A full clone of the upstream at $S/project, on dev, remote origin = file:// URL.
mk_remote_project() {
  mk_upstream
  git clone -q -b dev "$UPSTREAM_URL" "$S/project"
  PROJECT=$(cd "$S/project" && pwd -P)
}

# A project with no remote: dev with one commit, plus a branch `feature` at it.
mk_local_project() {
  git init -q -b dev "$S/project"
  put "$S/project" keep.txt keep
  BASE=$(snap "$S/project" base)
  git -C "$S/project" branch feature
  PROJECT=$(cd "$S/project" && pwd -P)
}

# Another repository, $S/foreign.git, three commits on main touching only foreign.txt.
mk_foreign() {
  git init -q -b main "$S/foreign-seed"
  for n in 1 2 3; do
    put "$S/foreign-seed" foreign.txt "foreign $n"
    FOREIGN_TIP=$(snap "$S/foreign-seed" "foreign $n")
  done
  git init -q --bare -b main "$S/foreign.git"
  git -C "$S/foreign-seed" push -q "$S/foreign.git" main
  FOREIGN_URL="file://$S/foreign.git"
}

# loose_object REPO OID: the path of a loose object, or fails.
loose_object() {
  objects=$(git -C "$1" rev-parse --path-format=absolute --git-path objects)
  prefix=$(printf '%s' "$2" | cut -c1-2)
  rest=$(printf '%s' "$2" | cut -c3-)
  path="$objects/$prefix/$rest"
  if [ ! -f "$path" ]; then
    echo "fixture: object $2 is not loose in $1" >&2
    return 1
  fi
  printf '%s\n' "$path"
}

drop_object() {
  path=$(loose_object "$1" "$2")
  chmod u+w "$path" 2>/dev/null || true
  rm -f "$path"
  if git -C "$1" cat-file -e "$2" 2>/dev/null; then
    echo "fixture: object $2 is still readable in $1 after deletion" >&2
    return 1
  fi
}

# commit_on REPO BRANCH-OR-COMMIT FILE CONTENT MESSAGE: a commit with one more file on top
# of the given commit, made with plumbing (the work tree is not touched); prints it.
commit_on() {
  blob=$(printf '%s\n' "$4" | git -C "$1" hash-object -w --stdin)
  tree=$( { git -C "$1" ls-tree "$2^{tree}" | grep -v "	$3\$" || true; printf '100644 blob %s\t%s\n' "$blob" "$3"; } | git -C "$1" mktree)
  git -C "$1" commit-tree "$tree" -p "$2" -m "$5"
}
