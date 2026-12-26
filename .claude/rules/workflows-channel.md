---
paths:
  - src/lib/workflows-installer*.ts
  - .claude/workflows/**
  - scripts/workflow-front-door-parity*.ts
  - skills/**
---

# Workflows channel

**The workflows channel is the skills channel for one directory.** `genie install` and `genie update` copy every shipped `.claude/workflows/*.js` from `<GENIE_HOME>/templates/workflows/` to `~/.claude/workflows/`. The header of `src/lib/workflows-installer.ts` explains it. The traps:

- **Ship the whole catalog**, also a workflow no skill starts. A filter would be a second list to keep equal.
- **No record, no install.** With consent `none`, without `~/.claude`, or when `skills-install.json` is absent or malformed, write nothing and say why. A file that is not recorded can never be uninstalled.
- **One optional field, `workflows`, in that same record.** The skills channel rewrites the file on every run and must carry the field forward, so this channel runs after it.
- **Backup first.** A file that matches neither the recorded nor the delivered digest is archived under `state-backups/workflows-collision-<time>/` and named before it is replaced. A dropped workflow is archived and removed only while its digest proves it; otherwise it stays, in the record too, and the next update retries.
- **Uninstall sweeps workflows before skills**, because a clean skills sweep deletes the record. It deletes only files whose digest matches, and removes `~/.claude/workflows` only when empty: that directory belongs to Claude Code.
- **Doctor only reads, also under `--fix`.** Without a record it looks for the names this release ships, not at everything in the user's directory. It names a symlink and does not follow it.
- **Start a workflow by its script path, never by its bare name.** The project and the user directory can hold the same name, and which one wins is not documented; an old copy has already hidden the project's own. The skills name the project file first, then `~/.claude/workflows/<name>.js`, and `scripts/workflow-front-door-parity.ts` tests that.
