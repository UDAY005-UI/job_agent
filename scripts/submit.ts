// scripts/submit.ts
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync } from 'fs';
import { join } from 'path';
import { chromium } from 'playwright';
import { fillGreenhouseForm, loadContactDetails } from './form_fill';

const RAW_JOBS_DIR = join('data', 'jobs_raw');
const RESUME_DIR = join('data', 'tailored_resumes');
const TELEGRAM_STATUS_DIR = join('data', 'telegram_status');
const SUBMISSION_DIR = join('data', 'submissions');

interface RawJob {
  id: string;
  title: string;
  company: string;
  url?: string;
}

interface TelegramStatus {
  job_id: string;
  outcome: 'submit' | 'changes' | 'reject' | 'pending';
  feedback?: string;
}

interface SubmissionResult {
  job_id: string;
  status: 'submitted' | 'failed';
  submitted_at: string;
  error?: string;
}

function alreadySubmitted(jobId: string): boolean {
  return existsSync(join(SUBMISSION_DIR, `${jobId}.json`));
}

function loadRawJob(jobId: string): RawJob {
  return JSON.parse(readFileSync(join(RAW_JOBS_DIR, `${jobId}.json`), 'utf-8'));
}

function saveSubmissionResult(result: SubmissionResult) {
  if (!existsSync(SUBMISSION_DIR)) mkdirSync(SUBMISSION_DIR, { recursive: true });
  writeFileSync(
    join(SUBMISSION_DIR, `${result.job_id}.json`),
    JSON.stringify(result, null, 2)
  );
}

// Re-fills the form from scratch (fresh browser, fresh session) rather than
// reusing a held-open browser context from form_fill.ts — per the project's
// non-negotiable rule against holding a session open waiting on approval.
async function submitJob(job: RawJob): Promise<SubmissionResult> {
  if (!job.url) {
    return {
      job_id: job.id,
      status: 'failed',
      submitted_at: new Date().toISOString(),
      error: 'No application URL found',
    };
  }

  const resumePdfPath = join(process.cwd(), RESUME_DIR, `${job.id}_v1.pdf`);
  if (!existsSync(resumePdfPath)) {
    return {
      job_id: job.id,
      status: 'failed',
      submitted_at: new Date().toISOString(),
      error: 'No rendered resume PDF found',
    };
  }

  const contact = loadContactDetails();
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();

  try {
    await page.goto(job.url, { waitUntil: 'networkidle', timeout: 30000 });

    // Re-fill exactly as form_fill.ts did — deterministic, same profile data in, same result
    await fillGreenhouseForm(page, contact, resumePdfPath);

    // Greenhouse's standard submit button
    const submitButton = page.locator('#submit_app, button[type="submit"]').first();
    if ((await submitButton.count()) === 0) {
      throw new Error('Could not find a submit button on this form');
    }

    await submitButton.click();
    await page.waitForTimeout(3000); // let the submission request complete

    await browser.close();

    return {
      job_id: job.id,
      status: 'submitted',
      submitted_at: new Date().toISOString(),
    };
  } catch (err: any) {
    await browser.close();
    return {
      job_id: job.id,
      status: 'failed',
      submitted_at: new Date().toISOString(),
      error: err.message || String(err),
    };
  }
}

async function main() {
  if (!existsSync(TELEGRAM_STATUS_DIR)) {
    console.log('No data/telegram_status/ directory found — run telegram_bot.ts first.');
    return;
  }

  const statusFiles = readdirSync(TELEGRAM_STATUS_DIR).filter((f) => f.endsWith('.json'));

  let submitted = 0;
  let failed = 0;
  let skipped = 0;
  let notApproved = 0;

  for (const file of statusFiles) {
    const status: TelegramStatus = JSON.parse(
      readFileSync(join(TELEGRAM_STATUS_DIR, file), 'utf-8')
    );

    // Only ever act on an explicit 'submit' outcome — never on 'changes',
    // 'reject', or 'pending'. This is the one script that does something
    // irreversible, gated strictly behind explicit user approval.
    if (status.outcome !== 'submit') {
      notApproved++;
      continue;
    }

    if (alreadySubmitted(status.job_id)) {
      skipped++;
      continue;
    }

    const job = loadRawJob(status.job_id);
    console.log(`Submitting: ${job.title} @ ${job.company}...`);

    const result = await submitJob(job);
    saveSubmissionResult(result);

    if (result.status === 'submitted') {
      submitted++;
      console.log(`  -> Submitted successfully`);
    } else {
      failed++;
      console.log(`  -> Failed: ${result.error}`);
    }
  }

  console.log(
    `\nDone. ${submitted} submitted, ${failed} failed, ${skipped} already submitted, ` +
    `${notApproved} not approved (changes/reject/pending, skipped).`
  );
}

main();