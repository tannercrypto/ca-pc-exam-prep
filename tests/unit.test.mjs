import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  normalizeData, makeDisplayOrder, displayedLetterFor, originalKeyFor, seededRng, createAttempt,
  gradeAttempt, submitAttempt, buildExport, isFullExam, defaultTimerFor, remainingSeconds, formatClock,
  shuffleArray, LETTERS, buildResultPayload,
} from '../js/logic.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const raw = JSON.parse(readFileSync(join(here, '..', 'data', 'questions.json'), 'utf8'));
const data = normalizeData(raw);
const set = data.sets[0];

test('real questions.json normalizes: every set has questions, diag-1 has 15, no warnings', () => {
  // (This used to assert exactly 1 set; the bank now grows as LICENSE IQ adds diagnostics.)
  assert.equal(data.sets.length, raw.sets.length);
  assert.ok(data.sets.length >= 1);
  assert.equal(set.id, 'diag-1');
  assert.equal(set.questions.length, 15);
  assert.ok(data.sets.every((s) => s.questions.length > 0));
  assert.deepEqual(data.warnings, []);
});

test('normalizeData tolerates missing optional fields and bad entries', () => {
  const d = normalizeData({ sets: [
    { questions: [
      { id: 'x1', question: 'q', choices: { A: 'a', B: 'b', C: 'c', D: 'd' }, answer: 'a' },
      { id: 'x1', question: 'dup', choices: { A: 'a', B: 'b', C: 'c', D: 'd' }, answer: 'B' },
      { id: 'bad', question: 'only 3', choices: { A: 'a', B: 'b', C: 'c' }, answer: 'A' },
      { id: 'bad2', question: 'bad answer', choices: { A: 'a', B: 'b', C: 'c', D: 'd' }, answer: 'E' },
    ] },
    null,
  ] });
  const s = d.sets[0];
  assert.equal(s.id, 'set-1');
  assert.equal(s.title, 'set-1');
  assert.equal(s.questions.length, 2);
  assert.equal(s.questions[0].answer, 'A');
  assert.equal(s.questions[0].domain, 'Uncategorized');
  assert.equal(s.questions[0].explanation, '');
  assert.deepEqual(s.questions[0].wrong, {});
  assert.equal(s.questions[1].id, 'x1~2');
  assert.ok(d.warnings.length >= 4, d.warnings.join('\n'));
  assert.equal(normalizeData(null).sets.length, 0);
});

test('shuffleArray is a permutation and does not mutate input', () => {
  const src = ['A', 'B', 'C', 'D'];
  for (let seed = 1; seed <= 50; seed++) {
    const out = shuffleArray(src, seededRng(seed));
    assert.deepEqual([...out].sort(), src);
  }
  assert.deepEqual(src, ['A', 'B', 'C', 'D']);
});

test('display order maps displayed letters to original keys and back', () => {
  const q = set.questions[0];
  for (let seed = 1; seed <= 200; seed++) {
    const order = makeDisplayOrder(q, seededRng(seed));
    assert.deepEqual([...order].sort(), LETTERS);
    for (let i = 0; i < 4; i++) {
      const displayed = LETTERS[i];
      const orig = originalKeyFor(order, displayed);
      assert.equal(orig, order[i]);
      assert.equal(displayedLetterFor(order, orig), displayed);
    }
  }
  assert.equal(originalKeyFor(['B', 'A', 'D', 'C'], null), null);
});

test('shuffle produces every permutation over many seeds', () => {
  const seen = new Set();
  const q = set.questions[0];
  for (let seed = 1; seed <= 3000; seed++) seen.add(makeDisplayOrder(q, seededRng(seed)).join(''));
  assert.equal(seen.size, 24);
});

test('createAttempt shuffles; shuffle:false keeps original order', () => {
  const a = createAttempt(set, { rng: seededRng(7), now: 1000 });
  const b = createAttempt(set, { shuffle: false, now: 1000 });
  for (const q of set.questions) assert.deepEqual(b.orders[q.id], LETTERS);
  const changed = set.questions.filter((q) => a.orders[q.id].join('') !== 'ABCD').length;
  assert.ok(changed > 0, 'expected at least one shuffled question');
  assert.equal(a.status, 'in_progress');
  assert.equal(a.setId, 'diag-1');
});

