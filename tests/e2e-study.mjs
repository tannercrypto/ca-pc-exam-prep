// Browser end-to-end test for the study chapters (iPhone-sized viewport, 390x844).
// Usage: SITE_URL=http://127.0.0.1:8765/ca-pc-exam-prep/ node tests/e2e-study.mjs
// Supabase is ALWAYS stubbed here (every request to the project host is answered locally and never
// reaches the network), so this test can't write rows to the live results table. It also asserts that.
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
mkdirSync(SHOTS, { recursive: true });
const LETTERS = ['A', 'B', 'C', 'D'];
const cfgSrc = readFileSync(join(here, '..', 'js', 'config.mjs'), 'utf8');
const SB_URL = (cfgSrc.match(/SUPABASE_URL\s*=\s*'([^']*)'/) || [])[1] || '';
const bank = JSON.parse(readFileSync(join(here, '..', 'data', 'questions.json'), 'utf8'));
const study = JSON.parse(readFileSync(join(here, '..', 'data', 'study.json'), 'utf8'));
const map = JSON.parse(readFileSync(join(here, '..', 'data', 'study-map.json'), 'utf8'));
const set2 = bank.sets.find((s) => s.id === 'diag-2');
const ch2 = study.chapters.find((c) => c.id === 'ch2');

let failures = 0;
const check = (c, m) => { console.log((c ? 'PASS' : 'FAIL') + '  ' + m); if (!c) failures++; };

const browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
const page = await browser.newPage();
await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
const errors = [];
let expectBad = false; // set while a scenario deliberately serves a 404
page.on('console', (m) => { if (m.type() === 'error' && !(expectBad && /status of 404/.test(m.text()))) errors.push(m.text()); });
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
const bad = [];
page.on('response', (r) => { if (r.status() >= 400 && !expectBad) bad.push(r.status() + ' ' + r.url()); });
const external = [];
page.on('request', (r) => { const u = new URL(r.url()); if (!['127.0.0.1', 'localhost', 'tannercrypto.github.io'].includes(u.hostname) && !u.protocol.startsWith('data') && !(SB_URL && r.url().startsWith(SB_URL))) external.push(r.url()); });

// ---- request interception: Supabase always stubbed; study.json can be overridden per scenario ----
let studyOverride = null;     // { status, body } or null
const sbStubbed = [];
await page.setRequestInterception(true);
page.on('request', (r) => {
  const url = r.url();
  if (SB_URL && url.startsWith(SB_URL)) {
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'POST,OPTIONS' };
    if (r.method() === 'OPTIONS') return r.respond({ status: 204, headers: cors });
    sbStubbed.push(r.method() + ' ' + url);
    return r.respond({ status: 201, headers: cors, contentType: 'text/plain', body: ' ' });
  }
  if (studyOverride && /\/data\/study\.json(\?|$)/.test(url)) {
    return r.respond({ status: studyOverride.status, contentType: 'application/json', body: studyOverride.body });
  }
  return r.continue();
});

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function fresh(hash = '') {
  await page.goto(SITE, { waitUntil: 'networkidle0' });
  await page.evaluate(() => localStorage.clear());
  await page.goto(SITE + hash, { waitUntil: 'networkidle0' });
  await page.reload({ waitUntil: 'networkidle0' });
}
const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);

