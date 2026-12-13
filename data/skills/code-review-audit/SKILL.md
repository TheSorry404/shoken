---
name: code-review-audit
description: High-signal engineering code review checklist covering correctness, edge cases, concurrency, OWASP security, maintainability, and minimal diffs. Use when reviewing pull requests, auditing diffs, refactoring modules, or evaluating code quality.
triggers: code review, pull request, diff, audit, refactor, security review, 代码审查, 评审, 重构, 安全审计
tags: engineering, review, security, architecture
version: 1.0.0
---

# Engineering Code Review Audit

Evaluate changes across five ordered dimensions:

1. **Correctness & Edge Cases**: Check null/empty inputs, off-by-one boundaries, error propagation, and state transitions.
2. **Security & Trust Boundaries**: Verify path sandboxing, secret redaction, SQL parameterization, auth/CORS checks, and prompt-injection hygiene.
3. **Concurrency & Resource Lifecycle**: Ensure timers, file handles, streams, and listeners are cleaned up and race conditions are avoided.
4. **Minimal Diff Discipline**: Flag unrelated edits, dead code, or premature abstractions; prefer small, reversible changes.
5. **Actionable Feedback Format**: Group findings by severity (`Blocker`, `Major`, `Nit`), cite exact file paths/lines, and propose concrete fixes.
