#!/usr/bin/env node
// Validate study.json (and optionally the missed-question map) for the practice-test site.
// Usage: node tools/validate-study.mjs <study.json> --questions <questions.json> [--map <study-map.json>]
// Exit 0 = valid (warnings allowed), exit 1 = problems found.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { normalizeStudy, resolveSection, mappingCoverage } from '../js/study.mjs';
import { normalizeData } from '../js/logic.mjs';

const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
const nonEmpty = (v) => typeof v === 'string' && v.trim() !== '';
const RAW_HTML = /<\/?[a-zA-Z][^>]*>/;

/**
 * Checks: required fields, unique chapter ids, every set_id exists in questions.json OR the chapter is
 * pending:true, section headings/bodies, and the shapes of key_terms / exam_traps / ca_specifics / quick_check.
 * questionsRaw may be null to skip the set_id cross-check (a warning is added).
 */
export function validateStudy(raw, questionsRaw) {
  const errors = [];
  const warnings = [];
  if (!isObj(raw)) return { errors: ['root must be a JSON object'], warnings, chapters: 0 };
  if (!nonEmpty(raw.version)) warnings.push('root.version is missing');
  if (!Array.isArray(raw.chapters)) return { errors: ['root.chapters must be an array'], warnings, chapters: 0 };
  if (raw.chapters.length === 0) errors.push('root.chapters is empty');

  let setIds = null;
  if (isObj(questionsRaw) && Array.isArray(questionsRaw.sets)) setIds = new Set(questionsRaw.sets.map((s) => (s && typeof s.id === 'string' ? s.id.trim() : '')).filter(Boolean));
  else warnings.push('questions.json not supplied: set_id cross-check skipped');

  const ids = new Map();
  const covered = new Set();
  raw.chapters.forEach((c, ci) => {
    const cl = 'chapter #' + (ci + 1);
    if (!isObj(c)) { errors.push(cl + ' is not an object'); return; }
    const id = nonEmpty(c.id) ? c.id.trim() : '';
    const L = id || cl;
    if (!id) errors.push(cl + ' is missing a string "id"');
    else if (ids.has(id)) errors.push('duplicate chapter id "' + id + '" (' + cl + ' and ' + ids.get(id) + ')');
    else ids.set(id, cl);
    if (id && !/^[A-Za-z0-9_-]+$/.test(id)) errors.push(L + ': id may only use letters, digits, "-" and "_"');
    if (!nonEmpty(c.title)) errors.push(L + ': "title" is missing');
    if (!(Number.isFinite(c.est_minutes) && c.est_minutes > 0)) errors.push(L + ': "est_minutes" must be a positive number');
    if (c.pending != null && typeof c.pending !== 'boolean') errors.push(L + ': "pending" must be true or false');

    if (!nonEmpty(c.set_id)) errors.push(L + ': "set_id" is missing');
    else {
      covered.add(c.set_id.trim());
      if (setIds && !setIds.has(c.set_id.trim()) && c.pending !== true) errors.push(L + ': set_id "' + c.set_id + '" is not in questions.json and the chapter is not pending:true');
      if (setIds && setIds.has(c.set_id.trim()) && c.pending === true) warnings.push(L + ': pending:true but set "' + c.set_id + '" now exists in questions.json (remove pending)');
    }

    if (!Array.isArray(c.sections) || c.sections.length === 0) errors.push(L + ': "sections" must be a non-empty array');
    else {
      const heads = new Set();
      c.sections.forEach((s, si) => {
        const sl = L + ' section #' + (si + 1);
        if (!isObj(s)) { errors.push(sl + ' is not an object'); return; }
        if (!nonEmpty(s.heading)) errors.push(sl + ': "heading" is missing');
        else if (heads.has(s.heading.trim())) warnings.push(sl + ': duplicate heading "' + s.heading.trim() + '"');
        else heads.add(s.heading.trim());
        if (!nonEmpty(s.body_markdown)) errors.push(sl + ': "body_markdown" is missing or empty');
        else if (RAW_HTML.test(s.body_markdown)) warnings.push(sl + ': contains what looks like raw HTML; it will be shown as literal text');
      });
    }

    const arr = (name, check) => {
      if (!Array.isArray(c[name])) { errors.push(L + ': "' + name + '" must be an array'); return; }
      if (c[name].length === 0) warnings.push(L + ': "' + name + '" is empty');
      c[name].forEach((x, i) => { const why = check(x); if (why) errors.push(L + ' ' + name + ' #' + (i + 1) + ': ' + why); });
    };
    arr('key_terms', (x) => (!isObj(x) ? 'not an object' : !nonEmpty(x.term) ? '"term" missing' : !nonEmpty(x.definition) ? '"definition" missing' : ''));
    arr('exam_traps', (x) => (nonEmpty(x) ? '' : 'must be non-empty text'));
    arr('ca_specifics', (x) => (!isObj(x) ? 'not an object' : !nonEmpty(x.rule) ? '"rule" missing' : !nonEmpty(x.citation) ? '"citation" missing' : ''));
    arr('quick_check', (x) => (!isObj(x) ? 'not an object' : !nonEmpty(x.q) ? '"q" missing' : !nonEmpty(x.a) ? '"a" missing' : ''));
  });
  if (setIds) for (const s of setIds) if (!covered.has(s)) warnings.push('question set "' + s + '" has no study chapter');
  return { errors, warnings, chapters: raw.chapters.length };
}