// Build a deterministic attempt and answer it according to a plan.
function answerPlan(attempt, s, plan) {
  for (const [qid, p] of Object.entries(plan)) {
    const q = s.questions.find((x) => x.id === qid);
    const r = attempt.responses[qid];
    if (p.pick === 'correct') r.displayed = displayedLetterFor(attempt.orders[qid], q.answer);
    else if (p.pick === 'wrong') {
      const wrongOrig = q.choices.find((c) => c.key !== q.answer).key;
      r.displayed = displayedLetterFor(attempt.orders[qid], wrongOrig);
    } else if (p.pick === 'unanswered') r.displayed = null;
    r.guess = !!p.guess;
    r.flagged = !!p.flagged;
  }
}

test('grading with shuffled choices: correctness uses original keys, letters shown as displayed', () => {
  const a = createAttempt(set, { rng: seededRng(42), now: 0 });
  const plan = {
    'D1-01': { pick: 'correct' },
    'D1-02': { pick: 'correct', guess: true },
    'D1-03': { pick: 'wrong', guess: true },
    'D1-04': { pick: 'wrong' },
    'D1-05': { pick: 'correct', flagged: true },
    'D1-06': { pick: 'unanswered' },
  };
  answerPlan(a, set, plan);
  for (const q of set.questions) {
    if (!plan[q.id]) a.responses[q.id].displayed = displayedLetterFor(a.orders[q.id], q.answer);
  }
  submitAttempt(a, 'user', 60_000);
  const { rows, summary } = gradeAttempt(a, set);
  // 15 total: D1-03 wrong, D1-04 wrong, D1-06 unanswered => 12 correct
  assert.equal(summary.total, 15);
  assert.equal(summary.correct, 12);
  assert.equal(summary.percent, 80);
  assert.equal(summary.guessed, 2);
  assert.equal(summary.guessedCorrect, 1);
  assert.equal(summary.wrongConfident, 1); // D1-04 only; unanswered is not "confident"
  assert.equal(summary.unanswered, 1);
  assert.equal(summary.flagged, 1);
  assert.equal(summary.durationSeconds, 60);
  const byId = Object.fromEntries(rows.map((r) => [r.id, r]));
  for (const r of rows) {
    const q = set.questions.find((x) => x.id === r.id);
    // displayed correct letter must point at the original answer key
    assert.equal(originalKeyFor(r.displayOrder, r.correct.displayedLetter), q.answer);
    for (const c of r.displayedChoices) assert.equal(c.text, q.choices.find((x) => x.key === c.original).text);
    // wrong reasons are attached to the right displayed choice
    for (const c of r.displayedChoices) if (!c.isCorrect) assert.equal(c.whyWrong, q.wrong[c.original]);
  }
  assert.equal(byId['D1-03'].isCorrect, false);
  assert.equal(byId['D1-03'].guess, true);
  assert.equal(byId['D1-06'].answered, false);
  assert.equal(byId['D1-06'].selected.displayedLetter, null);
});

test('domain breakdown', () => {
  const a = createAttempt(set, { shuffle: false, now: 0 });
  for (const q of set.questions) a.responses[q.id].displayed = q.answer; // all correct
  const { summary } = gradeAttempt(a, set, { now: 1000 });
  const d = Object.fromEntries(summary.byDomain.map((x) => [x.domain, x]));
  assert.deepEqual(d['General Insurance'], { domain: 'General Insurance', correct: 10, total: 10, percent: 100 });
  assert.equal(d['Personal Lines'].total, 3);
  assert.equal(d['Property Insurance'].total, 1);
  assert.equal(d['Commercial'].total, 1);
  assert.equal(summary.correct, 15);
});

test('no-shuffle attempt: displayed letters equal original keys', () => {
  const a = createAttempt(set, { shuffle: false, now: 0 });
  a.responses['D1-01'].displayed = 'A'; // wrong (answer B)
  const row = gradeAttempt(a, set, { now: 0 }).rows[0];
  assert.equal(row.selected.originalKey, 'A');
  assert.equal(row.correct.displayedLetter, 'B');
  assert.equal(row.isCorrect, false);
});

