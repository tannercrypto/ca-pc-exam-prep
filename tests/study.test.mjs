import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, writeFileSync, cpSync, mkdirSync, existsSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderMarkdown, renderInline, markVerify, escapeHtml, VERIFY_LABEL } from '../js/markdown.mjs';
import {
  normalizeStudy, slugify, resolveSection, mapQuestionToStudy, mappingCoverage, studyHash, chapterLabel, diagnosticLabel, tokens, chaptersForSet,
} from '../js/study.mjs';
import { normalizeData } from '../js/logic.mjs';
import { validateStudy, validateStudyMap } from '../tools/validate-study.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const studyRaw = JSON.parse(readFileSync(join(root, 'data', 'study.json'), 'utf8'));
const mapRaw = JSON.parse(readFileSync(join(root, 'data', 'study-map.json'), 'utf8'));
const questionsRaw = JSON.parse(readFileSync(join(root, 'data', 'questions.json'), 'utf8'));
const study = normalizeStudy(studyRaw);
const bank = normalizeData(questionsRaw);

/* ---------------- markdown safety ---------------- */

// Every tag in the output must be one this renderer is allowed to emit, with allowed attributes only.
const ALLOWED_TAGS = new Set(['p', 'ul', 'ol', 'li', 'strong', 'em', 'code', 'pre', 'h3', 'h4', 'hr', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'div', 'span', 'a', 'blockquote']);
const ALLOWED_ATTRS = new Set(['class', 'href', 'target', 'rel', 'scope', 'tabindex', 'role', 'aria-label', 'data-verify', 'start']);
function assertOnlySafeTags(html) {
  const re = /<(\/?)([a-zA-Z0-9]+)((?:\s+[a-zA-Z-]+(?:="[^"<>]*")?)*)\s*\/?>/g;
  const stripped = html.replace(re, (all, close, name, attrs) => {
    assert.ok(ALLOWED_TAGS.has(name.toLowerCase()), 'tag not allowed: ' + all);
    for (const a of attrs.matchAll(/\s+([a-zA-Z-]+)(?:="([^"]*)")?/g)) {
      assert.ok(ALLOWED_ATTRS.has(a[1]), 'attribute not allowed: ' + all);
      if (a[1] === 'href') assert.match(a[2], /^https?:\/\//, 'href must be http(s): ' + all);
      if (a[1] === 'rel') assert.equal(a[2], 'noopener noreferrer');
    }
    return '';
  });
  assert.ok(!/[<>]/.test(stripped), 'stray angle bracket in output text: ' + stripped.match(/.{0,30}[<>].{0,30}/)?.[0]);
}

test('markdown: raw HTML is escaped, never emitted as tags', () => {
  const evil = [
    '<script>alert(1)<\/script>',
    '<img src=x onerror=alert(1)>',
    '<a href="javascript:alert(1)">x</a>',
    '<svg onload=alert(1)>',
    '<iframe src="javascript:alert(1)"></iframe>',
    '<div style="x" onclick="y">z</div>',
    '</p><script>alert(2)<\/script>',
  ];
  for (const e of evil) {
    for (const wrap of [e, '- ' + e, '| a | b |\n|---|---|\n| ' + e + ' | x |', '### ' + e, '> ' + e, '**' + e + '**', '`' + e + '`', '[' + e + '](https://example.com)']) {
      const html = renderMarkdown(wrap);
      assertOnlySafeTags(html);
      assert.ok(!/<script|<img|<svg|<iframe/i.test(html), 'tag leaked for: ' + wrap + ' -> ' + html);
    }
  }
  assert.match(renderMarkdown('<script>alert(1)<\/script>'), /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
});

test('markdown: links are limited to http(s) and attribute breakouts are escaped', () => {
  const bad = renderInline('[x](javascript:alert(1)) [y](data:text/html,hi) [z](//evil.com) [w](vbscript:x)');
  assert.ok(!/<a /.test(bad), bad);
  const ok = renderInline('[site](https://example.com/a?b=1&c=2)');
  assert.equal(ok, '<a href="https://example.com/a?b=1&amp;c=2" target="_blank" rel="noopener noreferrer">site</a>');
  const brk = renderInline('[x](https://a.com/" onclick="alert(1))');
  assertOnlySafeTags(brk);
  assert.ok(!/<a [^>]*onclick/.test(brk), brk);
  assert.ok(!/<img/.test(renderInline('![alt](https://example.com/x.png)')));
});

test('markdown: nobody can forge the internal verify markers', () => {
  const html = renderInline('plain \uE000 forged \uE001 text');
  assert.ok(!html.includes('verify-note'), html);
  assert.ok(!/[\uE000-\uE003]/.test(html));
});

test('markdown: inline code is escaped and protects its contents', () => {
  assert.equal(renderInline('use `<b>x</b> **y**` now'), 'use <code>&lt;b&gt;x&lt;/b&gt; **y**</code> now');
});

test('markdown: fuzz (random mixes of hostile fragments) only ever yields allowed tags', () => {
  const frags = ['<', '>', '"', "'", '&', '**', '*', '_', '`', '[', ']', '(', ')', '|', '---', '- ', '1. ', '> ', '### ', '\n', '\n\n', '  ', '\t', 'verify', 'Verify.', '; ', ': ', '. ',
    '<script>', '<\/script>', '<img src=x onerror=1>', 'javascript:alert(1)', 'https://x.test/a"b', '\uE000', '\uE001', '&lt;', '&#60;', '\\', '</div>', '<!--', '-->', '<style>', 'onclick='];
  let seed = 12345;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
  for (let i = 0; i < 3000; i++) {
    let s = '';
    const n = 1 + Math.floor(rnd() * 14);
    for (let k = 0; k < n; k++) s += frags[Math.floor(rnd() * frags.length)] + (rnd() < 0.3 ? 'word ' : '');
    assertOnlySafeTags(renderMarkdown(s));
  }
});

test('markdown: tables, nested lists, ordered lists, headings, blockquotes', () => {
  const html = renderMarkdown('### Head\n\n| A | B |\n|---|:-:|\n| 1 | **two** |\n| x \\| y | z |\n\n- one\n  - nested\n- two\n\n3. three\n4. four\n\n> quote\n\n---');
  assert.match(html, /<h3>Head<\/h3>/);
  assert.match(html, /<th scope="col">A<\/th><th scope="col" class="al-c">B<\/th>/);
  assert.match(html, /<td class="al-c"><strong>two<\/strong><\/td>/);
  assert.match(html, /<td>x \| y<\/td>/);
  assert.match(html, /<ul><li>one<ul><li>nested<\/li><\/ul><\/li><li>two<\/li><\/ul>/);
  assert.match(html, /<ol start="3"><li>three<\/li><li>four<\/li><\/ol>/);
  assert.match(html, /<blockquote><p>quote<\/p><\/blockquote>/);
  assert.match(html, /<hr>/);
  assert.match(html, /<div class="table-wrap"/);
});

test('markdown: every real chapter renders to balanced, allowed-only HTML with no stray markdown', () => {
  const voids = new Set(['hr']);
  for (const c of study.chapters) {
    for (const s of c.sections) {
      const html = renderMarkdown(s.body);
      assertOnlySafeTags(html);
      const stack = [];
      for (const m of html.matchAll(/<(\/?)([a-z0-9]+)[^>]*>/g)) {
        if (voids.has(m[2])) continue;
        if (m[1]) assert.equal(stack.pop(), m[2], c.id + ' / ' + s.heading + ': mismatched </' + m[2] + '>');
        else stack.push(m[2]);
      }
      assert.equal(stack.length, 0, c.id + ' / ' + s.heading + ': unclosed ' + stack.join(','));
      const text = html.replace(/<[^>]+>/g, '');
      assert.ok(!/\*\*/.test(text), c.id + ' / ' + s.heading + ': stray ** in "' + (text.match(/.{0,30}\*\*.{0,30}/) || [''])[0] + '"');
      assert.ok(!/^\|[-: |]+\|$/m.test(text), c.id + ' / ' + s.heading + ': table separator leaked');
    }
  }
});

/* ---------------- verify notes ---------------- */

// Plain text of the HTML with everything inside a verify callout removed (walks the tags, so nesting is handled).
function textOutsideVerify(html) {
  let out = '';
  const stack = [];
  let hidden = 0;
  let last = 0;
  for (const m of html.matchAll(/<(\/?)([a-z0-9]+)([^>]*)>/g)) {
    if (!hidden) out += html.slice(last, m.index);
    last = m.index + m[0].length;
    if (m[2] === 'hr') continue;
    if (m[1]) { if (stack.pop()) hidden--; } else { const v = /class="verify-note"/.test(m[3]); stack.push(v); if (v) hidden++; }
  }
  if (!hidden) out += html.slice(last);
  return out;
}

const notesIn = (md) => [...renderMarkdown(md).matchAll(/data-verify="1"><span class="verify-tag">[^<]*<\/span> (.*?)<\/span>/g)].map((m) => m[1].replace(/<[^>]+>/g, ''));

test('verify notes: label, parenthetical, sentence, bold and table cell forms', () => {
  assert.equal(VERIFY_LABEL, 'Check against official source');
  assert.deepEqual(notesIn('Pays 60 days (60 days in the ISO form: verify against the form in front of you) after repair.'), ['verify against the form in front of you']);
  assert.deepEqual(notesIn('Range is 25 miles (ISO: 25 miles, 10 days; verify). Next sentence.'), ['verify']);
  assert.deepEqual(notesIn('First sentence here. Verify the current sunset date. Last one.'), ['Verify the current sunset date.']);
  assert.deepEqual(notesIn('The limit changed: **verify the current limit** before quoting. Other.'), ['verify the current limit before quoting.']);
  assert.deepEqual(notesIn('**Verify the exact UIM trigger before relying on it.** Coverage can respond too.'), ['Verify the exact UIM trigger before relying on it.']);
  assert.deepEqual(notesIn('| Benefit | Note |\n|---|---|\n| PD | Paid for impairment (verify detail if tested) |'), ['verify detail if tested']);
  assert.deepEqual(notesIn('Ads have rules (CIC 1726(a); **verify**). Done.'), ['verify']);
  assert.deepEqual(notesIn('Grounds exist; **verify** the specific grounds in those sections. More.'), ['verify the specific grounds in those sections.']);
});

test('verify notes: no false positives, one note per sentence, convention sentence skipped', () => {
  assert.equal(notesIn('Nothing to see here. Verified facts only; the word reverify is different.').length, 0);
  assert.equal(notesIn('Where this chapter says **verify**, the item is not confirmed.').length, 0);
  assert.deepEqual(notesIn('Verify the amount and verify the period. Done.'), ['Verify the amount and verify the period.']);
  assert.equal(markVerify('no marker here'), 'no marker here');
});

test('verify notes: every "verify" in the real chapters is inside a callout (except the convention sentence)', () => {
  let words = 0;
  let notes = 0;
  for (const c of study.chapters) {
    for (const s of c.sections) {
      const html = renderMarkdown(s.body);
      const rawWords = (s.body.match(/\bverify\b/gi) || []).length - (s.body.match(/\bsays\s+\**verify\b/gi) || []).length;
      words += rawWords;
      const found = (html.match(/data-verify="1"/g) || []).length;
      notes += found;
      if (rawWords) assert.ok(found > 0 && found <= rawWords, c.id + ' / ' + s.heading + ': ' + rawWords + ' words, ' + found + ' callouts');
      assert.ok(!/\bverify\b/i.test(textOutsideVerify(html).replace(/\bsays verify\b/gi, '')), c.id + ' / ' + s.heading + ': a "verify" is outside any callout: ' + textOutsideVerify(html).match(/.{0,40}\bverify\b.{0,40}/i));
    }
  }
  assert.ok(notes >= 30, 'expected the real chapters to have 30+ verify callouts, got ' + notes + ' (' + words + ' words)');
});

/* ---------------- study normalization / anchors ---------------- */

test('study: slugs and anchors are stable, unique and reserved names are protected', () => {
  assert.equal(slugify('2. The six homeowners forms'), 'the-six-homeowners-forms');
  assert.equal(slugify("6. Workers' compensation in California"), 'workers-compensation-in-california');
  const st = normalizeStudy({ chapters: [{ id: 'cx', set_id: 's', title: 'T: sub', est_minutes: 5, sections: [
    { heading: '1. Same', body_markdown: 'a' }, { heading: '2. Same', body_markdown: 'b' }, { heading: 'Quick check', body_markdown: 'c' }] }] });
  const anchors = st.chapters[0].sections.map((s) => s.anchor);
  assert.deepEqual(anchors, ['cx-same', 'cx-same-2', 'cx-quick-check-2']);
  assert.equal(st.chapters[0].mainTitle, 'T');
  assert.equal(st.chapters[0].subtitle, 'sub');
  for (const c of study.chapters) assert.equal(new Set(c.sections.map((s) => s.anchor)).size, c.sections.length);
  assert.equal(studyHash('ch2', 'the-six-homeowners-forms'), '#/study/ch2/the-six-homeowners-forms');
  assert.equal(chapterLabel('ch4b'), 'Ch 4b');
  assert.equal(diagnosticLabel('diag-2', 'Whatever'), 'Diagnostic 2');
});

test('study: real file loads 6 chapters in order, ch4 then ch4b before diag-4, ch5 pending', () => {
  assert.deepEqual(study.chapters.map((c) => c.id), ['ch1', 'ch2', 'ch3', 'ch4', 'ch4b', 'ch5']);
  assert.deepEqual(chaptersForSet(study, 'diag-4').map((c) => c.id), ['ch4', 'ch4b']);
  assert.equal(study.chapters.find((c) => c.id === 'ch5').pending, true);
  assert.equal(study.chapters.filter((c) => c.pending).length, 1);
  assert.deepEqual(normalizeStudy(null).chapters, []);
  assert.equal(normalizeStudy({ chapters: [null, { id: 'a' }, { id: 'a' }] }).chapters.length, 1);
});

/* ---------------- validator ---------------- */

const goodChapter = (over = {}) => ({
  id: 'c1', set_id: 'diag-1', title: 'T', est_minutes: 10,
  sections: [{ heading: 'H', body_markdown: 'body' }],
  key_terms: [{ term: 'a', definition: 'b' }], exam_traps: ['trap'], ca_specifics: [{ rule: 'r', citation: 'c' }], quick_check: [{ q: 'q', a: 'a' }], ...over,
});
const qOk = { sets: [{ id: 'diag-1' }, { id: 'diag-2' }] };
const errs = (raw, q = qOk) => validateStudy(raw, q).errors;

test('validator: accepts the real study.json against the real questions.json (0 errors, 0 warnings)', () => {
  const r = validateStudy(studyRaw, questionsRaw);
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.warnings, []);
  const m = validateStudyMap(mapRaw, studyRaw, questionsRaw);
  assert.deepEqual(m.errors, []);
  assert.deepEqual(m.warnings, []);
});

test('validator: unique ids, required fields, shapes', () => {
  assert.deepEqual(errs({ version: '1', chapters: [goodChapter()] }), []);
  assert.ok(errs({ version: '1', chapters: [goodChapter(), goodChapter()] }).some((e) => /duplicate chapter id "c1"/.test(e)));
  assert.ok(errs({ chapters: [goodChapter({ id: '' })] }).some((e) => /missing a string "id"/.test(e)));
  assert.ok(errs({ chapters: [goodChapter({ id: 'a b' })] }).some((e) => /id may only use/.test(e)));
  assert.ok(errs({ chapters: [goodChapter({ title: '' })] }).some((e) => /"title" is missing/.test(e)));
  assert.ok(errs({ chapters: [goodChapter({ est_minutes: 0 })] }).some((e) => /est_minutes/.test(e)));
  assert.ok(errs({ chapters: [goodChapter({ est_minutes: '30' })] }).some((e) => /est_minutes/.test(e)));
  assert.ok(errs({ chapters: [goodChapter({ set_id: undefined })] }).some((e) => /"set_id" is missing/.test(e)));
  assert.ok(errs({ chapters: [goodChapter({ sections: [] })] }).some((e) => /sections/.test(e)));
  assert.ok(errs({ chapters: [goodChapter({ sections: [{ heading: 'H' }] })] }).some((e) => /body_markdown/.test(e)));
  assert.ok(errs({ chapters: [goodChapter({ sections: [{ body_markdown: 'x' }] })] }).some((e) => /"heading" is missing/.test(e)));
  assert.ok(errs({ chapters: [goodChapter({ key_terms: undefined })] }).some((e) => /"key_terms" must be an array/.test(e)));
  assert.ok(errs({ chapters: [goodChapter({ key_terms: [{ term: 'x' }] })] }).some((e) => /"definition" missing/.test(e)));
  assert.ok(errs({ chapters: [goodChapter({ exam_traps: [''] })] }).some((e) => /exam_traps #1/.test(e)));
  assert.ok(errs({ chapters: [goodChapter({ ca_specifics: [{ rule: 'x' }] })] }).some((e) => /"citation" missing/.test(e)));
  assert.ok(errs({ chapters: [goodChapter({ quick_check: [{ q: 'x' }] })] }).some((e) => /"a" missing/.test(e)));
  assert.ok(errs({ chapters: [goodChapter({ pending: 'yes' })] }).some((e) => /pending/.test(e)));
  assert.ok(errs([]).length && errs(null).length && errs({}).length);
  assert.ok(errs({ chapters: [] }).some((e) => /empty/.test(e)));
});

test('validator: every set_id must exist in questions.json unless the chapter is pending', () => {
  assert.ok(errs({ chapters: [goodChapter({ set_id: 'diag-9' })] }).some((e) => /set_id "diag-9" is not in questions.json/.test(e)));
  assert.deepEqual(errs({ chapters: [goodChapter({ set_id: 'diag-9', pending: true })] }), []);
  const w = validateStudy({ chapters: [goodChapter({ pending: true })] }, qOk).warnings;
  assert.ok(w.some((x) => /pending:true but set "diag-1" now exists/.test(x)));
  assert.ok(validateStudy({ chapters: [goodChapter()] }, qOk).warnings.some((x) => /"diag-2" has no study chapter/.test(x)));
  assert.ok(validateStudy({ chapters: [goodChapter()] }, null).warnings.some((x) => /cross-check skipped/.test(x)));
});

test('validator: study-map entries must point at real chapters and sections', () => {
  const sr = { chapters: [goodChapter({ sections: [{ heading: '1. One', body_markdown: 'x' }, { heading: 'Overview', body_markdown: 'y' }] })] };
  const q = { sets: [{ id: 'diag-1', questions: [{ id: 'q', topic: 'T1', question: 'q', choices: { A: 'a', B: 'b', C: 'c', D: 'd' }, answer: 'A' }] }] };
  const ok = validateStudyMap({ entries: [{ set: 'diag-1', topic: 'T1', chapter: 'c1', section: '1' }, { topic: 'x', chapter: 'c1', section: 'overview' }] }, sr, q);
  assert.deepEqual(ok.errors, []);
  assert.ok(validateStudyMap({ entries: [{ set: 'diag-1', topic: 'T1', chapter: 'zz', section: '1' }] }, sr, q).errors.some((e) => /chapter "zz" not found/.test(e)));
  assert.ok(validateStudyMap({ entries: [{ set: 'diag-1', topic: 'T1', chapter: 'c1', section: '9' }] }, sr, q).errors.some((e) => /section "9" not found/.test(e)));
  assert.ok(validateStudyMap({ entries: [{ set: 'diag-1', topic: 'T1', chapter: 'c1', section: '1' }, { set: 'diag-1', topic: 't1', chapter: 'c1', section: '1' }] }, sr, q).errors.some((e) => /duplicate/.test(e)));
  assert.ok(validateStudyMap({ entries: [{ set: 'diag-1', topic: 'Gone', chapter: 'c1', section: '1' }] }, sr, q).warnings.some((e) => /stale/.test(e)));
  assert.ok(validateStudyMap({}, sr, q).errors.length);
});

test('validator CLI: exit codes, and sync.sh updates nothing unless EVERYTHING validates', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'liq-sync-'));
  const proj = join(tmp, 'site');
  mkdirSync(join(proj, 'data'), { recursive: true });
  for (const d of ['js', 'tools']) cpSync(join(root, d), join(proj, d), { recursive: true });
  cpSync(join(root, 'sync.sh'), join(proj, 'sync.sh'));
  cpSync(join(root, 'package.json'), join(proj, 'package.json'));
  cpSync(join(root, 'data', 'study-map.json'), join(proj, 'data', 'study-map.json'));
  writeFileSync(join(proj, 'data', 'questions.json'), '{"sets":[]}');
  const qSrc = join(tmp, 'q.json');
  const sSrc = join(tmp, 's.json');
  writeFileSync(qSrc, JSON.stringify(questionsRaw));
  writeFileSync(sSrc, JSON.stringify(studyRaw));
  const run = (...a) => spawnSync('bash', [join(proj, 'sync.sh'), ...a], { encoding: 'utf8' });

  // good run copies both
  let r = run(qSrc, sSrc);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.deepEqual(JSON.parse(readFileSync(join(proj, 'data', 'study.json'), 'utf8')), studyRaw);
  assert.deepEqual(JSON.parse(readFileSync(join(proj, 'data', 'questions.json'), 'utf8')), questionsRaw);
  assert.match(r.stdout, /Synced .* -> data\/study.json/);
  r = run(qSrc, sSrc);
  assert.match(r.stdout, /No changes: data\/study.json/);

  // bad study (unknown set_id, not pending) -> exit 1, nothing replaced even though questions changed
  const before = readFileSync(join(proj, 'data', 'study.json'), 'utf8');
  const q2 = JSON.parse(JSON.stringify(questionsRaw));
  q2.sets = q2.sets.slice(0, 2);
  writeFileSync(qSrc, JSON.stringify(q2));
  r = run(qSrc, sSrc);
  assert.equal(r.status, 1, 'study chapters for removed sets must fail validation');
  assert.match(r.stderr + r.stdout, /not in questions.json and the chapter is not pending/);
  assert.equal(readFileSync(join(proj, 'data', 'study.json'), 'utf8'), before);
  assert.equal(JSON.parse(readFileSync(join(proj, 'data', 'questions.json'), 'utf8')).sets.length, questionsRaw.sets.length, 'questions.json must not be replaced when study fails');

  // missing study source: skipped with a warning, questions still sync
  writeFileSync(qSrc, JSON.stringify(questionsRaw));
  r = run(qSrc, join(tmp, 'nope.json'));
  assert.equal(r.status, 0);
  assert.match(r.stderr, /study source not found/);

  // CLI directly
  const cli = (f, ...a) => spawnSync(process.execPath, [join(root, 'tools', 'validate-study.mjs'), f, ...a], { encoding: 'utf8' });
  assert.equal(cli(join(root, 'data', 'study.json'), '--questions', join(root, 'data', 'questions.json'), '--map', join(root, 'data', 'study-map.json')).status, 0);
  writeFileSync(sSrc, '{not json');
  assert.equal(cli(sSrc).status, 1);
  assert.equal(spawnSync(process.execPath, [join(root, 'tools', 'validate-study.mjs')], { encoding: 'utf8' }).status, 2);
});

/* ---------------- missed question -> section mapping ---------------- */

test('mapping: curated entry wins, then topic-only entry, then heading-word match, then the chapter', () => {
  const q = (topic, domain = 'Personal Lines') => ({ topic, domain });
  const a = mapQuestionToStudy(study, mapRaw, 'diag-2', q('Homeowners forms'));
  assert.deepEqual([a.how, a.chapterId, a.sectionSlug], ['curated', 'ch2', 'the-six-homeowners-forms']);
  assert.equal(a.sectionAnchor, 'ch2-the-six-homeowners-forms');
  // same topic string in another set maps to that set's own entry (diag-1 -> ch1 preview section)
  const b = mapQuestionToStudy(study, mapRaw, 'diag-1', q('Homeowners forms'));
  assert.deepEqual([b.how, b.chapterId], ['curated', 'ch1']);
  assert.match(b.sectionHeading, /^8\. Preview/);
  // case-insensitive topic
  assert.equal(mapQuestionToStudy(study, mapRaw, 'diag-2', q('homeowners FORMS')).how, 'curated');
  // topic-only entry applies to any set
  const m2 = { entries: [{ topic: 'Special', chapter: 'ch3', section: '6' }] };
  assert.equal(mapQuestionToStudy(study, m2, 'diag-3', q('Special')).sectionHeading, '6. Commercial crime');
  // auto: a brand-new topic that shares a word with a heading of one of the set's chapters
  const c = mapQuestionToStudy(study, mapRaw, 'diag-3', q('Crime: employee theft', 'Commercial'));
  assert.deepEqual([c.how, c.chapterId, c.sectionHeading], ['auto', 'ch3', '6. Commercial crime']);
  // auto searches all of the set's chapters (diag-4 has ch4 and ch4b)
  const d = mapQuestionToStudy(study, mapRaw, 'diag-4', q('Watercraft exclusions', 'Commercial'));
  assert.deepEqual([d.how, d.chapterId], ['auto', 'ch4b']);
  // chapter fallback = first chapter of the set
  const e = mapQuestionToStudy(study, mapRaw, 'diag-4', q('zzz qqq', 'Commercial'));
  assert.deepEqual([e.how, e.chapterId, e.sectionAnchor], ['chapter', 'ch4', null]);
  // no topic at all
  assert.equal(mapQuestionToStudy(study, mapRaw, 'diag-2', { topic: '', domain: 'Personal Lines' }).how, 'chapter');
  // a set with no chapter, or no study data -> no link
  assert.equal(mapQuestionToStudy(study, mapRaw, 'diag-9', q('Homeowners forms')), null);
  assert.equal(mapQuestionToStudy(null, mapRaw, 'diag-2', q('Homeowners forms')), null);
  // a curated entry that points at a missing section falls through to the automatic match instead of a dead link
  const stale = { entries: [{ set: 'diag-3', topic: 'Ocean marine', chapter: 'ch3', section: '99' }] };
  const f = mapQuestionToStudy(study, stale, 'diag-3', q('Ocean marine', 'Commercial'));
  assert.deepEqual([f.how, f.sectionHeading], ['auto', '7. Inland marine and ocean marine']);
});

test('mapping: helper pieces (resolveSection, tokens)', () => {
  const ch2 = study.chapters.find((c) => c.id === 'ch2');
  assert.equal(resolveSection(ch2, '2').heading, '2. The six homeowners forms');
  assert.equal(resolveSection(ch2, '1').heading, '1. How a homeowners policy is built');
  assert.equal(resolveSection(ch2, '12').heading, '12. Pet insurance (small but easy points)');
  assert.equal(resolveSection(ch2, 'overview').heading, 'Overview');
  assert.equal(resolveSection(ch2, '99'), null);
  assert.equal(resolveSection(null, '1'), null);
  assert.deepEqual(tokens("Workers' compensation: CA claims-made"), ['worker', 'compensation', 'claim', 'made']);
});

test('mapping coverage on the real question bank: every question gets a link, and every curated entry is used', () => {
  const cov = mappingCoverage(study, mapRaw, bank);
  const total = bank.sets.reduce((n, s) => n + s.questions.length, 0);
  assert.equal(cov.total, total);
  assert.equal(cov.none, 0, 'questions with no chapter link: ' + cov.rows.filter((r) => r.how === 'none').map((r) => r.id).join(','));
  assert.equal(cov.curated + cov.auto + cov.chapter, total);
  assert.equal(cov.curated, total, 'questions not covered by a curated entry: ' + cov.rows.filter((r) => r.how !== 'curated').map((r) => r.set + '/' + r.id + ' (' + r.topic + ')').join('; '));
  const used = new Set(cov.rows.map((r) => r.set + '|' + r.topic.toLowerCase()));
  for (const e of mapRaw.entries) assert.ok(used.has(e.set + '|' + e.topic.toLowerCase()), 'unused map entry ' + e.set + ' / ' + e.topic);
  // every target lands in a chapter that belongs to this set or is the explicit diag-1 preview
  for (const r of cov.rows) assert.ok(r.target && /^ch\w+ > /.test(r.target), r.id + ' -> ' + r.target);
});
