// End-to-end browser test in headless Chrome at an iPhone-sized viewport (390x844).
// Usage: SITE_URL=http://127.0.0.1:8765/ca-pc-exam-prep/ node tests/e2e.mjs
// puppeteer-core is resolved from PUPPETEER_CORE (path or package) or the package name.
import { createRequire } from 'node:module';
import { readFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ppPath = process.env.PUPPETEER_CORE ? require.resolve(process.env.PUPPETEER_CORE) : 'puppeteer-core';
const puppeteer = (await import(ppPath.startsWith('/') ? 'file://' + ppPath : ppPath)).default;
const here = dirname(fileURLToPath(import.meta.url));
const SITE = process.env.SITE_URL || 'http://127.0.0.1:8765/ca-pc-exam-prep/';
const SHOTS = process.env.SHOTS_DIR || '/workspace/license-iq-site-shots';
const SHOT_PREFIX = process.env.SHOT_PREFIX || '';
const CHROME = process.env.CHROME_PATH || '/usr/bin/google-chrome';
const LETTERS = ['A', 'B', 'C', 'D'];
mkdirSync(SHOTS, { recursive: true });

const cfgSrc = readFileSync(join(here, '..', 'js', 'config.mjs'), 'utf8');
const SB_URL = (cfgSrc.match(/SUPABASE_URL\s*=\s*'([^']*)'/) || [])[1] || '';
const SB_HOST = SB_URL ? new URL(SB_URL).hostname : null;
// SAFE BY DEFAULT: the Supabase endpoint is faked so no row is ever written to the live results table.
// Only E2E_LIVE_SAVE=1 (deliberate, against a throwaway project) sends the real save request.
const STUB_SAVE = process.env.E2E_LIVE_SAVE !== '1';
const bank = JSON.parse(readFileSync(join(here, '..', 'data', 'questions.json'), 'utf8'));
const set = bank.sets[0];

let failures = 0;
const check = (cond, msg) => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${msg}`); if (!cond) failures++; };

const browser = await puppeteer.launch({
  executablePath: CHROME, headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
});
const page = await browser.newPage();
await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
const consoleErrors = [];
page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
page.on('pageerror', (e) => consoleErrors.push(`pageerror: ${e.message}`));
page.on('requestfailed', (r) => {
  // Chrome reports ERR_ABORTED on an empty-body 201 from PostgREST (return=minimal) even though the
  // response arrived and the fetch resolved; ignore only when a 2xx response was actually received.
  const resp = r.response();
  if (resp && resp.status() >= 200 && resp.status() < 300 && r.method() === 'POST') return;
  consoleErrors.push(`requestfailed: ${r.method()} ${r.url()} ${r.failure()?.errorText}`);
});
const badResponses = [];
page.on('response', (r) => { if (r.status() >= 400) badResponses.push(`${r.status()} ${r.url()}`); });

const saveReqs = []; // observed POSTs to the results table
page.on('request', (r) => { if (SB_HOST && r.url().startsWith(`${SB_URL}/rest/v1/practice_results`) && r.method() === 'POST') saveReqs.push({ headers: r.headers(), body: r.postData(), status: null }); });
page.on('response', (r) => { const q = saveReqs.find((x) => x.status === null && r.url().startsWith(`${SB_URL}/rest/v1/practice_results`) && r.request().method() === 'POST'); if (q) q.status = r.status(); });
if (STUB_SAVE && SB_HOST) {
  await page.setRequestInterception(true);
  page.on('request', (r) => {
    if (!r.url().startsWith(SB_URL)) return r.continue();
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'POST,OPTIONS' };
    if (r.method() === 'OPTIONS') return r.respond({ status: 204, headers: cors });
    return r.respond({ status: 201, headers: cors, contentType: 'text/plain', body: ' ' });
  });
}
const externalRequests = [];
page.on('request', (r) => { const u = new URL(r.url()); if (!['127.0.0.1', 'localhost', 'tannercrypto.github.io', SB_HOST].includes(u.hostname) && !u.protocol.startsWith('data')) externalRequests.push(r.url()); });

// Plan: for each question, what to answer and which toggles.
// pick: 'correct' | 'wrong' | 'unanswered'
const plan = {};
set.questions.forEach((q, i) => { plan[q.id] = { pick: 'correct' }; });
plan[set.questions[2].id] = { pick: 'wrong', guess: true };          // Q3 wrong, guessed
plan[set.questions[6].id] = { pick: 'wrong' };                        // Q7 wrong, confident
plan[set.questions[4].id] = { pick: 'correct', guess: true };         // Q5 right, guessed
plan[set.questions[9].id] = { pick: 'correct', flagged: true };       // Q10 flagged
plan[set.questions[11].id] = { pick: 'wrong', flagged: true };        // Q12 wrong, flagged, confident

try {
  await page.goto(SITE, { waitUntil: 'networkidle0' });
  await page.waitForSelector('[data-testid="set-list"] li');
  const title = await page.title();
  check(/CA P&C Exam Practice/.test(title), `page title: ${title}`);
  const setCards = await page.$$eval('[data-testid="set-list"] li', (els) => els.map((e) => ({
    id: e.dataset.setId, title: e.querySelector('.set-title').textContent.trim(), count: e.querySelector('[data-testid="set-count"]').textContent.trim(),
  })));
  check(setCards.length === bank.sets.length, `set picker lists ${setCards.length} set(s) (bank has ${bank.sets.length})`);
  check(setCards[0].count.startsWith(String(set.questions.length)), `set "${setCards[0].title}" shows "${setCards[0].count}"`);
  await page.screenshot({ path: join(SHOTS, `${SHOT_PREFIX}01-set-picker.png`), fullPage: true });

  // pick set -> setup
  await page.click(`[data-action="pick-set"][data-set-id="${set.id}"]`);
  await page.waitForSelector('[data-testid="setup"]');
  await page.click('[data-action="begin"]');
  await page.waitForSelector('.qcard');

  const attempt = await page.evaluate(() => window.__practice.state.current);
  const shuffledCount = set.questions.filter((q) => attempt.orders[q.id].join('') !== 'ABCD').length;
  check(shuffledCount > 0, `answer choices shuffled on this attempt (${shuffledCount}/${set.questions.length} questions reordered)`);

  // Screenshot a question (Q1)
  await page.screenshot({ path: join(SHOTS, `${SHOT_PREFIX}02-question.png`) });

  // exam mode: no feedback before submit (no correctness classes/pills)
  const preFeedback = await page.$$eval('.correct, .wrongsel, .pill.good, .pill.bad, .expl', (e) => e.length);
  check(preFeedback === 0, 'no correctness feedback shown before submit');

  const expected = { correct: 0, guessed: 0, guessedCorrect: 0, wrongConfident: 0, flagged: 0, domains: {} };
  const n = set.questions.length;
  for (let i = 0; i < n; i++) {
    const q = set.questions[i];
    const p = plan[q.id];
    // make sure we are on this question in single mode
    if (i > 0) await page.click('[data-action="next"]');
    await page.waitForSelector(`.qcard[data-qid="${q.id}"]`);
    // verify displayed letters/order match the stored order
    const displayed = await page.$$eval(`.qcard[data-qid="${q.id}"] .choice`, (els) => els.map((e) => ({
      letter: e.querySelector('.letter').textContent.trim(), text: e.querySelector('.ctext').textContent.trim(),
    })));
    const order = attempt.orders[q.id];
    const orderOk = displayed.every((d, di) => d.letter === LETTERS[di] && d.text === q.choices[order[di]]);
    if (!orderOk) check(false, `Q${i + 1} displayed choices match stored shuffle order`);

    let chosenOriginal = null;
    if (p.pick !== 'unanswered') {
      chosenOriginal = p.pick === 'correct' ? q.answer : LETTERS.find((l) => l !== q.answer);
      const di = order.indexOf(chosenOriginal);
      await page.click(`.qcard[data-qid="${q.id}"] .choice[data-letter="${LETTERS[di]}"]`);
      const checked = await page.$eval(`.qcard[data-qid="${q.id}"] .choice[data-letter="${LETTERS[di]}"]`, (e) => e.getAttribute('aria-checked'));
      if (checked !== 'true') check(false, `Q${i + 1} choice ${LETTERS[di]} marked selected`);
    }
    if (p.guess) await page.click(`.qcard[data-qid="${q.id}"] [data-action="guess"]`);
    if (p.flagged) await page.click(`.qcard[data-qid="${q.id}"] [data-action="flag"]`);

    const ok = chosenOriginal === q.answer;
    expected.domains[q.domain] ||= { correct: 0, total: 0 };
    expected.domains[q.domain].total++;
    if (ok) { expected.correct++; expected.domains[q.domain].correct++; }
    if (p.guess) { expected.guessed++; if (ok) expected.guessedCorrect++; }
    if (chosenOriginal && !ok && !p.guess) expected.wrongConfident++;
    if (p.flagged) expected.flagged++;
  }

  // exercise prev/next and the question navigator
  await page.click('[data-action="prev"]');
  const afterPrev = await page.$eval('.qcard', (e) => e.dataset.index);
  check(afterPrev === String(n - 2), `Previous moves to question index ${afterPrev} (expected ${n - 2})`);
  await page.evaluate(() => { const d = document.getElementById('navbox'); if (!d.open) d.open = true; });
  await page.$eval('.navigator .navq[data-index="4"]', (e) => e.scrollIntoView({ block: 'center' }));
  await page.click('.navigator .navq[data-index="4"]');
  const afterJump = await page.$eval('.qcard', (e) => e.dataset.index);
  check(afterJump === '4', `navigator jumps to question index ${afterJump} (expected 4)`);
  await page.evaluate(() => { const d = document.getElementById('navbox'); if (!d.open) d.open = true; });
  await page.$eval('.navigator .navq[data-index="' + (n - 1) + '"]', (e) => e.scrollIntoView({ block: 'center' }));
  await page.click('.navigator .navq[data-index="' + (n - 1) + '"]');
  const status = await page.$eval('[data-testid="answered-status"]', (e) => e.textContent);
  check(status === `${n} of ${n} answered`, `bottom bar status: "${status}"`);

  await page.click('[data-action="submit"]');
  await page.waitForSelector('[data-testid="score-hero"]');
  const score = await page.$eval('[data-testid="score"]', (e) => e.textContent.trim());
  const percent = await page.$eval('[data-testid="percent"]', (e) => e.textContent.trim());
  check(score === `${expected.correct}/${n}`, `overall score shown "${score}", expected ${expected.correct}/${n}`);
  const expPct = Math.round((expected.correct / n) * 1000) / 10;
  check(percent === `${expPct}%`, `percent shown "${percent}", expected ${expPct}%`);
  const stats = await page.$$eval('[data-stat]', (els) => Object.fromEntries(els.map((e) => [e.dataset.stat, Number(e.textContent)])));
  check(stats.guessed === expected.guessed, `guessed = ${stats.guessed}, expected ${expected.guessed}`);
  const guessedLabel = await page.$eval('[data-stat="guessed"] + .l', (e) => e.textContent);
  check(guessedLabel.includes(`(${expected.guessedCorrect} right)`), `guessed label "${guessedLabel}", expected (${expected.guessedCorrect} right)`);
  check(stats.wrongConfident === expected.wrongConfident, `wrong while confident = ${stats.wrongConfident}, expected ${expected.wrongConfident}`);
  check(stats.flagged === expected.flagged, `flagged = ${stats.flagged}, expected ${expected.flagged}`);

  if (SB_HOST) {
    await page.waitForSelector('[data-testid="save-status"][data-state="saved"]', { timeout: 15000 }).catch(() => {});
    const st = await page.$eval('[data-testid="save-status"]', (e) => e.textContent.trim()).catch(() => 'missing');
    check(st === 'Saved to your results log', `save status shows "${st}"`);
    check(saveReqs.length === 1, `exactly one save request observed (${saveReqs.length})`);
    const sr = saveReqs[0];
    if (sr) {
      check(sr.status === 201, `save request returned HTTP ${sr.status} (expected 201)${STUB_SAVE ? ' [stubbed]' : ''}`);
      check(sr.headers['prefer'] === 'return=minimal', 'save uses Prefer: return=minimal (no SELECT needed)');
      check(!!sr.headers['apikey'] && !/service_role|sb_secret_/.test(JSON.stringify(sr.headers)), 'save sends an apikey and no service/secret key');
      const body = JSON.parse(sr.body);
      check(body.client_attempt_id === attempt.attemptId, `payload client_attempt_id = ${body.client_attempt_id}`);
      check(body.score_correct === expected.correct && body.score_total === n, `payload score ${body.score_correct}/${body.score_total}`);
      check(body.guessed_count === expected.guessed && body.guessed_correct === expected.guessedCorrect && body.flagged_count === expected.flagged, 'payload guessed/flagged counts match');
      check(Array.isArray(body.answers) && body.answers.length === n, `payload has ${body.answers?.length} per-question answers`);
      const mapOk = set.questions.every((q, i) => { const a = body.answers[i]; return a.question_id === q.id && a.correct_answer === q.answer && a.is_correct === (a.selected === q.answer); });
      check(mapOk, 'payload answers use ORIGINAL letters (correct_answer matches the bank, is_correct consistent)');
      const dOk = body.domain_scores.every((d) => expected.domains[d.domain] && expected.domains[d.domain].correct === d.correct && expected.domains[d.domain].total === d.total);
      check(dOk, 'payload per-domain scores match');
    }
  }

  const domains = await page.$$eval('[data-testid="domains"] tbody tr', (els) => Object.fromEntries(els.map((e) => [e.dataset.domain, e.querySelectorAll('td')[1].textContent.trim()])));
  for (const [d, v] of Object.entries(expected.domains)) {
    check(domains[d] === `${v.correct}/${v.total}`, `domain "${d}" = ${domains[d]}, expected ${v.correct}/${v.total}`);
  }

  // review cards: verify per-question displayed letters vs original keys
  const reviews = await page.$$eval('.review', (els) => els.map((e) => ({
    qid: e.dataset.qid, correct: e.dataset.correct === 'true',
    choices: [...e.querySelectorAll('.rchoice')].map((c) => ({ displayed: c.dataset.displayed, original: c.dataset.original, text: c.children[1].firstElementChild.textContent.trim() })),
  })));
  check(reviews.length === n, `review lists ${reviews.length} questions`);
  let reviewOk = true;
  for (const rv of reviews) {
    const q = set.questions.find((x) => x.id === rv.qid);
    const order = attempt.orders[q.id];
    const p = plan[q.id];
    const expCorrect = p.pick === 'correct';
    if (rv.correct !== expCorrect) { reviewOk = false; console.log(`   review mismatch ${rv.qid}: shown correct=${rv.correct}, expected ${expCorrect}`); }
    rv.choices.forEach((c, di) => { if (c.displayed !== LETTERS[di] || c.original !== order[di] || c.text !== q.choices[order[di]]) reviewOk = false; });
  }
  check(reviewOk, 'every review card shows displayed A-D letters mapped to the correct original choices');

  // filters
  for (const [f, exp] of [['wrong', n - expected.correct], ['guessed', expected.guessed], ['flagged', expected.flagged], ['all', n]]) {
    await page.click(`[data-action="filter"][data-filter="${f}"]`);
    const cnt = await page.$$eval('#review-list .review', (e) => e.length);
    check(cnt === exp, `filter "${f}" shows ${cnt}, expected ${exp}`);
  }

  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: join(SHOTS, `${SHOT_PREFIX}03-results.png`) });

  // history + export
  await page.click('[data-nav="history"]');
  await page.waitForSelector('[data-testid="history-list"] li');
  const hist = await page.$$eval('[data-testid="history-list"] li', (e) => e.length);
  check(hist >= 1, `history lists ${hist} attempt(s)`);
  const dl = page.waitForEvent ? null : null;
  const client = await page.createCDPSession();
  const dlDir = '/tmp/liq-downloads';
  mkdirSync(dlDir, { recursive: true });
  await client.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: dlDir, eventsEnabled: true }).catch(() => {});
  await client.send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: dlDir }).catch(() => {});
  await page.click('[data-action="export-all"]');
  await new Promise((r) => setTimeout(r, 1500));
  const { readdirSync } = await import('node:fs');
  const files = readdirSync(dlDir).filter((f) => f.endsWith('.json'));
  check(files.length >= 1, `export downloaded: ${files.join(', ') || 'none'}`);
  if (files.length) {
    const ex = JSON.parse(readFileSync(join(dlDir, files[files.length - 1]), 'utf8'));
    const a = ex.attempts[ex.attempts.length - 1];
    check(a.setId === set.id && a.score.correct === expected.correct && a.questions.length === n && a.guessed === expected.guessed,
      `export JSON: setId=${a.setId}, score=${a.score.correct}/${a.score.total}, guessed=${a.guessed}, questions=${a.questions.length}`);
    const stored = a.questions.every((q) => 'selectedDisplayedLetter' in q && 'selectedOriginalKey' in q && 'domain' in q && 'guess' in q);
    check(stored, 'export questions include displayed letter, original key, domain, guess flag');
  }

  // dark mode screenshot of picker
  await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'dark' }]);
  await page.click('[data-nav="home"]');
  await page.waitForSelector('[data-testid="set-list"]');
  await page.screenshot({ path: join(SHOTS, `${SHOT_PREFIX}04-set-picker-dark.png`), fullPage: true });

  // horizontal overflow check
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  check(overflow <= 0, `no horizontal overflow at 390px (scrollWidth - innerWidth = ${overflow})`);

  check(badResponses.length === 0, `no HTTP 4xx/5xx responses${badResponses.length ? ': ' + badResponses.join(', ') : ''}`);
  check(externalRequests.length === 0, `no third-party requests${externalRequests.length ? ': ' + externalRequests.join(', ') : ''}`);
  check(consoleErrors.length === 0, `console errors: ${consoleErrors.length}${consoleErrors.length ? ' -> ' + consoleErrors.join(' | ') : ''}`);
} catch (e) {
  failures++;
  console.log('FAIL  exception:', e.stack || e);
  await page.screenshot({ path: join(SHOTS, `${SHOT_PREFIX}99-failure.png`) }).catch(() => {});
} finally {
  await browser.close();
}
console.log(failures ? `\n${failures} check(s) FAILED` : '\nAll e2e checks passed');
process.exit(failures ? 1 : 0);
