# CA P&C Exam Practice

Static, mobile-first practice-test site for the California Property & Casualty Broker-Agent exam.
Plain HTML/CSS/JS (ES modules), no backend, no build step, no third-party scripts, fonts or trackers.
All paths are relative, so it works from a GitHub Pages project subpath such as `/ca-pc-exam-prep/`.

## Files

| Path | Purpose |
|---|---|
| `index.html` | App shell (hash routes: `#/`, `#/setup/<setId>`, `#/exam`, `#/results/<attemptId>`, `#/history`) |
| `css/styles.css` | Mobile-first styles, light/dark via `prefers-color-scheme`, 48px tap targets |
| `js/logic.mjs` | Pure logic: normalize data, shuffle/remap answers, scoring, timer, export (shared with tests) |
| `js/app.mjs` | UI, routing, localStorage history, JSON export |
| `data/questions.json` | Copy of the question bank (synced from LICENSE IQ's file) |
| `sync.sh` | Copies `/workspace/license-iq/app/questions.json` here and validates it |
| `tools/validate-questions.mjs` | Validator (JSON parses, 4 choices A-D, answer in A-D, unique ids) |
| `tests/unit.test.mjs` | Node unit tests for shuffle/remap, scoring, timer, export, validator |
| `tests/e2e.mjs`, `tests/e2e-extra.mjs` | Headless-Chrome end-to-end tests (need `puppeteer-core`) |
| `js/markdown.mjs` | Small safe Markdown renderer for the study chapters (escapes all HTML; also finds "verify" notes) |
| `js/study.mjs` | Study data: normalize `study.json`, section anchors, missed-question → section mapping |
| `data/study.json` | Copy of the study chapters (synced from LICENSE IQ's `study.json`) |
| `data/study-map.json` | Hand-written map: question topic → chapter section (this repo owns it; not synced) |
| `tools/validate-study.mjs` | Validator for `study.json` and `study-map.json` |
| `tests/study.test.mjs`, `tests/e2e-study.mjs` | Unit tests and browser test for the study feature |
| `.nojekyll` | Tells GitHub Pages to serve files as-is |

## Question data format

Loaded dynamically from `data/questions.json`; nothing about sets or questions is hardcoded.

```
{ "version": 1, "exam": "...", "source_note": "...",
  "sets": [ { "id": "diag-1", "title": "...", "type"?: "full-exam", "time_limit_minutes"?: 195,
              "questions": [ { "id", "domain", "topic", "ca_specific", "difficulty",
                               "question", "choices": {"A","B","C","D"}, "answer": "A"-"D",
                               "explanation", "wrong": {"<original key>": "reason"} } ] } ] }
```

Optional fields may be missing. The app shows "Uncategorized" for a missing domain and skips
the explanation / wrong-reason blocks when absent. A question without 4 choices or with an
answer outside A-D is skipped and listed in a "Data notes" box on the home page.

## Features

- Set picker with question counts and the last score per set.
- One-question-at-a-time (Previous/Next + question navigator) or scrollable list; switch any time.
- Per-question "? Guess" and "Flag for review" toggles.
- Exam mode: no feedback until submit. Answer positions are shuffled each attempt; the attempt
  stores the display order, and results/exports record both the displayed letter and the original key.
- Confirm before submitting with unanswered questions.
- Optional countdown timer (default 195 min for full exams: 150+ questions, or a set `type`/title
  that says exam, or `time_limit_minutes`); auto-submits at zero.
- Results: score, % , per-domain table, guessed (and how many right), wrong while confident,
  unanswered, flagged; review of every question with explanations and wrong-choice reasons,
  using displayed letters; filters All / Wrong / Guessed / Flagged.
- Attempt history in localStorage; "Export results JSON" (one attempt or all).
- Unfinished attempts are saved and can be resumed.

Scoring notes: unanswered questions count as wrong in the score, but are not counted as
"wrong while confident". "Wrong while confident" = answered, wrong, and not marked as a guess.

## Study chapters

Routes: `#/study` (list), `#/study/<chapterId>` (chapter), `#/study/<chapterId>/<section-slug>` (deep link to one
section, e.g. `#/study/ch2/the-six-homeowners-forms`). Every section is an element with id
`<chapterId>-<slug>`; the fixed blocks are `-key-terms`, `-exam-traps`, `-ca-specifics`, `-quick-check`.

- **Study tab**: one card per chapter with title, estimated minutes and the diagnostic it prepares for
  (ch4 and ch4b both prepare for Diagnostic 4, in that order). A chapter marked `pending: true` (ch5) shows
  "Coming with diag-5" but can still be opened and read.
- **Chapter view**: markdown sections (tables scroll sideways inside their own box), key terms, exam traps
  (highlighted), California specifics with citation pills, and a quick check whose answers stay hidden until the
  question is tapped. "Mark chapter as read" is remembered in `localStorage` (`capc.study.v1`).
- **Read the chapter first**: the setup screen of each diagnostic shows a card linking the matching chapter(s)
  with *Read chapter* and *Start anyway* (starts the diagnostic with the options currently chosen). Once the
  chapter is marked read, the card turns into a small "Chapter read ✓" note.
- **Missed questions → chapter section** (results page). Each wrong or unanswered question gets a link, and a
  "Study these sections" card groups them. How the target is picked, in order:
  1. **Curated map** (`data/study-map.json`): an entry for the question's *set id + topic* (exact,
     case-insensitive) names a chapter and a section (`"section": "2"` = the heading that starts "2.").
     An entry without `set` applies to every set. All 70 topics in diag-1…diag-4 are covered this way, written
     by hand from the section contents.
  2. **Automatic heading-word match**: for a topic with no entry, the section of this set's chapters whose
     *heading* shares a word with the question's *topic* (small stop-word list, naive plural stemming); the
     question's *domain* words only break ties. Shown as the same link; `data-how="auto"`.
  3. **Chapter**: otherwise the first chapter written for the set (`data-how="chapter"`).
  4. A set with no chapter gets no link.
  `node tools/validate-study.mjs data/study.json --questions data/questions.json --map data/study-map.json`
  prints the coverage and fails if a map entry points at a missing chapter or section.
- **Verify notes**: the chapters have no special syntax for "still being checked" points; they are the plain
  word *verify* inside a sentence, a parenthetical or a table cell (e.g. `(60 days in the ISO form: verify against
  the form)`, `**verify the current limit** before quoting`). `markVerify()` in `js/markdown.mjs` marks the smallest
  sensible span (the parenthetical, or the sentence/clause) and renders it as a dashed blue callout with a
  "Check against official source" tag. The one sentence that explains the convention ("Where this chapter says
  verify…") is left plain. A legend at the top of a chapter says how many there are.
- **Safety**: all text is HTML-escaped before the renderer adds its fixed set of tags; raw HTML in the data is
  shown as text, links are http(s) only, no images, no inline styles or event handlers, no external scripts or
  CDNs. Study data is optional: if `data/study.json` can't be loaded, the practice tests still work and the
  Study tab says it is unavailable.

## Sync new question sets

`./sync.sh [questions.json] [study.json]` validates and copies BOTH files (study source defaults to
`/workspace/license-iq/app/study.json`). Nothing in `data/` is replaced unless everything validates: the study
validator checks required fields, unique chapter ids, that every `set_id` exists in the *new* `questions.json` (or
the chapter is `pending: true`), and `data/study-map.json`. If the study source file is missing, that step is skipped
with a warning.


LICENSE IQ can drop new sets into `/workspace/license-iq/app/questions.json`, then:

```bash
./sync.sh            # validates the source, then updates data/questions.json only if valid
```

Or commit the file straight into `data/questions.json` in this repo (run
`node tools/validate-questions.mjs data/questions.json` first).

## Test

```bash
npm test                                   # unit tests (node:test): tests/unit.test.mjs + tests/study.test.mjs
python3 -m http.server 8765 &              # any static server (serve the repo under /ca-pc-exam-prep/)
SITE_URL=http://127.0.0.1:8765/ca-pc-exam-prep/ node tests/e2e.mjs
SITE_URL=http://127.0.0.1:8765/ca-pc-exam-prep/ node tests/e2e-extra.mjs
SITE_URL=http://127.0.0.1:8765/ca-pc-exam-prep/ node tests/e2e-study.mjs
```

**The e2e tests never write to the live results table.** `e2e-extra.mjs` and `e2e-study.mjs` always answer every
request to the Supabase host locally; `e2e.mjs` does the same unless you deliberately set `E2E_LIVE_SAVE=1`
(only for a throwaway project).

The e2e tests need `puppeteer-core` (set `PUPPETEER_CORE` to its path if it isn't installed here).
