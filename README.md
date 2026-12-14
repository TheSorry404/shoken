# Shoken (所見) — Findings-First Agent Harness Studio

> **Agent = Model + Harness.**  
> **Shoken** (*所見*, Japanese for *"verified research findings"*) is a local-first, CLI-launched **Agent Harness & Web Studio** engineered around the core pillars of production AI Agent systems: **Findings-First Multi-Agent Peer Review**, **Long-Horizon Context Engineering**, **Hybrid RAG**, **Verifier-Gated 3-Tier Memory**, **Native JSON-RPC 2.0 MCP**, **Layered-Trust Safety Judge & HITL**, **Time-Travel Checkpoint Forking**, and a **CI-Ready Eval Bench**.

## Quick Start (`npx` or Source)

### Run instantly via `npx`
```bash
# Default: starts local engine on 127.0.0.1:4390 and opens the hosted HTTPS Cloud Shell (https://app.shoken.app)
# Zero local certs, 100% local SQLite data, MCP tools & API keys
npx shoken

# Pure local mode: opens http://127.0.0.1:4390 directly without the Cloud Shell
npx shoken --local
```

### Local HTTPS with `local.shoken.app` (Custom TLS Certificate)
`local.shoken.app` resolves to `127.0.0.1`. Because `.app` enforces HSTS (HTTPS-only), you can either use the default zero-cert Cloud Shell (`npx shoken`) or bind your own TLS certificate directly to the local daemon:

#### Option 1 — Instant personal dev cert via [`mkcert`](https://github.com/FiloSottile/mkcert)
```bash
mkcert -install
mkcert local.shoken.app

npx shoken --local \
  --domain local.shoken.app \
  --tls-cert ./local.shoken.app.pem \
  --tls-key  ./local.shoken.app-key.pem
# Opens https://local.shoken.app:4390
```

#### Option 2 — Publicly trusted Let's Encrypt cert via DNS-01 (no public port 80 required)
```bash
# Example using acme.sh + Cloudflare DNS API
export CF_Token="<your-cloudflare-dns-edit-token>"
acme.sh --issue --dns dns_cf -d local.shoken.app

npx shoken --local --port 443 \
  --domain local.shoken.app \
  --tls-cert ~/.acme.sh/local.shoken.app_ecc/fullchain.cer \
  --tls-key  ~/.acme.sh/local.shoken.app_ecc/local.shoken.app.key
# Opens https://local.shoken.app
```

You can also persist TLS settings via environment variables (`SHOKEN_TLS_CERT`, `SHOKEN_TLS_KEY`, `SHOKEN_DOMAIN`) so `npx shoken --local` uses HTTPS automatically.

### Run from source
```bash
git clone https://github.com/TheSorry404/shoken.git
cd shoken
npm install
npm --prefix web install
npm run build

# Start Web Studio
npm start

# CLI utilities
npx shoken eval --suite all
npx shoken mcp
npx shoken run "Investigate checkout-api latency degradation without modifying files."
npx shoken ingest ./data/seed-docs
```

## Architecture

```
CLI (`shoken web [--local | --cloud | --tls-cert --tls-key --domain] | run | eval | ingest | mcp`)
         │
         ▼
┌──────────────────────────────────────────────────────────────────────┐
│                   Shoken Harness Runtime (TypeScript)                │
│                                                                      │
│  1. Hybrid RAG Engine        SQLite FTS5 BM25 + Pluggable Vector     │
│                              (SQLite / Qdrant) + RRF + OWASP LLM01   │
│  2. Context Engineering      KV-Cache Prefix Stability + Budget-Aware│
│                              Observation Masking + 32K Artifact Slice│
│                              + `shoken__search_artifact` + Handoff   │
│  3. Verifier-Gated Memory    Working Compaction Summary + 3-Tier     │
│                              ADMIT / ABSTAIN / REJECT Verifier Gate  │
│  4. Dynamic Plan & Findings  `shoken__update_plan` Live TodoList +   │
│                              Research Ledger + ARR Findings-First    │
│  5. Native MCP Hub           JSON-RPC 2.0 Client (stdio & HTTP SSE)  │
│                              + Interleaved `reasoning_content`       │
│  6. Layered Safety & HITL    4-Tier Permissions + Trusted-Precedent  │
│                              LLM Safety Judge + Epoch Loop Guard     │
│  7. Time-Travel & Eval Gate  Checkpoints, Fork/Diff, Wire Inspector  │
│                              & Hermetic 8-Case Eval Suite (`eval`)   │
│  8. Agent Skills Engine      Progressive 3-Level SKILL.md Disclosure │
│                              + Mid-Reasoning Hints + Multi-Dir Sync  │
└──────────────────────────────────────────────────────────────────────┘
         │  Local HTTP/HTTPS + SSE (Strict CORS + W3C PNA + Fragment Token)
         ▼
   Shoken Web Studio (React 19 + Tailwind v4 · Local or https://app.shoken.app)
```

