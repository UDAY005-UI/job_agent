// scripts/telegram_bot.ts
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync } from 'fs';
import { join } from 'path';

const RAW_JOBS_DIR = join('data', 'jobs_raw');
const RESUME_DIR = join('data', 'tailored_resumes');
const FORM_FILL_DIR = join('data', 'form_fills');
const GAP_CHECK_DIR = join('data', 'gap_checks');
const TELEGRAM_STATUS_DIR = join('data', 'telegram_status');

const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN || '';
const CHAT_ID = process.env.TELEGRAM_CHAT_ID || '';
const API_BASE = `https://api.telegram.org/bot${BOT_TOKEN}`;

const POLL_INTERVAL_MS = 5000;
const POLL_TIMEOUT_MS = 6 * 60 * 60 * 1000; // give up waiting after 6 hours, leave pending

interface RawJob {
  id: string;
  title: string;
  company: string;
}

interface FormFillResult {
  job_id: string;
  status: 'filled' | 'failed' | 'needs_manual_input';
  screenshot_path: string | null;
  flagged_fields: string[];
}

interface GapCheckResult {
  job_id: string;
  requirements: { requirement: string; status: string; ignorable: boolean | null; reason: string }[];
}

interface TelegramStatus {
  job_id: string;
  outcome: 'submit' | 'changes' | 'reject' | 'pending';
  feedback?: string;
}

function alreadyResolved(jobId: string): boolean {
  if (!existsSync(join(TELEGRAM_STATUS_DIR, `${jobId}.json`))) return false;
  const status: TelegramStatus = JSON.parse(
    readFileSync(join(TELEGRAM_STATUS_DIR, `${jobId}.json`), 'utf-8')
  );
  return status.outcome !== 'pending';
}

function loadRawJob(jobId: string): RawJob {
  return JSON.parse(readFileSync(join(RAW_JOBS_DIR, `${jobId}.json`), 'utf-8'));
}

function loadGapCheck(jobId: string): GapCheckResult | null {
  const path = join(GAP_CHECK_DIR, `${jobId}.json`);
  if (!existsSync(path)) return null;
  return JSON.parse(readFileSync(path, 'utf-8'));
}

function saveStatus(status: TelegramStatus) {
  if (!existsSync(TELEGRAM_STATUS_DIR)) mkdirSync(TELEGRAM_STATUS_DIR, { recursive: true });
  writeFileSync(
    join(TELEGRAM_STATUS_DIR, `${status.job_id}.json`),
    JSON.stringify(status, null, 2)
  );
}

function buildSummary(job: RawJob, gapCheck: GapCheckResult | null, formFill: FormFillResult): string {
  let text = `*${job.title}* @ ${job.company}\n\n`;

  if (gapCheck) {
    const softGaps = gapCheck.requirements.filter((r) => r.status === 'unmet' && r.ignorable === true);
    if (softGaps.length > 0) {
      text += `_Soft gaps (not blockers):_ ${softGaps.map((g) => g.requirement).join(', ')}\n\n`;
    }
  }

  if (formFill.status === 'needs_manual_input') {
    text += `⚠️ *Needs your attention:* ${formFill.flagged_fields.join(', ')}\n\n`;
  } else if (formFill.status === 'filled') {
    text += `✅ Form filled cleanly, no flagged fields.\n\n`;
  }

  return text;
}

