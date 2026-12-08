// Pure logic for the practice test: data normalization, answer shuffling, scoring,
// timers and export. No DOM access, so it runs in both the browser and Node's test runner.

export const LETTERS = ['A', 'B', 'C', 'D'];
export const FULL_EXAM_QUESTIONS = 150;
export const FULL_EXAM_MINUTES = 195;
export const DEFAULT_OTHER_MINUTES = 30;
export const STORAGE_VERSION = 1;

const str = (v) => (typeof v === 'string' ? v.trim() : v == null ? '' : String(v));

function uniqueId(base, used) {
  let id = base;
  let n = 2;
  while (used.has(id)) id = `${base}~${n++}`;
  used.add(id);
  return id;
}

/**
 * Normalize the raw questions.json into a predictable shape.
 * Never throws on bad entries: it skips them and records a warning.
 */
export function normalizeData(raw) {
  const warnings = [];
  const out = { version: null, exam: 'Practice test', sourceNote: '', sets: [], warnings };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    warnings.push('questions.json root is not an object');
    return out;
  }
  out.version = raw.version ?? null;
  out.exam = str(raw.exam) || out.exam;
  out.sourceNote = str(raw.source_note);
  const sets = Array.isArray(raw.sets) ? raw.sets : [];
  if (!Array.isArray(raw.sets)) warnings.push('No "sets" array found');
  const setIds = new Set();
  const qIds = new Set();

  sets.forEach((s, si) => {
    if (!s || typeof s !== 'object') { warnings.push(`Set #${si + 1} is not an object; skipped`); return; }
    const setId = uniqueId(str(s.id) || `set-${si + 1}`, setIds);
    if (!str(s.id)) warnings.push(`Set #${si + 1} has no id; using "${setId}"`);
    const title = str(s.title) || str(s.name) || setId;
    const rawQs = Array.isArray(s.questions) ? s.questions : [];
    if (!Array.isArray(s.questions)) warnings.push(`Set "${setId}" has no questions array`);
    const questions = [];
    rawQs.forEach((q, qi) => {
      const label = `Set "${setId}" question #${qi + 1}`;
      if (!q || typeof q !== 'object') { warnings.push(`${label} is not an object; skipped`); return; }
      const choices = [];
      const src = q.choices && typeof q.choices === 'object' ? q.choices : {};
      for (const k of LETTERS) {
        if (src[k] != null && str(src[k]) !== '') choices.push({ key: k, text: str(src[k]) });
      }
      const answer = str(q.answer).toUpperCase();
      if (choices.length !== 4) { warnings.push(`${label} does not have 4 choices; skipped`); return; }
      if (!choices.some((c) => c.key === answer)) { warnings.push(`${label} answer "${q.answer}" is not one of A-D; skipped`); return; }
      let id = str(q.id);
      if (!id) { id = `${setId}-q${qi + 1}`; warnings.push(`${label} has no id; using "${id}"`); }
      const nid = uniqueId(id, qIds);
      if (nid !== id) warnings.push(`${label} duplicate id "${id}"; renamed to "${nid}"`);
      const wrong = {};
      if (q.wrong && typeof q.wrong === 'object') {
        for (const [k, v] of Object.entries(q.wrong)) {
          const kk = k.toUpperCase();
          if (LETTERS.includes(kk) && str(v)) wrong[kk] = str(v);
        }
      }
      questions.push({
        id: nid,
        domain: str(q.domain) || 'Uncategorized',
        topic: str(q.topic),
        caSpecific: q.ca_specific === true,
        difficulty: str(q.difficulty),
        question: str(q.question),
        choices,
        answer,
        explanation: str(q.explanation),
        wrong,
      });
    });
    out.sets.push({
      id: setId,
      title,
      type: str(s.type) || str(s.kind) || '',
      timeLimitMinutes: Number.isFinite(Number(s.time_limit_minutes)) && Number(s.time_limit_minutes) > 0
        ? Number(s.time_limit_minutes) : null,
      questions,
    });
  });
  return out;
}

export function isFullExam(set) {
  if (!set) return false;
  if ((set.questions || []).length >= FULL_EXAM_QUESTIONS) return true;
  const label = `${set.type || ''} ${set.title || ''}`.toLowerCase();
  if (/diagnostic|quiz|mini|practice round/.test(label)) return false;
  return /full[\s_-]*exam|exam[\s_-]*sim|mock[\s_-]*exam|\bexam\b/.test(label);
}

/** Default timer settings for a set. Timer is opt-in; minutes are prefilled. */
export function defaultTimerFor(set) {
  if (set && set.timeLimitMinutes) return { enabled: false, minutes: set.timeLimitMinutes, fullExam: isFullExam(set) };
  const full = isFullExam(set);
  return { enabled: false, minutes: full ? FULL_EXAM_MINUTES : DEFAULT_OTHER_MINUTES, fullExam: full };
}

