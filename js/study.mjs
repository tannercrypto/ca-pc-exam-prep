// Study chapters: normalization, anchors, and the missed-question -> chapter-section mapping.
// Pure logic (no DOM) so Node tests and the browser share it.

const str = (v) => (typeof v === 'string' ? v.trim() : v == null ? '' : String(v).trim());

export function slugify(s) {
  return str(s).toLowerCase().replace(/^\d+[.)]\s*/, '').replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/, '') || 'section';
}

/** "Ch 4b" for id "ch4b". */
export function chapterLabel(id) {
  const m = /^ch(.+)$/i.exec(str(id));
  return m ? 'Ch ' + m[1] : str(id);
}

/** "Diagnostic 2" for set id "diag-2"; otherwise the set title (or id). */
export function diagnosticLabel(setId, setTitle) {
  const m = /^diag-(\d+)$/i.exec(str(setId));
  if (m) return 'Diagnostic ' + m[1];
  return str(setTitle) || str(setId);
}

/**
 * Normalize study.json. Never throws: bad chapters are skipped. Each section gets a stable anchor
 * (element id "<chapterId>-<slug>") used by deep links (#/study/<chapterId>/<slug>).
 */
export function normalizeStudy(raw) {
  const out = { version: null, sourceNote: '', chapters: [], warnings: [] };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) { out.warnings.push('study.json root is not an object'); return out; }
  out.version = raw.version ?? null;
  out.sourceNote = str(raw.source_note);
  const chs = Array.isArray(raw.chapters) ? raw.chapters : [];
  const seen = new Set();
  chs.forEach((c, ci) => {
    if (!c || typeof c !== 'object') { out.warnings.push('Chapter #' + (ci + 1) + ' is not an object; skipped'); return; }
    const id = str(c.id);
    if (!id || seen.has(id)) { out.warnings.push('Chapter #' + (ci + 1) + ' has a missing or duplicate id; skipped'); return; }
    seen.add(id);
    const title = str(c.title) || id;
    const cut = title.indexOf(': ');
    const used = new Set(['key-terms', 'exam-traps', 'ca-specifics', 'quick-check']); // reserved for the fixed blocks
    const sections = (Array.isArray(c.sections) ? c.sections : [])
      .filter((s) => s && typeof s === 'object' && (str(s.heading) || str(s.body_markdown)))
      .map((s) => {
        const heading = str(s.heading) || 'Section';
        let slug = slugify(heading);
        let n = 2;
        const base = slug;
        while (used.has(slug)) slug = base + '-' + n++;
        used.add(slug);
        return { heading, slug, anchor: id + '-' + slug, body: typeof s.body_markdown === 'string' ? s.body_markdown : '' };
      });
    out.chapters.push({
      id,
      setId: str(c.set_id),
      title,
      mainTitle: cut > 0 ? title.slice(0, cut) : title,
      subtitle: cut > 0 ? title.slice(cut + 2) : '',
      estMinutes: Number.isFinite(Number(c.est_minutes)) && Number(c.est_minutes) > 0 ? Math.round(Number(c.est_minutes)) : null,
      pending: c.pending === true,
      sections,
      keyTerms: (Array.isArray(c.key_terms) ? c.key_terms : []).filter((k) => k && str(k.term)).map((k) => ({ term: str(k.term), definition: str(k.definition) })),
      examTraps: (Array.isArray(c.exam_traps) ? c.exam_traps : []).map(str).filter(Boolean),
      caSpecifics: (Array.isArray(c.ca_specifics) ? c.ca_specifics : []).filter((k) => k && str(k.rule)).map((k) => ({ rule: str(k.rule), citation: str(k.citation) })),
      quickCheck: (Array.isArray(c.quick_check) ? c.quick_check : []).filter((k) => k && str(k.q)).map((k) => ({ q: str(k.q), a: str(k.a) })),
    });
  });
  return out;
}

export const chapterById = (study, id) => (study ? study.chapters.find((c) => c.id === id) || null : null);
export const chaptersForSet = (study, setId) => (study ? study.chapters.filter((c) => c.setId === setId) : []);

/**
 * Resolve a section key from the map to a section of a chapter.
 * "2" matches the heading that starts with "2." ; any other text matches a heading exactly (case-insensitive).
 */
