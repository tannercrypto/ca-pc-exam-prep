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

## Sync new question sets

LICENSE IQ can drop new sets into `/workspace/license-iq/app/questions.json`, then:

```bash
./sync.sh            # validates the source, then updates data/questions.json only if valid
```

Or commit the file straight into `data/questions.json` in this repo (run
`node tools/validate-questions.mjs data/questions.json` first).

## Test

```bash
npm test                                   # unit tests (node:test)
python3 -m http.server 8765 &              # any static server
SITE_URL=http://127.0.0.1:8765/ node tests/e2e.mjs
SITE_URL=http://127.0.0.1:8765/ node tests/e2e-extra.mjs
```

The e2e tests need `puppeteer-core` (set `PUPPETEER_CORE` to its path if it isn't installed here).
