// Extra browser scenarios: unanswered-submit confirmation, countdown auto-submit,
// scrollable list mode, and in-progress resume after reload. iPhone viewport 390x844.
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
const cfgSrc = readFileSync(join(here, '..', 'js', 'config.mjs'), 'utf8');
const SB_URL = (cfgSrc.match(/SUPABASE_URL\s*=\s*'([^']*)'/) || [])[1] || '';
const bank = JSON.parse(readFileSync(join(here, '..', 'data', 'questions.json'), 'utf8'));
const set = bank.sets[0];
let failures = 0;
const check = (c, m) => { console.log(`${c ? 'PASS' : 'FAIL'}  ${m}`); if (!c) failures++; };

const browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
const page = await browser.newPage();
await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));

// Supabase is ALWAYS stubbed here (never writes real rows). saveMode: 'ok' -> 201, 'fail' -> 500, 'dup' -> 409.
let saveMode = 'ok';
const saveLog = [];
if (SB_URL) {
  await page.setRequestInterception(true);
  page.on('request', (r) => {
    if (!r.url().startsWith(SB_URL)) return r.continue();
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'POST,OPTIONS' };
    if (r.method() === 'OPTIONS') return r.respond({ status: 204, headers: cors });
    let id = null; try { id = JSON.parse(r.postData()).client_attempt_id; } catch { /* ignore */ }
    saveLog.push({ mode: saveMode, id });
    if (saveMode === 'fail') return r.respond({ status: 500, headers: cors, contentType: 'application/json', body: '{"message":"boom"}' });
    if (saveMode === 'dup') return r.respond({ status: 409, headers: cors, contentType: 'application/json', body: '{"code":"23505"}' });
    return r.respond({ status: 201, headers: cors, contentType: 'text/plain', body: ' ' });
  });
}

async function fresh() {
  await page.goto(SITE, { waitUntil: 'networkidle0' });
  await page.evaluate(() => localStorage.clear());
  await page.reload({ waitUntil: 'networkidle0' });
  await page.waitForSelector('[data-testid="set-list"]');
}
async function start(opts = {}) {
  await page.click('[data-action="pick-set"]');
  await page.waitForSelector('[data-testid="setup"]');
  if (opts.list) await page.click('[data-action="setup-view"][data-view="list"]');
  if (opts.timerMinutes) {
    await page.click('#timer-on');
    await page.$eval('#timer-min', (el, v) => { el.value = v; el.dispatchEvent(new Event('change', { bubbles: true })); }, String(opts.timerMinutes));
  }
  await page.click('[data-action="begin"]');
  await page.waitForSelector('.qcard');
}

