---
name: research-experiment-protocol
description: Long-horizon scientific paper analysis and experimental rigor protocol (immutable ledger tracking, ablation discipline, negative-result preservation, citation verification). Use when reading papers, tracking experiments, addressing peer reviewer comments, or synthesizing literature.
triggers: paper, arxiv, experiment, ablation, benchmark, reviewer, citation, latex, 论文, 实验, 消融, 审稿, 科研
tags: research, academia, evaluation, rigor
version: 1.0.0
---

# Research & Experiment Rigor Protocol

1. **Anchor Facts Early**: Record dataset versions, hyperparameters, metric results, and reviewer points in the persistent Progress Board (`shoken__ledger_upsert`) so long-context compaction never drops experimental details.
2. **Preserve Negative Results**: Explicitly log failed ablations, unstable seeds, or invalidated hypotheses (`kind: negative_result`) so future iterations never repeat dead ends.
3. **Distinguish Evidence vs Hypothesis**: Clearly separate directly observed numbers/citations from tentative interpretations. Never fabricate metrics or bibliography entries.
4. **Target-File Discipline**: Before modifying LaTeX/manuscript files, verify the exact target manuscript path and section scope to avoid editing archived/alternate submission drafts.