test('export contains ids, domains, answers, correctness, guess flags, timing, set id', () => {
  const a = createAttempt(set, { rng: seededRng(3), now: Date.parse('2026-12-07T20:00:00Z') });
  a.responses['D1-02'].guess = true;
  submitAttempt(a, 'user', Date.parse('2026-12-07T20:05:00Z'));
  const ex = buildExport([a], data, Date.parse('2026-12-07T21:00:00Z'));
  assert.equal(ex.format, 'license-iq-practice-results');
  const e = ex.attempts[0];
  assert.equal(e.setId, 'diag-1');
  assert.equal(e.durationSeconds, 300);
  assert.equal(e.questions.length, 15);
  const q2 = e.questions[1];
  for (const k of ['id', 'domain', 'selectedDisplayedLetter', 'selectedOriginalKey', 'correctDisplayedLetter', 'correctOriginalKey', 'isCorrect', 'guess', 'flagged']) {
    assert.ok(k in q2, `missing ${k}`);
  }
  assert.equal(q2.guess, true);
  assert.equal(q2.correctOriginalKey, 'C');
});

test('full-exam detection and timer defaults', () => {
  assert.equal(isFullExam(set), false);
  assert.equal(defaultTimerFor(set).minutes, 30);
  const mk = (n, title = 'x', extra = {}) => ({ id: 's', title, questions: Array.from({ length: n }, (_, i) => ({ id: `q${i}` })), ...extra });
  assert.equal(isFullExam(mk(150)), true);
  assert.equal(defaultTimerFor(mk(150)).minutes, 195);
  assert.equal(isFullExam(mk(100, 'Full Exam Simulation 1')), true);
  assert.equal(isFullExam(mk(100, 'Exam 2')), true);
  assert.equal(isFullExam(mk(20, 'Diagnostic Round 3: exam prep')), false);
  assert.equal(defaultTimerFor(mk(100, 'x', { timeLimitMinutes: 60 })).minutes, 60);
});

test('timer remaining and clock formatting', () => {
  const a = createAttempt(set, { timer: { enabled: true, minutes: 195 }, now: 0 });
  assert.equal(a.timer.limitSeconds, 11700);
  assert.equal(remainingSeconds(a, 0), 11700);
  assert.equal(remainingSeconds(a, 11699_500), 1);
  assert.equal(remainingSeconds(a, 99_999_999), 0);
  assert.equal(formatClock(11700), '3:15:00');
  assert.equal(formatClock(65), '01:05');
  const b = createAttempt(set, { now: 0 });
  assert.equal(remainingSeconds(b, 0), null);
});

test('validator: accepts real file, rejects bad choices / answer / duplicate ids, nonzero exit', () => {
  const script = join(here, '..', 'tools', 'validate-questions.mjs');
  const ok = execFileSync('node', [script, join(here, '..', 'data', 'questions.json')], { encoding: 'utf8' });
  assert.match(ok, /0 error\(s\)/);
  const dir = mkdtempSync(join(tmpdir(), 'val-'));
  const bad = { sets: [{ id: 's', title: 't', questions: [
    { id: 'q1', question: 'a', choices: { A: '1', B: '2', C: '3' }, answer: 'A' },
    { id: 'q2', question: 'b', choices: { A: '1', B: '2', C: '3', D: '4' }, answer: 'E' },
    { id: 'q2', question: 'c', choices: { A: '1', B: '2', C: '3', D: '4' }, answer: 'B' },
  ] }] };
  const badPath = join(dir, 'bad.json');
  writeFileSync(badPath, JSON.stringify(bad));
  let out = '';
  try { execFileSync('node', [script, badPath], { encoding: 'utf8', stdio: 'pipe' }); assert.fail('expected nonzero exit'); }
  catch (e) { assert.equal(e.status, 1); out = String(e.stderr); }
  assert.match(out, /exactly 4 choices/);
  assert.match(out, /is not one of A-D/);
  assert.match(out, /duplicate question id "q2"/);
  const junk = join(dir, 'junk.json');
  writeFileSync(junk, '{not json');
  try { execFileSync('node', [script, junk], { stdio: 'pipe' }); assert.fail('expected nonzero exit'); }
  catch (e) { assert.equal(e.status, 1); }
});

