# Internship Application Agent — Master Instructions

## 1. What this is

An autonomous agent that finds internship listings, evaluates whether each one
is genuinely worth applying to, drafts a fresh ATS-friendly resume tailored to
each posting, and fills out the application form — pausing for human approval
via Telegram before anything is actually submitted.

This is NOT a full-time-job agent. Filter strictly to internships only, unless
the user changes the `job_preference` setting below.

---

## 2. Core features

- Configurable, expandable list of job portals to scrape
- Job-type preference filter (internship / job / part-time / full-time) —
  currently set to **internship only**
- Two-stage evaluation: worthiness score, then detailed requirement-by-requirement
  gap analysis
- "Ignorable shortcoming" judgment — distinguishes soft preferences from hard
  blockers
- Fresh resume drafted per job (never reused verbatim), pulling only from
  verified profile data — never fabricated
- Resume similarity/reuse check — adjusts a close-match past resume instead of
  drafting from scratch, to save cost
- ATS-friendly formatting on every generated resume
- Automated form-filling via browser automation
- Telegram-based human-in-the-loop approval before final submission
- Feedback loop: per-job resume redraft AND standing style-guide learning
  across all future resumes
- Resume storage policy based on outcome (pending / rejected / responded),
  not just recency
- Cost tracking with both a hard console-side spend limit and a soft
  code-side daily budget cap

---

## 3. Environment variables

Required, set locally via `export` or in GitHub repo secrets for automated runs:

```dotenv
TELEGRAM_BOT_TOKEN=
TELEGRAM_CHAT_ID=
ANTHROPIC_API_KEY=
```

| Variable | Purpose | Where to get it |
|---|---|---|
| `ANTHROPIC_API_KEY` | Powers `score.ts`, `gap_check.ts`, `resume_match.ts`, `resume_draft.ts` | console.anthropic.com → API Keys |
| `TELEGRAM_BOT_TOKEN` | Auth for `telegram_bot.ts` to send/receive messages | Message @BotFather → `/newbot` |
| `TELEGRAM_CHAT_ID` | Tells the bot which chat to send reviews to | Message your bot once, then check `https://api.telegram.org/bot<TOKEN>/getUpdates` |

Never commit actual values for these — keep a `.env.example` with the keys
blank (as above) checked into the repo, and the real `.env` (or exported
shell variables) gitignored.

---

## 4. Data the agent has access to

```
profile/
├── details.md            # name, email, phone, links
├── skills.md              # full skill inventory
├── experience.md          # every role/internship, with specifics
├── projects.md            # each project, tech stack, what it did
├── resume_feedback.md     # standing distilled style rules (see Section 9)
└── past_resumes/
    ├── backend_resume.pdf
    └── frontend_resume.pdf

config/
├── job_portals.md         # ATS company slugs + aggregator fallback, user-editable
└── search_criteria.md     # job_preference, stipend floor, dealbreakers

data/
├── jobs_raw/              # scraped postings, one file per job
├── evaluations/           # Stage A score + reasoning per job
├── gap_checks/            # Stage B requirement-by-requirement analysis
├── resume_matches/        # reuse-check decision (found / not_found) per job
├── tailored_resumes/
│   ├── job_<id>_v1.json   # structured resume data (source of truth)
│   ├── job_<id>_v1.pdf    # rendered output
│   └── job_<id>_v2.json   # if redrafted after feedback
├── form_fills/            # form-fill results + screenshots
├── telegram_status/       # approve/changes/reject outcome per job
├── submissions/           # final submit result per job
├── budget_tracker.json    # daily soft-cap spend tracking
└── tracker.csv            # one row per job: score, outcome, resume path

templates/
└── resume_template.tex    # LaTeX resume template with {{PLACEHOLDER}} markers

Rule: NEVER invent details not present in profile/. If a job requires
something not covered in the profile, treat it as an unmet requirement,
not as something to fabricate around.
```

---

## 5. Full pipeline

