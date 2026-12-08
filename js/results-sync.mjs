// Background saving of completed tests to the private results table.
// Plain INSERT with Prefer: return=minimal (the anon role has no SELECT). A unique violation
// (409 / 23505) means "already saved". Failed saves are queued in localStorage and retried.
import { buildResultPayload } from './logic.mjs';
import { SUPABASE_URL, SUPABASE_ANON_KEY, RESULTS_TABLE } from './config.mjs';

export const KEY_QUEUE = 'capc.save-queue.v1';
export const KEY_SAVED = 'capc.saved-ids.v1';

export const isConfigured = (cfg = { url: SUPABASE_URL, key: SUPABASE_ANON_KEY }) => !!(cfg.url && cfg.key);

function read(key) { try { const v = JSON.parse(localStorage.getItem(key) || 'null'); return Array.isArray(v) ? v : []; } catch { return []; } }
function write(key, v) { try { localStorage.setItem(key, JSON.stringify(v)); } catch { /* storage unavailable */ } }

// Publishable keys (sb_publishable_...) go in apikey only; legacy JWT anon keys also go in Authorization.
function authHeaders(key) {
  const h = { apikey: key, 'Content-Type': 'application/json', Prefer: 'return=minimal' };
  if (!String(key).startsWith('sb_')) h.Authorization = `Bearer ${key}`;
  return h;
}

/** POST one payload. Resolves { ok, duplicate, status }. Never throws. */
export async function postResult(payload, cfg = { url: SUPABASE_URL, key: SUPABASE_ANON_KEY, table: RESULTS_TABLE }, fetchImpl = globalThis.fetch) {
  try {
    const res = await fetchImpl(`${cfg.url.replace(/\/$/, '')}/rest/v1/${cfg.table || RESULTS_TABLE}`, {
      method: 'POST',
      headers: authHeaders(cfg.key),
      body: JSON.stringify(payload),
      keepalive: false,
    });
    if (res.status >= 200 && res.status < 300) return { ok: true, duplicate: false, status: res.status };
    if (res.status === 409) return { ok: true, duplicate: true, status: res.status };
    let code = '';
    try { code = (await res.json())?.code || ''; } catch { /* no body */ }
    if (code === '23505') return { ok: true, duplicate: true, status: res.status };
    return { ok: false, duplicate: false, status: res.status };
  } catch {
    return { ok: false, duplicate: false, status: 0 };
  }
}

export const queuedIds = () => read(KEY_QUEUE).map((p) => p.client_attempt_id);
export function enqueue(payload) {
  const q = read(KEY_QUEUE);
  if (!q.some((p) => p.client_attempt_id === payload.client_attempt_id)) { q.push(payload); write(KEY_QUEUE, q); }
}
function dequeue(id) { write(KEY_QUEUE, read(KEY_QUEUE).filter((p) => p.client_attempt_id !== id)); }
function markSaved(id) { const s = read(KEY_SAVED); if (!s.includes(id)) { s.push(id); write(KEY_SAVED, s.slice(-200)); } }
export const isSaved = (id) => read(KEY_SAVED).includes(id);

/** Save one payload now; on failure leave it queued. Returns { ok, duplicate, status }. */
export async function saveNow(payload, cfg, fetchImpl) {
  if (isSaved(payload.client_attempt_id)) return { ok: true, duplicate: true, status: 0 };
  enqueue(payload);
  const r = await postResult(payload, cfg, fetchImpl);
  if (r.ok) { dequeue(payload.client_attempt_id); markSaved(payload.client_attempt_id); }
  return r;
}

/** Retry everything queued (called on page load). Returns the number saved. */
export async function flushQueue(cfg, fetchImpl) {
  let saved = 0;
  for (const p of read(KEY_QUEUE)) {
    const r = await postResult(p, cfg, fetchImpl);
    if (r.ok) { dequeue(p.client_attempt_id); markSaved(p.client_attempt_id); saved++; }
  }
  return saved;
}

export { buildResultPayload };
