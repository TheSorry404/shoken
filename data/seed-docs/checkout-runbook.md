# Shoken Architecture RFC-014: Checkout Latency & Circuit Breaker Runbook

## Overview
The `checkout-api` service handles payment authorization and order state transitions. Its SLO target is **p99 latency < 280ms** and **5xx error rate < 0.15%** over any rolling 5-minute window.

## Root Cause Playbook: Connection Pool Exhaustion
When PostgreSQL connection pool saturation exceeds **85%** on `pg-primary-east`, `checkout-api` begins queuing transactions and p99 spikes above 900ms.
1. Inspect active connections and queue depth via `ops__metrics_query` for service `checkout-api`.
2. Cross-check recent incidents via `ops__incident_lookup` to confirm whether an upstream Redis cache eviction or batch job triggered fallback queries.
3. Verify read-replica lag before shifting read traffic; safe threshold is `< 150ms`.

## Safe Mitigation Procedure
- **Step 1 (Read-Only Triage):** Gather p99, error rate, pool utilization, and active incidents.
- **Step 2 (Config Patch — Requires HITL Approval):** Raise `checkout-api` circuit breaker half-open cooldown from `15s` to `45s` and enable stale-while-revalidate caching in `configs/checkout-policy.json`.
- **Step 3 (Post-Change Verification):** Monitor p99 for 3 minutes and record the resolution into episodic memory.

## Escalation Matrix
- Primary On-Call: Payments Core SRE (`#inc-payments`)
- Secondary Escalation: Database Reliability Team (`#db-primary-ops`)
- Maximum automated blast radius: Single-service non-destructive config patch with explicit human approval.