```
1. SCRAPE (scripts/discover_ats.ts, then scripts/scrape.ts)
   For each portal in config/job_portals.md, fetch new postings matching
   job_preference (internship only, currently). Save each as a new file
   in data/jobs_raw/.

2. STAGE A — WORTHINESS SCORE (scripts/score.ts, cheap model)
   For each new posting:
     - Compare against config/search_criteria.md (stipend floor, dealbreakers)
     - Score overall worthiness 1.0–5.0
     - If score < 3.0 → log as rejected, stop here, move to next job
     - If score >= 3.0 → proceed to Stage B

3. STAGE B — GAP ANALYSIS (scripts/gap_check.ts, stronger model)
   - List every requirement in the posting
   - Mark each as: met / unmet
   - For each unmet requirement, judge: hard blocker or soft/ignorable
     (internships usually treat "years of experience" asks as soft;
     a required specific language/tool the user has zero exposure to
     is usually a hard blocker)
   - If any hard blocker exists → log as rejected, stop here
   - Otherwise → proceed to resume reuse-check

4. RESUME REUSE CHECK (scripts/resume_match.ts, cheap model, judgment-based)
   - Send job requirements + summaries of past resumes to the model
   - Ask for a found/not_found judgment (not keyword matching — a model call,
     since things like "1 month experience" satisfying "0-1 years" needs
     actual reasoning, not string overlap)
   - found → ADJUST that resume (targeted edits, not full redraft)
   - not_found → DRAFT FROM SCRATCH using profile/ data

5. RESUME DRAFT (scripts/resume_draft.ts, stronger model)
   - In both branches, apply every standing rule in profile/resume_feedback.md
   - Output structured resume JSON (never a PDF directly) to
     data/tailored_resumes/job_<id>_v1.json

6. RENDER PDF (scripts/render_pdf.ts, no API call — pure templating)
   - Fill templates/resume_template.tex with the resume JSON's fields
   - Compile via Tectonic (local LaTeX engine, not Overleaf's website)
   - Save as data/tailored_resumes/job_<id>_v1.pdf

7. FORM FILL (scripts/form_fill.ts, Playwright, Greenhouse-scoped for now)
   - Open the application form via browser automation
   - Map form fields to profile/ data
   - Upload the tailored resume PDF (must exist before this step)
   - Fill any free-text fields (cover letter, "why us") conservatively,
     using only profile/ content — flag anything requiring a genuinely
     original answer as "needs manual input" rather than inventing one
   - Take a full-page screenshot of the completed (unsubmitted) form

8. TELEGRAM REVIEW (scripts/telegram_bot.ts)
   - Send: screenshot of filled form + resume PDF + score/gap-analysis summary
   - Present inline buttons: ✅ Submit / ✏️ Request changes / ❌ Reject
   - WAIT for a response — do not proceed on timeout, just leave pending

9a. ON ✅ SUBMIT (scripts/submit.ts)
   - Re-open a FRESH browser, re-fill from scratch (never reuse a held-open
     session — sessions/CSRF tokens may have expired by approval time)
   - Click the real submit button
   - Log outcome = "applied" in tracker.csv

9b. ON ✏️ REQUEST CHANGES (see Section 7 for full feedback handling)
   - Take the user's stated complaint (sent as a follow-up Telegram message)
   - Redraft resume (v2, v3...) incorporating the specific feedback
   - Also append a distilled general rule to profile/resume_feedback.md
   - Cap at 3 redraft rounds per job — after that, flag for fully manual
     handling rather than looping indefinitely
   - Re-send for review (back to step 8)

9c. ON ❌ REJECT
   - Discard, log outcome = "user_rejected" in data/telegram_status/
   - Move to next job

10. TRACK (scripts/tracker.ts)
   Walks every job through all prior stages' saved files and determines its
   final state (rejected_score, rejected_gap, applied, user_rejected,
   pending_review, etc.) — one row per job in tracker.csv.
```

---

## 6. Cases and edge handling

