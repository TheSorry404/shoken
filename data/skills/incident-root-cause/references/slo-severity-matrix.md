# SLO Severity & Escalation Matrix (Level-3 Reference)

| Severity | Trigger Criteria | Required Action |
| --- | --- | --- |
| **SEV-1** | 5xx error rate > 1.0% or total outage | Immediate mitigation + page Primary SRE + incident bridge |
| **SEV-2** | p99 latency > 2× SLO (e.g. > 560ms on 280ms SLO) or DB pool > 85% | Read-only triage, apply reversible config mitigation via HITL, notify `#inc-payments` |
| **SEV-3** | Single-zone warning or replica lag > 150ms without user error | Log finding, monitor trend, schedule follow-up ticket |

## Rollback Verification Checklist
- Confirm p99 returns below SLO for 10 consecutive minutes.
- Confirm DB connection pool utilization drops below 70%.
- Archive root-cause findings and negative trials in the session progress board.
