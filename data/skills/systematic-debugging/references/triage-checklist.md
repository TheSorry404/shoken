# Deep Triage Checklist (Level-3 Reference)

Consult this checklist when surface-level inspection does not reveal the root cause:

1. **State & Caching Drift**: Check stale caches, memoized React closures, SQLite WAL visibility, or leftover localStorage keys.
2. **Async & Concurrency**: Verify awaited promises, abort signals, lock ordering, SSE disconnect cleanup, and duplicate event handlers.
3. **Contract Mismatches**: Compare Zod/JSON schemas, HTTP status codes, header casing, CORS/PNA preflight headers, and null vs undefined fields.
4. **Environment & Paths**: Check Windows vs POSIX path separators, UTF-8/CRLF line endings, working directory (`process.cwd()`), and Node version features.
5. **Verification Rule**: Always state (a) root cause, (b) exact fix location, (c) regression test added, and (d) command output proving green status.
