#!/bin/bash
# Claude Code PreToolUse hook: refuses what a git hook cannot see.
#   - turning the git hooks off: --no-verify, HUSKY=0, core.hooksPath, .git/config, send-pack
#   - a force push without a lease (a pre-push hook does not receive the push flags)
#   - moving or deleting main, master or dev through the GitHub API, and a push aimed at main/master
#
# `gh pr merge` passes, except with --admin: an agent merges when the owner said yes (AGENTS.md,
# Merging), and a hook cannot hear that yes.
#
# This is a guard against accidents, not a security boundary. It matches text, so an alias, a
# variable or a name split across quotes gets past it. The real enforcement is the pre-push hook,
# which receives the refs of every push, and the rules GitHub holds on `main`.

set -euo pipefail

input=$(cat)
command=$(echo "$input" | jq -r '.tool_input.command // empty')

[ -z "$command" ] && exit 0

# Only inspect commands that could reach git or gh.
echo "$command" | grep -qiE 'git|gh' || exit 0

# --- Normalize ---------------------------------------------------------------------------------
# Join backslash-continued lines, turn a bare newline into a separator, squeeze blanks. A newline
# is not a space: `git commit -m x` and a following `grep -n` are two commands.
runnable=$(printf '%s\n' "$command" |
  awk '{ if (sub(/\\$/, "")) printf "%s ", $0; else printf "%s;", $0 }' |
  tr '\t' ' ' | sed -E 's/  +/ /g; s/;+$//')

# Drop redirects, so that `git push >&2 --force` reads as one command and `2>/dev/null` is not
# taken for a value. `N>&M` carries its own target. A target that is a substitution stays, because
# the shell runs it.
runnable=$(echo "$runnable" | sed -E 's/[[:space:]][0-9]*>&[0-9-]+//g; s/[[:space:]](&>>?|[0-9]*>\|?>?|[0-9]*<)[[:space:]]*[^[:space:];&|$`]+//g')

# Blank prose: the value of a message, body, title or description flag. A single-quoted value is
# inert, so it always goes. In a double-quoted one the shell runs `$(…)` and a bare backtick, so a
# value that carries one stays: `git commit -m "$(git push --force)"` is a push. A value with
# exactly one `$(…)` loses its prose and keeps the substitution.
TEXTFLAG='(-m|--message|--body|--title|--subject|--description|--search|-S)'
FIELDFLAG='(-f|-F|--field|--raw-field)[[:space:]]*(body|message|title|description|comment)'
runnable=$(echo "$runnable" |
  sed -E "s/(^|[[:space:]])${TEXTFLAG}[[:space:]]*=?[[:space:]]*\\\$?'[^']*'/\1\2 TEXT/g" |
  sed -E "s/(^|[[:space:]])${TEXTFLAG}"'[[:space:]]*=?[[:space:]]*"([^"`$]|[$][^("]|\\`)*[$]?"/\1\2 TEXT/g' |
  sed -E "s/(^|[[:space:]])${TEXTFLAG}"'[[:space:]]*=?[[:space:]]*"([^"$`]|\\`)*(\$\([^)]*\))([^"$`]|\\`)*"/\1\2 TEXT \4/g' |
  sed -E "s/(^|[[:space:]])${FIELDFLAG}"'="([^"$`]|\\`)*(\$\([^)]*\))([^"$`]|\\`)*"/\1\2 \3=TEXT \5/g' |
  sed -E "s/(^|[[:space:]])${FIELDFLAG}='[^']*'/\1\2 \3=TEXT/g" |
  sed -E "s/(^|[[:space:]])${FIELDFLAG}"'=("([^"`$]|[$][^("]|\\`)*[$]?"|[^[:space:]`$]*)/\1\2 \3=TEXT/g')

# A command that only reads (a search for a forbidden form, also inside `sh -c`) passes. Not when it
# can run something: a substitution, `awk system()`, `rg --pre`, `sed -i`.
search=$(echo "$runnable" | sed -E "s/^[[:space:]]*(([^[:space:]]*\/)?(ba|z|k|d[a]?)?sh|eval)[[:space:]]+(-[a-zA-Z]+[[:space:]]+)*-?c?[[:space:]]*['\"]?//; s/['\"][[:space:]]*$//")
if echo "$search" | grep -qE '^[[:space:]]*(grep|rg|ag|ack|git[[:space:]]+(grep|log|show-ref)|cat|sed|awk|head|tail)\b[^;&|]*$' &&
  ! printf '%s' "$command" | sed -E "s/'[^']*'//g" | grep -qE '\$\(|`' &&
  ! printf '%s' "$command" | grep -qE '<\(|(^|[[:space:]])--pre([[:space:]]|=|$)|(sed|perl)[[:space:]]+(-[a-zA-Z]*[[:space:]]+)*-[a-zA-Z]*i|system[[:space:]]*\('; then
  exit 0
fi

has() { echo "$runnable" | grep -qiE "$1"; }
# The part of the line a verb appears in: `git push origin dev && rm -f x` is not a force push.
segment() { echo "$runnable" | tr ';|&' '\n' | grep -iE "$1" || true; }
in_segment() { echo "$2" | grep -qiE "$1"; }

block() {
  echo "BLOCKED: $1" >&2
  exit 2
}

