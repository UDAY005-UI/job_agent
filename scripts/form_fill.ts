// scripts/form_fill.ts
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync } from 'fs';
import { join } from 'path';
import { chromium, Page } from 'playwright';

const RAW_JOBS_DIR = join('data', 'jobs_raw');
const RESUME_DIR = join('data', 'tailored_resumes');
const FORM_FILL_DIR = join('data', 'form_fills');
const DETAILS_PATH = join('profile', 'details.md');

interface RawJob {
  id: string;
  title: string;
  company: string;
  platform: string;
  location?: string;
  url?: string;
  content?: string;
}

interface FormFillResult {
  job_id: string;
  status: 'filled' | 'failed' | 'needs_manual_input';
  screenshot_path: string | null;
  flagged_fields: string[];
  error?: string;
}

function alreadyFilled(jobId: string): boolean {
  return existsSync(join(FORM_FILL_DIR, `${jobId}.json`));
}

function loadRawJob(jobId: string): RawJob {
  return JSON.parse(readFileSync(join(RAW_JOBS_DIR, `${jobId}.json`), 'utf-8'));
}

// Pull just the flat contact fields needed for form-filling — parsed loosely 
// from details.md since it's plain markdown, not structured JSON
export function loadContactDetails(): { name: string; email: string; phone: string; linkedin: string; github: string } {
  const raw = readFileSync(DETAILS_PATH, 'utf-8');
  const getField = (label: string): string => {
    const match = raw.match(new RegExp(`- ${label}:\\s*(.+)`, 'i'));
    return match ? match[1].trim() : '';
  };
  return {
    name: getField('Name'),
    email: getField('Email'),
    phone: getField('Phone'),
    linkedin: getField('LinkedIn'),
    github: getField('GitHub'),
  };
}

function saveResult(result: FormFillResult) {
  if (!existsSync(FORM_FILL_DIR)) mkdirSync(FORM_FILL_DIR, { recursive: true });
  writeFileSync(
    join(FORM_FILL_DIR, `${result.job_id}.json`),
    JSON.stringify(result, null, 2)
  );
}

// Greenhouse's standard embedded application form uses fairly consistent
// field naming across companies. These selectors target the common ones —
// inspect the live form and adjust if a specific company's form differs.
export async function fillGreenhouseForm(
  page: Page,
  contact: ReturnType<typeof loadContactDetails>,
  resumePdfPath: string
): Promise<string[]> {
  const flagged: string[] = [];

  const trySelectorFill = async (selectors: string[], value: string, label: string) => {
    if (!value) {
      flagged.push(label);
      return;
    }
    for (const selector of selectors) {
      const el = page.locator(selector).first();
      if ((await el.count()) > 0) {
        await el.fill(value);
        return;
      }
    }
    flagged.push(label);
  };

  // Common Greenhouse field id/name patterns
  await trySelectorFill(
    ['#first_name', 'input[name="job_application[first_name]"]'],
    contact.name.split(' ')[0],
    'first_name'
  );
  await trySelectorFill(
    ['#last_name', 'input[name="job_application[last_name]"]'],
    contact.name.split(' ').slice(1).join(' '),
    'last_name'
  );
  await trySelectorFill(
    ['#email', 'input[name="job_application[email]"]'],
    contact.email,
    'email'
  );
  await trySelectorFill(
    ['#phone', 'input[name="job_application[phone]"]'],
    contact.phone,
    'phone'
  );

  // LinkedIn/GitHub are often separate custom question fields — try label-based matching
  const linkedinField = page.locator('input[id*="linkedin" i], input[name*="linkedin" i]').first();
  if ((await linkedinField.count()) > 0 && contact.linkedin) {
    await linkedinField.fill(contact.linkedin);
  } else {
    flagged.push('linkedin');
  }

  const githubField = page.locator('input[id*="github" i], input[name*="github" i]').first();
  if ((await githubField.count()) > 0 && contact.github) {
    await githubField.fill(contact.github);
  } else {
    flagged.push('github');
  }

  // Resume upload — Greenhouse typically uses a file input near a "Resume/CV" label
  const resumeInput = page.locator('input[type="file"][name*="resume" i]').first();
  if ((await resumeInput.count()) > 0) {
    await resumeInput.setInputFiles(resumePdfPath);
  } else {
    flagged.push('resume_upload');
  }

  // Free-text fields (cover letter, "why us", etc.) — flag rather than fabricate,
  // per the project's non-negotiable rule against inventing original content
  const textareas = page.locator('textarea');
  const textareaCount = await textareas.count();
  for (let i = 0; i < textareaCount; i++) {
    const textarea = textareas.nth(i);
    const isEmpty = (await textarea.inputValue()) === '';
    if (isEmpty) {
      const name = (await textarea.getAttribute('name')) || `textarea_${i}`;
      flagged.push(`free_text:${name}`);
    }
  }

  return flagged;
}

