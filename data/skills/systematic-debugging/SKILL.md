---
name: systematic-debugging
description: Disciplined root-cause debugging loop (Reproduce -> Minimize -> Hypothesize -> Instrument -> Fix -> Regression-test). Use when investigating bugs, failing tests, stack traces, runtime exceptions, race conditions, or unexpected behavior.
triggers: debug, bug, error, exception, stack trace, failing test, regression, crash, race condition, 报错, 排查, 调试, 故障
tags: engineering, debugging, testing, reliability
version: 1.0.0
---

# Systematic Debugging Protocol

Follow this disciplined loop instead of guessing fixes blindly:

## 1. Reproduce & Capture Evidence
- Confirm the exact failing command, input, error message, and stack trace before editing any file.
- Separate observed facts from speculation. Never edit code based solely on a hunch.

## 2. Minimize & Localize
- Narrow the failure down to the smallest reproducing test case or module boundary.
- Inspect recent state mutations, async ordering, schema mismatches, and boundary inputs.

## 3. Hypothesize & Instrument
- Form 1–2 falsifiable hypotheses ranked by likelihood.
- Add targeted assertions or read-only probes to disprove wrong hypotheses rapidly.
- If a complex concurrency, memory, or environment bug persists, read `references/triage-checklist.md` via `shoken__read_skill_resource`.

## 4. Surgical Fix & Regression Test
- Apply the minimal root-cause fix without unrelated refactoring.
- Add or update an automated regression test that fails before the fix and passes after.
- Re-run the full relevant test suite and report verified results concisely.
