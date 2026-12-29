---
paths:
  - plugins/dsh-genie-board/**
---

# Where DSH gets its skills

**`~/.agents/skills` is also the DSH body's skill source, so do not add a `ctx.skills` provider for genie's library.** DSH's own `skill-filesystem` serves that directory, and the skills channel already writes it: the `universal` row in `src/lib/skills-agents.ts` detects DSH, because the skills.sh registry has no entry for it.

A provider would be a second delivery that doctor and uninstall cannot see and that ignores `--integrations none`. A board row that injects `skills` also unmounts together with the skill service. To try skills from a checkout, set `customSkillDirs` in the DSH profile.
