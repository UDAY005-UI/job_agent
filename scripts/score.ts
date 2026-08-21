// scripts/score.ts
import { readdirSync, readFileSync, writeFileSync, existsSync, mkdirSync } from 'fs';
import { join } from 'path';

const JOBS_RAW_DIR = join('data', 'jobs_raw');
const EVALUATIONS_DIR = join('data', 'evaluations');
const SEARCH_CRITERIA_PATH = join('config', 'search_criteria.md');

const MODEL = 'claude-haiku-4-5-20251001';
const SCORE_THRESHOLD = 3.0; // below this, reject at Stage A

interface RawJob {
  id: string;
  title: string;
  company: string;
  platform: string;
  location?: string;
  url?: string;
  content?: string;
}

interface ScoreResult {
  job_id: string;
  score: number;
  reasoning: string;
  decision: 'proceed' | 'rejected';
}

function alreadyEvaluated(jobId: string): boolean {
  return existsSync(join(EVALUATIONS_DIR, `${jobId}.json`));
}

function loadSearchCriteria(): string {
  return readFileSync(SEARCH_CRITERIA_PATH, 'utf-8');
}

function extractJson(text: string): any {
  // Strip markdown code fences if the model wrapped its JSON in them
  const cleaned = text.replace(/```json\s*|\s*```/g, '').trim();
  return JSON.parse(cleaned);
}

async function scoreJob(job: RawJob, searchCriteria: string): Promise<ScoreResult> {
  // The criteria block is split into its own cacheable content part, since it's
  // identical across every job in a run. Only the job-specific block changes
  // per call, so only the criteria block gets the cache_control marker.
  const criteriaBlock = {
    type: 'text',
    text: `You are screening an internship posting for a candidate. 
Score how worth pursuing this posting is on a scale of 1.0 to 5.0, based on 
the candidate's search criteria below.

CANDIDATE'S SEARCH CRITERIA:
${searchCriteria}`,
    cache_control: { type: 'ephemeral' },
  };

  const jobBlock = {
    type: 'text',
    text: `JOB POSTING:
Title: ${job.title}
Company: ${job.company}
Location: ${job.location || 'Not specified'}
Description: ${(job.content || '').slice(0, 4000)}

Respond ONLY with valid JSON, no other text, in this exact format:
{
  "score": <number between 1.0 and 5.0>,
  "reasoning": "<2-3 sentence explanation of the score, referencing specific 
    criteria like stipend, location, or dealbreakers>"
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
      messages: [
        {
          role: 'user',
          content: [criteriaBlock, jobBlock],
        },
      ],
    }),
  });

  if (!response.ok) {
    const errText = await response.text();
    throw new Error(`API error (${response.status}): ${errText}`);
  }

  const data = await response.json();
  const textBlock = data.content.find((b: any) => b.type === 'text');
  const parsed = extractJson(textBlock.text);

  // Log cache performance so you can see the savings in action
  if (data.usage) {
    const cacheRead = data.usage.cache_read_input_tokens || 0;
    const cacheWrite = data.usage.cache_creation_input_tokens || 0;
    if (cacheRead > 0) {
      console.log(`    (cache hit: ${cacheRead} tokens read at 10% price)`);
    } else if (cacheWrite > 0) {
      console.log(`    (cache write: ${cacheWrite} tokens cached for next call)`);
    }
  }

  return {
    job_id: job.id,
    score: parsed.score,
    reasoning: parsed.reasoning,
    decision: parsed.score >= SCORE_THRESHOLD ? 'proceed' : 'rejected',
  };
}

function saveEvaluation(result: ScoreResult) {
  if (!existsSync(EVALUATIONS_DIR)) mkdirSync(EVALUATIONS_DIR, { recursive: true });
  writeFileSync(
    join(EVALUATIONS_DIR, `${result.job_id}.json`),
    JSON.stringify(result, null, 2)
  );
}

async function main() {
  if (!process.env.ANTHROPIC_API_KEY) {
    console.error('ANTHROPIC_API_KEY environment variable is not set. Exiting.');
    process.exit(1);
  }

  if (!existsSync(JOBS_RAW_DIR)) {
    console.log('No data/jobs_raw/ directory found — run scrape.ts first.');
    return;
  }

  const searchCriteria = loadSearchCriteria();
  const files = readdirSync(JOBS_RAW_DIR).filter((f) => f.endsWith('.json'));

  let scored = 0;
  let proceeded = 0;
  let rejected = 0;
  let skipped = 0;

  for (const file of files) {
    const job: RawJob = JSON.parse(readFileSync(join(JOBS_RAW_DIR, file), 'utf-8'));

    if (alreadyEvaluated(job.id)) {
      skipped++;
      continue;
    }

    console.log(`Scoring: ${job.title} @ ${job.company}...`);

    try {
      const result = await scoreJob(job, searchCriteria);
      saveEvaluation(result);
      scored++;

      if (result.decision === 'proceed') {
        proceeded++;
        console.log(`  -> Score ${result.score}/5.0 — PROCEED`);
      } else {
        rejected++;
        console.log(`  -> Score ${result.score}/5.0 — REJECTED`);
      }
    } catch (err) {
      console.error(`  -> Failed to score ${job.id}:`, err);
    }
  }

  console.log(
    `\nDone. ${scored} newly scored (${proceeded} proceed, ${rejected} rejected), ${skipped} already evaluated.`
  );
}

main();