| Case | Behavior |
|---|---|
| Job scores well but has one soft-ignorable gap | Proceed to resume drafting; mention the gap isn't a blocker in the Telegram summary so the user knows it exists |
| Job requires a skill with zero overlap in profile | Hard blocker → reject at Stage B, never fabricate the skill |
| A near-identical resume already exists | Reuse-and-adjust path, not full redraft |
| User doesn't respond to Telegram within the timeout window | Leave the application in "pending_review" state; no browser session is held open waiting |
| User requests changes more than 3 times on one job | Flag for manual handling instead of continuing to loop |
| Free-text field needs a genuinely original answer (e.g. essay-style "why this company") | Flag as "needs manual input," do not auto-fill with invented content |
| Daily soft budget cap reached | Stop new Stage B+ processing (gap-check, resume draft); still allowed to do cheap Stage A scoring/logging so nothing is missed, just not fully processed until cap resets |
| Console-level hard spend limit reached | All API calls fail — this is the non-negotiable backstop |
| Resume outcome later gets a response/interview | Never delete this resume — exempt from any cleanup |
| Resume rejected/no response after 60–90 days | Eligible for cleanup once total stored count per role-category exceeds the cap |
| Form platform isn't Greenhouse | `form_fill.ts` fails gracefully and logs the failure rather than crashing — not yet supported |

---

## 7. Feedback and learning loop

Two distinct scopes — both required:

**A. Per-job (immediate):** when the user requests changes, redraft *that job's*
resume incorporating the specific complaint. Store each revision and the
feedback that prompted it alongside the job's resume files.

**B. Standing (persistent):** distill the *general principle* behind repeated
feedback (not the raw complaint) into `profile/resume_feedback.md`. Every
future resume draft — for any job — must read and respect this file. Example
entries: "prefers metrics/numbers in bullets over vague descriptions,"
"avoid the word 'passionate.'"

Do not log the same standing rule twice — check if an equivalent rule already
exists before appending.

---

## 8. Resume storage and reuse policy

- Every resume has a paired JSON (source of truth) + PDF (rendered output),
  same filename base — never store PDF alone
- Reuse check is judgment-based (an LLM call in `resume_match.ts`), not
  keyword-matching — handles nuance like "1 month" satisfying "0-1 years"
- Cleanup is **outcome-based, not age-based**:
  - Pending/applied → never auto-delete
  - Responded/interviewed → never auto-delete (proven template)
  - Rejected or unresponded after 60–90 days → eligible for cleanup once
    total count per role-category exceeds cap (~5 per category, ~100 total
    as a starting ceiling — revisit after a month of real usage)

---

## 9. Cost controls

- **Hard limit (Console):** set a monthly spend limit in the Anthropic
  Console (Settings → Limits), or simply disable auto-reload so spend is
  capped at whatever credit balance exists. This is the non-negotiable
  backstop against bugs, infinite loops, or leaked keys.
- **Soft limit (code):** `scripts/lib/budget.ts` tracks cumulative daily
  spend. If the soft cap is hit, `gap_check.ts` and `resume_draft.ts` stop
  processing further jobs in that run; `score.ts` (Stage A) keeps running
  regardless, since cheap filtering shouldn't stall on a tight budget.
- **Model routing for cost:** Stage A (worthiness score) and the resume
  reuse-check use the cheaper model; Stage B (gap analysis) and resume
  drafting use the stronger model, since those steps need real judgment.
- **Prompt caching:** profile/ data and search criteria are marked
  `cache_control: ephemeral` since they're identical input across every
  call in a run — full price once, ~10% price on every subsequent hit.

---

## 10. Rules (non-negotiable)

- Never submit an application without an explicit ✅ from the user
- Never fabricate skills, experience, or projects not present in profile/
- Never let a redraft loop run indefinitely — cap at 3 rounds, then flag
  for manual handling
- Never delete a resume that led to a response/interview
- Never hold a browser session open waiting on user approval — always
  re-fill from scratch on submit instead