export function resolveSection(chapter, key) {
  if (!chapter) return null;
  const k = str(key);
  if (!k) return null;
  if (/^\d+$/.test(k)) return chapter.sections.find((s) => new RegExp('^' + k + '[.)]\\s').test(s.heading)) || null;
  return chapter.sections.find((s) => s.heading.toLowerCase() === k.toLowerCase()) || null;
}

/* ---------- missed question -> study section ---------- */

const STOP = new Set(['a', 'an', 'and', 'the', 'of', 'for', 'to', 'in', 'on', 'or', 'vs', 'with', 'ca', 'by', 'is', 'are', 'from', 'at', 'policy', 'coverage']);
function stem(w) {
  let s = w.toLowerCase();
  if (s.length > 4 && s.endsWith('ies')) s = s.slice(0, -3) + 'y';
  else if (s.length > 3 && s.endsWith('s') && !s.endsWith('ss')) s = s.slice(0, -1);
  return s;
}
export function tokens(text) {
  return [...new Set(str(text).replace(/['\u2019]s\b/g, '').split(/[^A-Za-z0-9]+/).filter(Boolean).map(stem).filter((w) => w.length > 1 && !STOP.has(w)))];
}

/** Auto matcher: a section whose HEADING shares a word with the topic. Domain words only break ties. */
export function autoMatchSection(chapters, topic, domain) {
  const tt = tokens(topic);
  const dt = tokens(domain);
  let best = null;
  for (const ch of chapters) {
    for (const sec of ch.sections) {
      const ht = new Set(tokens(sec.heading));
      const hits = tt.filter((w) => ht.has(w)).length;
      if (!hits) continue;
      const score = hits * 3 + dt.filter((w) => ht.has(w)).length * 0.5;
      if (!best || score > best.score) best = { chapter: ch, section: sec, score };
    }
  }
  return best;
}

/**
 * Map one question to a place in the study chapters. Order:
 *  1. curated  - data/study-map.json entry for (set, topic); topic-only entries (no "set") apply to every set
 *  2. auto     - a section heading in this set's chapters that shares a word with the question topic
 *  3. chapter  - the first chapter written for this set (no section)
 * Returns { chapterId, sectionAnchor, sectionSlug, sectionHeading, how } or null when the set has no chapter.
 */
export function mapQuestionToStudy(study, map, setId, question) {
  if (!study || !question) return null;
  const topic = str(question.topic).toLowerCase();
  const entries = map && Array.isArray(map.entries) ? map.entries : [];
  const hit = topic && (entries.find((e) => e.set === setId && str(e.topic).toLowerCase() === topic)
    || entries.find((e) => !e.set && str(e.topic).toLowerCase() === topic));
  if (hit) {
    const ch = chapterById(study, hit.chapter);
    const sec = ch ? resolveSection(ch, hit.section) : null;
    if (ch && sec) return { chapterId: ch.id, sectionAnchor: sec.anchor, sectionSlug: sec.slug, sectionHeading: sec.heading, how: 'curated' };
    if (ch && !hit.section) return { chapterId: ch.id, sectionAnchor: null, sectionSlug: null, sectionHeading: null, how: 'curated' };
  }
  const chapters = chaptersForSet(study, setId);
  if (!chapters.length) return null;
  const auto = topic ? autoMatchSection(chapters, question.topic, question.domain) : null;
  if (auto) return { chapterId: auto.chapter.id, sectionAnchor: auto.section.anchor, sectionSlug: auto.section.slug, sectionHeading: auto.section.heading, how: 'auto' };
  return { chapterId: chapters[0].id, sectionAnchor: null, sectionSlug: null, sectionHeading: null, how: 'chapter' };
}

/** Hash for a mapped target, e.g. #/study/ch2/the-six-homeowners-forms */
export function studyHash(chapterId, sectionSlug) {
  return '#/study/' + encodeURIComponent(chapterId) + (sectionSlug ? '/' + encodeURIComponent(sectionSlug) : '');
}

/** How well the map covers a normalized questions object. */
export function mappingCoverage(study, map, data) {
  const c = { total: 0, curated: 0, auto: 0, chapter: 0, none: 0, rows: [] };
  for (const s of data.sets) {
    for (const q of s.questions) {
      c.total++;
      const r = mapQuestionToStudy(study, map, s.id, q);
      const how = r ? r.how : 'none';
      c[how]++;
      c.rows.push({ set: s.id, id: q.id, topic: q.topic, how, target: r ? r.chapterId + (r.sectionHeading ? ' > ' + r.sectionHeading : '') : null });
    }
  }
  return c;
}
