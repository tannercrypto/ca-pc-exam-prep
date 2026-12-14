// Small, dependency-free Markdown renderer for the study chapters.
// SAFETY MODEL: every piece of text is HTML-escaped BEFORE any tag is generated, and the only tags
// this module ever emits are the fixed ones below. Raw HTML in the source is shown as literal text,
// links are limited to http(s) URLs, and images / event handlers / inline styles are not supported.
// Pure functions (no DOM), so the Node unit tests exercise exactly what the browser runs.

const VOPEN = '\uE000';   // private-use markers: start/end of a "verify" note
const VCLOSE = '\uE001';
const COPEN = '\uE002';   // private-use markers around an extracted inline-code span index
const CCLOSE = '\uE003';

export const VERIFY_LABEL = 'Check against official source';

export function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

const countBold = (s) => (s.match(/\*\*/g) || []).length;

/**
 * Find the "verify" notes in a piece of plain markdown text and wrap each one in private-use
 * markers. The chapters have no special syntax for these notes: they are ordinary words
 * ("Verify ...", "**verify**", "(60 days ...: verify against the form)") inside a sentence,
 * a parenthetical or a table cell. Rules, applied per text block (paragraph, list item, table cell):
 *  1. A match inside a parenthetical marks from the nearest ";" or ":" before it (or just after the
 *     "(") to the closing ")", so "(ISO: 25 miles, 10 days; verify)" marks only "verify".
 *  2. Otherwise it marks the whole sentence/clause: from after the previous ". " "; " ": " "? " "! " (or the
 *     block start) to the next sentence end (". " "? " "! ", punctuation and a closing ** included) or
 *     "; " (the semicolon is left out), or the block end.
 *  3. A second "verify" inside an already-marked range does not start a new note.
 *  4. "says verify" (the chapter explaining its own convention) is not a note.
 *  5. If a range would split a **bold** pair it is widened to the nearest bold marker.
 */
export function markVerify(text) {
  const t = String(text ?? '');
  const re = /\bverify\b/gi;
  const ranges = [];
  let m;
  while ((m = re.exec(t)) !== null) {
    const idx = m.index;
    if (ranges.some((r) => idx >= r[0] && idx < r[1])) continue;
    if (/\bsays\s+\**$/i.test(t.slice(0, idx))) continue;
    let start; let end;
    // open-parenthesis depth scan: is idx inside a ( ... ) pair?
    const stack = [];
    for (let k = 0; k < idx; k++) { if (t[k] === '(') stack.push(k); else if (t[k] === ')') stack.pop(); }
    let close = -1;
    if (stack.length) {
      let depth = 1;
      for (let k = idx; k < t.length; k++) {
        if (t[k] === '(') depth++;
        else if (t[k] === ')' && --depth === 0) { close = k; break; }
      }
    }
    if (stack.length && close !== -1) {
      const open = stack[stack.length - 1];
      const inner = t.slice(open + 1, idx);
      const cut = Math.max(inner.lastIndexOf('; '), inner.lastIndexOf(': '));
      start = cut >= 0 ? open + 1 + cut + 2 : open + 1;
      end = close;
    } else {
      start = 0;
      const sb = /[.?!;:]\*{0,2}\s+/g;
      const head = t.slice(0, idx);
      let sm;
      while ((sm = sb.exec(head)) !== null) start = sm.index + sm[0].length;
      const se = /[.?!]\*{0,2}(?=\s|$)|;(?=\s)/g;
      se.lastIndex = idx;
      const em = se.exec(t);
      end = em ? (em[0] === ';' ? em.index : em.index + em[0].length) : t.length;
    }
    // keep bold pairs intact
    const seg = () => t.slice(start, end);
    if (countBold(seg()) % 2 === 1) {
      const prevBold = t.lastIndexOf('**', start - 1);
      const nextBold = t.indexOf('**', end);
      if (prevBold >= 0 && countBold(t.slice(prevBold, end)) % 2 === 0) start = prevBold;
      else if (nextBold >= 0 && countBold(t.slice(start, nextBold + 2)) % 2 === 0) end = nextBold + 2;
    }
    while (start < end && /\s/.test(t[start])) start++;
    while (end > start && /\s/.test(t[end - 1])) end--;
    if (end > start) ranges.push([start, end]);
  }
  if (!ranges.length) return t;
  ranges.sort((a, b) => a[0] - b[0]);
  const merged = [];
  for (const r of ranges) {
    const last = merged[merged.length - 1];
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]); else merged.push([...r]);
  }
  let out = '';
  let pos = 0;
  for (const [s, e] of merged) { out += t.slice(pos, s) + VOPEN + t.slice(s, e) + VCLOSE; pos = e; }
  return out + t.slice(pos);
}

