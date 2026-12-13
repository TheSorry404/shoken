import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import type {
  ApprovalRecord,
  CheckpointRecord,
  EvalRunRecord,
  FindingRecord,
  LedgerKind,
  LlmWireExchange,
  McpServerConfig,
  MemoryEntry,
  PolicyRule,
  ProviderConfig,
  RagChunk,
  RagDocument,
  ResearchLedgerEntry,
  RunRecord,
  SessionRecord,
  SkillRecord,
  TaskPlanSnapshot,
  TrajectoryStep,
} from '../types.js';

export class ShokenDatabase {
  public readonly db: DatabaseSync;
  public readonly dbPath: string;

  constructor(dbPath: string) {
    this.dbPath = dbPath;
    if (dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.migrate();
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS runs (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        parent_run_id TEXT,
        forked_from_step INTEGER,
        fork_note TEXT,
        prompt TEXT NOT NULL,
        provider TEXT NOT NULL,
        model TEXT NOT NULL,
        status TEXT NOT NULL,
        options_json TEXT NOT NULL,
        final_output TEXT,
        error TEXT,
        total_tokens INTEGER NOT NULL DEFAULT 0,
        latency_ms INTEGER NOT NULL DEFAULT 0,
        step_count INTEGER NOT NULL DEFAULT 0,
        context_budget_json TEXT NOT NULL,
        rag_snapshot_json TEXT,
        memory_decisions_json TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL,
        completed_at TEXT,
        FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_runs_session ON runs(session_id, created_at DESC);

      CREATE TABLE IF NOT EXISTS trajectory_steps (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        step_index INTEGER NOT NULL,
        kind TEXT NOT NULL,
        title TEXT NOT NULL,
        content TEXT NOT NULL,
        metadata_json TEXT NOT NULL DEFAULT '{}',
        token_delta INTEGER NOT NULL DEFAULT 0,
        latency_ms INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        FOREIGN KEY (run_id) REFERENCES runs(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_steps_run ON trajectory_steps(run_id, step_index ASC);

      CREATE TABLE IF NOT EXISTS checkpoints (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        step_index INTEGER NOT NULL,
        messages_json TEXT NOT NULL,
        state_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        FOREIGN KEY (run_id) REFERENCES runs(id) ON DELETE CASCADE
      );

      CREATE UNIQUE INDEX IF NOT EXISTS idx_checkpoints_run_step ON checkpoints(run_id, step_index);

      CREATE TABLE IF NOT EXISTS rag_documents (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        source_path TEXT NOT NULL UNIQUE,
        mime_type TEXT NOT NULL,
        content_hash TEXT NOT NULL,
        chunk_count INTEGER NOT NULL DEFAULT 0,
        token_count INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS rag_chunks (
        id TEXT PRIMARY KEY,
        document_id TEXT NOT NULL,
        document_title TEXT NOT NULL,
        source_path TEXT NOT NULL,
        chunk_index INTEGER NOT NULL,
        heading_path TEXT NOT NULL,
        content TEXT NOT NULL,
        token_count INTEGER NOT NULL,
        embedding_json TEXT NOT NULL,
        line_start INTEGER NOT NULL,
        line_end INTEGER NOT NULL,
        FOREIGN KEY (document_id) REFERENCES rag_documents(id) ON DELETE CASCADE
      );

      CREATE VIRTUAL TABLE IF NOT EXISTS rag_chunks_fts USING fts5(
        chunk_id UNINDEXED,
        document_title,
        heading_path,
        content,
        tokenize = 'unicode61'
      );

      CREATE TABLE IF NOT EXISTS memories (
        id TEXT PRIMARY KEY,
        tier TEXT NOT NULL,
        title TEXT NOT NULL,
        content TEXT NOT NULL,
        tags_json TEXT NOT NULL DEFAULT '[]',
        source_run_id TEXT,
        confidence REAL NOT NULL DEFAULT 0.8,
        pinned INTEGER NOT NULL DEFAULT 0,
        stale INTEGER NOT NULL DEFAULT 0,
        conflict_with_id TEXT,
        access_count INTEGER NOT NULL DEFAULT 0,
        embedding_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS mcp_servers (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT NOT NULL,
        transport TEXT NOT NULL,
        command TEXT,
        args_json TEXT,
        cwd TEXT,
        url TEXT,
        headers_json TEXT,
        enabled INTEGER NOT NULL DEFAULT 1,
        builtin INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS policy_rules (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT NOT NULL,
        risk_tier TEXT NOT NULL,
        tool_pattern TEXT NOT NULL,
        action TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        priority INTEGER NOT NULL DEFAULT 100
      );

      CREATE TABLE IF NOT EXISTS approvals (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        step_index INTEGER NOT NULL,
        tool_name TEXT NOT NULL,
        args_json TEXT NOT NULL,
        edited_args_json TEXT,
        risk_tier TEXT NOT NULL,
        reason TEXT NOT NULL,
        status TEXT NOT NULL,
        note TEXT,
        created_at TEXT NOT NULL,
        resolved_at TEXT,
        FOREIGN KEY (run_id) REFERENCES runs(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS eval_runs (
        id TEXT PRIMARY KEY,
        provider TEXT NOT NULL,
        model TEXT NOT NULL,
        total_cases INTEGER NOT NULL,
        passed_cases INTEGER NOT NULL,
        pass_rate REAL NOT NULL,
        avg_latency_ms REAL NOT NULL,
        total_tokens INTEGER NOT NULL,
        results_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS research_ledger (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        run_id TEXT,
        kind TEXT NOT NULL,
        entry_key TEXT NOT NULL,
        title TEXT NOT NULL,
        summary TEXT NOT NULL,
        metrics_json TEXT NOT NULL DEFAULT '{}',
        status TEXT NOT NULL DEFAULT 'active',
        artifact_id TEXT,
        source_ref TEXT,
        pinned INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_ledger_session ON research_ledger(session_id, kind, updated_at DESC);

      CREATE TABLE IF NOT EXISTS task_plans (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        session_id TEXT NOT NULL,
        objective TEXT NOT NULL,
        mode TEXT NOT NULL,
        replan_count INTEGER NOT NULL DEFAULT 0,
        steps_json TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_plans_session ON task_plans(session_id, updated_at DESC);

      CREATE TABLE IF NOT EXISTS proceedings_findings (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        run_id TEXT NOT NULL,
        cycle INTEGER NOT NULL DEFAULT 1,
        track TEXT NOT NULL,
        kind TEXT NOT NULL,
        title TEXT NOT NULL,
        tier TEXT NOT NULL,
        mean_overall REAL NOT NULL DEFAULT 0,
        mean_main_relevance REAL NOT NULL DEFAULT 0,
        citation_count INTEGER NOT NULL DEFAULT 0,
        payload_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_findings_session ON proceedings_findings(session_id, tier, mean_overall DESC);

      CREATE TABLE IF NOT EXISTS llm_exchanges (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        run_id TEXT NOT NULL,
        turn_index INTEGER NOT NULL DEFAULT 0,
        purpose TEXT NOT NULL DEFAULT 'chat',
        provider TEXT NOT NULL,
        model TEXT NOT NULL,
        endpoint TEXT NOT NULL,
        method TEXT NOT NULL DEFAULT 'POST',
        request_headers_json TEXT NOT NULL DEFAULT '{}',
        request_body TEXT NOT NULL,
        response_status INTEGER NOT NULL DEFAULT 200,
        response_headers_json TEXT NOT NULL DEFAULT '{}',
        response_body TEXT NOT NULL,
        latency_ms INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        FOREIGN KEY (run_id) REFERENCES runs(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_wire_session ON llm_exchanges(session_id, created_at ASC);
      CREATE INDEX IF NOT EXISTS idx_wire_run ON llm_exchanges(run_id, turn_index ASC);

      CREATE TABLE IF NOT EXISTS skills (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL UNIQUE,
        description TEXT NOT NULL,
        body TEXT NOT NULL,
        triggers_json TEXT NOT NULL DEFAULT '[]',
        tags_json TEXT NOT NULL DEFAULT '[]',
        allowed_tools_json TEXT NOT NULL DEFAULT '[]',
        resources_json TEXT NOT NULL DEFAULT '[]',
        source TEXT NOT NULL DEFAULT 'user',
        source_path TEXT,
        version TEXT NOT NULL DEFAULT '1.0.0',
        author TEXT,
        enabled INTEGER NOT NULL DEFAULT 1,
        pinned INTEGER NOT NULL DEFAULT 0,
        security_status TEXT NOT NULL DEFAULT 'clean',
        injection_signals_json TEXT NOT NULL DEFAULT '[]',
        token_count INTEGER NOT NULL DEFAULT 0,
        embedding_json TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_skills_enabled ON skills(enabled, pinned DESC, name ASC);
    `);

    // Additive column migrations for existing databases
    const sessionCols = this.db.prepare('PRAGMA table_info(sessions)').all() as Array<{ name: string }>;
    if (!sessionCols.some((c) => c.name === 'archived')) {
      this.db.exec('ALTER TABLE sessions ADD COLUMN archived INTEGER NOT NULL DEFAULT 0;');
    }
    const runCols = this.db.prepare('PRAGMA table_info(runs)').all() as Array<{ name: string }>;
    if (!runCols.some((c) => c.name === 'skill_activations_json')) {
      this.db.exec("ALTER TABLE runs ADD COLUMN skill_activations_json TEXT NOT NULL DEFAULT '[]';");
    }
    const skillCols = this.db.prepare('PRAGMA table_info(skills)').all() as Array<{ name: string }>;
    if (!skillCols.some((c) => c.name === 'origin_label')) {
      this.db.exec("ALTER TABLE skills ADD COLUMN origin_label TEXT NOT NULL DEFAULT '';");
    }
    if (!skillCols.some((c) => c.name === 'content_hash')) {
      this.db.exec("ALTER TABLE skills ADD COLUMN content_hash TEXT NOT NULL DEFAULT '';");
    }
  }

  close(): void {
    this.db.close();
  }

  // ---- Settings ----
  getSetting<T>(key: string): T | null {
    const row = this.db
      .prepare('SELECT value_json FROM settings WHERE key = ?')
      .get(key) as { value_json: string } | undefined;
    return row ? (JSON.parse(row.value_json) as T) : null;
  }

  setSetting<T>(key: string, value: T): void {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO settings (key, value_json, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`
      )
      .run(key, JSON.stringify(value), now);
  }

  getProviderConfig(defaults: ProviderConfig): ProviderConfig {
    const stored = this.getSetting<Partial<ProviderConfig>>('provider_config');
    const merged: ProviderConfig = { ...defaults, ...(stored ?? {}) };
    // Auto-upgrade legacy 8192/1800 prototype defaults to modern 128K/8K budgets
    if (merged.maxContextTokens === 8192) {
      merged.maxContextTokens = 128000;
    }
    if (merged.ragTokenBudget === 1800) {
      merged.ragTokenBudget = 8000;
    }
    if (!Array.isArray(merged.instructionFiles)) {
      merged.instructionFiles = [];
    }
    return merged;
  }

  saveProviderConfig(config: ProviderConfig): void {
    this.setSetting('provider_config', config);
  }

  getProviderProfiles(): Record<string, import('../types.js').SavedProviderProfile> {
    return this.getSetting<Record<string, import('../types.js').SavedProviderProfile>>('provider_profiles') ?? {};
  }

  saveProviderProfile(profile: import('../types.js').SavedProviderProfile): Record<string, import('../types.js').SavedProviderProfile> {
    const map = this.getProviderProfiles();
    map[profile.id] = profile;
    this.setSetting('provider_profiles', map);
    return map;
  }

  deleteProviderProfile(id: string): Record<string, import('../types.js').SavedProviderProfile> {
    const map = this.getProviderProfiles();
    delete map[id];
    this.setSetting('provider_profiles', map);
    return map;
  }

  // ---- Sessions ----
  createSession(id: string, title: string): SessionRecord {
    const now = new Date().toISOString();
    this.db
      .prepare('INSERT INTO sessions (id, title, archived, created_at, updated_at) VALUES (?, ?, 0, ?, ?)')
      .run(id, title, now, now);
    return {
      id,
      title,
      createdAt: now,
      updatedAt: now,
      runCount: 0,
      archived: false,
      activeStatus: null,
    };
  }

  updateSession(id: string, patch: { title?: string; archived?: boolean }): SessionRecord | null {
    const existing = this.getSession(id);
    if (!existing) return null;
    const nextTitle =
      patch.title !== undefined ? patch.title.trim().slice(0, 80) || existing.title : existing.title;
    const nextArchived = patch.archived !== undefined ? Boolean(patch.archived) : Boolean(existing.archived);
    const now = new Date().toISOString();
    this.db
      .prepare('UPDATE sessions SET title = ?, archived = ?, updated_at = ? WHERE id = ?')
      .run(nextTitle, nextArchived ? 1 : 0, now, id);
    return { ...existing, title: nextTitle, archived: nextArchived, updatedAt: now };
  }

  updateSessionTitle(id: string, title: string): SessionRecord | null {
    return this.updateSession(id, { title });
  }

  listSessions(): SessionRecord[] {
    const rows = this.db
      .prepare(
        `SELECT s.id, s.title, COALESCE(s.archived, 0) as archived, s.created_at, s.updated_at,
                COUNT(r.id) as run_count,
                SUM(CASE WHEN r.status = 'running' THEN 1 ELSE 0 END) as running_count,
                SUM(CASE WHEN r.status = 'awaiting_approval' THEN 1 ELSE 0 END) as awaiting_count
         FROM sessions s
         LEFT JOIN runs r ON r.session_id = s.id
         GROUP BY s.id
         ORDER BY s.updated_at DESC`
      )
      .all() as Array<{
      id: string;
      title: string;
      archived: number;
      created_at: string;
      updated_at: string;
      run_count: number;
      running_count: number | null;
      awaiting_count: number | null;
    }>;

    return rows.map((r) => ({
      id: r.id,
      title: r.title,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
      runCount: Number(r.run_count),
      archived: Boolean(r.archived),
      activeStatus:
        Number(r.running_count || 0) > 0
          ? 'running'
          : Number(r.awaiting_count || 0) > 0
            ? 'awaiting_approval'
            : null,
    }));
  }

  getSession(id: string): SessionRecord | null {
    const row = this.db
      .prepare(
        `SELECT s.id, s.title, COALESCE(s.archived, 0) as archived, s.created_at, s.updated_at,
                COUNT(r.id) as run_count,
                SUM(CASE WHEN r.status = 'running' THEN 1 ELSE 0 END) as running_count,
                SUM(CASE WHEN r.status = 'awaiting_approval' THEN 1 ELSE 0 END) as awaiting_count
         FROM sessions s
         LEFT JOIN runs r ON r.session_id = s.id
         WHERE s.id = ?
         GROUP BY s.id`
      )
      .get(id) as
      | {
          id: string;
          title: string;
          archived: number;
          created_at: string;
          updated_at: string;
          run_count: number;
          running_count: number | null;
          awaiting_count: number | null;
        }
      | undefined;
    if (!row) return null;
    return {
      id: row.id,
      title: row.title,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      runCount: Number(row.run_count),
      archived: Boolean(row.archived),
      activeStatus:
        Number(row.running_count || 0) > 0
          ? 'running'
          : Number(row.awaiting_count || 0) > 0
            ? 'awaiting_approval'
            : null,
    };
  }

  touchSession(id: string, title?: string): void {
    const now = new Date().toISOString();
    if (title) {
      this.db.prepare('UPDATE sessions SET title = ?, updated_at = ? WHERE id = ?').run(title, now, id);
    } else {
      this.db.prepare('UPDATE sessions SET updated_at = ? WHERE id = ?').run(now, id);
    }
  }

  deleteSession(id: string): void {
    this.db.prepare('DELETE FROM sessions WHERE id = ?').run(id);
  }

  // ---- Runs ----
  saveRun(run: RunRecord): void {
    this.db
      .prepare(
        `INSERT INTO runs (
          id, session_id, parent_run_id, forked_from_step, fork_note,
          prompt, provider, model, status, options_json, final_output, error,
          total_tokens, latency_ms, step_count, context_budget_json,
          rag_snapshot_json, memory_decisions_json, skill_activations_json, created_at, completed_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          status = excluded.status,
          final_output = excluded.final_output,
          error = excluded.error,
          total_tokens = excluded.total_tokens,
          latency_ms = excluded.latency_ms,
          step_count = excluded.step_count,
          context_budget_json = excluded.context_budget_json,
          rag_snapshot_json = excluded.rag_snapshot_json,
          memory_decisions_json = excluded.memory_decisions_json,
          skill_activations_json = excluded.skill_activations_json,
          completed_at = excluded.completed_at`
      )
      .run(
        run.id,
        run.sessionId,
        run.parentRunId,
        run.forkedFromStep,
        run.forkNote,
        run.prompt,
        run.provider,
        run.model,
        run.status,
        JSON.stringify(run.options),
        run.finalOutput,
        run.error,
        run.totalTokens,
        run.latencyMs,
        run.stepCount,
        JSON.stringify(run.contextBudget),
        run.ragSnapshot ? JSON.stringify(run.ragSnapshot) : null,
        JSON.stringify(run.memoryDecisions),
        JSON.stringify(run.skillActivations ?? []),
        run.createdAt,
        run.completedAt
      );
    this.touchSession(run.sessionId);
  }

  private mapRunRow(row: Record<string, unknown>): RunRecord {
    return {
      id: String(row.id),
      sessionId: String(row.session_id),
      parentRunId: row.parent_run_id ? String(row.parent_run_id) : null,
      forkedFromStep: row.forked_from_step != null ? Number(row.forked_from_step) : null,
      forkNote: row.fork_note ? String(row.fork_note) : null,
      prompt: String(row.prompt),
      provider: String(row.provider) as RunRecord['provider'],
      model: String(row.model),
      status: String(row.status) as RunRecord['status'],
      options: JSON.parse(String(row.options_json)),
      finalOutput: row.final_output ? String(row.final_output) : null,
      error: row.error ? String(row.error) : null,
      totalTokens: Number(row.total_tokens),
      latencyMs: Number(row.latency_ms),
      stepCount: Number(row.step_count),
      contextBudget: JSON.parse(String(row.context_budget_json)),
      ragSnapshot: row.rag_snapshot_json ? JSON.parse(String(row.rag_snapshot_json)) : null,
      memoryDecisions: JSON.parse(String(row.memory_decisions_json || '[]')),
      skillActivations: JSON.parse(String(row.skill_activations_json || '[]')),
      createdAt: String(row.created_at),
      completedAt: row.completed_at ? String(row.completed_at) : null,
    };
  }

  getRun(id: string): RunRecord | null {
    const row = this.db.prepare('SELECT * FROM runs WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapRunRow(row) : null;
  }

  listRuns(sessionId?: string): RunRecord[] {
    const rows = sessionId
      ? (this.db
          .prepare('SELECT * FROM runs WHERE session_id = ? ORDER BY created_at DESC')
          .all(sessionId) as Array<Record<string, unknown>>)
      : (this.db
          .prepare('SELECT * FROM runs ORDER BY created_at DESC LIMIT 80')
          .all() as Array<Record<string, unknown>>);
    return rows.map((r) => this.mapRunRow(r));
  }

  // ---- Trajectory Steps ----
  addStep(step: TrajectoryStep): void {
    this.db
      .prepare(
        `INSERT INTO trajectory_steps (
          id, run_id, step_index, kind, title, content, metadata_json, token_delta, latency_ms, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        step.id,
        step.runId,
        step.stepIndex,
        step.kind,
        step.title,
        step.content,
        JSON.stringify(step.metadata),
        step.tokenDelta,
        step.latencyMs,
        step.createdAt
      );
  }

  listSteps(runId: string): TrajectoryStep[] {
    const rows = this.db
      .prepare('SELECT * FROM trajectory_steps WHERE run_id = ? ORDER BY step_index ASC')
      .all(runId) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      runId: String(r.run_id),
      stepIndex: Number(r.step_index),
      kind: String(r.kind) as TrajectoryStep['kind'],
      title: String(r.title),
      content: String(r.content),
      metadata: JSON.parse(String(r.metadata_json || '{}')),
      tokenDelta: Number(r.token_delta),
      latencyMs: Number(r.latency_ms),
      createdAt: String(r.created_at),
    }));
  }

  // ---- Checkpoints ----
  saveCheckpoint(cp: CheckpointRecord): void {
    this.db
      .prepare(
        `INSERT INTO checkpoints (id, run_id, step_index, messages_json, state_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(run_id, step_index) DO UPDATE SET
           messages_json = excluded.messages_json,
           state_json = excluded.state_json`
      )
      .run(cp.id, cp.runId, cp.stepIndex, cp.messagesJson, cp.stateJson, cp.createdAt);
  }

  getCheckpoint(runId: string, stepIndex: number): CheckpointRecord | null {
    const row = this.db
      .prepare('SELECT * FROM checkpoints WHERE run_id = ? AND step_index = ?')
      .get(runId, stepIndex) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      id: String(row.id),
      runId: String(row.run_id),
      stepIndex: Number(row.step_index),
      messagesJson: String(row.messages_json),
      stateJson: String(row.state_json),
      createdAt: String(row.created_at),
    };
  }

  listCheckpoints(runId: string): Array<{ stepIndex: number; createdAt: string }> {
    const rows = this.db
      .prepare('SELECT step_index, created_at FROM checkpoints WHERE run_id = ? ORDER BY step_index ASC')
      .all(runId) as Array<{ step_index: number; created_at: string }>;
    return rows.map((r) => ({ stepIndex: Number(r.step_index), createdAt: r.created_at }));
  }

  // ---- RAG Documents & Chunks ----
  upsertRagDocument(doc: RagDocument, chunks: RagChunk[]): void {
    this.db.exec('BEGIN');
    try {
      const existing = this.db
        .prepare('SELECT id FROM rag_documents WHERE source_path = ?')
        .get(doc.sourcePath) as { id: string } | undefined;

      const targetDocId = existing ? existing.id : doc.id;
      if (existing) {
        const oldChunks = this.db
          .prepare('SELECT id FROM rag_chunks WHERE document_id = ?')
          .all(targetDocId) as Array<{ id: string }>;
        for (const old of oldChunks) {
          this.db.prepare('DELETE FROM rag_chunks_fts WHERE chunk_id = ?').run(old.id);
        }
        this.db.prepare('DELETE FROM rag_chunks WHERE document_id = ?').run(targetDocId);
        this.db
          .prepare(
            `UPDATE rag_documents SET title = ?, mime_type = ?, content_hash = ?, chunk_count = ?, token_count = ?, updated_at = ?
             WHERE id = ?`
          )
          .run(doc.title, doc.mimeType, doc.contentHash, doc.chunkCount, doc.tokenCount, doc.updatedAt, targetDocId);
      } else {
        this.db
          .prepare(
            `INSERT INTO rag_documents (id, title, source_path, mime_type, content_hash, chunk_count, token_count, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            targetDocId,
            doc.title,
            doc.sourcePath,
            doc.mimeType,
            doc.contentHash,
            doc.chunkCount,
            doc.tokenCount,
            doc.createdAt,
            doc.updatedAt
          );
      }

      const insertChunk = this.db.prepare(
        `INSERT INTO rag_chunks (
          id, document_id, document_title, source_path, chunk_index, heading_path,
          content, token_count, embedding_json, line_start, line_end
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      const insertFts = this.db.prepare(
        `INSERT INTO rag_chunks_fts (chunk_id, document_title, heading_path, content)
         VALUES (?, ?, ?, ?)`
      );

      for (const c of chunks) {
        insertChunk.run(
          c.id,
          targetDocId,
          c.documentTitle,
          c.sourcePath,
          c.chunkIndex,
          c.headingPath,
          c.content,
          c.tokenCount,
          JSON.stringify(c.embedding),
          c.lineStart,
          c.lineEnd
        );
        insertFts.run(c.id, c.documentTitle, c.headingPath, c.content);
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  listRagDocuments(): RagDocument[] {
    const rows = this.db
      .prepare('SELECT * FROM rag_documents ORDER BY updated_at DESC')
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      title: String(r.title),
      sourcePath: String(r.source_path),
      mimeType: String(r.mime_type),
      contentHash: String(r.content_hash),
      chunkCount: Number(r.chunk_count),
      tokenCount: Number(r.token_count),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    }));
  }

  deleteRagDocument(documentId: string): void {
    this.db.exec('BEGIN');
    try {
      const oldChunks = this.db
        .prepare('SELECT id FROM rag_chunks WHERE document_id = ?')
        .all(documentId) as Array<{ id: string }>;
      for (const old of oldChunks) {
        this.db.prepare('DELETE FROM rag_chunks_fts WHERE chunk_id = ?').run(old.id);
      }
      this.db.prepare('DELETE FROM rag_documents WHERE id = ?').run(documentId);
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  listAllRagChunks(): RagChunk[] {
    const rows = this.db
      .prepare('SELECT * FROM rag_chunks ORDER BY document_id, chunk_index ASC')
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      documentId: String(r.document_id),
      documentTitle: String(r.document_title),
      sourcePath: String(r.source_path),
      chunkIndex: Number(r.chunk_index),
      headingPath: String(r.heading_path),
      content: String(r.content),
      tokenCount: Number(r.token_count),
      embedding: JSON.parse(String(r.embedding_json)),
      lineStart: Number(r.line_start),
      lineEnd: Number(r.line_end),
    }));
  }

  searchRagFts(ftsQuery: string, limit = 30): Array<{ chunkId: string; bm25: number }> {
    if (!ftsQuery.trim()) return [];
    const rows = this.db
      .prepare(
        `SELECT chunk_id, bm25(rag_chunks_fts, 2.0, 1.5, 1.0) as score
         FROM rag_chunks_fts
         WHERE rag_chunks_fts MATCH ?
         ORDER BY score ASC
         LIMIT ?`
      )
      .all(ftsQuery, limit) as Array<{ chunk_id: string; score: number }>;
    // SQLite bm25 returns negative numbers where more negative = better match
    return rows.map((r) => ({ chunkId: r.chunk_id, bm25: -Number(r.score) }));
  }

  // ---- Memories ----
  upsertMemory(m: MemoryEntry): void {
    this.db
      .prepare(
        `INSERT INTO memories (
          id, tier, title, content, tags_json, source_run_id, confidence,
          pinned, stale, conflict_with_id, access_count, embedding_json, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          tier = excluded.tier,
          title = excluded.title,
          content = excluded.content,
          tags_json = excluded.tags_json,
          confidence = excluded.confidence,
          pinned = excluded.pinned,
          stale = excluded.stale,
          conflict_with_id = excluded.conflict_with_id,
          access_count = excluded.access_count,
          embedding_json = excluded.embedding_json,
          updated_at = excluded.updated_at`
      )
      .run(
        m.id,
        m.tier,
        m.title,
        m.content,
        JSON.stringify(m.tags),
        m.sourceRunId,
        m.confidence,
        m.pinned ? 1 : 0,
        m.stale ? 1 : 0,
        m.conflictWithId,
        m.accessCount,
        JSON.stringify(m.embedding),
        m.createdAt,
        m.updatedAt
      );
  }

  listMemories(tier?: string): MemoryEntry[] {
    const rows = tier
      ? (this.db
          .prepare('SELECT * FROM memories WHERE tier = ? ORDER BY pinned DESC, updated_at DESC')
          .all(tier) as Array<Record<string, unknown>>)
      : (this.db
          .prepare('SELECT * FROM memories ORDER BY pinned DESC, updated_at DESC')
          .all() as Array<Record<string, unknown>>);
    return rows.map((r) => ({
      id: String(r.id),
      tier: String(r.tier) as MemoryEntry['tier'],
      title: String(r.title),
      content: String(r.content),
      tags: JSON.parse(String(r.tags_json || '[]')),
      sourceRunId: r.source_run_id ? String(r.source_run_id) : null,
      confidence: Number(r.confidence),
      pinned: Boolean(r.pinned),
      stale: Boolean(r.stale),
      conflictWithId: r.conflict_with_id ? String(r.conflict_with_id) : null,
      accessCount: Number(r.access_count),
      embedding: JSON.parse(String(r.embedding_json || '[]')),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    }));
  }

  getMemory(id: string): MemoryEntry | null {
    const list = this.listMemories();
    return list.find((m) => m.id === id) ?? null;
  }

  incrementMemoryAccess(id: string): void {
    this.db
      .prepare('UPDATE memories SET access_count = access_count + 1 WHERE id = ?')
      .run(id);
  }

  deleteMemory(id: string): void {
    this.db.prepare('DELETE FROM memories WHERE id = ?').run(id);
  }

  // ---- MCP Servers ----
  upsertMcpServer(cfg: McpServerConfig): void {
    this.db
      .prepare(
        `INSERT INTO mcp_servers (
          id, name, description, transport, command, args_json, cwd, url, headers_json, enabled, builtin, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          name = excluded.name,
          description = excluded.description,
          transport = excluded.transport,
          command = excluded.command,
          args_json = excluded.args_json,
          cwd = excluded.cwd,
          url = excluded.url,
          headers_json = excluded.headers_json,
          enabled = excluded.enabled`
      )
      .run(
        cfg.id,
        cfg.name,
        cfg.description,
        cfg.transport,
        cfg.command ?? null,
        cfg.args ? JSON.stringify(cfg.args) : null,
        cfg.cwd ?? null,
        cfg.url ?? null,
        cfg.headers ? JSON.stringify(cfg.headers) : null,
        cfg.enabled ? 1 : 0,
        cfg.builtin ? 1 : 0,
        cfg.createdAt
      );
  }

  listMcpServers(): McpServerConfig[] {
    const rows = this.db
      .prepare('SELECT * FROM mcp_servers ORDER BY builtin DESC, created_at ASC')
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      name: String(r.name),
      description: String(r.description),
      transport: String(r.transport) as McpServerConfig['transport'],
      command: r.command ? String(r.command) : undefined,
      args: r.args_json ? JSON.parse(String(r.args_json)) : undefined,
      cwd: r.cwd ? String(r.cwd) : undefined,
      url: r.url ? String(r.url) : undefined,
      headers: r.headers_json ? JSON.parse(String(r.headers_json)) : undefined,
      enabled: Boolean(r.enabled),
      builtin: Boolean(r.builtin),
      createdAt: String(r.created_at),
    }));
  }

  deleteMcpServer(id: string): void {
    this.db.prepare('DELETE FROM mcp_servers WHERE id = ? AND builtin = 0').run(id);
  }

  // ---- Policy Rules ----
  upsertPolicyRule(rule: PolicyRule): void {
    this.db
      .prepare(
        `INSERT INTO policy_rules (id, name, description, risk_tier, tool_pattern, action, enabled, priority)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           name = excluded.name,
           description = excluded.description,
           risk_tier = excluded.risk_tier,
           tool_pattern = excluded.tool_pattern,
           action = excluded.action,
           enabled = excluded.enabled,
           priority = excluded.priority`
      )
      .run(
        rule.id,
        rule.name,
        rule.description,
        rule.riskTier,
        rule.toolPattern,
        rule.action,
        rule.enabled ? 1 : 0,
        rule.priority
      );
  }

  listPolicyRules(): PolicyRule[] {
    const rows = this.db
      .prepare('SELECT * FROM policy_rules ORDER BY priority ASC, id ASC')
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      name: String(r.name),
      description: String(r.description),
      riskTier: String(r.risk_tier) as PolicyRule['riskTier'],
      toolPattern: String(r.tool_pattern),
      action: String(r.action) as PolicyRule['action'],
      enabled: Boolean(r.enabled),
      priority: Number(r.priority),
    }));
  }

  // ---- Approvals ----
  saveApproval(a: ApprovalRecord): void {
    this.db
      .prepare(
        `INSERT INTO approvals (
          id, run_id, step_index, tool_name, args_json, edited_args_json,
          risk_tier, reason, status, note, created_at, resolved_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          edited_args_json = excluded.edited_args_json,
          status = excluded.status,
          note = excluded.note,
          resolved_at = excluded.resolved_at`
      )
      .run(
        a.id,
        a.runId,
        a.stepIndex,
        a.toolName,
        JSON.stringify(a.args),
        a.editedArgs ? JSON.stringify(a.editedArgs) : null,
        a.riskTier,
        a.reason,
        a.status,
        a.note,
        a.createdAt,
        a.resolvedAt
      );
  }

  getApproval(id: string): ApprovalRecord | null {
    const row = this.db.prepare('SELECT * FROM approvals WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    if (!row) return null;
    return {
      id: String(row.id),
      runId: String(row.run_id),
      stepIndex: Number(row.step_index),
      toolName: String(row.tool_name),
      args: JSON.parse(String(row.args_json)),
      editedArgs: row.edited_args_json ? JSON.parse(String(row.edited_args_json)) : null,
      riskTier: String(row.risk_tier) as ApprovalRecord['riskTier'],
      reason: String(row.reason),
      status: String(row.status) as ApprovalRecord['status'],
      note: row.note ? String(row.note) : null,
      createdAt: String(row.created_at),
      resolvedAt: row.resolved_at ? String(row.resolved_at) : null,
    };
  }

  listApprovals(runId?: string): ApprovalRecord[] {
    const rows = runId
      ? (this.db
          .prepare('SELECT * FROM approvals WHERE run_id = ? ORDER BY created_at DESC')
          .all(runId) as Array<Record<string, unknown>>)
      : (this.db
          .prepare('SELECT * FROM approvals ORDER BY created_at DESC LIMIT 50')
          .all() as Array<Record<string, unknown>>);
    return rows.map((row) => ({
      id: String(row.id),
      runId: String(row.run_id),
      stepIndex: Number(row.step_index),
      toolName: String(row.tool_name),
      args: JSON.parse(String(row.args_json)),
      editedArgs: row.edited_args_json ? JSON.parse(String(row.edited_args_json)) : null,
      riskTier: String(row.risk_tier) as ApprovalRecord['riskTier'],
      reason: String(row.reason),
      status: String(row.status) as ApprovalRecord['status'],
      note: row.note ? String(row.note) : null,
      createdAt: String(row.created_at),
      resolvedAt: row.resolved_at ? String(row.resolved_at) : null,
    }));
  }

  // ---- Eval Runs ----
  saveEvalRun(e: EvalRunRecord): void {
    this.db
      .prepare(
        `INSERT INTO eval_runs (
          id, provider, model, total_cases, passed_cases, pass_rate,
          avg_latency_ms, total_tokens, results_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        e.id,
        e.provider,
        e.model,
        e.totalCases,
        e.passedCases,
        e.passRate,
        e.avgLatencyMs,
        e.totalTokens,
        JSON.stringify(e.results),
        e.createdAt
      );
  }

  listEvalRuns(): EvalRunRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM eval_runs ORDER BY created_at DESC LIMIT 30')
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      provider: String(r.provider) as EvalRunRecord['provider'],
      model: String(r.model),
      totalCases: Number(r.total_cases),
      passedCases: Number(r.passed_cases),
      passRate: Number(r.pass_rate),
      avgLatencyMs: Number(r.avg_latency_ms),
      totalTokens: Number(r.total_tokens),
      results: JSON.parse(String(r.results_json)),
      createdAt: String(r.created_at),
    }));
  }

  // ---- Long-Horizon Research Ledger ----
  upsertLedgerEntry(entry: ResearchLedgerEntry): void {
    this.db
      .prepare(
        `INSERT INTO research_ledger (
          id, session_id, run_id, kind, entry_key, title, summary,
          metrics_json, status, artifact_id, source_ref, pinned, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          run_id = excluded.run_id,
          title = excluded.title,
          summary = excluded.summary,
          metrics_json = excluded.metrics_json,
          status = excluded.status,
          artifact_id = excluded.artifact_id,
          source_ref = excluded.source_ref,
          pinned = excluded.pinned,
          updated_at = excluded.updated_at`
      )
      .run(
        entry.id,
        entry.sessionId,
        entry.runId,
        entry.kind,
        entry.key,
        entry.title,
        entry.summary,
        JSON.stringify(entry.metrics ?? {}),
        entry.status,
        entry.artifactId,
        entry.sourceRef,
        entry.pinned ? 1 : 0,
        entry.createdAt,
        entry.updatedAt
      );
  }

  listLedgerEntries(sessionId: string, kind?: LedgerKind): ResearchLedgerEntry[] {
    const rows = kind
      ? (this.db
          .prepare('SELECT * FROM research_ledger WHERE session_id = ? AND kind = ? ORDER BY pinned DESC, updated_at DESC')
          .all(sessionId, kind) as Array<Record<string, unknown>>)
      : (this.db
          .prepare('SELECT * FROM research_ledger WHERE session_id = ? ORDER BY pinned DESC, updated_at DESC')
          .all(sessionId) as Array<Record<string, unknown>>);
    return rows.map((r) => ({
      id: String(r.id),
      sessionId: String(r.session_id),
      runId: r.run_id ? String(r.run_id) : null,
      kind: String(r.kind) as LedgerKind,
      key: String(r.entry_key),
      title: String(r.title),
      summary: String(r.summary),
      metrics: JSON.parse(String(r.metrics_json || '{}')),
      status: String(r.status) as ResearchLedgerEntry['status'],
      artifactId: r.artifact_id ? String(r.artifact_id) : null,
      sourceRef: r.source_ref ? String(r.source_ref) : null,
      pinned: Boolean(r.pinned),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    }));
  }

  deleteLedgerEntry(id: string): void {
    this.db.prepare('DELETE FROM research_ledger WHERE id = ?').run(id);
  }

  // ---- Manus-like Task Plans ----
  saveTaskPlan(plan: TaskPlanSnapshot): void {
    this.db
      .prepare(
        `INSERT INTO task_plans (
          id, run_id, session_id, objective, mode, replan_count, steps_json, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          replan_count = excluded.replan_count,
          steps_json = excluded.steps_json,
          updated_at = excluded.updated_at`
      )
      .run(
        plan.id,
        plan.runId,
        plan.sessionId,
        plan.objective,
        plan.mode,
        plan.replanCount,
        JSON.stringify(plan.steps),
        plan.createdAt,
        plan.updatedAt
      );
  }

  getTaskPlanByRun(runId: string): TaskPlanSnapshot | null {
    const r = this.db.prepare('SELECT * FROM task_plans WHERE run_id = ? ORDER BY updated_at DESC LIMIT 1').get(runId) as
      | Record<string, unknown>
      | undefined;
    if (!r) return null;
    return {
      id: String(r.id),
      runId: String(r.run_id),
      sessionId: String(r.session_id),
      objective: String(r.objective),
      mode: String(r.mode) as TaskPlanSnapshot['mode'],
      replanCount: Number(r.replan_count),
      steps: JSON.parse(String(r.steps_json || '[]')),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    };
  }

  listTaskPlansBySession(sessionId: string): TaskPlanSnapshot[] {
    const rows = this.db
      .prepare('SELECT * FROM task_plans WHERE session_id = ? ORDER BY updated_at DESC LIMIT 20')
      .all(sessionId) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      runId: String(r.run_id),
      sessionId: String(r.session_id),
      objective: String(r.objective),
      mode: String(r.mode) as TaskPlanSnapshot['mode'],
      replanCount: Number(r.replan_count),
      steps: JSON.parse(String(r.steps_json || '[]')),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    }));
  }

  // ---- ARR-like Findings-First Proceedings ----
  saveFinding(f: FindingRecord): void {
    this.db
      .prepare(
        `INSERT INTO proceedings_findings (
          id, session_id, run_id, cycle, track, kind, title, tier,
          mean_overall, mean_main_relevance, citation_count, payload_json, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          tier = excluded.tier,
          mean_overall = excluded.mean_overall,
          mean_main_relevance = excluded.mean_main_relevance,
          citation_count = excluded.citation_count,
          payload_json = excluded.payload_json,
          updated_at = excluded.updated_at`
      )
      .run(
        f.id,
        f.sessionId,
        f.runId,
        f.cycle,
        f.track,
        f.kind,
        f.title,
        f.tier,
        f.meanOverall,
        f.meanMainRelevance,
        f.citationCount,
        JSON.stringify(f),
        f.createdAt,
        f.updatedAt
      );
  }

  getFinding(id: string): FindingRecord | null {
    const r = this.db.prepare('SELECT payload_json FROM proceedings_findings WHERE id = ?').get(id) as
      | { payload_json: string }
      | undefined;
    return r ? (JSON.parse(r.payload_json) as FindingRecord) : null;
  }

  listFindingsBySession(sessionId: string): FindingRecord[] {
    const rows = this.db
      .prepare('SELECT payload_json FROM proceedings_findings WHERE session_id = ? ORDER BY cycle DESC, mean_overall DESC')
      .all(sessionId) as Array<{ payload_json: string }>;
    return rows.map((r) => JSON.parse(r.payload_json) as FindingRecord);
  }

  // ---- Developer Raw LLM Wire Exchanges ----
  addWireExchange(ex: LlmWireExchange): void {
    this.db
      .prepare(
        `INSERT INTO llm_exchanges (
          id, session_id, run_id, turn_index, purpose, provider, model,
          endpoint, method, request_headers_json, request_body,
          response_status, response_headers_json, response_body, latency_ms, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        ex.id,
        ex.sessionId,
        ex.runId,
        ex.turnIndex,
        ex.purpose,
        ex.provider,
        ex.model,
        ex.endpoint,
        ex.method,
        JSON.stringify(ex.requestHeaders),
        ex.requestBody,
        ex.responseStatus,
        JSON.stringify(ex.responseHeaders),
        ex.responseBody,
        ex.latencyMs,
        ex.createdAt
      );
  }

  private mapWireRow(r: Record<string, unknown>): LlmWireExchange {
    return {
      id: String(r.id),
      sessionId: String(r.session_id),
      runId: String(r.run_id),
      turnIndex: Number(r.turn_index),
      purpose: String(r.purpose) as LlmWireExchange['purpose'],
      provider: String(r.provider) as LlmWireExchange['provider'],
      model: String(r.model),
      endpoint: String(r.endpoint),
      method: String(r.method),
      requestHeaders: JSON.parse(String(r.request_headers_json || '{}')),
      requestBody: String(r.request_body || ''),
      responseStatus: Number(r.response_status),
      responseHeaders: JSON.parse(String(r.response_headers_json || '{}')),
      responseBody: String(r.response_body || ''),
      latencyMs: Number(r.latency_ms),
      createdAt: String(r.created_at),
    };
  }

  listWireExchangesByRun(runId: string): LlmWireExchange[] {
    const rows = this.db
      .prepare('SELECT * FROM llm_exchanges WHERE run_id = ? ORDER BY created_at ASC, turn_index ASC')
      .all(runId) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapWireRow(r));
  }

  listWireExchangesBySession(sessionId: string): LlmWireExchange[] {
    const rows = this.db
      .prepare('SELECT * FROM llm_exchanges WHERE session_id = ? ORDER BY created_at ASC, turn_index ASC')
      .all(sessionId) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapWireRow(r));
  }

  // ---- Agent Skills (SKILL.md Progressive Disclosure Registry) ----
  private mapSkillRow(r: Record<string, unknown>): SkillRecord {
    return {
      id: String(r.id),
      name: String(r.name),
      description: String(r.description),
      body: String(r.body),
      triggers: JSON.parse(String(r.triggers_json || '[]')),
      tags: JSON.parse(String(r.tags_json || '[]')),
      allowedTools: JSON.parse(String(r.allowed_tools_json || '[]')),
      resources: JSON.parse(String(r.resources_json || '[]')),
      source: String(r.source) as SkillRecord['source'],
      originLabel: r.origin_label ? String(r.origin_label) : undefined,
      sourcePath: r.source_path ? String(r.source_path) : null,
      version: String(r.version || '1.0.0'),
      author: r.author ? String(r.author) : null,
      enabled: Number(r.enabled) === 1,
      pinned: Number(r.pinned) === 1,
      securityStatus: String(r.security_status || 'clean') as SkillRecord['securityStatus'],
      injectionSignals: JSON.parse(String(r.injection_signals_json || '[]')),
      tokenCount: Number(r.token_count || 0),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    };
  }

  getSkillContentHashes(): Map<string, { contentHash: string; originLabel: string }> {
    const rows = this.db
      .prepare('SELECT name, content_hash, origin_label FROM skills')
      .all() as Array<{ name: string; content_hash: string; origin_label: string }>;
    const map = new Map<string, { contentHash: string; originLabel: string }>();
    for (const r of rows) {
      map.set(r.name, { contentHash: r.content_hash || '', originLabel: r.origin_label || '' });
    }
    return map;
  }

  saveSkill(skill: SkillRecord, embedding: number[], contentHash = ''): void {
    this.db
      .prepare(
        `INSERT INTO skills (
          id, name, description, body, triggers_json, tags_json, allowed_tools_json,
          resources_json, source, origin_label, source_path, version, author, enabled, pinned,
          security_status, injection_signals_json, token_count, embedding_json, content_hash, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(name) DO UPDATE SET
          description = excluded.description,
          body = excluded.body,
          triggers_json = excluded.triggers_json,
          tags_json = excluded.tags_json,
          allowed_tools_json = excluded.allowed_tools_json,
          resources_json = excluded.resources_json,
          source = excluded.source,
          origin_label = excluded.origin_label,
          source_path = excluded.source_path,
          version = excluded.version,
          author = excluded.author,
          enabled = excluded.enabled,
          pinned = excluded.pinned,
          security_status = excluded.security_status,
          injection_signals_json = excluded.injection_signals_json,
          token_count = excluded.token_count,
          embedding_json = excluded.embedding_json,
          content_hash = excluded.content_hash,
          updated_at = excluded.updated_at`
      )
      .run(
        skill.id,
        skill.name,
        skill.description,
        skill.body,
        JSON.stringify(skill.triggers),
        JSON.stringify(skill.tags),
        JSON.stringify(skill.allowedTools),
        JSON.stringify(skill.resources),
        skill.source,
        skill.originLabel ?? '',
        skill.sourcePath,
        skill.version,
        skill.author,
        skill.enabled ? 1 : 0,
        skill.pinned ? 1 : 0,
        skill.securityStatus,
        JSON.stringify(skill.injectionSignals),
        skill.tokenCount,
        JSON.stringify(embedding),
        contentHash,
        skill.createdAt,
        skill.updatedAt
      );
  }

  listSkills(): SkillRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM skills ORDER BY pinned DESC, source ASC, name ASC')
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapSkillRow(r));
  }

  listSkillsWithEmbeddings(): Array<{ skill: SkillRecord; embedding: number[] }> {
    const rows = this.db
      .prepare('SELECT * FROM skills ORDER BY pinned DESC, name ASC')
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      skill: this.mapSkillRow(r),
      embedding: JSON.parse(String(r.embedding_json || '[]')) as number[],
    }));
  }

  getSkillByName(name: string): SkillRecord | null {
    const row = this.db.prepare('SELECT * FROM skills WHERE name = ?').get(name) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapSkillRow(row) : null;
  }

  deleteSkill(name: string): boolean {
    const res = this.db.prepare('DELETE FROM skills WHERE name = ?').run(name);
    return Number(res.changes) > 0;
  }
}
