// scripts/tracker.ts
import { readFileSync, writeFileSync, existsSync, readdirSync } from 'fs';
import { join } from 'path';

const RAW_JOBS_DIR = join('data', 'jobs_raw');
const EVALUATIONS_DIR = join('data', 'evaluations');
const GAP_CHECK_DIR = join('data', 'gap_checks');
const RESUME_MATCH_DIR = join('data', 'resume_matches');
const TELEGRAM_STATUS_DIR = join('data', 'telegram_status');
const SUBMISSION_DIR = join('data', 'submissions');
const TRACKER_PATH = join('data', 'tracker.csv');

interface RawJob {
  id: string;
  title: string;
  company: string;
  platform: string;
}

function readJsonIfExists(path: string): any | null {
  if (!existsSync(path)) return null;
  return JSON.parse(readFileSync(path, 'utf-8'));
}

function csvEscape(value: string): string {
  if (value.includes(',') || value.includes('"') || value.includes('\n')) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

// Walks the whole pipeline for one job and figures out its final resting state
function determineOutcome(jobId: string): string {
  const evaluation = readJsonIfExists(join(EVALUATIONS_DIR, `${jobId}.json`));
  if (!evaluation) return 'not_yet_scored';
  if (evaluation.decision === 'rejected') return 'rejected_score';

  const gapCheck = readJsonIfExists(join(GAP_CHECK_DIR, `${jobId}.json`));
  if (!gapCheck) return 'not_yet_gap_checked';
  if (gapCheck.decision === 'rejected') return 'rejected_gap';

  const resumeMatch = readJsonIfExists(join(RESUME_MATCH_DIR, `${jobId}.json`));
  if (!resumeMatch) return 'not_yet_matched';

  const telegramStatus = readJsonIfExists(join(TELEGRAM_STATUS_DIR, `${jobId}.json`));
  if (!telegramStatus) return 'not_yet_reviewed';

  if (telegramStatus.outcome === 'reject') return 'user_rejected';
  if (telegramStatus.outcome === 'changes') return 'changes_requested';
  if (telegramStatus.outcome === 'pending') return 'pending_review';

  if (telegramStatus.outcome === 'submit') {
    const submission = readJsonIfExists(join(SUBMISSION_DIR, `${jobId}.json`));
    if (!submission) return 'approved_not_yet_submitted';
    if (submission.status === 'submitted') return 'applied';
    return 'submission_failed';
  }

  return 'unknown';
}

function getScoreInfo(jobId: string): { score: string; reason: string } {
  const evaluation = readJsonIfExists(join(EVALUATIONS_DIR, `${jobId}.json`));
  if (!evaluation) return { score: '', reason: '' };
  return { score: String(evaluation.score ?? ''), reason: evaluation.reasoning ?? '' };
}

function main() {
  if (!existsSync(RAW_JOBS_DIR)) {
    console.log('No data/jobs_raw/ directory found — run scrape.ts first.');
    return;
  }

  const jobFiles = readdirSync(RAW_JOBS_DIR).filter((f) => f.endsWith('.json'));

  const rows: string[] = [
    'job_id,title,company,platform,score,score_reason,outcome,resume_path',
  ];

  let counts: Record<string, number> = {};

  for (const file of jobFiles) {
    const job: RawJob = JSON.parse(readFileSync(join(RAW_JOBS_DIR, file), 'utf-8'));
    const outcome = determineOutcome(job.id);
    const { score, reason } = getScoreInfo(job.id);
    const resumePath = existsSync(join('data', 'tailored_resumes', `${job.id}_v1.pdf`))
      ? join('data', 'tailored_resumes', `${job.id}_v1.pdf`)
      : '';

    counts[outcome] = (counts[outcome] || 0) + 1;

    rows.push(
      [
        csvEscape(job.id),
        csvEscape(job.title),
        csvEscape(job.company),
        csvEscape(job.platform),
        csvEscape(score),
        csvEscape(reason),
        csvEscape(outcome),
        csvEscape(resumePath),
      ].join(',')
    );
  }

  writeFileSync(TRACKER_PATH, rows.join('\n'));

  console.log(`Tracker updated: ${TRACKER_PATH}`);
  console.log(`\nBreakdown across ${jobFiles.length} total jobs:`);
  for (const [outcome, count] of Object.entries(counts).sort((a, b) => b[1] - a[1])) {
    console.log(`  ${outcome}: ${count}`);
  }
}

main();