/** Render inline markdown (bold, italic, code, http(s) links, verify notes) to safe HTML. */
export function renderInline(src, opts = {}) {
  const { verify = true } = opts;
  let t = String(src ?? '').replace(/[\uE000-\uE003]/g, '');   // nobody can forge our markers
  if (verify) t = markVerify(t);
  const codes = [];
  t = t.replace(/`([^`]+)`/g, (_, c) => { codes.push(c); return COPEN + (codes.length - 1) + CCLOSE; });
  t = escapeHtml(t);
  t = t.replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, (_, text, url) => '<a href="' + url + '" target="_blank" rel="noopener noreferrer">' + text + '</a>');
  t = t.replace(/\*\*(?=\S)([\s\S]*?\S)\*\*/g, '<strong>$1</strong>');
  t = t.replace(/(^|[^*\w])\*(?=[^\s*])([^*]*?[^\s*])\*(?!\*)/g, '$1<em>$2</em>');
  t = t.replace(new RegExp(COPEN + '(\\d+)' + CCLOSE, 'g'), (_, n) => '<code>' + escapeHtml(codes[Number(n)]) + '</code>');
  t = t.split(VOPEN).join('<span class="verify-note" data-verify="1"><span class="verify-tag">' + VERIFY_LABEL + '</span> ');
  t = t.split(VCLOSE).join('</span>');
  return t;
}

/* ---------- block level ---------- */

const RE_LIST = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
const RE_HR = /^\s*([-*_])(\s*\1){2,}\s*$/;
const RE_HEAD = /^(#{1,6})\s+(.*?)\s*#*\s*$/;
const RE_FENCE = /^\s*(```|~~~)/;
const RE_TSEP = /^\s*\|?\s*:?-{1,}:?\s*(\|\s*:?-{1,}:?\s*)*\|?\s*$/;
const isTableStart = (lines, i) => /^\s*\|/.test(lines[i]) && i + 1 < lines.length && /\|/.test(lines[i + 1]) && RE_TSEP.test(lines[i + 1]);
const indentOf = (s) => s.replace(/\t/g, '    ').match(/^\s*/)[0].length;

function splitRow(line) {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  return s.split(/(?<!\\)\|/).map((c) => c.replace(/\\\|/g, '|').trim());
}

function renderTable(lines, i) {
  const head = splitRow(lines[i]);
  const aligns = splitRow(lines[i + 1]).map((c) => (/^:-+:$/.test(c) ? 'c' : /-+:$/.test(c) ? 'r' : ''));
  let j = i + 2;
  const rows = [];
  while (j < lines.length && /^\s*\|/.test(lines[j])) { rows.push(splitRow(lines[j])); j++; }
  const cls = (k) => (aligns[k] ? ' class="al-' + aligns[k] + '"' : '');
  const th = head.map((c, k) => '<th scope="col"' + cls(k) + '>' + renderInline(c) + '</th>').join('');
  const body = rows.map((r) => '<tr>' + head.map((_, k) => '<td' + cls(k) + '>' + renderInline(r[k] ?? '') + '</td>').join('') + '</tr>').join('');
  return { html: '<div class="table-wrap" tabindex="0" role="region" aria-label="Table, scrolls sideways"><table><thead><tr>' + th + '</tr></thead><tbody>' + body + '</tbody></table></div>', next: j };
}