try {
  // 1. Unanswered confirmation
  await fresh();
  await start();
  await page.click('.qcard .choice[data-letter="A"]');
  await page.click('[data-action="submit"]');
  await page.waitForSelector('dialog.modal');
  const msg = await page.$eval('dialog.modal p', (e) => e.textContent);
  check(/14 unanswered questions/.test(msg), `confirm dialog: "${msg}"`);
  await page.click('dialog.modal [data-c="no"]');
  await new Promise((r) => setTimeout(r, 300));
  check((await page.evaluate(() => location.hash)) === '#/exam', '"Keep working" stays on the exam');
  await page.click('[data-action="submit"]');
  await page.waitForSelector('dialog.modal [data-c="yes"]');
  await page.click('dialog.modal [data-c="yes"]');
  await page.waitForSelector('[data-testid="score-hero"]');
  const un = await page.$eval('[data-stat="unanswered"]', (e) => Number(e.textContent));
  check(un === 14, `results show unanswered = ${un} (expected 14)`);

  // 2. Resume after reload
  await fresh();
  await start();
  await page.click('.qcard .choice[data-letter="B"]');
  await page.click('.qcard [data-action="flag"]');
  await page.goto(SITE, { waitUntil: 'networkidle0' }); // reopen at the home route
  await page.waitForSelector('[data-testid="resume"]');
  await page.click('[data-action="resume"]');
  await page.waitForSelector('.qcard');
  const sel = await page.$eval('.qcard .choice[data-letter="B"]', (e) => e.getAttribute('aria-checked'));
  const fl = await page.$eval('.qcard [data-action="flag"]', (e) => e.getAttribute('aria-pressed'));
  check(sel === 'true' && fl === 'true', `in-progress attempt restored after reload (answer B=${sel}, flag=${fl})`);

  // 3. List mode
  await fresh();
  await start({ list: true });
  const cards = await page.$$eval('.qcard', (e) => e.length);
  check(cards === set.questions.length, `list mode renders all ${cards} questions on one page`);
  await page.screenshot({ path: join(SHOTS, '05-list-mode.png') });

  // 4. Countdown auto-submit (0.1 min = 6 s)
  await fresh();
  await start({ timerMinutes: 0.1 });
  const t0 = await page.$eval('[data-testid="timer"]', (e) => e.textContent);
  check(/00:0[4-6]/.test(t0), `timer shows countdown "${t0}"`);
  await page.waitForSelector('[data-testid="score-hero"]', { timeout: 15000 });
  const banner = await page.$$eval('.banner-time', (e) => e.map((x) => x.textContent.trim()));
  check(banner.length === 1, `auto-submit banner: "${banner[0] || ''}"`);
  const hist = await page.evaluate(() => JSON.parse(localStorage.getItem('capc.history.v1') || '[]'));
  const last = hist[hist.length - 1];
  check(last && last.submitReason === 'time_up', `history records submitReason=${last && last.submitReason}`);

  // 5. Save failure -> status + Retry; queued save is retried on next load, deduped by attempt id
  if (SB_URL) {
    await fresh();
    saveMode = 'fail'; saveLog.length = 0;
    await start();
    await page.click('[data-action="submit"]');
    await page.waitForSelector('dialog.modal [data-c="yes"]');
    await page.click('dialog.modal [data-c="yes"]');
    await page.waitForSelector('[data-testid="save-status"][data-state="failed"]', { timeout: 10000 });
    const failTxt = await page.$eval('[data-testid="save-status"]', (e) => e.textContent.replace(/\s+/g, ' ').trim());
    check(/Couldn't save, use Export as a backup/.test(failTxt), `failure status: "${failTxt}"`);
    check(await page.$('[data-testid="score-hero"]') !== null, 'results still shown when saving fails');
    const q1 = await page.evaluate(() => JSON.parse(localStorage.getItem('capc.save-queue.v1') || '[]').length);
    check(q1 === 1, `failed save is queued in localStorage (${q1})`);
    errors.length = 0; // expected 500 console noise
    saveMode = 'ok';
    await page.click('[data-action="retry-save"]');
    await page.waitForSelector('[data-testid="save-status"][data-state="saved"]', { timeout: 10000 });
    check(true, 'Retry saves and shows "Saved to your results log"');
    const q2 = await page.evaluate(() => JSON.parse(localStorage.getItem('capc.save-queue.v1') || '[]').length);
    check(q2 === 0, `queue empty after retry (${q2})`);

    // queued on one load, flushed on the next
    await fresh();
    saveMode = 'fail';
    await start();
    await page.click('[data-action="submit"]');
    await page.waitForSelector('dialog.modal [data-c="yes"]');
    await page.click('dialog.modal [data-c="yes"]');
    await page.waitForSelector('[data-testid="save-status"][data-state="failed"]', { timeout: 10000 });
    const qid = await page.evaluate(() => JSON.parse(localStorage.getItem('capc.save-queue.v1'))[0].client_attempt_id);
    errors.length = 0;
    saveMode = 'dup'; saveLog.length = 0; // server already has it -> 409 treated as saved
    await page.reload({ waitUntil: 'networkidle0' });
    await page.waitForSelector('[data-testid="score-hero"]');
    await new Promise((r) => setTimeout(r, 800));
    const q3 = await page.evaluate(() => JSON.parse(localStorage.getItem('capc.save-queue.v1') || '[]').length);
    check(q3 === 0 && saveLog.length === 1 && saveLog[0].id === qid, `reload flushed queue once (queue=${q3}, requests=${saveLog.length}, 409 counted as saved)`);
    saveMode = 'ok';
    errors.length = 0;
  }

  check(errors.length === 0, `console errors: ${errors.length}${errors.length ? ' -> ' + errors.join(' | ') : ''}`);
} catch (e) {
  failures++;
  console.log('FAIL  exception:', e.stack || e);
} finally {
  await browser.close();
}
console.log(failures ? `\n${failures} check(s) FAILED` : '\nAll extra e2e checks passed');
process.exit(failures ? 1 : 0);
