# Internship Application Agent

An autonomous pipeline that finds internship listings, evaluates whether each
one is worth applying to, drafts a tailored ATS-friendly resume per posting,
fills out the application form, and waits for your approval via Telegram
before submitting anything.

Built for internships specifically — not full-time jobs.

---

## How it works (high level)

```
scrape → score (cheap filter) → gap-check (detailed fit analysis) →
resume reuse-check → resume draft → PDF render → form fill →
Telegram approval → submit → tracker
```

Each stage only processes jobs that survived the previous stage. Cheap
filtering (Haiku) happens first; expensive reasoning (Sonnet) only runs on
jobs that already look worth pursuing. Nothing is ever submitted without an
explicit approval tap in Telegram.

See `AGENTS.md` for the full stage-by-stage pipeline spec.

---

## Setup

### 1. Install dependencies
```bash
npm install
npx playwright install chromium
```

### 2. Install Tectonic (LaTeX compiler, used for resume PDF rendering)
Windows: run the PowerShell installer from tectonic-typesetting.github.io
Mac/Linux: `brew install tectonic` or the equivalent package manager

### 3. Set environment variables / GitHub secrets
| Variable | Where to get it |
|---|---|
| `ANTHROPIC_API_KEY` | console.anthropic.com → API Keys |
| `TELEGRAM_BOT_TOKEN` | Message @BotFather on Telegram → `/newbot` |
| `TELEGRAM_CHAT_ID` | Message your new bot once, then visit `https://api.telegram.org/bot<TOKEN>/getUpdates` |

For local runs, `export` these in your terminal. For automated daily runs,
add them as **repository secrets** in GitHub (Settings → Secrets and
variables → Actions).

### 4. Set a spend limit
In the Anthropic Console, go to Settings → Limits and set a hard monthly
spend cap. This project also has a soft daily-cap tracker in
`scripts/lib/budget.ts` — tune `DAILY_SOFT_CAP_USD` to match your budget.

---

## What YOU need to personalize before running this

If you're copying this project for your own use, everything below is
specific to the original author and must be replaced:

### `profile/` folder — all of it
- `details.md` — your name, email, phone, links, location preferences
- `skills.md` — your actual skills, categorized
- `experience.md` — your actual work/internship history
- `projects.md` — your actual projects
- `resume_feedback.md` — starts empty; fills up over time as you give
  feedback on drafted resumes

### `config/` folder
- `search_criteria.md` — your stipend floor, location preference, dealbreakers
- `job_portals.md` — the companies/ATS slugs you want scraped. The ones
  checked in here (Razorpay, Postman, Stripe, etc.) were chosen for the
  original author's backend/full-stack profile — replace with companies
  relevant to YOUR field and interests. Run `scripts/discover_ats.ts` with
  your own company list to find their Greenhouse/Lever slugs.

### `templates/resume_template.tex`
This is the original author's real resume, genericized into a template with
`{{PLACEHOLDER}}` markers. Replace this with **your own** resume's LaTeX,
templatized the same way — the visual style is personal, and reusing
someone else's resume layout with your content will look identical to
theirs.

### Scripts — no changes needed
Everything in `scripts/` is generic pipeline logic that reads from
`profile/`/`config/`/`templates/` — you shouldn't need to touch the `.ts`
files themselves unless you're changing the pipeline's *behavior* (e.g.
adding a new ATS platform, changing scoring thresholds).

### One constant worth checking
`scripts/score.ts` has `SCORE_THRESHOLD = 3.0` and `gap_check.ts`'s hard
blocker logic — these are tuned informally by the original author. Adjust
based on how strict/lenient you want Stage A/B filtering to be.

---

## Running it

**Manually, one stage at a time:**
```bash
npx tsx scripts/scrape.ts
npx tsx scripts/score.ts
npx tsx scripts/gap_check.ts
npx tsx scripts/resume_match.ts
npx tsx scripts/resume_draft.ts
npx tsx scripts/render_pdf.ts
npx tsx scripts/form_fill.ts
npx tsx scripts/telegram_bot.ts
npx tsx scripts/submit.ts
npx tsx scripts/tracker.ts
```

**Automated, daily:** see `.github/workflows/daily-pipeline.yml` — runs on a
schedule via GitHub Actions once secrets are configured.

---

## Non-negotiable rules (see AGENTS.md for the full list)
- Never submits without an explicit ✅ approval in Telegram
- Never fabricates skills/experience/projects not in `profile/`
- Never holds a browser session open waiting on approval — re-fills fresh
  from scratch on submit instead
- Never deletes a resume that led to an interview/response

---

## Known limitations
- `form_fill.ts` is scoped to Greenhouse-hosted forms; other platforms
  (Workday, custom company forms) aren't supported yet and will fail
  gracefully rather than crash
- Resume reuse-check is judgment-based (an LLM call), not keyword-matching —
  results may vary slightly run to run
- Telegram approval currently polls sequentially, one job at a time