# Flags may sit before the subcommand: `git -C <worktree> push`, `gh -R owner/repo api`.
GH='gh[[:space:]]+([^;&|[:space:]]+[[:space:]]+)*'
GIT='git[[:space:]]+([^;&|[:space:]]+[[:space:]]+)*'
Q='["'"'"']?'

# --- Protected refs through the GitHub API -----------------------------------------------------
# A field flag makes `gh api` POST without any -X. Other mutations, such as a review reply, pass.
GH_API_MUTATION='(-X|--method)[[:space:]]*=?[[:space:]]*(PUT|POST|PATCH|DELETE)\b|(^|[[:space:]])(-f|-F|--field|--raw-field|--input)([[:space:]]|=)'
GH_API_PROTECTED='/merges?([[:space:]/?"'"'"']|$)|/merge-upstream|/pulls/[^[:space:]]*/merge|/git/refs/heads/(main|master|dev)([[:space:]/"'"'"']|$)'
if { has "${GH}api\b" && has "$GH_API_MUTATION" && has "$GH_API_PROTECTED"; } ||
  { has "${GH}api[[:space:]]+graphql" && has 'merge(PullRequest|Branch|Queue)'; }; then
  block "this moves a protected ref through the API. To merge a pull request the owner said yes to, use: gh pr merge <number> --merge --match-head-commit <reviewed sha>"
fi

# The owner's yes covers the merge, not skipping the checks, and GitHub lets an admin bypass them.
# The shell drops quotes around a whole word, so each word may carry them.
MERGE_SEGMENT=$(segment "gh${Q}[[:space:]]+([^;&|[:space:]]+[[:space:]]+)*${Q}pr${Q}[[:space:]]+${Q}merge\b")
if in_segment "(^|[[:space:]])${Q}--admin([^[:alnum:]-]|$)" "$MERGE_SEGMENT"; then
  block "--admin merges past the required checks. Wait for them to be green, then merge without it."
fi

# --- Turning the git hooks off -----------------------------------------------------------------
if has '(^|[[:space:]])HUSKY=(0|false|off|no)\b'; then
  block "this turns every git hook off. Fix what the hook reports instead."
fi

# core.hooksPath lives in .git/config. A redirect is searched in the raw command, because it was
# dropped above; a copy OUT of the file is a read.
if printf '%s' "$command" | grep -qE '>>?[[:space:]]*[^[:space:]]*\.git/config' ||
  has '(^|[[:space:]])((sed|perl)[[:space:]]+(-[a-zA-Z]*[[:space:]]+)*-[a-zA-Z]*i|tee|dd)\b[^;&]*\.git/config' ||
  has '(^|[[:space:]])(cp|mv)[[:space:]][^;&|]*[[:space:]][^[:space:];&|]*\.git/config([[:space:]]|$)'; then
  block "this writes .git/config, where core.hooksPath lives. Reading it is fine."
fi

# Reading core.hooksPath is fine. Setting, unsetting or emptying it turns the hooks off.
if has "${Q}core\.hookspath"; then
  CONFIG_SEGMENT=$(segment "core\.hookspath")
  if has "(^|[[:space:]])-c[[:space:]]*${Q}core\.hookspath=" ||
    has 'git_config_parameters=[^[:space:]]*core\.hookspath' ||
    has "git_config_key_[0-9]+=[[:space:]]*${Q}core\.hookspath" ||
    has "(^|[[:space:]])--config-env[= ][^[:space:]]*core\.hookspath" ||
    in_segment "config[[:space:]]+(--)?(unset|unset-all|remove-section)" "$CONFIG_SEGMENT" ||
    in_segment "core\.hookspath${Q}[[:space:]]+[^-[:space:]]" "$CONFIG_SEGMENT"; then
    block "changing core.hooksPath turns the repository's git hooks off. Reading it is fine."
  fi
fi

if has '\-\-no-verify' || in_segment "commit\b.*(^|[[:space:]])-[a-z]*n([[:space:]]|$)" "$(segment "${GIT}commit\b")"; then
  block "--no-verify skips the git hooks. Fix the lint, type or message error they report, then commit normally."
fi

if has "${GIT}send-pack\b"; then
  block "git send-pack pushes without the pre-push hook seeing the refs. Use git push."
fi

# --- Pushes ------------------------------------------------------------------------------------
# An early, readable refusal; the pre-push hook refuses main and master for every spelling. A bare
# `main` is not matched, because it also appears in reads on the same line.
PUSH_SEGMENT=$(segment "${GIT}push\b")
if [ -n "$PUSH_SEGMENT" ] &&
  in_segment ':(refs/heads/)?(main|master)([^[:alnum:]._/-]|$)|(^|[[:space:]])\+?refs/heads/(main|master)([^[:alnum:]._/-]|$)|(^|[[:space:]])\+(main|master)([^[:alnum:]._/-]|$)' "$PUSH_SEGMENT"; then
  block "main and master change only through a pull request, never by a push."
fi

if [ -n "$PUSH_SEGMENT" ] &&
  in_segment '(^|[[:space:]])--force([[:space:]]|$)|(^|[[:space:]])-[a-z]*f[a-z]*([[:space:]]|$)' "$PUSH_SEGMENT" &&
  ! in_segment 'force-with-lease' "$PUSH_SEGMENT"; then
  block "a plain force push can destroy someone else's commits. After a rebase or amend use --force-with-lease."
fi

exit 0