test('buildResultPayload: original-letter mapping, domain scores, guess counts', () => {
  const data = normalizeData(JSON.parse(readFileSync(join(here, '..', 'data', 'questions.json'), 'utf8')));
  const set = data.sets[0];
  const a = createAttempt(set, { rng: seededRng(7), now: 1_000_000, timer: { enabled: true, minutes: 20 }, attemptId: 'att-test-1' });
  const [q1, q2, q3] = set.questions;
  const wrongKey = (q) => q.choices.find((c) => c.key !== q.answer).key;
  a.responses[q1.id] = { displayed: displayedLetterFor(a.orders[q1.id], q1.answer), guess: true, flagged: false };
  a.responses[q2.id] = { displayed: displayedLetterFor(a.orders[q2.id], wrongKey(q2)), guess: true, flagged: true };
  a.responses[q3.id] = { displayed: displayedLetterFor(a.orders[q3.id], wrongKey(q3)), guess: false, flagged: false };
  submitAttempt(a, 'user', 1_000_000 + 125_000);
  const p = buildResultPayload(a, set, { userAgent: 'UA' });
  assert.equal(p.client_attempt_id, 'att-test-1');
  assert.equal(p.set_id, set.id);
  assert.equal(p.score_total, set.questions.length);
  assert.equal(p.score_correct, 1);
  assert.equal(p.guessed_count, 2);
  assert.equal(p.guessed_correct, 1);
  assert.equal(p.flagged_count, 1);
  assert.equal(p.time_taken_seconds, 125);
  assert.equal(p.timer_enabled, true);
  assert.equal(p.time_limit_minutes, 20);
  assert.equal(p.answers.length, set.questions.length);
  const r1 = p.answers[0], r2 = p.answers[1], r4 = p.answers[3];
  assert.equal(r1.selected, q1.answer); assert.equal(r1.correct_answer, q1.answer); assert.equal(r1.is_correct, true);
  assert.equal(r2.selected, wrongKey(q2)); assert.equal(r2.is_correct, false); assert.equal(r2.guessed, true); assert.equal(r2.flagged, true);
  assert.equal(r4.selected, null); assert.equal(r4.is_correct, false);
  for (const r of p.answers) { assert.match(r.correct_answer, /^[A-D]$/); assert.equal(r.display_order.length, 4); }
  // Letters are ORIGINAL keys, not the displayed ones: shuffled order differs for at least one question.
  assert.ok(p.answers.some((r) => r.display_order !== 'ABCD'));
  const sum = p.domain_scores.reduce((n, d) => n + d.correct, 0);
  assert.equal(sum, 1);
  assert.equal(p.domain_scores.reduce((n, d) => n + d.total, 0), set.questions.length);
  for (const d of p.domain_scores) assert.deepEqual(Object.keys(d).sort(), ['correct', 'domain', 'pct', 'total']);
  assert.equal(p.user_agent, 'UA');
  assert.equal(buildResultPayload(a, null), null);
});

test('results-sync: 201 ok, 409 duplicate treated as saved, 5xx/network queued then flushed', async () => {
  const store = new Map();
  globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
  const sync = await import('../js/results-sync.mjs');
  const cfg = { url: 'https://x.supabase.co/', key: 'anon-key', table: 'practice_results' };
  const calls = [];
  const mk = (status, body) => async (url, init) => { calls.push({ url, init }); if (status === 0) throw new Error('net'); return { status, json: async () => body }; };
  const payload = { client_attempt_id: 'a1', set_id: 's' };
  let r = await sync.saveNow(payload, cfg, mk(201));
  assert.equal(r.ok, true);
  assert.equal(calls[0].url, 'https://x.supabase.co/rest/v1/practice_results');
  assert.equal(calls[0].init.headers.Prefer, 'return=minimal');
  assert.equal(calls[0].init.headers.apikey, 'anon-key');
  assert.equal(sync.queuedIds().length, 0);
  r = await sync.saveNow({ client_attempt_id: 'a2', set_id: 's' }, cfg, mk(409, { code: '23505' }));
  assert.equal(r.ok, true); assert.equal(r.duplicate, true);
  r = await sync.saveNow({ client_attempt_id: 'a3', set_id: 's' }, cfg, mk(0));
  assert.equal(r.ok, false);
  assert.deepEqual(sync.queuedIds(), ['a3']);
  r = await sync.saveNow({ client_attempt_id: 'a3', set_id: 's' }, cfg, mk(500));
  assert.deepEqual(sync.queuedIds(), ['a3']); // deduped
  assert.equal(await sync.flushQueue(cfg, mk(201)), 1);
  assert.deepEqual(sync.queuedIds(), []);
  assert.equal(sync.isSaved('a3'), true);
  assert.equal(calls[0].init.headers.Authorization, 'Bearer anon-key');
  await sync.saveNow({ client_attempt_id: 'a9', set_id: 's' }, { ...cfg, key: 'sb_publishable_x' }, mk(201));
  assert.equal(calls.at(-1).init.headers.Authorization, undefined);
  assert.equal(calls.at(-1).init.headers.apikey, 'sb_publishable_x');
  assert.equal(sync.isConfigured({ url: '', key: '' }), false);
  delete globalThis.localStorage;
});