// Send a photo (screenshot) with an inline keyboard attached to the caption message
async function sendReviewMessage(job: RawJob, formFill: FormFillResult, summary: string): Promise<void> {
  if (!formFill.screenshot_path || !existsSync(formFill.screenshot_path)) {
    throw new Error(`No screenshot found for ${job.id}`);
  }

  const form = new FormData();
  form.append('chat_id', CHAT_ID);
  form.append('caption', summary);
  form.append('parse_mode', 'Markdown');
  form.append(
    'reply_markup',
    JSON.stringify({
      inline_keyboard: [
        [
          { text: '✅ Submit', callback_data: `submit:${job.id}` },
          { text: '✏️ Changes', callback_data: `changes:${job.id}` },
          { text: '❌ Reject', callback_data: `reject:${job.id}` },
        ],
      ],
    })
  );

  const imageBuffer = readFileSync(formFill.screenshot_path);
  const blob = new Blob([imageBuffer], { type: 'image/png' });
  form.append('photo', blob, `${job.id}_screenshot.png`);

  const res = await fetch(`${API_BASE}/sendPhoto`, {
    method: 'POST',
    body: form,
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Telegram sendPhoto failed: ${errText}`);
  }

  // Also send the actual resume PDF as a document, so it's easy to open/forward
  const resumePdfPath = join(RESUME_DIR, `${job.id}_v1.pdf`);
  if (existsSync(resumePdfPath)) {
    const pdfBuffer = readFileSync(resumePdfPath);
    const pdfBlob = new Blob([pdfBuffer], { type: 'application/pdf' });
    const docForm = new FormData();
    docForm.append('chat_id', CHAT_ID);
    docForm.append('document', pdfBlob, `${job.id}_resume.pdf`);
    await fetch(`${API_BASE}/sendDocument`, { method: 'POST', body: docForm });
  }
}

// Poll getUpdates for a callback_query matching this job's buttons
async function waitForResponse(jobId: string): Promise<TelegramStatus> {
  const startTime = Date.now();
  let lastUpdateId = 0;

  while (Date.now() - startTime < POLL_TIMEOUT_MS) {
    const res = await fetch(`${API_BASE}/getUpdates?offset=${lastUpdateId + 1}&timeout=30`);
    const data = await res.json();

    for (const update of data.result || []) {
      lastUpdateId = Math.max(lastUpdateId, update.update_id);

      if (update.callback_query) {
        const callbackData: string = update.callback_query.data;
        const [action, callbackJobId] = callbackData.split(':');

        if (callbackJobId === jobId) {
          // Acknowledge the button press so Telegram stops showing a loading spinner
          await fetch(`${API_BASE}/answerCallbackQuery`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ callback_query_id: update.callback_query.id }),
          });

          if (action === 'submit') {
            return { job_id: jobId, outcome: 'submit' };
          } else if (action === 'reject') {
            return { job_id: jobId, outcome: 'reject' };
          } else if (action === 'changes') {
            // For 'changes', a follow-up text message from the user is the feedback.
            // Keep polling briefly for the next text message in the same chat.
            const feedback = await waitForTextFeedback(lastUpdateId);
            return { job_id: jobId, outcome: 'changes', feedback };
          }
        }
      }
    }

    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
  }

  // Timed out — leave as pending, don't block the whole run on one slow response
  return { job_id: jobId, outcome: 'pending' };
}

async function waitForTextFeedback(afterUpdateId: number): Promise<string> {
  const deadline = Date.now() + 10 * 60 * 1000; // 10 minutes to type feedback
  let lastUpdateId = afterUpdateId;

  while (Date.now() < deadline) {
    const res = await fetch(`${API_BASE}/getUpdates?offset=${lastUpdateId + 1}&timeout=30`);
    const data = await res.json();

    for (const update of data.result || []) {
      lastUpdateId = Math.max(lastUpdateId, update.update_id);
      if (update.message?.text) {
        return update.message.text;
      }
    }
  }

  return '(no feedback text received)';
}

async function main() {
  if (!BOT_TOKEN || !CHAT_ID) {
    console.error('TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID must be set. Exiting.');
    process.exit(1);
  }

  if (!existsSync(FORM_FILL_DIR)) {
    console.log('No data/form_fills/ directory found — run form_fill.ts first.');
    return;
  }

  const formFillFiles = readdirSync(FORM_FILL_DIR).filter(
    (f) => f.endsWith('.json') && !f.includes('_screenshot')
  );

  let sent = 0;
  let approved = 0;
  let rejected = 0;
  let changesRequested = 0;
  let pending = 0;
  let skipped = 0;

  for (const file of formFillFiles) {
    const formFill: FormFillResult = JSON.parse(readFileSync(join(FORM_FILL_DIR, file), 'utf-8'));
    const jobId = formFill.job_id;

    if (formFill.status === 'failed') continue; // nothing to review, form-fill itself failed

    if (alreadyResolved(jobId)) {
      skipped++;
      continue;
    }

    const job = loadRawJob(jobId);
    const gapCheck = loadGapCheck(jobId);
    const summary = buildSummary(job, gapCheck, formFill);

    console.log(`Sending review for: ${job.title} @ ${job.company}...`);

    try {
      await sendReviewMessage(job, formFill, summary);
      sent++;

      console.log(`  -> Waiting for your response in Telegram...`);
      const status = await waitForResponse(jobId);
      saveStatus(status);

      if (status.outcome === 'submit') {
        approved++;
        console.log(`  -> ✅ Approved`);
      } else if (status.outcome === 'reject') {
        rejected++;
        console.log(`  -> ❌ Rejected`);
      } else if (status.outcome === 'changes') {
        changesRequested++;
        console.log(`  -> ✏️ Changes requested: ${status.feedback}`);
      } else {
        pending++;
        console.log(`  -> Still pending (no response within timeout)`);
      }
    } catch (err) {
      console.error(`  -> Failed to send/process review for ${jobId}:`, err);
    }
  }

  console.log(
    `\nDone. ${sent} sent for review — ${approved} approved, ${rejected} rejected, ` +
    `${changesRequested} changes requested, ${pending} pending, ${skipped} already resolved.`
  );
}

main();