/** Fisher-Yates shuffle returning a new array. rng() must return [0, 1). */
export function shuffleArray(arr, rng = Math.random) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/**
 * Build a display order for one question: an array of 4 original keys where
 * index 0 is what is shown as "A", index 1 as "B", etc.
 */
export function makeDisplayOrder(question, rng = Math.random) {
  return shuffleArray(question.choices.map((c) => c.key), rng);
}

export function displayedLetterFor(order, originalKey) {
  if (originalKey == null) return null;
  const i = order.indexOf(originalKey);
  return i < 0 ? null : LETTERS[i];
}

export function originalKeyFor(order, displayedLetter) {
  if (displayedLetter == null) return null;
  const i = LETTERS.indexOf(displayedLetter);
  return i < 0 ? null : (order[i] ?? null);
}

export function choiceText(question, originalKey) {
  const c = question.choices.find((x) => x.key === originalKey);
  return c ? c.text : '';
}

/** Deterministic PRNG (mulberry32) for tests. */
export function seededRng(seed) {
  let t = seed >>> 0;
  return function () {
    t += 0x6D2B79F5;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

export function newAttemptId(now = Date.now()) {
  return `att-${now.toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/** Create an in-progress attempt for a set. */
export function createAttempt(set, opts = {}) {
  const rng = opts.rng || Math.random;
  const doShuffle = opts.shuffle !== false;
  const now = opts.now ?? Date.now();
  const orders = {};
  const responses = {};
  for (const q of set.questions) {
    orders[q.id] = doShuffle ? makeDisplayOrder(q, rng) : q.choices.map((c) => c.key);
    responses[q.id] = { displayed: null, guess: false, flagged: false };
  }
  const timer = opts.timer || { enabled: false, minutes: 0 };
  const limitSeconds = timer.enabled ? Math.max(1, Math.round(Number(timer.minutes) * 60)) : null;
  return {
    v: STORAGE_VERSION,
    attemptId: opts.attemptId || newAttemptId(now),
    setId: set.id,
    setTitle: set.title,
    status: 'in_progress',
    startedAt: new Date(now).toISOString(),
    submittedAt: null,
    submitReason: null,
    timer: { enabled: !!timer.enabled, limitSeconds, deadline: limitSeconds ? now + limitSeconds * 1000 : null },
    viewMode: opts.viewMode === 'list' ? 'list' : 'single',
    shuffled: doShuffle,
    currentIndex: 0,
    orders,
    responses,
  };
}

export function remainingSeconds(attempt, now = Date.now()) {
  if (!attempt.timer || !attempt.timer.enabled || !attempt.timer.deadline) return null;
  return Math.max(0, Math.ceil((attempt.timer.deadline - now) / 1000));
}

export function formatClock(totalSeconds) {
  const s = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = s % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(ss)}` : `${pad(m)}:${pad(ss)}`;
}

function pct(n, d) { return d > 0 ? Math.round((n / d) * 1000) / 10 : 0; }

/**
 * Grade a submitted attempt against its set.
 * Returns per-question rows plus summary stats. Unanswered questions count as wrong
 * but are not counted as "wrong while confident".
 */
export function gradeAttempt(attempt, set, opts = {}) {
  const submittedMs = opts.now ?? (attempt.submittedAt ? Date.parse(attempt.submittedAt) : Date.now());
  const startedMs = Date.parse(attempt.startedAt);
  const durationSeconds = Math.max(0, Math.round((submittedMs - startedMs) / 1000));
  const rows = [];
  const domains = new Map();
  let correct = 0, answered = 0, guessed = 0, guessedCorrect = 0, wrongConfident = 0, flagged = 0;

  set.questions.forEach((q, i) => {
    const r = attempt.responses[q.id] || { displayed: null, guess: false, flagged: false };
    const order = attempt.orders[q.id] || q.choices.map((c) => c.key);
    const selectedOriginal = originalKeyFor(order, r.displayed);
    const isAnswered = selectedOriginal != null;
    const isCorrect = isAnswered && selectedOriginal === q.answer;
    if (isAnswered) answered++;
    if (isCorrect) correct++;
    if (r.guess) { guessed++; if (isCorrect) guessedCorrect++; }
    if (isAnswered && !isCorrect && !r.guess) wrongConfident++;
    if (r.flagged) flagged++;
    const d = domains.get(q.domain) || { domain: q.domain, correct: 0, total: 0 };
    d.total++; if (isCorrect) d.correct++;
    domains.set(q.domain, d);

    const displayedChoices = order.map((orig, di) => ({
      displayed: LETTERS[di],
      original: orig,
      text: choiceText(q, orig),
      isCorrect: orig === q.answer,
      isSelected: orig === selectedOriginal,
      whyWrong: orig === q.answer ? null : (q.wrong[orig] || null),
    }));

    rows.push({
      index: i,
      id: q.id,
      domain: q.domain,
      topic: q.topic,
      caSpecific: q.caSpecific,
      difficulty: q.difficulty,
      question: q.question,
      explanation: q.explanation,
      displayOrder: order.slice(),
      displayedChoices,
      selected: {
        displayedLetter: r.displayed ?? null,
        originalKey: selectedOriginal,
        text: selectedOriginal ? choiceText(q, selectedOriginal) : null,
      },
      correct: {
        displayedLetter: displayedLetterFor(order, q.answer),
        originalKey: q.answer,
        text: choiceText(q, q.answer),
      },
      answered: isAnswered,
      isCorrect,
      guess: !!r.guess,
      flagged: !!r.flagged,
    });
  });

  const total = set.questions.length;
  const summary = {
    total,
    correct,
    percent: pct(correct, total),
    answered,
    unanswered: total - answered,
    guessed,
    guessedCorrect,
    guessedWrong: guessed - guessedCorrect,
    wrongConfident,
    flagged,
    durationSeconds,
    byDomain: [...domains.values()].map((d) => ({ ...d, percent: pct(d.correct, d.total) })),
  };
  return { rows, summary };
}

export function submitAttempt(attempt, reason = 'user', now = Date.now()) {
  if (attempt.status === 'submitted') return attempt;
  attempt.status = 'submitted';
  attempt.submittedAt = new Date(now).toISOString();
  attempt.submitReason = reason;
  return attempt;
}

/** Build the JSON export payload for one or more submitted attempts. */
export function buildExport(attempts, data, now = Date.now()) {
  const setById = new Map(data.sets.map((s) => [s.id, s]));
  const out = [];
  for (const a of attempts) {
    const set = setById.get(a.setId);
    if (!set) {
      out.push({ attemptId: a.attemptId, setId: a.setId, error: 'set not found in current questions.json' });
      continue;
    }
    const { rows, summary } = gradeAttempt(a, set);
    out.push({
      attemptId: a.attemptId,
      setId: a.setId,
      setTitle: a.setTitle,
      startedAt: a.startedAt,
      submittedAt: a.submittedAt,
      submitReason: a.submitReason,
      timer: { enabled: !!a.timer?.enabled, limitSeconds: a.timer?.limitSeconds ?? null },
      durationSeconds: summary.durationSeconds,
      score: { correct: summary.correct, total: summary.total, percent: summary.percent },
      guessed: summary.guessed,
      guessedCorrect: summary.guessedCorrect,
      wrongConfident: summary.wrongConfident,
      unanswered: summary.unanswered,
      flagged: summary.flagged,
      byDomain: summary.byDomain,
      questions: rows.map((r) => ({
        id: r.id,
        number: r.index + 1,
        domain: r.domain,
        topic: r.topic,
        displayOrder: r.displayOrder,
        selectedDisplayedLetter: r.selected.displayedLetter,
        selectedOriginalKey: r.selected.originalKey,
        correctDisplayedLetter: r.correct.displayedLetter,
        correctOriginalKey: r.correct.originalKey,
        answered: r.answered,
        isCorrect: r.isCorrect,
        guess: r.guess,
        flagged: r.flagged,
      })),
    });
  }
  return {
    format: 'license-iq-practice-results',
    formatVersion: 1,
    exportedAt: new Date(now).toISOString(),
    exam: data.exam,
    questionsVersion: data.version,
    attempts: out,
  };
}

export const APP_VERSION = 'results-sync-1';

/**
 * Build the row that is saved to the private results table for one submitted attempt.
 * Letters are mapped back to the ORIGINAL choice keys (undoing the shuffle); the shuffle
 * that was shown is kept in display_order. Returns null if the attempt's set is unknown.
 */
export function buildResultPayload(attempt, set, opts = {}) {
  if (!attempt || !set) return null;
  const { rows, summary } = gradeAttempt(attempt, set);
  const limitSeconds = attempt.timer?.enabled ? attempt.timer.limitSeconds : null;
  return {
    client_attempt_id: String(attempt.attemptId),
    completed_at: attempt.submittedAt,
    set_id: String(attempt.setId),
    set_title: attempt.setTitle ?? null,
    score_correct: summary.correct,
    score_total: summary.total,
    score_pct: summary.percent,
    domain_scores: summary.byDomain.map((d) => ({ domain: d.domain, correct: d.correct, total: d.total, pct: d.percent })),
    guessed_count: summary.guessed,
    guessed_correct: summary.guessedCorrect,
    flagged_count: summary.flagged,
    time_taken_seconds: summary.durationSeconds,
    timer_enabled: !!attempt.timer?.enabled,
    time_limit_minutes: limitSeconds ? Math.round(limitSeconds / 60) : null,
    answers: rows.map((r) => ({
      question_id: r.id,
      domain: r.domain,
      topic: r.topic,
      selected: r.selected.originalKey,
      correct_answer: r.correct.originalKey,
      is_correct: r.isCorrect,
      guessed: r.guess,
      flagged: r.flagged,
      display_order: r.displayOrder.join(''),
    })),
    user_agent: opts.userAgent ? String(opts.userAgent).slice(0, 300) : null,
    app_version: APP_VERSION,
  };
}
