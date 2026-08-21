// scripts/resume_match.ts
import { readdirSync, readFileSync, writeFileSync, existsSync, mkdirSync } from 'fs';
import { join } from 'path';

const MODEL = 'claude-haiku-4-5-20251001';

const RAW_JOBS_DIR = join('data', 'jobs_raw');
const GAP_CHECK_DIR = join('data', 'gap_checks');
const RESUME_DIR = join('data', 'tailored_resumes');
const RESUME_MATCH_DIR = join('data', 'resume_matches'); // own folder, not evaluations/

interface RawJob {
  id: string;
  title: string;
  company: string;
  platform: string;
  location?: string;
  url?: string;
  content?: string;
}

interface Contact {
  email: string;
  phone: string;
  linkedin: string;
  github: string;
}

interface Experience {
  role: string;
  company: string;
  duration: string;
  bullets: string[];
}

interface Project {
  name: string;
  stack: string;
  bullets: string[];
}

interface Education {
  college: string;
  degree: string;
  expected: string;
  relatedCourseSubjects: string;
}

interface Resume {
  job_id: string;
  name: string;
  contact: Contact;
  summary: string;
  skills: string[];
  experience: Experience[];
  projects: Project[];
  education: Education;
}

interface ResumeMatchResult {
  job_id: string;
  decision: 'found' | 'not_found';
  matched_resume_job_id: string | null;
  reason: string;
}

interface GapCheckResult {
  job_id: string;
  decision: 'proceed' | 'rejected';
}

function alreadyMatched(jobId: string): boolean {
  return existsSync(join(RESUME_MATCH_DIR, `${jobId}.json`));
}

function extractJson(text: string): any {
  const cleaned = text.replace(/```json\s*|\s*```/g, '').trim();
  return JSON.parse(cleaned);
}

function loadRawJob(jobId: string): RawJob {
  return JSON.parse(readFileSync(join(RAW_JOBS_DIR, `${jobId}.json`), 'utf-8'));
}

// Get the latest saved resume per distinct job_id (skip older versions of the same job)
function loadPastResumes(): Resume[] {
  if (!existsSync(RESUME_DIR)) return [];

  const files = readdirSync(RESUME_DIR).filter((f) => f.endsWith('.json'));
  const latestByJobId = new Map<string, { file: string; version: number }>();

  for (const file of files) {
    // filenames look like: job_<id>_v2.json
    const match = file.match(/^(.+)_v(\d+)\.json$/);
    if (!match) continue;
    const [, baseId, versionStr] = match;
    const version = parseInt(versionStr, 10);
    const existing = latestByJobId.get(baseId);
    if (!existing || version > existing.version) {
      latestByJobId.set(baseId, { file, version });
    }
  }

  return Array.from(latestByJobId.values()).map(({ file }) =>
    JSON.parse(readFileSync(join(RESUME_DIR, file), 'utf-8'))
  );
}

async function checkMatch(
  job: RawJob,
  pastResumes: Resume[]
): Promise<ResumeMatchResult> {
  // Only send a lightweight fingerprint per resume, not the full document —
  // summary + skills + top experience bullets is enough for the model to judge fit
  const resumeSummaries = pastResumes.map((r) => ({
    resume_job_id: r.job_id,
    summary: r.summary,
    skills: r.skills,
    experience_highlights: r.experience.flatMap((e) => e.bullets).slice(0, 4),
  }));

  const resumeBlock = {
    type: 'text',
    text: `Here are summaries of past tailored resumes already drafted:

${JSON.stringify(resumeSummaries, null, 2)}`,
  };

  const jobBlock = {
    type: 'text',
    text: `NEW JOB POSTING:
Title: ${job.title}
Company: ${job.company}
Description: ${(job.content || '').slice(0, 3000)}

Judge whether any ONE of the past resumes above is close enough to this new 
job that it could be lightly adjusted, rather than drafting a completely new 
resume from scratch. Use practical judgment, not strict keyword matching — 
e.g. "1 month of experience" satisfies a "0-1 years experience" requirement, 
similar tech stacks count as a match even if not identical.

Respond ONLY with valid JSON, no other text, in this exact format:
{
  "decision": "found" | "not_found",
  "matched_resume_job_id": "<resume_job_id from above, or null if not_found>",
  "reason": "<one sentence explaining the decision>"
}`,
  };

  const response = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': process.env.ANTHROPIC_API_KEY || '',
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model: MODEL,
      max_tokens: 300,
      messages: [{ role: 'user', content: [resumeBlock, jobBlock] }],
    }),
  });

  if (!response.ok) {
    const errText = await response.text();
    throw new Error(`API error (${response.status}): ${errText}`);
  }

  const data = await response.json();
  const textBlock = data.content.find((b: any) => b.type === 'text');
  const parsed = extractJson(textBlock.text);

  return {
    job_id: job.id,
    decision: parsed.decision,
    matched_resume_job_id: parsed.matched_resume_job_id || null,
    reason: parsed.reason,
  };
}

function saveMatchResult(result: ResumeMatchResult) {
  if (!existsSync(RESUME_MATCH_DIR)) mkdirSync(RESUME_MATCH_DIR, { recursive: true });
  writeFileSync(
    join(RESUME_MATCH_DIR, `${result.job_id}.json`),
    JSON.stringify(result, null, 2)
  );
}

async function main() {
  if (!process.env.ANTHROPIC_API_KEY) {
    console.error('ANTHROPIC_API_KEY environment variable is not set. Exiting.');
    process.exit(1);
  }

  if (!existsSync(GAP_CHECK_DIR)) {
    console.log('No data/gap_checks/ directory found — run gap_check.ts first.');
    return;
  }

  const pastResumes = loadPastResumes();
  const gapCheckFiles = readdirSync(GAP_CHECK_DIR).filter((f) => f.endsWith('.json'));

  let checked = 0;
  let found = 0;
  let notFound = 0;
  let skipped = 0;
  let skippedNotProceeded = 0;

  for (const file of gapCheckFiles) {
    const gapResult: GapCheckResult = JSON.parse(
      readFileSync(join(GAP_CHECK_DIR, file), 'utf-8')
    );

    if (gapResult.decision !== 'proceed') {
      skippedNotProceeded++;
      continue;
    }

    if (alreadyMatched(gapResult.job_id)) {
      skipped++;
      continue;
    }

    const rawJobPath = join(RAW_JOBS_DIR, `${gapResult.job_id}.json`);
    if (!existsSync(rawJobPath)) {
      console.error(`  -> Missing raw job file for ${gapResult.job_id}, skipping`);
      continue;
    }
    const job = loadRawJob(gapResult.job_id);

    console.log(`Checking resume reuse for: ${job.title} @ ${job.company}...`);

    try {
      const result = await checkMatch(job, pastResumes);
      saveMatchResult(result);
      checked++;

      if (result.decision === 'found') {
        found++;
        console.log(`  -> FOUND (reuse ${result.matched_resume_job_id})`);
      } else {
        notFound++;
        console.log(`  -> NOT FOUND (fresh draft needed)`);
      }
    } catch (err) {
      console.error(`  -> Failed to check ${job.id}:`, err);
    }
  }

  console.log(
    `\nDone. ${checked} newly checked (${found} found, ${notFound} not found), ` +
    `${skipped} already checked, ${skippedNotProceeded} skipped (didn't pass gap-check).`
  );
}

main();