import type {
  ApprovalRecord,
  FindingRecord,
  ResearchLedgerEntry,
  RunRecord,
  SubagentRunRecord,
  TaskPlanSnapshot,
  TrajectoryStep,
} from './types';

export interface CachedThreadItem {
  run: RunRecord;
  steps: TrajectoryStep[];
  checkpoints: Array<{ stepIndex: number; createdAt: string }>;
  approvals: ApprovalRecord[];
  plan: TaskPlanSnapshot | null;
}

export interface CachedSessionSnapshot {
  sessionId: string;
  sessionTitle: string;
  sessionUpdatedAt: string;
  items: CachedThreadItem[];
  ledger: ResearchLedgerEntry[];
  findings: FindingRecord[];
  subagents: SubagentRunRecord[];
  fingerprint: string;
  cachedAt: number;
}

const DB_NAME = 'shoken_session_cache_v1';
const STORE_NAME = 'session_threads';
const DB_VERSION = 1;
const MAX_L1_SESSIONS = 24;
const MAX_L2_SESSIONS = 40;

const l1Cache = new Map<string, CachedSessionSnapshot>();
let dbPromise: Promise<IDBDatabase | null> | null = null;

/**
 * Fast, collision-resistant structural fingerprint to detect whether a fresh
 * server payload actually changed compared to the cached local snapshot.
 */
export function computeSessionFingerprint(input: {
  sessionTitle: string;
  sessionUpdatedAt?: string;
  items: CachedThreadItem[];
  ledger: ResearchLedgerEntry[];
  findings: FindingRecord[];
  subagents: SubagentRunRecord[];
}): string {
  const itemSummary = input.items
    .map((it) => {
      const r = it.run;
      const pendingApr = it.approvals.filter((a) => a.status === 'pending').length;
      const planRev = it.plan ? `${it.plan.replanCount}:${it.plan.steps.map((s) => s.status[0]).join('')}` : '';
      return `${r.id}|${r.status}|${r.stepCount}|${it.steps.length}|${r.finalOutput?.length ?? 0}|${r.error?.length ?? 0}|${pendingApr}|${planRev}`;
    })
    .join(';');
  const subSummary = input.subagents.map((s) => `${s.id}:${s.status}:${s.diffs.length}`).join(',');
  return `${input.sessionTitle}::${input.sessionUpdatedAt ?? ''}::${input.ledger.length}::${input.findings.length}::${subSummary}::${itemSummary}`;
}

function setL1(snap: CachedSessionSnapshot): void {
  if (l1Cache.has(snap.sessionId)) l1Cache.delete(snap.sessionId);
  l1Cache.set(snap.sessionId, snap);
  if (l1Cache.size > MAX_L1_SESSIONS) {
    const oldest = l1Cache.keys().next().value;
    if (oldest !== undefined) l1Cache.delete(oldest);
  }
}

function openCacheDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  if (dbPromise) return dbPromise;
  dbPromise = new Promise<IDBDatabase | null>((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          const store = db.createObjectStore(STORE_NAME, { keyPath: 'sessionId' });
          store.createIndex('cachedAt', 'cachedAt', { unique: false });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return dbPromise;
}

/** 0ms synchronous L1 memory hit for instant tab/session switching. */
export function getCachedSessionSync(sessionId: string): CachedSessionSnapshot | null {
  const hit = l1Cache.get(sessionId);
  if (!hit) return null;
  // Promote to MRU
  l1Cache.delete(sessionId);
  l1Cache.set(sessionId, hit);
  return hit;
}

/** Async L2 IndexedDB lookup (also hydrates L1 on hit). */
export async function getCachedSession(sessionId: string): Promise<CachedSessionSnapshot | null> {
  const mem = getCachedSessionSync(sessionId);
  if (mem) return mem;

  const db = await openCacheDb();
  if (!db) return null;

  return new Promise<CachedSessionSnapshot | null>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(sessionId);
      req.onsuccess = () => {
        const snap = (req.result as CachedSessionSnapshot | undefined) ?? null;
        if (snap) setL1(snap);
        resolve(snap);
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

/** Persists a session snapshot into both L1 memory and L2 IndexedDB with LRU pruning. */
export async function putCachedSession(snap: CachedSessionSnapshot): Promise<void> {
  setL1(snap);
  const db = await openCacheDb();
  if (!db) return;

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      store.put(snap);

      // Opportunistically prune oldest records if over MAX_L2_SESSIONS
      const countReq = store.count();
      countReq.onsuccess = () => {
        const overflow = countReq.result - MAX_L2_SESSIONS;
        if (overflow <= 0) return;
        const idx = store.index('cachedAt');
        let deleted = 0;
        idx.openCursor().onsuccess = (ev) => {
          const cursor = (ev.target as IDBRequest<IDBCursorWithValue | null>).result;
          if (!cursor || deleted >= overflow) return;
          cursor.delete();
          deleted += 1;
          cursor.continue();
        };
      };

      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}

/** Removes a deleted session from both L1 memory and L2 IndexedDB. */
export async function deleteCachedSession(sessionId: string): Promise<void> {
  l1Cache.delete(sessionId);
  const db = await openCacheDb();
  if (!db) return;

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(sessionId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}
