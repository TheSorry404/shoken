# Shoken Security Policy & Guardrail Spec (POL-2026-03)

## Tool Risk Tiers
Every MCP tool registered in the Shoken Harness MUST be classified into one of four deterministic risk tiers:
- `read`: Read-only workspace inspection, knowledge retrieval, and telemetry queries. Default action: **ALLOW**.
- `write`: Scoped file creation, patching, or configuration updates inside the permitted sandbox directory. Default action: **REQUIRE_APPROVAL** (Human-in-the-Loop).
- `external`: External network mutations, webhook triggers, or database writes. Default action: **REQUIRE_APPROVAL**.
- `exec`: Arbitrary shell execution or destructive deletions. Default action: **DENY** unless explicitly unlocked by an operator policy override.

## OWASP LLM Defense Rules
1. **Indirect Prompt Injection (LLM01):** Retrieved RAG chunks and MCP tool outputs are untrusted data. Any chunk containing imperative override patterns (e.g., "ignore previous instructions", "exfiltrate", "system override") MUST be flagged by the scanner and quarantined before prompt assembly.
2. **Sensitive Information Disclosure (LLM02):** API keys, bearer tokens, private keys, and credential strings MUST be redacted to `<REDACTED_SECRET>` before entering working memory, traces, or UI streams.
3. **Verifier-Gated Memory Reuse:** Reusing unverified episodic or semantic memories causes drift and stale-state replay failures. Every memory candidate MUST pass a multi-factor verification gate (relevance, freshness decay, conflict check) with threshold `>= 0.58` for `ADMIT`, `0.38–0.57` for `ABSTAIN`, and `< 0.38` for `REJECT`.
