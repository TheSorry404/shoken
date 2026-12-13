# Shoken Architecture Deep-Dive

## 1. Layered Harness Architecture

Shoken treats the LLM as a stateless probabilistic reasoner wrapped inside five deterministic software strata:

```mermaid
flowchart TD
    User["CLI / Web Studio (SSE)"] --> Runtime["Harness Runtime (ReAct + State Machine)"]
    Runtime --> RAG["Hybrid RAG Shoken\nSQLite FTS5 BM25 + Vector + RRF + Rerank"]
    Runtime --> Mem["Verifier-Gated Memory Shoken\nWorking Compaction + Episodic + Semantic/Procedural"]
    Runtime --> Policy["Policy-as-Code & OWASP Guard\nRisk Tiers + HITL Pause/Resume + Secret Redaction"]
    Policy --> MCP["Native MCP Hub (JSON-RPC 2.0)\nstdio & HTTP Transports"]
    MCP --> W["workspace-mcp (Sandboxed FS)"]
    MCP --> O["ops-mcp (Telemetry & Incidents)"]
    Runtime --> CP["Checkpoint Store (SQLite)\nTime-Travel Forking & Trajectory Diff"]
    Runtime --> Eval["Eval Bench (`shoken eval`)\nGolden Suite & CI Exit Codes"]
```

## 2. HITL Approval Pause/Resume & Time-Travel Forking

```mermaid
sequenceDiagram
    participant U as Operator (Web Studio)
    participant H as Harness Runtime
    participant P as Policy Engine
    participant M as MCP stdio Server
    participant DB as SQLite Checkpoints

    H->>DB: Persist Checkpoint #N (messages + state)
    H->>P: evaluateToolCall(workspace__fs_write_patch, risk=write)
    P-->>H: action = require_approval
    H->>DB: Save ApprovalRecord (status=pending)
    H-->>U: SSE approval.requested
    Note over H: Execution paused asynchronously on Checkpoint #N
    U->>H: POST /api/approvals/:id/resolve (approved + optional editedArgs)
    H->>M: JSON-RPC tools/call (effectiveArgs)
    M-->>H: Sandboxed file patch result
    H->>DB: Persist Checkpoint #N+1
    Note over U,DB: Anytime later, Operator forks Checkpoint #N with new toggles or counterfactual observation
```

## 3. Verifier-Gated Memory Formula

Every candidate memory $m$ is evaluated against query $q$ before prompt injection:

$$\text{score}(m, q) = 0.50 \cdot \text{Relevance}(m, q) + 0.22 \cdot \text{Freshness}(m) + 0.28 \cdot \text{Trust}(m) - \text{ConflictPenalty}(m)$$

- `ADMIT`: `score >= threshold` (default `0.58`) and not stale
- `ABSTAIN`: `threshold - 0.20 <= score < threshold` (withheld to reduce context noise)
- `REJECT`: `stale == true`, or low alignment, or below abstain floor

## 4. Context Engineering Pipeline

Shoken mitigates long-horizon **Context Rot** through four composable mechanisms inside `HarnessRuntime`:

1. **KV-Cache Prefix Stability**: `buildImmutableSystemPrefix()` keeps `messages[0]` invariant across turns (tracked via `prefixHash` and tagged with Anthropic `cache_control: { type: "ephemeral" }`), while per-turn `<verified_memory>` and `<retrieved_knowledge>` blocks are appended strictly at the tail of the latest user turn.
2. **Artifact Offloading & Observation Masking**: Tool outputs exceeding `artifactOffloadChars` are persisted by `ArtifactStore` to `.shoken/artifacts/` and replaced in prompt context with a compact preview + `artifact_id` handle readable on demand via `shoken__read_artifact`. Older tool observations beyond the 2 latest calls are automatically masked.
3. **Deferred MCP Tool Loading**: When `deferredToolLoading` is enabled, the model starts with `shoken__tool_search` and dynamically unlocks matching MCP schemas on demand.
4. **Structured Context Reset (Handoff)**: `POST /api/sessions/:id/handoff` distills completed turns, verified tool calls, and RAG citations into a structured Markdown handoff artifact and spawns a fresh successor session.
