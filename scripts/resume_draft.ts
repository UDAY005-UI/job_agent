// scripts/resume_draft.ts
import { readdirSync, readFileSync, writeFileSync, existsSync, mkdirSync } from 'fs';
import { join } from 'path';

const MODEL = 'claude-sonnet-5';

const RAW_JOBS_DIR = join('data', 'jobs_raw');
const GAP_CHECK_DIR = join('data', 'gap_checks');
const RESUME_MATCH_DIR = join('data', 'resume_matches');
const RESUME_DIR = join('data', 'tailored_resumes');
const DETAILS_PATH = join('profile', 'details.md');
const EXPERIENCE_PATH = join('profile', 'experience.md');
const PROJECTS_PATH = join('profile', 'projects.md');
const SKILLS_PATH = join('profile', 'skills.md');
const FEEDBACK_PATH = join('profile', 'resume_feedback.md');

interface RawJob {
  id: string;
  title: string;
  company: string;
  platform: string;
  location?: string;
  url?: string;
  content?: string;
}

interface GapCheckResult {
  job_id: string;
  requirements: { requirement: string; status: string; ignorable: boolean | null; reason: string }[];
  has_hard_blocker: boolean;
  decision: 'proceed' | 'rejected';
}

interface ResumeMatchResult {
  job_id: string;
  decision: 'found' | 'not_found';
  matched_resume_job_id: string | null;
  reason: string;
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

function alreadyDrafted(jobId: string): boolean {
  return existsSync(join(RESUME_DIR, `${jobId}_v1.json`));
}

function extractJson(text: string): any {
  const cleaned = text.replace(/```json\s*|\s*```/g, '').trim();
  return JSON.parse(cleaned);
}

function loadRawJob(jobId: string): RawJob {
  return JSON.parse(readFileSync(join(RAW_JOBS_DIR, `${jobId}.json`), 'utf-8'));
}

function loadGapCheck(jobId: string): GapCheckResult {
  return JSON.parse(readFileSync(join(GAP_CHECK_DIR, `${jobId}.json`), 'utf-8'));
}

function loadFullProfile(): string {
  return `
${readFileSync(DETAILS_PATH, 'utf-8')}
${readFileSync(SKILLS_PATH, 'utf-8')}
${readFileSync(EXPERIENCE_PATH, 'utf-8')}
${readFileSync(PROJECTS_PATH, 'utf-8')}
`;
}

function loadFeedbackRules(): string {
  if (!existsSync(FEEDBACK_PATH)) return '(no standing feedback rules yet)';
  return readFileSync(FEEDBACK_PATH, 'utf-8');
}

// Find the latest saved resume version for a given job_id, to use as the base for edits
function loadLatestResumeForJob(jobId: string): Resume | null {
  if (!existsSync(RESUME_DIR)) return null;
  const files = readdirSync(RESUME_DIR).filter(
    (f) => f.startsWith(`${jobId}_v`) && f.endsWith('.json')
  );
  if (files.length === 0) return null;

  const latest = files
    .map((f) => {
      const match = f.match(/_v(\d+)\.json$/);
      return { file: f, version: match ? parseInt(match[1], 10) : 0 };
    })
    .sort((a, b) => b.version - a.version)[0];

  return JSON.parse(readFileSync(join(RESUME_DIR, latest.file), 'utf-8'));
}

async function callClaude(systemBlocks: any[], userText: string): Promise<any> {
  const response = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': process.env.ANTHROPIC_API_KEY || '',
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model: MODEL,
      max_tokens: 2000,
      messages: [
        {
          role: 'user',
          content: [...systemBlocks, { type: 'text', text: userText }],
        },
      ],
    }),
  });

  if (!response.ok) {
    const errText = await response.text();
    throw new Error(`API error (${response.status}): ${errText}`);
  }

  const data = await response.json();

  if (data.usage) {
    const cacheRead = data.usage.cache_read_input_tokens || 0;
    const cacheWrite = data.usage.cache_creation_input_tokens || 0;
    if (cacheRead > 0) {
      console.log(`    (cache hit: ${cacheRead} tokens read at 10% price)`);
    } else if (cacheWrite > 0) {
      console.log(`    (cache write: ${cacheWrite} tokens cached for next call)`);
    }
  }

  const textBlock = data.content.find((b: any) => b.type === 'text');
  return extractJson(textBlock.text);
}

const RESUME_JSON_FORMAT_INSTRUCTIONS = `Respond ONLY with valid JSON, no other text, in this exact format:
{
  "name": "...",
  "contact": { "email": "...", "phone": "...", "linkedin": "...", "github": "..." },
  "summary": "...",
  "skills": ["...", "..."],
  "experience": [
    { "role": "...", "company": "...", "duration": "...", "bullets": ["...", "..."] }
  ],
  "projects": [
    { "name": "...", "stack": "...", "bullets": ["...", "..."] }
  ],
  "education": { "college": "...", "degree": "...", "expected": "...", "relatedCourseSubjects": "..." }
}`;