try {
  /* 1. Study tab lists the chapters */
  await fresh();
  await page.waitForSelector('[data-testid="set-list"]');
  const nav = await page.$$eval('.topnav button', (b) => b.map((x) => x.textContent.trim()));
  check(nav.includes('Study'), 'top nav has a Study tab: ' + nav.join(' | '));
  const barH = await page.$eval('.topbar', (x) => Math.round(x.getBoundingClientRect().height));
  check(barH <= 64, 'sticky header stays one row tall with 3 nav items (' + barH + 'px)');
  const brandCut = await page.$eval('.brand', (x) => x.scrollWidth > x.clientWidth);
  check(!brandCut, 'brand text is not truncated at 390px');
  const navOverflow = await overflow();
  check(navOverflow <= 0, 'no horizontal overflow on home with the 3-item nav (' + navOverflow + ')');
  await page.click('[data-nav="study"]');
  await page.waitForSelector('[data-testid="chapter-list"] li');
  const cards = await page.$$eval('[data-testid="chapter-list"] li', (els) => els.map((e) => ({
    id: e.dataset.chapterId, title: e.querySelector('.set-title').textContent.trim(), min: e.querySelector('[data-testid="chapter-minutes"]')?.textContent.trim(),
    blurb: e.querySelector('.small.muted').textContent.trim(), pending: !!e.querySelector('[data-testid="chapter-pending"]'),
    pendingText: e.querySelector('[data-testid="chapter-pending"]')?.textContent.trim(),
  })));
  check(cards.length === study.chapters.length, 'Study tab lists ' + cards.length + ' chapters (study.json has ' + study.chapters.length + ')');
  check(cards.map((c) => c.id).join(',') === 'ch1,ch2,ch3,ch4,ch4b,ch5', 'chapter order: ' + cards.map((c) => c.id).join(','));
  check(cards.every((c) => /^\d+ min$/.test(c.min || '')), 'every card shows estimated minutes: ' + cards.map((c) => c.min).join(', '));
  check(cards.find((c) => c.id === 'ch1').blurb.includes('Prepares for Diagnostic 1'), 'ch1 prepares for Diagnostic 1: "' + cards[0].blurb + '"');
  check(cards.find((c) => c.id === 'ch4').blurb.includes('Diagnostic 4') && cards.find((c) => c.id === 'ch4b').blurb.includes('Diagnostic 4'), 'ch4 and ch4b both prepare for Diagnostic 4');
  const c5 = cards.find((c) => c.id === 'ch5');
  check(c5.pending && c5.pendingText === 'Coming with diag-5' && c5.blurb.includes('Coming with diag-5'), 'ch5 is shown as "' + c5.pendingText + '"');
  check(cards.filter((c) => c.pending).length === 1, 'only ch5 is pending');
  await page.screenshot({ path: join(SHOTS, 'study-01-list.png'), fullPage: true });
  check((await overflow()) <= 0, 'no horizontal overflow on the Study list');

  /* 2. Open chapter 2 */
  await page.click('[data-action="open-chapter"][data-chapter-id="ch2"]');
  await page.waitForSelector('[data-testid="chapter"]');
  check((await page.evaluate(() => location.hash)) === '#/study/ch2', 'URL is #/study/ch2');
  const h1 = await page.$eval('.chapter h1', (e) => e.textContent.trim());
  check(h1.length > 5, 'chapter title rendered: "' + h1 + '"');
  const secIds = await page.$$eval('.study-section[data-anchor]', (els) => els.map((e) => e.id));
  const expectedSecs = ch2.sections.length + 4; // + key terms, traps, CA specifics, quick check
  check(secIds.length === expectedSecs && new Set(secIds).size === secIds.length, 'every section has a unique anchor id (' + secIds.length + ' of ' + expectedSecs + ')');
  check(secIds.includes('ch2-the-six-homeowners-forms') && secIds.includes('ch2-quick-check'), 'anchor ids look like ch2-<heading-slug>');
  const tables = await page.$$eval('.md table', (t) => t.length);
  check(tables > 0, 'markdown tables rendered (' + tables + ')');
  const th = await page.$$eval('.md table:first-of-type th', (e) => e.length).catch(() => 0);
  check(th > 1, 'table has header cells (' + th + ')');
  const lists = await page.$$eval('.md ul li', (e) => e.length);
  check(lists > 20, 'bullet lists rendered (' + lists + ' items)');
  const strongs = await page.$$eval('.md strong', (e) => e.length);
  check(strongs > 20, 'bold text rendered (' + strongs + ')');
  const rawMd = await page.$$eval('.md', (els) => els.some((e) => /\*\*|^\|---/m.test(e.textContent)));
  check(!rawMd, 'no raw markdown markers (**, |---|) left in the text');
  const terms = await page.$$eval('dl.terms .term', (e) => e.length);
  check(terms === ch2.key_terms.length, 'key terms: ' + terms + ' of ' + ch2.key_terms.length);
  const traps = await page.$$eval('[data-testid="exam-traps"] li', (e) => e.length);
  check(traps === ch2.exam_traps.length, 'exam traps: ' + traps + ' of ' + ch2.exam_traps.length);
  const trapStyle = await page.$eval('[data-testid="exam-traps"] li', (e) => { const s = getComputedStyle(e); return { bg: s.backgroundColor, bl: s.borderLeftWidth }; });
  check(trapStyle.bl === '5px' && trapStyle.bg !== 'rgba(0, 0, 0, 0)', 'exam traps are highlighted (background ' + trapStyle.bg + ', 5px left bar)');
  const ca = await page.$$eval('[data-testid="ca-specifics"] li', (els) => els.map((e) => !!e.querySelector('.cite') && e.querySelector('.cite').textContent.trim().length > 0));
  check(ca.length === ch2.ca_specifics.length && ca.every(Boolean), 'CA specifics each show a citation (' + ca.length + ')');
  // verify notes
  const verify = await page.$$eval('.verify-note', (els) => els.map((e) => ({ tag: e.querySelector('.verify-tag')?.textContent.trim(), bg: getComputedStyle(e).backgroundColor, text: e.textContent })));
  check(verify.length === 4, 'ch2 shows 4 verify callouts (found ' + verify.length + ')');
  check(verify.every((v) => v.tag === 'Check against official source'), 'verify callouts are labelled "Check against official source"');
  check(verify.every((v) => v.bg !== 'rgba(0, 0, 0, 0)'), 'verify callouts have a distinct background');
  const legend = await page.$eval('[data-testid="verify-legend"]', (e) => e.textContent).catch(() => '');
  check(/checked against the official/i.test(legend), 'chapter shows a verify legend');
  // quick check: hidden until tapped
  const qcCount = await page.$$eval('[data-testid="quick-check"] details.qc', (e) => e.length);
  check(qcCount === ch2.quick_check.length, 'quick check questions: ' + qcCount);
  const hiddenBefore = await page.$eval('details.qc', (d) => !d.open && !d.querySelector('.qa').checkVisibility());
  check(hiddenBefore, 'quick-check answer is hidden before tapping');
  await page.$eval('details.qc', (e) => e.scrollIntoView({ block: 'center' }));
  await page.click('details.qc > summary');
  const shownAfter = await page.$eval('details.qc', (d) => d.open && d.querySelector('.qa').checkVisibility() && d.querySelector('.qa').getBoundingClientRect().height > 0 && d.querySelector('.qa').textContent.includes('Answer:'));
  check(shownAfter, 'quick-check answer shows after tapping the question');
  await page.click('details.qc > summary');
  const hiddenAgain = await page.$eval('details.qc', (d) => !d.open && !d.querySelector('.qa').checkVisibility());
  check(hiddenAgain, 'tapping again hides it');
  check((await overflow()) <= 0, 'no horizontal overflow on the chapter page (' + (await overflow()) + ')');
  const wide = await page.$$eval('.table-wrap', (els) => els.filter((e) => e.scrollWidth > e.clientWidth).length);
  check(wide > 0, wide + ' wide table(s) scroll sideways inside their own wrapper');
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: join(SHOTS, 'study-02-chapter-top.png') });
  await page.$eval('#ch2-the-six-homeowners-forms', (e) => e.scrollIntoView());
  await page.screenshot({ path: join(SHOTS, 'study-03-chapter-table.png') });
  await page.$eval('.verify-note', (e) => e.scrollIntoView({ block: 'center' }));
  await page.screenshot({ path: join(SHOTS, 'study-04-verify.png') });

  /* 3. TOC and deep link */
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.click('details.toc > summary');
  const tocLinks = await page.$$eval('details.toc a', (a) => a.map((x) => x.getAttribute('href')));
  check(tocLinks.length === expectedSecs && tocLinks.every((h) => h.startsWith('#/study/ch2/')), 'table of contents links to every section (' + tocLinks.length + ')');
  const pick = tocLinks.find((h) => h.endsWith('/the-six-homeowners-forms'));
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.evaluate((h) => { location.hash = h; }, pick);
  await wait(500);
  const top1 = await page.$eval('#ch2-the-six-homeowners-forms', (e) => Math.round(e.getBoundingClientRect().top));
  check(top1 >= 0 && top1 < 120, 'TOC tap scrolls to the section (top=' + top1 + 'px)');
  // fresh load of a deep link
  await page.goto(SITE + '#/study/ch3/commercial-crime', { waitUntil: 'networkidle0' });
  await wait(500);
  const deep = await page.$eval('#ch3-commercial-crime', (e) => ({ top: Math.round(e.getBoundingClientRect().top), target: e.classList.contains('target') })).catch(() => null);
  check(deep && deep.top >= 0 && deep.top < 120 && deep.target, 'deep link #/study/ch3/commercial-crime opens scrolled to that section (' + JSON.stringify(deep) + ')');

  /* 4. Pending chapter is readable */
  await page.goto(SITE + '#/study/ch5', { waitUntil: 'networkidle0' });
  await page.waitForSelector('[data-testid="chapter-pending-note"]');
  const pn = await page.$eval('[data-testid="chapter-pending-note"]', (e) => e.textContent);
  check(/Coming with diag-5/.test(pn) && /read this chapter now/.test(pn), 'ch5 shows "Coming with diag-5" and can still be read');
  check((await page.$$eval('.study-section', (e) => e.length)) > 5, 'ch5 content is shown');
  check((await page.$$eval('[data-action="pick-set"]', (e) => e.length)) === 0, 'ch5 offers no "Take diagnostic" button (set not published)');
  const v5 = await page.$$eval('.verify-note', (e) => e.length);
  check(v5 >= 14, 'ch5 verify callouts rendered (' + v5 + ')');

  /* 5. Read-first card */
  await fresh();
  await page.click('[data-action="pick-set"][data-set-id="diag-2"]');
  await page.waitForSelector('[data-testid="setup"]');
  let rf = await page.$eval('[data-testid="read-first"]', (e) => ({ state: e.dataset.state, text: e.textContent, links: [...e.querySelectorAll('a')].map((a) => a.getAttribute('href')), buttons: [...e.querySelectorAll('button')].map((b) => b.textContent.trim()) }));
  check(rf.state === 'unread' && /Read the chapter first/.test(rf.text), 'diag-2 setup shows the "Read the chapter first" card');
  check(rf.links.join() === '#/study/ch2', 'card links the matching chapter: ' + rf.links.join());
  check(rf.buttons.join('|') === 'Read chapter|Start anyway', 'card buttons: ' + rf.buttons.join(' | '));
  await page.screenshot({ path: join(SHOTS, 'study-05-read-first.png') });
  await page.click('[data-action="read-chapter"]');
  await page.waitForSelector('[data-testid="chapter"]');
  check((await page.evaluate(() => location.hash)) === '#/study/ch2', 'Read chapter opens #/study/ch2');
  await page.$eval('[data-action="toggle-read"]', (e) => e.scrollIntoView({ block: 'center' }));
  await page.click('[data-action="toggle-read"]');
  await page.waitForSelector('[data-action="toggle-read"][aria-pressed="true"]');
  await page.click('[data-action="pick-set"][data-set-id="diag-2"]');
  await page.waitForSelector('[data-testid="read-first"]');
  const st2 = await page.$eval('[data-testid="read-first"]', (e) => e.dataset.state);
  check(st2 === 'read', 'after marking ch2 as read the card turns into a "read" note');
  // two-chapter case + Start anyway
  await page.goto(SITE + '#/setup/diag-4', { waitUntil: 'networkidle0' });
  await page.waitForSelector('[data-testid="read-first"]');
  const rf4 = await page.$eval('[data-testid="read-first"]', (e) => [...e.querySelectorAll('a')].map((a) => a.getAttribute('href')));
  check(rf4.join() === '#/study/ch4,#/study/ch4b', 'diag-4 card links ch4 then ch4b: ' + rf4.join());
  await page.click('[data-action="start-anyway"]');
  await page.waitForSelector('.qcard');
  check((await page.evaluate(() => location.hash)) === '#/exam', 'Start anyway starts the diagnostic');

  /* 6. Results page: link each missed question to a chapter section */
  await fresh();
  await page.click('[data-action="pick-set"][data-set-id="diag-2"]');
  await page.waitForSelector('[data-testid="setup"]');
  await page.click('[data-action="setup-view"][data-view="list"]');
  await page.click('[data-action="start-anyway"]');
  await page.waitForSelector('.qcard');
  const order = await page.evaluate(() => window.__practice.state.current.orders);
  const answer = async (q, correct) => {
    const orig = correct ? q.answer : LETTERS.find((l) => l !== q.answer);
    const di = order[q.id].indexOf(orig);
    await page.$eval('.qcard[data-qid="' + q.id + '"] .choice[data-letter="' + LETTERS[di] + '"]', (e) => e.click());
  };
  const missed = set2.questions.slice(0, 3);          // Homeowners forms x3 -> wrong
  for (const q of set2.questions) await answer(q, !missed.includes(q));
  await page.click('[data-action="submit"]');
  await page.waitForSelector('[data-testid="score-hero"]');
  const links = await page.$$eval('.review[data-correct="false"] [data-testid="study-link"]', (a) => a.map((x) => ({ href: x.getAttribute('href'), how: x.dataset.how, text: x.textContent.trim() })));
  check(links.length === 3, 'each of the 3 missed questions has a study link (' + links.length + ')');
  check(links.every((l) => l.href === '#/study/ch2/the-six-homeowners-forms' && l.how === 'curated'), 'topic "Homeowners forms" maps to ch2 > "2. The six homeowners forms": ' + links[0]?.href + ' (' + links[0]?.how + ')');
  check(/Ch 2 · 2\. The six homeowners forms/.test(links[0].text), 'link text names the chapter section: "' + links[0].text + '"');
  const correctLinks = await page.$$eval('.review[data-correct="true"] [data-testid="study-link"]', (a) => a.length);
  check(correctLinks === 0, 'correct answers get no study link');
  const these = await page.$eval('[data-testid="study-these"]', (e) => e.textContent).catch(() => '');
  check(/Study these sections/.test(these) && /3 missed/.test(these), 'results page lists "Study these sections" with the missed count');
  await page.click('[data-action="filter"][data-filter="wrong"]');
  await page.$eval('[data-testid="study-link"]', (e) => e.scrollIntoView({ block: 'center' }));
  await page.screenshot({ path: join(SHOTS, 'study-06-results-link.png') });
  await page.click('[data-testid="study-link"]');
  await page.waitForSelector('[data-testid="chapter"]');
  await wait(400);
  const landed = await page.evaluate(() => ({ hash: location.hash, top: Math.round(document.getElementById('ch2-the-six-homeowners-forms').getBoundingClientRect().top) }));
  check(landed.hash === '#/study/ch2/the-six-homeowners-forms' && landed.top >= 0 && landed.top < 120, 'tapping the link opens the section (' + JSON.stringify(landed) + ')');
  await page.click('[data-action="study-back"]');
  await page.waitForSelector('[data-testid="score-hero"]');
  check(true, 'Back to results returns to the results page');
  const savePosts = sbStubbed.filter((x) => x.startsWith('POST'));
  check(savePosts.length === 1, 'results save attempt went to the STUB only (' + savePosts.length + ' stubbed POST)');

  // auto + chapter fallbacks (unit-level via the page's own mapper)
  const fb = await page.evaluate(() => {
    const { state, mapQuestionToStudy } = window.__practice;
    const q = (topic, domain) => ({ topic, domain });
    return [
      mapQuestionToStudy(state.study, state.studyMap, 'diag-3', q('Brand new crime topic', 'Commercial')),
      mapQuestionToStudy(state.study, state.studyMap, 'diag-3', q('Inland marine: something new', 'Commercial')),
      mapQuestionToStudy(state.study, state.studyMap, 'diag-9', q('Anything', 'X')),
    ].map((r) => r && { how: r.how, ch: r.chapterId, sec: r.sectionHeading });
  });
  check(fb[0].how === 'auto' && fb[0].ch === 'ch3' && /crime/i.test(fb[0].sec), 'unmapped topic falls back to heading-word match: ' + JSON.stringify(fb[0]));
  check(fb[1].how === 'auto' && fb[1].ch === 'ch3' && /marine/i.test(fb[1].sec), 'another heading-word match: ' + JSON.stringify(fb[1]));
  check(fb[2] === null, 'set with no chapter gets no link');
  const fb2 = await page.evaluate(() => { const { state, mapQuestionToStudy } = window.__practice; return mapQuestionToStudy(state.study, state.studyMap, 'diag-3', { topic: 'zzz qqq', domain: 'Commercial' }); });
  check(fb2.how === 'chapter' && fb2.chapterId === 'ch3' && fb2.sectionAnchor === null, 'no match at all links the chapter: ' + JSON.stringify(fb2));

  /* 7. Hostile content must not run */
  studyOverride = { status: 200, body: JSON.stringify({ version: 't', source_note: '<img src=x onerror="window.__xss=1">', chapters: [{
    id: 'ch1', set_id: 'diag-1', title: '<img src=x onerror="window.__xss=2"> Evil: <script>window.__xss=3<\/script>', est_minutes: 5,
    sections: [{ heading: '<b onmouseover="window.__xss=4">H</b>', body_markdown: '<script>window.__xss=5<\/script>\n\n<img src=x onerror="window.__xss=6">\n\n[click](javascript:window.__xss=7) [ok](https://example.com/x" onclick="window.__xss=8)\n\n| a | b |\n|---|---|\n| <svg onload="window.__xss=9"> | `<i onclick=window.__xss=10>` |\n\n- <iframe src="javascript:window.__xss=11"></iframe>\n- verify <u onclick="window.__xss=12">x</u>' }],
    key_terms: [{ term: '<img src=x onerror="window.__xss=13">', definition: '<script>window.__xss=14<\/script>' }],
    exam_traps: ['<img src=x onerror="window.__xss=15">'],
    ca_specifics: [{ rule: '<svg onload="window.__xss=16">', citation: '<script>window.__xss=17<\/script>' }],
    quick_check: [{ q: '<img src=x onerror="window.__xss=18">', a: '<script>window.__xss=19<\/script>' }],
  }] }) };
  await page.goto(SITE, { waitUntil: 'networkidle0' });
  await page.evaluate(() => { delete window.__xss; });
  await page.goto(SITE + '#/study', { waitUntil: 'networkidle0' });
  await page.waitForSelector('[data-testid="chapter-list"]');
  await page.click('[data-action="open-chapter"]');
  await page.waitForSelector('[data-testid="chapter"]');
  await page.$$eval('details.qc > summary', (s) => s.forEach((x) => x.click()));
  await wait(400);
  const xss = await page.evaluate(() => ({
    flag: window.__xss ?? null,
    imgs: document.querySelectorAll('#app img, #app script, #app svg, #app iframe, #app [onerror], #app [onclick], #app [onload], #app [onmouseover]').length,
    js: [...document.querySelectorAll('#app a')].filter((a) => /^javascript:/i.test(a.getAttribute('href') || '')).length,
    text: document.getElementById('app').textContent,
  }));
  check(xss.flag === null, 'no injected script ran (window.__xss = ' + xss.flag + ')');
  check(xss.imgs === 0, 'no img/script/svg/iframe or on* attribute elements were created from content (' + xss.imgs + ')');
  check(xss.js === 0, 'no javascript: links created');
  check(xss.text.includes('<img src=x onerror="window.__xss=1') || xss.text.includes('<script>window.__xss=3<\/script>'), 'hostile markup is shown as plain text');
  studyOverride = null;

  /* 8. Study data missing: tests still work */
  studyOverride = { status: 404, body: 'not found' };
  expectBad = true;
  await page.goto(SITE, { waitUntil: 'networkidle0' });
  await page.waitForSelector('[data-testid="set-list"]');
  await page.click('[data-nav="study"]');
  await page.waitForSelector('[data-testid="study-unavailable"]');
  check(true, 'if study.json is unavailable the Study tab says so');
  await page.click('[data-nav="home"]');
  await page.waitForSelector('[data-testid="set-list"]');
  await page.click('[data-action="pick-set"]');
  await page.waitForSelector('[data-testid="setup"]');
  check((await page.$('[data-testid="read-first"]')) === null, 'no read-first card when study data is missing; the test can still start');
  studyOverride = null;
  expectBad = false;

  /* 9. Dark mode screenshot */
  await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'dark' }]);
  await page.goto(SITE + '#/study/ch4', { waitUntil: 'networkidle0' });
  await page.reload({ waitUntil: 'networkidle0' });
  await page.waitForSelector('.verify-note');
  await page.$eval('.verify-note', (e) => e.scrollIntoView({ block: 'center' }));
  await page.screenshot({ path: join(SHOTS, 'study-07-dark.png') });
  check((await overflow()) <= 0, 'no horizontal overflow in dark mode chapter');

  check(sbStubbed.every((x) => !x.startsWith('GET')), 'Supabase host only ever saw stubbed POST/OPTIONS traffic (' + sbStubbed.length + ' stubbed)');
  check(bad.length === 0, 'no HTTP 4xx/5xx responses' + (bad.length ? ': ' + bad.join(', ') : ''));
  check(external.length === 0, 'no third-party requests' + (external.length ? ': ' + external.join(', ') : ''));
  check(errors.length === 0, 'console errors: ' + errors.length + (errors.length ? ' -> ' + errors.join(' | ') : ''));
} catch (e) {
  failures++;
  console.log('FAIL  exception:', e.stack || e);
  await page.screenshot({ path: join(SHOTS, 'study-99-failure.png') }).catch(() => {});
} finally {
  await browser.close();
}
console.log(failures ? '\n' + failures + ' check(s) FAILED' : '\nAll study e2e checks passed');
process.exit(failures ? 1 : 0);
