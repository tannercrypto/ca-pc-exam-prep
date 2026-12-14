import {
  normalizeData, defaultTimerFor, isFullExam, createAttempt, gradeAttempt, submitAttempt,
  remainingSeconds, formatClock, buildExport, LETTERS,
} from './logic.mjs';
import { isConfigured, saveNow, flushQueue, buildResultPayload, isSaved, queuedIds } from './results-sync.mjs';
import { renderMarkdown, renderInline } from './markdown.mjs';
import {
  normalizeStudy, chapterById, chaptersForSet, mapQuestionToStudy, studyHash, chapterLabel, diagnosticLabel,
} from './study.mjs';

const KEY_HISTORY = 'capc.history.v1';
const KEY_CURRENT = 'capc.current.v1';
const KEY_STUDY = 'capc.study.v1';
const DATA_URL = './data/questions.json';
const STUDY_URL = './data/study.json';
const STUDY_MAP_URL = './data/study-map.json';

const app = document.getElementById('app');
const state = { data: null, current: null, loadError: null, setup: null, filter: 'all', reviewAttemptId: null, study: null, studyMap: null, studyRendered: null, studyReturn: null };

/* ---------- storage (safe: private mode / quota) ---------- */
function readJSON(key) {
  try { const s = localStorage.getItem(key); return s ? JSON.parse(s) : null; } catch { return null; }
}
function writeJSON(key, value) {
  try {
    if (value == null) localStorage.removeItem(key); else localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch { return false; }
}
const getHistory = () => { const h = readJSON(KEY_HISTORY); return Array.isArray(h) ? h : []; };
const saveHistory = (h) => writeJSON(KEY_HISTORY, h);
const saveCurrent = () => writeJSON(KEY_CURRENT, state.current);

/* ---------- DOM helpers ---------- */
function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function fmtDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return d.toLocaleString(undefined, { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
}
function fmtDuration(sec) {
  if (sec == null) return '';
  const m = Math.floor(sec / 60), s = sec % 60;
  return m > 0 ? `${m}m ${s}s` : `${s}s`;
}
function removeBottomBar() { document.querySelectorAll('.bottombar').forEach((b) => b.remove()); document.body.classList.remove('has-bottombar'); }
function render(html) { removeBottomBar(); app.innerHTML = html; }
function getSet(id) { return state.data?.sets.find((s) => s.id === id) || null; }

/* ---------- routing ---------- */
function parseRoute() {
  const h = location.hash.replace(/^#\/?/, '');
  const [name, arg, arg2] = h.split('/');
  const dec = (v) => { try { return v ? decodeURIComponent(v) : null; } catch { return v || null; } };
  return { name: name || 'home', arg: dec(arg), arg2: dec(arg2) };
}
function go(hash) {
  if (location.hash === hash) route(); else location.hash = hash;
}

function route() {
  if (state.loadError) return renderLoadError();
  const r = parseRoute();
  stopTimerLoop();
  if (r.name !== 'study') state.studyRendered = null;
  if (r.name !== 'study' && r.name !== 'results') state.studyReturn = null;
  if (r.name === 'study') return viewStudy(r.arg, r.arg2);
  if (r.name === 'setup' && r.arg) return viewSetup(r.arg);
  if (r.name === 'exam') return viewExam();
  if (r.name === 'results' && r.arg) return viewResults(r.arg);
  if (r.name === 'history') return viewHistory();
  return viewHome();
}

/* ---------- home / set picker ---------- */
function viewHome() {
  const d = state.data;
  const history = getHistory();
  const cur = state.current && state.current.status === 'in_progress' ? state.current : null;
  let html = `<h1>${esc(d.exam)}</h1><p class="muted">Pick a question set to start. Exam mode: no feedback until you submit.</p>`;
  if (d.warnings.length) {
    html += `<div class="notice" data-testid="data-warnings"><strong>Data notes:</strong><ul>${d.warnings.map((w) => `<li>${esc(w)}</li>`).join('')}</ul></div>`;
  }
  if (cur) {
    const set = getSet(cur.setId);
    const answered = Object.values(cur.responses).filter((r) => r.displayed).length;
    html += `<div class="card resume" data-testid="resume">
      <div class="set-head"><div><div class="small muted">In progress</div><p class="set-title">${esc(cur.setTitle)}</p>
      <div class="small muted">${answered} of ${Object.keys(cur.responses).length} answered · started ${esc(fmtDate(cur.startedAt))}</div></div></div>
      <div class="btn-row" style="margin-top:10px">
        <button class="btn primary" data-action="resume" ${set ? '' : 'disabled'}>Resume</button>
        <button class="btn danger" data-action="discard">Discard</button>
      </div></div>`;
  }
  html += `<h2>Question sets</h2>`;
  if (!d.sets.length) html += `<div class="notice">No question sets found in questions.json.</div>`;
  html += `<ul class="set-list" data-testid="set-list">`;
  for (const s of d.sets) {
    const attempts = history.filter((a) => a.setId === s.id);
    const last = attempts[attempts.length - 1];
    const lastSet = last ? getSet(last.setId) : null;
    let lastTxt = '';
    if (last && lastSet) {
      const g = gradeAttempt(last, lastSet).summary;
      lastTxt = `<span class="pill">Last: ${g.correct}/${g.total} (${g.percent}%)</span>`;
    }
    const domains = [...new Set(s.questions.map((q) => q.domain))];
    html += `<li class="card set-card" data-set-id="${esc(s.id)}">
      <div class="set-head">
        <div><p class="set-title">${esc(s.title)}</p>
          <div class="small muted">${esc(domains.join(' · '))}</div></div>
        <span class="pill count" data-testid="set-count">${s.questions.length} question${s.questions.length === 1 ? '' : 's'}</span>
      </div>
      ${lastTxt ? `<div>${lastTxt}</div>` : ''}
      ${studyLinksHTML(s.id)}
      <button class="btn primary block" data-action="pick-set" data-set-id="${esc(s.id)}" ${s.questions.length ? '' : 'disabled'}>${s.questions.length ? 'Start' : 'No questions'}</button>
    </li>`;
  }
  html += `</ul>`;
  if (history.length) {
    html += `<div class="btn-row"><button class="btn" data-nav="history">View history (${history.length})</button></div>`;
  }
  render(html);
}

/* ---------- setup ---------- */
function viewSetup(setId) {
  const set = getSet(setId);
  if (!set) return go('#/');
  const def = defaultTimerFor(set);
  if (!state.setup || state.setup.setId !== setId) {
    state.setup = { setId, viewMode: 'single', timerEnabled: false, minutes: def.minutes, shuffle: true };
  }
  const su = state.setup;
  const cur = state.current && state.current.status === 'in_progress' ? state.current : null;
  render(`
    <button class="linkbtn" data-nav="home" style="padding-left:0">‹ All sets</button>
    <h1>${esc(set.title)}</h1>
    <p class="muted">${set.questions.length} questions${def.fullExam ? ' · full exam' : ''}</p>
    ${readFirstHTML(set)}
    ${cur ? `<div class="notice">You have an unfinished attempt (${esc(cur.setTitle)}). Starting a new one discards it.</div>` : ''}
    <div class="card" data-testid="setup">
      <div class="opt">
        <span class="lbl">Layout</span>
        <div class="segmented" role="group" aria-label="Layout">
          <button type="button" data-action="setup-view" data-view="single" aria-pressed="${su.viewMode === 'single'}">One at a time</button>
          <button type="button" data-action="setup-view" data-view="list" aria-pressed="${su.viewMode === 'list'}">Scrollable list</button>
        </div>
      </div>
      <div class="opt">
        <span class="lbl"><label for="shuffle">Shuffle answer choices</label><div class="small muted">New order on every attempt</div></span>
        <span class="switch"><input type="checkbox" id="shuffle" data-action="setup-shuffle" ${su.shuffle ? 'checked' : ''}><span class="track"></span></span>
      </div>
      <div class="opt">
        <span class="lbl"><label for="timer-on">Countdown timer</label><div class="small muted">${def.fullExam ? 'Full exam default: 195 min' : 'Optional'}</div></span>
        <span class="switch"><input type="checkbox" id="timer-on" data-action="setup-timer" ${su.timerEnabled ? 'checked' : ''}><span class="track"></span></span>
      </div>
      <div class="opt" id="timer-minutes-row" ${su.timerEnabled ? '' : 'hidden'}>
        <span class="lbl"><label for="timer-min">Minutes</label><div class="small muted">Auto-submits at zero</div></span>
        <input class="num-input" type="number" id="timer-min" min="1" max="600" step="1" inputmode="numeric" value="${esc(su.minutes)}" data-action="setup-minutes">
      </div>
    </div>
    <button class="btn primary block" data-action="begin">Begin</button>
  `);
}

function startAttempt() {
  const set = getSet(state.setup.setId);
  const su = state.setup;
  const attempt = createAttempt(set, {
    viewMode: su.viewMode,
    timer: { enabled: su.timerEnabled, minutes: su.minutes },
    shuffle: su.shuffle,
  });
  state.current = attempt;
  saveCurrent();
  return go('#/exam');
}

/* ---------- study chapters ---------- */
const getStudyState = () => { const v = readJSON(KEY_STUDY); return { read: v && typeof v.read === 'object' && v.read ? v.read : {} }; };
const hasStudy = () => !!(state.study && state.study.chapters.length);
function setLabel(setId) { return diagnosticLabel(setId, getSet(setId)?.title); }
function chapterBlurb(c) {
  if (c.pending) return `Coming with ${esc(c.setId)}`;
  return `Prepares for ${esc(setLabel(c.setId))}`;
}

/** Small "read the chapter" links on a set card. */
function studyLinksHTML(setId) {
  if (!hasStudy()) return '';
  const chs = chaptersForSet(state.study, setId);
  if (!chs.length) return '';
  return `<div class="small study-links" data-testid="set-study-links">📖 Study: ${chs.map((c) => `<a href="${esc(studyHash(c.id))}">${esc(chapterLabel(c.id))}</a>`).join(' · ')}</div>`;
}

/** "Read the chapter first" card shown above the setup options. */
function readFirstHTML(set) {
  if (!hasStudy()) return '';
  const chs = chaptersForSet(state.study, set.id);
  if (!chs.length) return '';
  const rd = getStudyState().read;
  const unread = chs.filter((c) => !rd[c.id]);
  const items = chs.map((c) => `<li><a href="${esc(studyHash(c.id))}">${esc(chapterLabel(c.id))} · ${esc(c.mainTitle)}</a> <span class="small muted">· ${c.estMinutes ? c.estMinutes + ' min' : ''}${rd[c.id] ? ' · ✓ read' : ''}</span></li>`).join('');
  if (!unread.length) {
    return `<div class="card readfirst done" data-testid="read-first" data-state="read"><div class="small muted">📖 Chapter read ✓</div><ul class="rf-list">${items}</ul></div>`;
  }
  const label = chs.length > 1 ? 'Read the chapters first' : 'Read the chapter first';
  return `<div class="card readfirst" data-testid="read-first" data-state="unread">
    <div class="rf-title">📖 ${label}</div>
    <p class="small muted" style="margin:4px 0 8px">The study notes explain the concepts this diagnostic tests. Reading first makes the score more useful.</p>
    <ul class="rf-list">${items}</ul>
    <div class="btn-row">
      <button class="btn primary" data-action="read-chapter" data-chapter-id="${esc(unread[0].id)}">Read chapter</button>
      <button class="btn" data-action="start-anyway">Start anyway</button>
    </div></div>`;
}

/** Link from a missed question to its chapter section (curated map, then heading-word match, then the chapter). */
function missedTarget(setId, qid) {
  if (!hasStudy()) return null;
  const set = getSet(setId);
  const q = set?.questions.find((x) => x.id === qid);
  if (!q) return null;
  const t = mapQuestionToStudy(state.study, state.studyMap, setId, q);
  const ch = t ? chapterById(state.study, t.chapterId) : null;
  return t && ch ? { ...t, chapter: ch } : null;
}
function missedStudyLinkHTML(setId, qid) {
  const t = missedTarget(setId, qid);
  if (!t) return '';
  const where = t.sectionHeading ? `${esc(chapterLabel(t.chapterId))} · ${esc(t.sectionHeading)}` : `${esc(chapterLabel(t.chapterId))} · ${esc(t.chapter.mainTitle)}`;
  return `<p class="study-link-row"><a class="study-link" data-testid="study-link" data-how="${t.how}" data-chapter-id="${esc(t.chapterId)}" href="${esc(studyHash(t.chapterId, t.sectionSlug))}">📖 ${t.sectionHeading ? 'Review in the chapter' : 'Review the chapter'}: ${where}</a></p>`;
}
function studyTheseHTML(set, rows) {
  if (!hasStudy()) return '';
  const groups = new Map();
  for (const r of rows.filter((x) => !x.isCorrect)) {
    const t = missedTarget(set.id, r.id);
    if (!t) continue;
    const key = t.chapterId + '/' + (t.sectionSlug || '');
    if (!groups.has(key)) groups.set(key, { t, n: 0 });
    groups.get(key).n++;
  }
  if (!groups.size) return '';
  const items = [...groups.values()].sort((a, b) => b.n - a.n).map(({ t, n }) => `<li><a href="${esc(studyHash(t.chapterId, t.sectionSlug))}">${esc(chapterLabel(t.chapterId))} · ${esc(t.sectionHeading || t.chapter.mainTitle)}</a> <span class="pill">${n} missed</span></li>`).join('');
  return `<div class="card" data-testid="study-these"><h2 style="margin-top:0">Study these sections</h2><ul class="rf-list">${items}</ul></div>`;
}

function viewStudyList() {
  const st = state.study;
  const rd = getStudyState().read;
  let html = `<h1>Study chapters</h1><p class="muted">Read the chapter before its diagnostic. Each one has the concepts, exam traps, California rules with citations, and a quick check.</p>`;
  if (!st || !st.chapters.length) {
    html += `<div class="notice" data-testid="study-unavailable">Study chapters aren't available right now. Practice tests still work.</div>`;
    return render(html);
  }
  html += `<ul class="set-list" data-testid="chapter-list">`;
  for (const c of st.chapters) {
    html += `<li class="card chapter-card" data-chapter-id="${esc(c.id)}" data-pending="${c.pending}">
      <div class="set-head">
        <div><div class="small muted">${esc(chapterLabel(c.id))} · ${chapterBlurb(c)}</div>
          <p class="set-title">${esc(c.mainTitle)}</p>
          ${c.subtitle ? `<div class="small muted">${esc(c.subtitle)}</div>` : ''}</div>
        ${c.estMinutes ? `<span class="pill count" data-testid="chapter-minutes">${c.estMinutes} min</span>` : ''}
      </div>
      <div class="pills">${c.pending ? '<span class="pill pending" data-testid="chapter-pending">Coming with ' + esc(c.setId) + '</span>' : ''}${rd[c.id] ? '<span class="pill good">✓ Read</span>' : ''}</div>
      <button class="btn primary block" data-action="open-chapter" data-chapter-id="${esc(c.id)}">${rd[c.id] ? 'Read again' : 'Read chapter'}</button>
    </li>`;
  }
  html += '</ul>';
  if (st.sourceNote) html += `<p class="small muted">${esc(st.sourceNote)}</p>`;
  render(html);
}

function viewStudy(chapterId, sectionSlug, opts = {}) {
  if (!chapterId) return viewStudyList();
  const st = state.study;
  const c = chapterById(st, chapterId);
  if (!c) {
    render(`<div class="notice error">That chapter wasn't found.</div><button class="btn" data-nav="study">All chapters</button>`);
    return;
  }
  const targetId = sectionSlug ? `${c.id}-${sectionSlug}` : null;
  // Same chapter already on screen (section link / TOC tap): just scroll.
  if (state.studyRendered === c.id && targetId && document.getElementById(targetId)) return scrollToStudy(targetId);
  const scrollY = window.scrollY;
  const rd = getStudyState().read;
  const idx = st.chapters.indexOf(c);
  const prev = st.chapters[idx - 1];
  const next = st.chapters[idx + 1];
  const set = getSet(c.setId);
  let notes = 0;
  const sections = c.sections.map((sec) => {
    const body = renderMarkdown(sec.body);
    notes += (body.match(/data-verify="1"/g) || []).length;
    return `<section class="study-section" id="${esc(sec.anchor)}" data-anchor="${esc(sec.slug)}">
      <h2>${esc(sec.heading)} <a class="anchor-link" href="${esc(studyHash(c.id, sec.slug))}" aria-label="Link to this section">#</a></h2>
      <div class="md">${body}</div></section>`;
  }).join('');
  const terms = c.keyTerms.length ? `<section class="study-section" id="${esc(c.id)}-key-terms" data-anchor="key-terms"><h2>Key terms</h2>
    <dl class="terms">${c.keyTerms.map((k) => `<div class="term"><dt>${renderInline(k.term)}</dt><dd>${renderInline(k.definition)}</dd></div>`).join('')}</dl></section>` : '';
  const traps = c.examTraps.length ? `<section class="study-section" id="${esc(c.id)}-exam-traps" data-anchor="exam-traps"><h2>Exam traps</h2>
    <ul class="traps" data-testid="exam-traps">${c.examTraps.map((t) => `<li><span class="trap-icon" aria-hidden="true">⚠</span><span>${renderInline(t)}</span></li>`).join('')}</ul></section>` : '';
  const ca = c.caSpecifics.length ? `<section class="study-section" id="${esc(c.id)}-ca-specifics" data-anchor="ca-specifics"><h2>California specifics</h2>
    <ul class="ca-list" data-testid="ca-specifics">${c.caSpecifics.map((k) => `<li><span>${renderInline(k.rule)}</span> ${k.citation ? `<span class="cite">${renderInline(k.citation, { verify: false })}</span>` : ''}</li>`).join('')}</ul></section>` : '';
  const qc = c.quickCheck.length ? `<section class="study-section" id="${esc(c.id)}-quick-check" data-anchor="quick-check"><h2>Quick check</h2>
    <p class="small muted">Try to answer before you tap. Tap a question to reveal the answer.</p>
    <div data-testid="quick-check">${c.quickCheck.map((k, i) => `<details class="qc"><summary><span class="qn">Q${i + 1}</span><span>${renderInline(k.q)}</span></summary><div class="qa"><strong>Answer:</strong> ${renderInline(k.a)}</div></details>`).join('')}</div></section>` : '';
  const toc = [...c.sections.map((x) => [x.slug, x.heading]), ...(c.keyTerms.length ? [['key-terms', 'Key terms']] : []), ...(c.examTraps.length ? [['exam-traps', 'Exam traps']] : []), ...(c.caSpecifics.length ? [['ca-specifics', 'California specifics']] : []), ...(c.quickCheck.length ? [['quick-check', 'Quick check']] : [])];
  const diagBtn = set && !c.pending ? `<button class="btn primary" data-action="pick-set" data-set-id="${esc(set.id)}">Take ${esc(setLabel(set.id))}</button>` : '';
  render(`
    ${state.studyReturn ? `<button class="linkbtn" data-action="study-back" style="padding-left:0">‹ Back to results</button>` : `<button class="linkbtn" data-nav="study" style="padding-left:0">‹ All chapters</button>`}
    <article class="chapter" data-testid="chapter" data-chapter-id="${esc(c.id)}">
      <div class="small muted">${esc(chapterLabel(c.id))} · ${c.estMinutes ? '~' + c.estMinutes + ' min · ' : ''}${chapterBlurb(c)}</div>
      <h1>${esc(c.mainTitle)}</h1>
      ${c.subtitle ? `<p class="muted">${esc(c.subtitle)}</p>` : ''}
      ${c.pending ? `<div class="notice info" data-testid="chapter-pending-note"><strong>Coming with ${esc(c.setId)}.</strong> The matching diagnostic isn't published yet. You can still read this chapter now as a standalone.</div>` : ''}
      ${notes ? `<div class="verify-legend" data-testid="verify-legend"><span class="verify-tag">${'Check against official source'}</span> Notes marked like this are points still being checked against the official California source. Treat the official text as the winner if they differ. (${notes} in this chapter)</div>` : ''}
      <details class="card toc" data-testid="toc"><summary>Jump to a section</summary>
        <ol>${toc.map(([slug, h]) => `<li><a href="${esc(studyHash(c.id, slug))}">${esc(h)}</a></li>`).join('')}</ol></details>
      ${sections}${terms}${traps}${ca}${qc}
      <div class="card chapter-end">
        <button class="btn ${rd[c.id] ? '' : 'primary'} block" data-action="toggle-read" data-chapter-id="${esc(c.id)}" aria-pressed="${!!rd[c.id]}">${rd[c.id] ? '✓ Marked as read (tap to undo)' : 'Mark chapter as read'}</button>
        <div class="btn-row" style="margin-top:10px">
          ${prev ? `<button class="btn" data-action="open-chapter" data-chapter-id="${esc(prev.id)}">‹ ${esc(chapterLabel(prev.id))}</button>` : ''}
          ${next ? `<button class="btn" data-action="open-chapter" data-chapter-id="${esc(next.id)}">${esc(chapterLabel(next.id))} ›</button>` : ''}
          ${diagBtn}
        </div>
      </div>
    </article>`);
  state.studyRendered = c.id;
  if (targetId) scrollToStudy(targetId);
  else if (opts.keepScroll) window.scrollTo(0, scrollY);
  else window.scrollTo(0, 0);
}
function scrollToStudy(id) {
  const el = document.getElementById(id);
  if (!el) return;
  document.querySelectorAll('.study-section.target').forEach((x) => x.classList.remove('target'));
  el.classList.add('target');
  el.scrollIntoView({ block: 'start' });
}

/* ---------- exam ---------- */
function questionCardHTML(attempt, set, i) {
  const q = set.questions[i];
  const r = attempt.responses[q.id];
  const order = attempt.orders[q.id];
  const choices = order.map((orig, di) => {
    const c = q.choices.find((x) => x.key === orig);
    const letter = LETTERS[di];
    return `<li><button type="button" class="choice" role="radio" aria-checked="${r.displayed === letter}" data-action="answer" data-qid="${esc(q.id)}" data-letter="${letter}">
      <span class="letter" aria-hidden="true">${letter}</span><span class="ctext">${esc(c ? c.text : '')}</span></button></li>`;
  }).join('');
  return `<section class="card qcard" id="q-${i}" data-qid="${esc(q.id)}" data-index="${i}">
    <div class="q-meta">
      <span class="q-number">Question ${i + 1} of ${set.questions.length}</span>
      <span class="pill">${esc(q.domain)}</span>
      ${q.caSpecific ? '<span class="pill ca">CA-specific</span>' : ''}
    </div>
    <p class="q-text">${esc(q.question)}</p>
    <ul class="choices" role="radiogroup" aria-label="Answer choices for question ${i + 1}">${choices}</ul>
    <div class="q-tools">
      <button type="button" class="toggle guess" aria-pressed="${!!r.guess}" data-action="guess" data-qid="${esc(q.id)}">? Guess</button>
      <button type="button" class="toggle flag" aria-pressed="${!!r.flagged}" data-action="flag" data-qid="${esc(q.id)}">⚑ Flag for review</button>
    </div>
  </section>`;
}

function navigatorHTML(attempt, set) {
  const items = set.questions.map((q, i) => {
    const r = attempt.responses[q.id];
    const marks = `${r.guess ? '?' : ''}${r.flagged ? '⚑' : ''}`;
    const cur = attempt.viewMode === 'single' && attempt.currentIndex === i;
    return `<button type="button" class="navq ${r.displayed ? 'answered' : ''} ${cur ? 'current' : ''}" data-action="jump" data-index="${i}" aria-label="Go to question ${i + 1}${r.displayed ? ', answered' : ''}${r.guess ? ', guess' : ''}${r.flagged ? ', flagged' : ''}">${i + 1}<span class="marks" aria-hidden="true">${marks}</span></button>`;
  }).join('');
  return `<details class="card navbox" id="navbox" ${attempt.navOpen ? 'open' : ''}>
    <summary>Question navigator</summary>
    <div class="navigator" data-testid="navigator">${items}</div>
    <p class="small muted" style="margin-top:8px">Highlighted = answered · ? = guess · ⚑ = flagged</p>
  </details>`;
}

function answeredCount(attempt, set) {
  return set.questions.filter((q) => attempt.responses[q.id]?.displayed).length;
}

function viewExam() {
  const attempt = state.current;
  if (!attempt || attempt.status !== 'in_progress') return go('#/');
  const set = getSet(attempt.setId);
  if (!set) {
    render(`<div class="notice error">The set for your in-progress attempt ("${esc(attempt.setId)}") is no longer in questions.json.</div><button class="btn" data-nav="home">Back to sets</button>`);
    return;
  }
  const n = set.questions.length;
  const answered = answeredCount(attempt, set);
  const single = attempt.viewMode === 'single';
  const idx = Math.min(Math.max(0, attempt.currentIndex || 0), n - 1);
  attempt.currentIndex = idx;

  let body = '';
  if (single) {
    body = questionCardHTML(attempt, set, idx) +
      `<div class="q-nav-row">
        <button class="btn" data-action="prev" ${idx === 0 ? 'disabled' : ''}>‹ Previous</button>
        <button class="btn" data-action="next" ${idx === n - 1 ? 'disabled' : ''}>Next ›</button>
      </div>`;
  } else {
    body = `<div class="list-mode">${set.questions.map((_, i) => questionCardHTML(attempt, set, i)).join('')}</div>`;
  }

  render(`
    <div class="exam-head">
      <div class="exam-title">${esc(set.title)}</div>
      <div class="exam-tools">
        ${attempt.timer.enabled ? `<span class="timer" id="timer" role="timer" aria-live="off" data-testid="timer">⏱ --:--</span>` : ''}
        <div class="segmented" role="group" aria-label="Layout">
          <button type="button" data-action="mode" data-view="single" aria-pressed="${single}">One</button>
          <button type="button" data-action="mode" data-view="list" aria-pressed="${!single}">List</button>
        </div>
      </div>
    </div>
    <div class="progress" aria-hidden="true"><span style="width:${n ? (answered / n) * 100 : 0}%"></span></div>
    ${body}
    ${navigatorHTML(attempt, set)}
  `);
  const bar = document.createElement('div');
  bar.className = 'bottombar';
  bar.innerHTML = `<div class="bottombar-inner"><span class="status" data-testid="answered-status">${answered} of ${n} answered</span>
    <button class="btn primary" data-action="submit">Submit</button></div>`;
  document.body.appendChild(bar);
  document.body.classList.add('has-bottombar');
  if (attempt.timer.enabled) startTimerLoop();
}

/* ---------- timer ---------- */
let timerHandle = null;
function stopTimerLoop() { if (timerHandle) { clearInterval(timerHandle); timerHandle = null; } }
function tickTimer() {
  const a = state.current;
  const el = document.getElementById('timer');
  if (!a || a.status !== 'in_progress' || !a.timer.enabled) return stopTimerLoop();
  const rem = remainingSeconds(a);
  if (el) { el.textContent = `⏱ ${formatClock(rem)}`; el.classList.toggle('low', rem <= 300); }
  if (rem <= 0) { stopTimerLoop(); finalize('time_up'); }
}
function startTimerLoop() { stopTimerLoop(); tickTimer(); timerHandle = setInterval(tickTimer, 1000); }

/* ---------- submit ---------- */
function confirmDialog(message, okLabel = 'Submit') {
  return new Promise((resolve) => {
    const dlg = document.createElement('dialog');
    dlg.className = 'modal';
    dlg.innerHTML = `<p>${esc(message)}</p><div class="btn-row"><button class="btn" value="cancel" data-c="no">Keep working</button><button class="btn primary" data-c="yes">${esc(okLabel)}</button></div>`;
    document.body.appendChild(dlg);
    const done = (v) => { dlg.close(); dlg.remove(); resolve(v); };
    dlg.addEventListener('click', (e) => { const b = e.target.closest('[data-c]'); if (b) done(b.dataset.c === 'yes'); });
    dlg.addEventListener('cancel', (e) => { e.preventDefault(); done(false); });
    if (typeof dlg.showModal === 'function') dlg.showModal(); else done(window.confirm(message));
  });
}

async function requestSubmit() {
  const a = state.current;
  const set = getSet(a.setId);
  const unanswered = set.questions.length - answeredCount(a, set);
  if (unanswered > 0) {
    const ok = await confirmDialog(`You have ${unanswered} unanswered question${unanswered === 1 ? '' : 's'}. Submit anyway? Unanswered questions count as wrong.`, 'Submit anyway');
    if (!ok) return;
  }
  finalize('user');
}

function finalize(reason) {
  const a = state.current;
  if (!a || a.status === 'submitted') return;
  document.querySelectorAll('dialog.modal').forEach((d) => d.remove());
  submitAttempt(a, reason);
  const h = getHistory();
  h.push(a);
  saveHistory(h);
  state.current = null;
  writeJSON(KEY_CURRENT, null);
  state.filter = 'all';
  go(`#/results/${encodeURIComponent(a.attemptId)}`);
  trySave(a);
}

/* ---------- background result saving ---------- */
const saveStatus = {}; // attemptId -> 'saving' | 'saved' | 'failed'
function saveStatusHTML(attemptId) {
  if (!isConfigured()) return '';
  const st = saveStatus[attemptId] || (isSaved(attemptId) ? 'saved' : queuedIds().includes(attemptId) ? 'failed' : null);
  if (!st) return '';
  if (st === 'saving') return '<div class="small muted" data-testid="save-status" data-state="saving">Saving to your results log…</div>';
  if (st === 'saved') return '<div class="small muted" data-testid="save-status" data-state="saved">Saved to your results log</div>';
  return `<div class="small muted" data-testid="save-status" data-state="failed">Couldn't save, use Export as a backup. <button type="button" class="linkbtn" data-action="retry-save" data-attempt="${esc(attemptId)}">Retry</button></div>`;
}
function paintSaveStatus(attemptId) {
  const el = document.querySelector('[data-save-slot]');
  if (el && el.dataset.saveSlot === attemptId) el.innerHTML = saveStatusHTML(attemptId);
}
async function trySave(a) {
  if (!isConfigured()) return;
  const set = getSet(a.setId);
  const payload = buildResultPayload(a, set, { userAgent: navigator.userAgent });
  if (!payload) return;
  saveStatus[a.attemptId] = 'saving';
  paintSaveStatus(a.attemptId);
  const r = await saveNow(payload);
  saveStatus[a.attemptId] = r.ok ? 'saved' : 'failed';
  paintSaveStatus(a.attemptId);
}

/* ---------- results ---------- */
function findAttempt(id) {
  return getHistory().find((a) => a.attemptId === id) || null;
}

function reviewCardHTML(row, setId) {
  const choices = row.displayedChoices.map((c) => {
    const cls = c.isCorrect ? 'correct' : (c.isSelected ? 'wrongsel' : '');
    const tags = [];
    if (c.isSelected) tags.push('<span class="tag you">Your answer</span>');
    if (c.isCorrect) tags.push('<span class="tag ok">Correct answer</span>');
    return `<li class="rchoice ${cls}" data-displayed="${c.displayed}" data-original="${c.original}">
      <span class="letter" aria-hidden="true">${c.displayed}</span>
      <div><div>${esc(c.text)}</div>${tags.length ? `<div class="tags">${tags.join('')}</div>` : ''}</div></li>`;
  }).join('');
  const why = row.displayedChoices.filter((c) => !c.isCorrect && c.whyWrong)
    .map((c) => `<li><strong>${c.displayed}.</strong> ${esc(c.whyWrong)}</li>`).join('');
  const statusPill = !row.answered ? '<span class="pill">Unanswered</span>'
    : row.isCorrect ? '<span class="pill good">Correct</span>' : '<span class="pill bad">Wrong</span>';
  const your = row.answered
    ? `<strong>${esc(row.selected.displayedLetter)}.</strong> ${esc(row.selected.text)}`
    : '<em>No answer</em>';
  return `<section class="card review" data-qid="${esc(row.id)}" data-correct="${row.isCorrect}" data-guess="${row.guess}" data-flagged="${row.flagged}" data-answered="${row.answered}">
    <div class="q-meta">
      <span class="q-number">Question ${row.index + 1}</span>
      <span class="pill">${esc(row.domain)}</span>
      ${statusPill}
      ${row.guess ? '<span class="pill guess">? Guess</span>' : ''}
      ${row.flagged ? '<span class="pill flag">⚑ Flagged</span>' : ''}
    </div>
    <p class="q-text">${esc(row.question)}</p>
    <ul class="rchoices">${choices}</ul>
    <p><span class="muted">Your answer:</span> ${your}</p>
    <p><span class="muted">Correct answer:</span> <strong>${esc(row.correct.displayedLetter)}.</strong> ${esc(row.correct.text)}</p>
    ${row.explanation ? `<div class="expl"><strong>Explanation:</strong> ${esc(row.explanation)}</div>` : ''}
    ${row.isCorrect ? '' : missedStudyLinkHTML(setId, row.id)}
    ${why ? `<div class="expl"><strong>Why the other choices are wrong:</strong><ul class="why">${why}</ul></div>` : ''}
  </section>`;
}

function filterRows(rows, filter) {
  switch (filter) {
    case 'wrong': return rows.filter((r) => !r.isCorrect);
    case 'guessed': return rows.filter((r) => r.guess);
    case 'flagged': return rows.filter((r) => r.flagged);
    default: return rows;
  }
}

function viewResults(attemptId) {
  const a = findAttempt(attemptId);
  if (!a) return go('#/history');
  const set = getSet(a.setId);
  if (!set) {
    render(`<div class="notice error">The set "${esc(a.setId)}" for this attempt is not in the current questions.json, so it can't be graded.</div><button class="btn" data-nav="history">Back to history</button>`);
    return;
  }
  const { rows, summary: s } = gradeAttempt(a, set);
  state.reviewAttemptId = attemptId;
  const reason = a.submitReason === 'time_up' ? '<div class="notice banner-time">Time ran out — submitted automatically.</div>' : '';
  const f = state.filter;
  const shown = filterRows(rows, f);
  const chips = [
    ['all', `All (${rows.length})`],
    ['wrong', `Wrong (${rows.filter((r) => !r.isCorrect).length})`],
    ['guessed', `Guessed (${rows.filter((r) => r.guess).length})`],
    ['flagged', `Flagged (${rows.filter((r) => r.flagged).length})`],
  ].map(([k, l]) => `<button type="button" class="chip" data-action="filter" data-filter="${k}" aria-pressed="${f === k}">${l}</button>`).join('');

  render(`
    ${reason}
    <div class="card score-hero" data-testid="score-hero">
      <div class="small muted">${esc(a.setTitle)}</div>
      <div class="score-big" data-testid="score">${s.correct}/${s.total}</div>
      <div class="score-sub" data-testid="percent">${s.percent}%</div>
      <div class="small muted">Submitted ${esc(fmtDate(a.submittedAt))} · time ${esc(fmtDuration(s.durationSeconds))}</div>
      <div data-save-slot="${esc(a.attemptId)}">${saveStatusHTML(a.attemptId)}</div>
    </div>
    <div class="stats" data-testid="stats">
      <div class="stat"><div class="v" data-stat="guessed">${s.guessed}</div><div class="l">Guessed (${s.guessedCorrect} right)</div></div>
      <div class="stat"><div class="v" data-stat="wrongConfident">${s.wrongConfident}</div><div class="l">Wrong while confident</div></div>
      <div class="stat"><div class="v" data-stat="unanswered">${s.unanswered}</div><div class="l">Unanswered</div></div>
      <div class="stat"><div class="v" data-stat="flagged">${s.flagged}</div><div class="l">Flagged</div></div>
    </div>
    <div class="card">
      <h2 style="margin-top:0">Score by domain</h2>
      <table class="domains" data-testid="domains"><thead><tr><th>Domain</th><th class="num">Score</th><th class="num">%</th></tr></thead><tbody>
      ${s.byDomain.map((d) => `<tr data-domain="${esc(d.domain)}"><td>${esc(d.domain)}<div class="bar"><span style="width:${d.percent}%"></span></div></td><td class="num">${d.correct}/${d.total}</td><td class="num">${d.percent}%</td></tr>`).join('')}
      </tbody></table>
    </div>
    ${studyTheseHTML(set, rows)}
    <div class="btn-row">
      <button class="btn" data-action="export-one" data-attempt="${esc(a.attemptId)}">Export results JSON</button>
      <button class="btn" data-action="retake" data-set-id="${esc(a.setId)}">Retake set</button>
      <button class="btn" data-nav="history">History</button>
    </div>
    <h2>Review</h2>
    <div class="filters" role="group" aria-label="Filter questions">${chips}</div>
    <div id="review-list" data-testid="review-list">${shown.length ? shown.map((r) => reviewCardHTML(r, a.setId)).join('') : '<p class="muted">No questions match this filter.</p>'}</div>
  `);
}

/* ---------- history ---------- */
function viewHistory() {
  const h = getHistory().slice().reverse();
  let html = `<h1>Attempt history</h1>`;
  if (!h.length) {
    html += `<p class="muted">No submitted attempts yet.</p><button class="btn" data-nav="home">Pick a set</button>`;
    return render(html);
  }
  html += `<div class="btn-row" style="margin-bottom:14px"><button class="btn primary" data-action="export-all">Export all results JSON</button></div><ul class="hist-list" data-testid="history-list">`;
  for (const a of h) {
    const set = getSet(a.setId);
    const s = set ? gradeAttempt(a, set).summary : null;
    html += `<li class="card hist-item" data-attempt="${esc(a.attemptId)}">
      <div><p class="set-title">${esc(a.setTitle)}</p>
        <div class="small muted">${esc(fmtDate(a.submittedAt))}${s ? ` · guessed ${s.guessed} (${s.guessedCorrect} right) · confident wrong ${s.wrongConfident}` : ' · set missing'}</div></div>
      <div style="text-align:right">
        <div class="hist-score">${s ? `${s.correct}/${s.total}` : '—'}</div>
        <button class="btn" data-action="open-attempt" data-attempt="${esc(a.attemptId)}">Review</button>
      </div></li>`;
  }
  html += `</ul>`;
  render(html);
}

function renderLoadError() {
  render(`<div class="notice error"><strong>Couldn't load questions.</strong><br>${esc(state.loadError)}</div>
    <button class="btn" onclick="location.reload()">Retry</button>`);
}

/* ---------- export ---------- */
function downloadJSON(obj, filename) {
  const blob = new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename; a.rel = 'noopener';
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
function exportStamp() { return new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19); }

/* ---------- events ---------- */
document.addEventListener('click', async (e) => {
  const nav = e.target.closest('[data-nav]');
  if (nav) { e.preventDefault(); return go(`#/${nav.dataset.nav === 'home' ? '' : nav.dataset.nav}`); }
  const brand = e.target.closest('#brand');
  if (brand) { e.preventDefault(); return go('#/'); }

  const sl = e.target.closest('a.study-link');
  if (sl && location.hash.startsWith('#/results')) state.studyReturn = location.hash;
  const b = e.target.closest('[data-action]');
  if (!b || b.tagName === 'INPUT') return;
  const act = b.dataset.action;
  const a = state.current;

  switch (act) {
    case 'pick-set': return go(`#/setup/${encodeURIComponent(b.dataset.setId)}`);
    case 'open-chapter': return go(`#/study/${encodeURIComponent(b.dataset.chapterId)}`);
    case 'read-chapter': return go(`#/study/${encodeURIComponent(b.dataset.chapterId)}`);
    case 'start-anyway': return startAttempt();
    case 'toggle-read': {
      const st = getStudyState();
      if (st.read[b.dataset.chapterId]) delete st.read[b.dataset.chapterId]; else st.read[b.dataset.chapterId] = new Date().toISOString();
      writeJSON(KEY_STUDY, st);
      return viewStudy(b.dataset.chapterId, null, { keepScroll: true });
    }
    case 'resume': return go('#/exam');
    case 'discard': {
      const ok = await confirmDialog('Discard the unfinished attempt?', 'Discard');
      if (ok) { state.current = null; writeJSON(KEY_CURRENT, null); route(); }
      return;
    }
    case 'setup-view':
      state.setup.viewMode = b.dataset.view;
      document.querySelectorAll('[data-action="setup-view"]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
      return;
    case 'begin': return startAttempt();
    case 'answer': {
      if (!a) return;
      const r = a.responses[b.dataset.qid];
      r.displayed = r.displayed === b.dataset.letter ? null : b.dataset.letter;
      saveCurrent();
      refreshExam(b.dataset.qid);
      return;
    }
    case 'guess': case 'flag': {
      if (!a) return;
      const r = a.responses[b.dataset.qid];
      const k = act === 'guess' ? 'guess' : 'flagged';
      r[k] = !r[k];
      saveCurrent();
      refreshExam(b.dataset.qid);
      return;
    }
    case 'prev': if (a) { a.currentIndex = Math.max(0, a.currentIndex - 1); saveCurrent(); viewExam(); window.scrollTo(0, 0); } return;
    case 'next': if (a) { const set = getSet(a.setId); a.currentIndex = Math.min(set.questions.length - 1, a.currentIndex + 1); saveCurrent(); viewExam(); window.scrollTo(0, 0); } return;
    case 'jump': {
      if (!a) return;
      const i = Number(b.dataset.index);
      if (a.viewMode === 'single') { a.currentIndex = i; saveCurrent(); viewExam(); window.scrollTo(0, 0); }
      else { document.getElementById(`q-${i}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' }); }
      return;
    }
    case 'mode': if (a) { a.viewMode = b.dataset.view; saveCurrent(); viewExam(); } return;
    case 'submit': if (a) return requestSubmit(); return;
    case 'study-back': { const h = state.studyReturn; state.studyReturn = null; return go(h || '#/'); }
    case 'filter': state.filter = b.dataset.filter; return viewResults(state.reviewAttemptId);
    case 'open-attempt': state.filter = 'all'; return go(`#/results/${encodeURIComponent(b.dataset.attempt)}`);
    case 'retake': return go(`#/setup/${encodeURIComponent(b.dataset.setId)}`);
    case 'retry-save': {
      const att = findAttempt(b.dataset.attempt);
      if (att) trySave(att);
      return;
    }
    case 'export-one': {
      const att = findAttempt(b.dataset.attempt);
      if (att) downloadJSON(buildExport([att], state.data), `practice-results-${att.setId}-${exportStamp()}.json`);
      return;
    }
    case 'export-all':
      downloadJSON(buildExport(getHistory(), state.data), `practice-results-all-${exportStamp()}.json`);
      return;
  }
});

document.addEventListener('change', (e) => {
  const el = e.target.closest('[data-action]');
  if (!el || !state.setup) return;
  if (el.dataset.action === 'setup-shuffle') state.setup.shuffle = el.checked;
  if (el.dataset.action === 'setup-timer') {
    state.setup.timerEnabled = el.checked;
    const row = document.getElementById('timer-minutes-row');
    if (row) row.hidden = !el.checked;
  }
  if (el.dataset.action === 'setup-minutes') {
    const v = Number(el.value);
    state.setup.minutes = Number.isFinite(v) && v > 0 ? v : 1;
    el.value = state.setup.minutes;
  }
});

document.addEventListener('toggle', (e) => {
  if (e.target.id === 'navbox' && state.current) { state.current.navOpen = e.target.open; saveCurrent(); }
}, true);

/** Re-render just what changed in the exam (keeps scroll position in list mode). */
function refreshExam(qid) {
  const a = state.current;
  const set = getSet(a.setId);
  const q = set.questions.find((x) => x.id === qid);
  const r = a.responses[qid];
  const card = [...document.querySelectorAll('.qcard')].find((c) => c.dataset.qid === qid);
  if (card) {
    card.querySelectorAll('.choice').forEach((c) => c.setAttribute('aria-checked', String(c.dataset.letter === r.displayed)));
    card.querySelector('[data-action="guess"]').setAttribute('aria-pressed', String(!!r.guess));
    card.querySelector('[data-action="flag"]').setAttribute('aria-pressed', String(!!r.flagged));
  }
  const i = set.questions.indexOf(q);
  const nav = document.querySelectorAll('.navigator .navq')[i];
  if (nav) {
    nav.classList.toggle('answered', !!r.displayed);
    nav.querySelector('.marks').textContent = `${r.guess ? '?' : ''}${r.flagged ? '⚑' : ''}`;
  }
  const st = document.querySelector('[data-testid="answered-status"]');
  const n = set.questions.length;
  const ans = answeredCount(a, set);
  if (st) st.textContent = `${ans} of ${n} answered`;
  const prog = document.querySelector('.progress > span');
  if (prog) prog.style.width = `${n ? (ans / n) * 100 : 0}%`;
}

window.addEventListener('hashchange', route);
document.addEventListener('visibilitychange', () => { if (!document.hidden && timerHandle) tickTimer(); });

/* ---------- boot ---------- */
async function loadJSON(url) {
  try {
    const res = await fetch(url, { cache: 'no-cache' });
    return res.ok ? await res.json() : null;
  } catch { return null; }
}

async function boot() {
  // Study chapters are optional: if they fail to load, the practice tests still work.
  const studyP = Promise.all([loadJSON(STUDY_URL), loadJSON(STUDY_MAP_URL)]).catch(() => [null, null]);
  try {
    const res = await fetch(DATA_URL, { cache: 'no-cache' });
    if (!res.ok) throw new Error(`HTTP ${res.status} loading ${DATA_URL}`);
    const raw = await res.json();
    state.data = normalizeData(raw);
  } catch (err) {
    state.loadError = String(err && err.message ? err.message : err);
  }
  const [studyRaw, mapRaw] = await studyP;
  if (studyRaw) state.study = normalizeStudy(studyRaw);
  if (mapRaw && typeof mapRaw === 'object') state.studyMap = mapRaw;
  if (state.data) {
    document.getElementById('source-note').textContent = state.data.sourceNote || '';
    const cur = readJSON(KEY_CURRENT);
    if (cur && cur.status === 'in_progress' && cur.responses && cur.orders) state.current = cur;
  }
  // Debug/testing hook (read-only snapshot of state; no network).
  window.__practice = { state, gradeAttempt, mapQuestionToStudy };
  route();
  // Retry any saves that failed earlier (deduped by client_attempt_id).
  if (state.data && isConfigured()) flushQueue().catch(() => {});
}
boot();