async function processJob(
  job: RawJob,
  contact: ReturnType<typeof loadContactDetails>
): Promise<FormFillResult> {
  if (!job.url) {
    return {
      job_id: job.id,
      status: 'failed',
      screenshot_path: null,
      flagged_fields: [],
      error: 'No application URL found for this job',
    };
  }

  const resumePdfPath = join(process.cwd(), RESUME_DIR, `${job.id}_v1.pdf`);
  if (!existsSync(resumePdfPath)) {
    return {
      job_id: job.id,
      status: 'failed',
      screenshot_path: null,
      flagged_fields: [],
      error: 'No rendered resume PDF found — run render_pdf.ts first',
    };
  }

  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();

  try {
    await page.goto(job.url, { waitUntil: 'networkidle', timeout: 30000 });

    const flagged = await fillGreenhouseForm(page, contact, resumePdfPath);

    if (!existsSync(FORM_FILL_DIR)) mkdirSync(FORM_FILL_DIR, { recursive: true });
    const screenshotPath = join(FORM_FILL_DIR, `${job.id}_screenshot.png`);
    await page.screenshot({ path: screenshotPath, fullPage: true });

    await browser.close();

    return {
      job_id: job.id,
      status: flagged.length > 0 ? 'needs_manual_input' : 'filled',
      screenshot_path: screenshotPath,
      flagged_fields: flagged,
    };
  } catch (err: any) {
    await browser.close();
    return {
      job_id: job.id,
      status: 'failed',
      screenshot_path: null,
      flagged_fields: [],
      error: err.message || String(err),
    };
  }
}

async function main() {
  if (!existsSync(RESUME_DIR)) {
    console.log('No data/tailored_resumes/ directory found — run resume_draft.ts and render_pdf.ts first.');
    return;
  }

  const contact = loadContactDetails();
  const pdfFiles = readdirSync(RESUME_DIR).filter((f) => f.endsWith('_v1.pdf'));

  let filled = 0;
  let needsInput = 0;
  let failed = 0;
  let skipped = 0;

  for (const file of pdfFiles) {
    const jobId = file.replace('_v1.pdf', '');

    if (alreadyFilled(jobId)) {
      skipped++;
      continue;
    }

    const rawJobPath = join(RAW_JOBS_DIR, `${jobId}.json`);
    if (!existsSync(rawJobPath)) {
      console.error(`  -> Missing raw job data for ${jobId}, skipping`);
      continue;
    }
    const job = loadRawJob(jobId);

    console.log(`Filling form for: ${job.title} @ ${job.company}...`);

    const result = await processJob(job, contact);
    saveResult(result);

    if (result.status === 'filled') {
      filled++;
      console.log(`  -> Filled cleanly, screenshot saved`);
    } else if (result.status === 'needs_manual_input') {
      needsInput++;
      console.log(`  -> Filled with flagged fields: ${result.flagged_fields.join(', ')}`);
    } else {
      failed++;
      console.log(`  -> Failed: ${result.error}`);
    }
  }

  console.log(
    `\nDone. ${filled} filled cleanly, ${needsInput} need manual input, ${failed} failed, ${skipped} already processed.`
  );
}

main();