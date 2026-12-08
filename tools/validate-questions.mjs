#!/usr/bin/env node
// Validate questions.json for the practice-test site.
// Usage: node tools/validate-questions.mjs <path-to-questions.json>
// Exit 0 = valid (warnings allowed), exit 1 = problems found.
import { readFileSync } from 'node:fs';

const LETTERS = ['A', 'B', 'C', 'D'];
const file = process.argv[2];
if (!file) { console.error('usage: validate-questions.mjs <questions.json>'); process.exit(2); }

const errors = [];
const warnings = [];
let raw;
try {
  raw = JSON.parse(readFileSync(file, 'utf8'));
} catch (e) {
  console.error(`ERROR: ${file} is not valid JSON: ${e.message}`);
  process.exit(1);
}

const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
if (!isObj(raw)) errors.push('root must be a JSON object');
else if (!Array.isArray(raw.sets)) errors.push('root.sets must be an array');
else if (raw.sets.length === 0) warnings.push('root.sets is empty');

const setIds = new Map();
const qIds = new Map();
let totalQ = 0;

if (isObj(raw) && Array.isArray(raw.sets)) {
  raw.sets.forEach((s, si) => {
    const sl = `set #${si + 1}`;
    if (!isObj(s)) { errors.push(`${sl} is not an object`); return; }
    const sid = typeof s.id === 'string' ? s.id.trim() : '';
    if (!sid) errors.push(`${sl} is missing a string "id"`);
    else if (setIds.has(sid)) errors.push(`duplicate set id "${sid}" (${sl} and ${setIds.get(sid)})`);
    else setIds.set(sid, sl);
    if (typeof s.title !== 'string' || !s.title.trim()) warnings.push(`${sid || sl} has no "title"`);
    if (!Array.isArray(s.questions)) { errors.push(`${sid || sl}: "questions" must be an array`); return; }
    if (s.questions.length === 0) warnings.push(`${sid || sl} has no questions`);

    s.questions.forEach((q, qi) => {
      totalQ++;
      const ql = `${sid || sl} question #${qi + 1}${q && q.id ? ` (${q.id})` : ''}`;
      if (!isObj(q)) { errors.push(`${ql} is not an object`); return; }
      const id = typeof q.id === 'string' ? q.id.trim() : '';
      if (!id) errors.push(`${ql} is missing a string "id"`);
      else if (qIds.has(id)) errors.push(`duplicate question id "${id}" (${ql} and ${qIds.get(id)})`);
      else qIds.set(id, ql);
      if (typeof q.question !== 'string' || !q.question.trim()) errors.push(`${ql}: "question" text is missing`);
      if (!q.domain) warnings.push(`${ql}: no "domain" (will show as "Uncategorized")`);

      const ch = q.choices;
      let choiceKeys = [];
      if (!isObj(ch)) errors.push(`${ql}: "choices" must be an object with keys A-D`);
      else {
        choiceKeys = Object.keys(ch);
        const missing = LETTERS.filter((l) => !(l in ch));
        const extra = choiceKeys.filter((k) => !LETTERS.includes(k));
        if (missing.length || extra.length || choiceKeys.length !== 4) {
          errors.push(`${ql}: must have exactly 4 choices A-D (found: ${choiceKeys.join(',') || 'none'})`);
        }
        for (const l of LETTERS) {
          if (l in ch && (typeof ch[l] !== 'string' || !ch[l].trim())) errors.push(`${ql}: choice ${l} is empty or not text`);
        }
      }
      const ans = typeof q.answer === 'string' ? q.answer.trim().toUpperCase() : '';
      if (!LETTERS.includes(ans)) errors.push(`${ql}: answer ${JSON.stringify(q.answer)} is not one of A-D`);
      else if (isObj(ch) && !(ans in ch)) errors.push(`${ql}: answer ${ans} has no matching choice`);
      if (q.answer !== ans && typeof q.answer === 'string') warnings.push(`${ql}: answer "${q.answer}" is not uppercase`);

      if (q.wrong == null) warnings.push(`${ql}: no "wrong" reasons`);
      else if (!isObj(q.wrong)) errors.push(`${ql}: "wrong" must be an object`);
      else {
        for (const k of Object.keys(q.wrong)) {
          if (!LETTERS.includes(k.toUpperCase())) warnings.push(`${ql}: wrong{} has unexpected key "${k}"`);
          else if (k.toUpperCase() === ans) warnings.push(`${ql}: wrong{} includes the correct answer ${ans}`);
        }
        if (LETTERS.includes(ans)) {
          const miss = LETTERS.filter((l) => l !== ans && !(l in q.wrong));
          if (miss.length) warnings.push(`${ql}: no "wrong" reason for ${miss.join(', ')}`);
        }
      }
      if (typeof q.explanation !== 'string' || !q.explanation.trim()) warnings.push(`${ql}: no explanation`);
    });
  });
}

for (const w of warnings) console.warn(`WARN:  ${w}`);
for (const e of errors) console.error(`ERROR: ${e}`);
const sets = isObj(raw) && Array.isArray(raw.sets) ? raw.sets.length : 0;
console.log(`${file}: ${sets} set(s), ${totalQ} question(s), ${errors.length} error(s), ${warnings.length} warning(s)`);
process.exit(errors.length ? 1 : 0);