function parseList(lines, i) {
  const base = indentOf(lines[i]);
  const first = RE_LIST.exec(lines[i]);
  const root = { ordered: /\d/.test(first[2]), indent: base, start: /\d/.test(first[2]) ? parseInt(first[2], 10) : 1, items: [] };
  const stack = [root];
  let j = i;
  while (j < lines.length) {
    const line = lines[j];
    if (!line.trim()) {
      let k = j + 1;
      while (k < lines.length && !lines[k].trim()) k++;
      if (k < lines.length && RE_LIST.test(lines[k]) && !RE_HR.test(lines[k]) && indentOf(lines[k]) >= base
        && !(indentOf(lines[k]) === base && /\d/.test(RE_LIST.exec(lines[k])[2]) !== root.ordered)) { j = k; continue; }
      break;
    }
    const m = RE_LIST.exec(line);
    if (m && !RE_HR.test(line)) {
      const ind = indentOf(line);
      if (ind < base) break;
      if (ind === base && /\d/.test(m[2]) !== root.ordered) break;   // bullets <-> numbers at the top level start a new list
      while (stack.length > 1 && ind < stack[stack.length - 1].indent) stack.pop();
      let top = stack[stack.length - 1];
      if (ind > top.indent && top.items.length) {
        const parent = top.items[top.items.length - 1];
        const sub = { ordered: /\d/.test(m[2]), indent: ind, start: /\d/.test(m[2]) ? parseInt(m[2], 10) : 1, items: [] };
        parent.children.push(sub);
        stack.push(sub);
        top = sub;
      }
      top.items.push({ text: m[3], children: [] });
      j++;
      continue;
    }
    if (indentOf(line) > 0 && stack[0].items.length) {            // wrapped continuation of the last item
      let top = stack[stack.length - 1];
      let target = top.items[top.items.length - 1];
      if (target) target.text += ' ' + line.trim();
      j++;
      continue;
    }
    break;
  }
  return { list: root, next: j };
}

function renderList(l) {
  const tag = l.ordered ? 'ol' : 'ul';
  const startAttr = l.ordered && l.start !== 1 ? ' start="' + l.start + '"' : '';
  return '<' + tag + startAttr + '>' + l.items.map((it) => '<li>' + renderInline(it.text) + it.children.map(renderList).join('') + '</li>').join('') + '</' + tag + '>';
}

function startsBlock(lines, i) {
  const l = lines[i];
  return RE_HEAD.test(l) || RE_FENCE.test(l) || RE_HR.test(l) || RE_LIST.test(l) || /^\s*>/.test(l) || isTableStart(lines, i);
}

function renderBlocks(lines) {
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }
    if (RE_FENCE.test(line)) {
      const fence = RE_FENCE.exec(line)[1];
      const buf = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith(fence)) buf.push(lines[i++]);
      i++;
      out.push('<pre><code>' + escapeHtml(buf.join('\n')) + '</code></pre>');
      continue;
    }
    const h = RE_HEAD.exec(line);
    if (h) { out.push('<h' + (h[1].length <= 3 ? 3 : 4) + '>' + renderInline(h[2]) + '</h' + (h[1].length <= 3 ? 3 : 4) + '>'); i++; continue; }
    if (RE_HR.test(line)) { out.push('<hr>'); i++; continue; }
    if (isTableStart(lines, i)) { const t = renderTable(lines, i); out.push(t.html); i = t.next; continue; }
    if (/^\s*>/.test(line)) {
      const buf = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) buf.push(lines[i++].replace(/^\s*>\s?/, ''));
      out.push('<blockquote>' + renderBlocks(buf) + '</blockquote>');
      continue;
    }
    if (RE_LIST.test(line)) { const r = parseList(lines, i); out.push(renderList(r.list)); i = r.next; continue; }
    const buf = [line.trim()];
    i++;
    while (i < lines.length && lines[i].trim() && !startsBlock(lines, i)) buf.push(lines[i++].trim());
    out.push('<p>' + renderInline(buf.join(' ')) + '</p>');
  }
  return out.join('\n');
}

/** Render a markdown string to safe HTML. */
export function renderMarkdown(md) {
  return renderBlocks(String(md ?? '').replace(/\r\n?/g, '\n').split('\n'));
}
