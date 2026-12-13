---
name: skill-authoring-guide
description: Guide for authoring modular, portable Agent Skills (SKILL.md) with crisp routing descriptions, progressive disclosure, and Level-3 bundled references. Use when the user asks to create, design, write, or refine a new Agent Skill.
triggers: create skill, write skill, new skill, skill.md, progressive disclosure, 创建技能, 编写 skill, 新建 skill
tags: meta, skills, authoring, workflow
version: 1.0.0
---

# Skill Authoring Guide (`SKILL.md` Standard)

## 1. Required Frontmatter
- `name`: lowercase kebab-case slug matching the folder name (e.g. `api-migration-guide`).
- `description`: concise third-person summary (under 1,024 chars) stating **what it does** and **when to trigger it** (`Use when...`).
- `triggers` & `tags`: high-signal domain keywords (bilingual if helpful) that boost hybrid pre-turn and mid-reasoning retrieval.

## 2. Progressive Disclosure Rules
- Keep `SKILL.md` focused and scannable (under ~120 lines) so loading Level-2 instructions never bloats the working context.
- Move deep checklists, schemas, or examples into `references/*.md` (Level 3) and tell the agent when to load them via `shoken__read_skill_resource`.
- Avoid time-sensitive assumptions and include concrete verification criteria at the end of every workflow.
