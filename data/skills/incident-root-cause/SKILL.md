---
name: incident-root-cause
description: Production latency, SLO breach, and outage investigation SOP (read-only triage, telemetry correlation, blast-radius check, safe rollback plan). Use when diagnosing service degradation, p99 latency spikes, 5xx errors, connection pool exhaustion, or incident runbooks.
triggers: incident, outage, latency, p99, 5xx, degraded, slo, circuit breaker, connection pool, runbook, 告警, 延迟, 线上故障, 熔断
tags: sre, ops, reliability, observability
version: 1.0.0
---

# Incident Root-Cause & Mitigation SOP

## 1. Read-Only Triage First
- Query live service health, latency/error metrics, and active incident records BEFORE proposing any config or code mutation.
- Correlate live telemetry against official runbooks and cite exact threshold numbers (`[1]`, `[2]`).

## 2. Severity & Blast-Radius Assessment
- Check whether the degradation threatens SLO budgets or risks cascading failure to upstream/downstream dependencies.
- For severity thresholds and escalation routing rules, load `references/slo-severity-matrix.md` using `shoken__read_skill_resource`.

## 3. Safe Mitigation Proposal
- Prefer reversible, low-blast-radius mitigations (cooldown tuning, stale-while-revalidate, pool cap adjustments) over destructive restarts.
- Always state explicit rollback steps and notify the owning on-call channel.
- Never bypass HITL approval gates for production config writes.