/** Validate data/study-map.json against the study chapters and questions. */
export function validateStudyMap(mapRaw, studyRaw, questionsRaw) {
  const errors = [];
  const warnings = [];
  if (!isObj(mapRaw)) return { errors: ['map root must be a JSON object'], warnings, entries: 0 };
  if (!Array.isArray(mapRaw.entries)) return { errors: ['map.entries must be an array'], warnings, entries: 0 };
  const study = normalizeStudy(studyRaw);
  const data = normalizeData(questionsRaw);
  const known = new Set();
  for (const s of data.sets) for (const q of s.questions) known.add(s.id + '\u0000' + q.topic.toLowerCase());
  const seen = new Set();
  mapRaw.entries.forEach((e, i) => {
    const l = 'map entry #' + (i + 1);
    if (!isObj(e)) { errors.push(l + ' is not an object'); return; }
    if (!nonEmpty(e.topic)) errors.push(l + ': "topic" missing');
    if (!nonEmpty(e.chapter)) errors.push(l + ': "chapter" missing');
    const key = (e.set || '*') + '\u0000' + String(e.topic || '').toLowerCase();
    if (seen.has(key)) errors.push(l + ': duplicate (set, topic) "' + (e.set || '*') + ' / ' + e.topic + '"');
    seen.add(key);
    const ch = study.chapters.find((c) => c.id === e.chapter);
    if (nonEmpty(e.chapter) && !ch) errors.push(l + ': chapter "' + e.chapter + '" not found in study.json');
    if (ch && e.section != null && !resolveSection(ch, e.section)) errors.push(l + ': section "' + e.section + '" not found in ' + e.chapter);
    if (e.set && !data.sets.some((s) => s.id === e.set)) warnings.push(l + ': set "' + e.set + '" not in questions.json');
    else if (e.set && nonEmpty(e.topic) && !known.has(e.set + '\u0000' + e.topic.toLowerCase())) warnings.push(l + ': no question in ' + e.set + ' has topic "' + e.topic + '" (stale entry)');
  });
  return { errors, warnings, entries: mapRaw.entries.length };
}

function readJson(file, label, errors) {
  try { return JSON.parse(readFileSync(file, 'utf8')); } catch (e) { errors.push(label + ' ' + file + ' is not readable JSON: ' + e.message); return null; }
}

function main(argv) {
  const args = argv.slice(2);
  const file = args.find((a) => !a.startsWith('--') && args[args.indexOf(a) - 1] !== '--questions' && args[args.indexOf(a) - 1] !== '--map');
  const opt = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : null; };
  const qFile = opt('--questions');
  const mFile = opt('--map');
  if (!file) { console.error('usage: validate-study.mjs <study.json> [--questions <questions.json>] [--map <study-map.json>]'); return 2; }
  const fatal = [];
  const study = readJson(file, 'study file', fatal);
  const questions = qFile ? readJson(qFile, 'questions file', fatal) : null;
  const map = mFile ? readJson(mFile, 'map file', fatal) : null;
  if (fatal.length) { for (const e of fatal) console.error('ERROR: ' + e); return 1; }
  const r = validateStudy(study, questions);
  let mr = { errors: [], warnings: [], entries: 0 };
  if (map) mr = validateStudyMap(map, study, questions);
  for (const w of [...r.warnings, ...mr.warnings]) console.warn('WARN:  ' + w);
  for (const e of [...r.errors, ...mr.errors]) console.error('ERROR: ' + e);
  console.log(file + ': ' + r.chapters + ' chapter(s), ' + r.errors.length + ' error(s), ' + r.warnings.length + ' warning(s)' + (map ? '; map: ' + mr.entries + ' entr' + (mr.entries === 1 ? 'y' : 'ies') + ', ' + mr.errors.length + ' error(s), ' + mr.warnings.length + ' warning(s)' : ''));
  if (map && questions && !r.errors.length && !mr.errors.length) {
    const cov = mappingCoverage(normalizeStudy(study), map, normalizeData(questions));
    console.log('missed-question coverage: ' + cov.total + ' questions -> ' + cov.curated + ' curated section, ' + cov.auto + ' auto section, ' + cov.chapter + ' chapter only, ' + cov.none + ' no chapter');
  }
  return r.errors.length || mr.errors.length ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exit(main(process.argv));