## Key Capabilities

1. **ARR-Inspired Findings-First Proceedings**: Splits complex tasks into isolated tracks, executes deterministic Desk Checks and **Double-Blind Peer Reviews**, and classifies findings into **Main** (context-budget pinned), **Findings** (on-demand retrieval), **Revise**, or **Negative** (failure-signature warnings) with mandatory `[F-c...]` citation auditing.
2. **Long-Horizon Context Engineering & Dynamic Planning**:
   - **Live Dynamic TodoList (`shoken__update_plan`)**: The agent can create or revise its execution checklist mid-run whenever blockers or new discoveries arise, synced live to the UI.
   - **Interleaved Reasoning & Budget-Aware Masking**: Preserves `reasoning_content` across multi-turn tool chains for reasoning models (Kimi K3.1, DeepSeek, etc.), scales artifact offloading with 128K–1M context windows, provides `shoken__search_artifact` grep-in-artifact search, and surfaces full compaction summaries in the UI.
   - **Research Ledger & Context Handoff**: Immutable pinned notes (`experiments`, `methods`, `reviewer_points`, `uploaded_files`, `negative_results`) that survive aggressive context resets.
3. **Layered-Trust Safety Judge (`auto_safe`) & 4-Tier Permissions**:
   - Separates **trusted harness-verified facts** (user objective + prior approved mutations in the current run) from **sanitized untrusted agent rationale** (`<untrusted_agent_rationale>`) to prevent blind false-positive escalations while resisting prompt-injection social engineering.
   - 4 persisted modes: `Read-Only`, `Ask`, `Auto Safe`, and `Full Access`, plus state-epoch-aware Loop Guard and instant run cancellation.
4. **Cloud Shell (`https://app.shoken.app`) ↔ Local Daemon Security**:
   - Serve the static frontend from Cloudflare Pages over HTTPS without exposing local ports or distributing shared private keys.
   - Local daemon enforces strict `Origin` allowlist, W3C Private Network Access (`Access-Control-Allow-Private-Network: true`), and per-boot `#token` fragment pairing (`X-Shoken-Token`) to block CSRF and DNS rebinding.
5. **Developer Wire Inspector & CI Eval Bench**:
   - Inspect verbatim raw HTTP request/response bodies (including SSE streams, title generation, and safety judge verdicts) per turn.
   - Run `shoken eval --suite all --format markdown|junit` locally or in GitHub Actions.
6. **Agent Skills Engine & 8-Language Localization**:
   - Auto-discovers open `SKILL.md` directories across Shoken, Agents, Claude, Codex, Cursor, Antigravity, Gemini, Copilot, Windsurf, and Cline, with AI-translated display names, original-slug search, and 3-level progressive disclosure (`pre-turn` + `mid-reasoning` `<skill_hint>`).
   - KV-cache-safe dynamic `<current_time>` injection (local ISO, weekday, timezone, UTC) keeps temporal awareness sharp without breaking prefix caching.
   - Full UI localization across 8 languages (`zh-CN`, `zh-TW`, `en-US`, `ja-JP`, `ko-KR`, `fr-FR`, `de-DE`, `es-ES`) with browser-language auto-detection on first launch.

## Verification & Testing

```bash
npm run typecheck   # Strict TypeScript check across backend + frontend
npm test            # 32 end-to-end integration tests (MCP, Hybrid RAG, Universal PDF/Office/Image Upload, Memory Atomizer & Conflicts, HITL, Safety Judge, Multi-Skill Pinning, O(1) SSE + tool.delta Streaming, Idle Stream Timeout Guard, Context-Window Probing, Sub-Agent Sandboxes, PNA/CORS, Forking, Eval 8/8)
```

## Tech Stack
- **Runtime & Storage**: Node.js 22.13+ / 24, Strict TypeScript (ESM), Built-in `node:sqlite` + FTS5, Hono + SSE, Zod, Commander
- **Frontend Studio**: React 19, Vite 6, Tailwind CSS v4, Lucide Icons, Paper & Obsidian dual themes
- **Protocol**: Model Context Protocol (JSON-RPC 2.0 `stdio` & Streamable HTTP)

## License
MIT © [TheSorry404](https://github.com/TheSorry404)