async function draftFresh(
  job: RawJob,
  gapCheck: GapCheckResult,
  fullProfile: string,
  feedbackRules: string
): Promise<Omit<Resume, 'job_id'>> {
  // Profile data repeats across every fresh-draft call in a run — cache it.
  const profileBlock = {
    type: 'text',
    text: `CANDIDATE PROFILE (never invent anything not in here):
${fullProfile}

STANDING RESUME STYLE RULES (apply to every resume you draft):
${feedbackRules}`,
    cache_control: { type: 'ephemeral' },
  };

  const userText = `Draft a tailored resume for this internship posting, using ONLY 
information from the candidate profile above — never fabricate skills, 
experience, or projects.

JOB POSTING:
Title: ${job.title}
Company: ${job.company}
Description: ${(job.content || '').slice(0, 4000)}

GAP ANALYSIS (what to emphasize / de-emphasize):
${JSON.stringify(gapCheck.requirements, null, 2)}

${RESUME_JSON_FORMAT_INSTRUCTIONS}`;

  return callClaude([profileBlock], userText);
}

async function adjustExisting(
  job: RawJob,
  gapCheck: GapCheckResult,
  baseResume: Resume,
  feedbackRules: string
): Promise<Omit<Resume, 'job_id'>> {
  const userText = `Here is a past tailored resume that was a close match for a 
similar role:

${JSON.stringify(baseResume, null, 2)}

Adjust it for this NEW job posting — make targeted edits (re-order/re-word 
bullets, adjust the summary, reprioritize skills) rather than rewriting 
everything from scratch. Never invent new skills, experience, or projects 
not already present in the base resume above.

NEW JOB POSTING:
Title: ${job.title}
Company: ${job.company}
Description: ${(job.content || '').slice(0, 4000)}

GAP ANALYSIS (what to emphasize / de-emphasize):
${JSON.stringify(gapCheck.requirements, null, 2)}

STANDING RESUME STYLE RULES (apply these too):
${feedbackRules}

${RESUME_JSON_FORMAT_INSTRUCTIONS}`;

  return callClaude([], userText);
}

function saveResume(jobId: string, resumeData: Omit<Resume, 'job_id'>) {
  if (!existsSync(RESUME_DIR)) mkdirSync(RESUME_DIR, { recursive: true });
  const resume: Resume = { job_id: jobId, ...resumeData };
  writeFileSync(
    join(RESUME_DIR, `${jobId}_v1.json`),
    JSON.stringify(resume, null, 2)
  );
}

async function main() {
  if (!process.env.ANTHROPIC_API_KEY) {
    console.error('ANTHROPIC_API_KEY environment variable is not set. Exiting.');
    process.exit(1);
  }

  if (!existsSync(RESUME_MATCH_DIR)) {
    console.log('No data/resume_matches/ directory found — run resume_match.ts first.');
    return;
  }

  const fullProfile = loadFullProfile();
  const feedbackRules = loadFeedbackRules();
  const matchFiles = readdirSync(RESUME_MATCH_DIR).filter((f) => f.endsWith('.json'));

  let drafted = 0;
  let fresh = 0;
  let adjusted = 0;
  let skipped = 0;

  for (const file of matchFiles) {
    const matchResult: ResumeMatchResult = JSON.parse(
      readFileSync(join(RESUME_MATCH_DIR, file), 'utf-8')
    );
    const jobId = matchResult.job_id;

    if (alreadyDrafted(jobId)) {
      skipped++;
      continue;
    }

    const rawJobPath = join(RAW_JOBS_DIR, `${jobId}.json`);
    const gapCheckPath = join(GAP_CHECK_DIR, `${jobId}.json`);
    if (!existsSync(rawJobPath) || !existsSync(gapCheckPath)) {
      console.error(`  -> Missing job or gap-check data for ${jobId}, skipping`);
      continue;
    }

    const job = loadRawJob(jobId);
    const gapCheck = loadGapCheck(jobId);

    console.log(`Drafting resume for: ${job.title} @ ${job.company}...`);

    try {
      let resumeData: Omit<Resume, 'job_id'>;

      if (matchResult.decision === 'found' && matchResult.matched_resume_job_id) {
        const baseResume = loadLatestResumeForJob(matchResult.matched_resume_job_id);
        if (!baseResume) {
          console.log(`  -> Matched resume not found on disk, falling back to fresh draft`);
          resumeData = await draftFresh(job, gapCheck, fullProfile, feedbackRules);
          fresh++;
        } else {
          resumeData = await adjustExisting(job, gapCheck, baseResume, feedbackRules);
          adjusted++;
          console.log(`  -> Adjusted from ${matchResult.matched_resume_job_id}`);
        }
      } else {
        resumeData = await draftFresh(job, gapCheck, fullProfile, feedbackRules);
        fresh++;
        console.log(`  -> Drafted fresh`);
      }

      saveResume(jobId, resumeData);
      drafted++;
    } catch (err) {
      console.error(`  -> Failed to draft resume for ${jobId}:`, err);
    }
  }

  console.log(
    `\nDone. ${drafted} resumes drafted (${fresh} fresh, ${adjusted} adjusted), ${skipped} already drafted.`
  );
}

main();