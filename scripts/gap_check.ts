import { readFileSync, readdirSync, writeFileSync, existsSync, mkdirSync } from 'fs';
import { join } from 'path';

const RAW_JOBS_DIR = join('data', 'jobs_raw');
const EVALUATIONS_DIR = join('data', 'evaluations');
const GAP_CHECK_DIR = join('data', 'gap_checks');
const DETAILS_PATH = join('profile', 'details.md');
const EXPERIENCE_PATH = join('profile', 'experience.md');
const PROJECTS_PATH = join('profile', 'projects.md');
const SKILLS_PATH = join('profile', 'skills.md');

const MODEL = 'claude-sonnet-5';

interface RawJobs {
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

interface RequirementCheck {
    requirement: string;
    status: 'met' | 'unmet';
    ignorable: boolean | null; // null when status is 'met'
    reason: string;
}

interface GapCheckResult {
    job_id: string;
    requirements: RequirementCheck[];
    has_hard_blocker: boolean;
    decision: 'proceed' | 'rejected';
}

function alreadyChecked(jobId: string): boolean {
    return existsSync(join(GAP_CHECK_DIR, `${jobId}.json`));
}

function loadAllDetails(): string {
    return `
${readFileSync(DETAILS_PATH, 'utf-8')}
${readFileSync(SKILLS_PATH, 'utf-8')}
${readFileSync(EXPERIENCE_PATH, 'utf-8')}
${readFileSync(PROJECTS_PATH, 'utf-8')}
`;
}

function extractJson(text: string): any {
    const cleaned = text.replace(/```json\s*|\s*```/g, '').trim();
    return JSON.parse(cleaned);
}

async function checkGap(job: RawJobs, allDetails: string): Promise<GapCheckResult> {
    const detailsBlock = {
        type: 'text',
        text: `You are evaluating whether a candidate is a good fit for an internship 
posting, based on their full profile below.

CANDIDATE PROFILE:
${allDetails}`,
        cache_control: { type: 'ephemeral' },
    };

    const jobBlock = {
        type: 'text',
        text: `JOB POSTING:
Title: ${job.title}
Company: ${job.company}
Location: ${job.location || 'Not specified'}
Description: ${(job.content || '').slice(0, 4000)}

List every distinct requirement mentioned in this posting. For each one:
- Mark it "met" or "unmet" based on the candidate profile above
- For "unmet" requirements only, judge whether it's a hard blocker (a 
  specific skill/tool the candidate has zero exposure to) or ignorable 
  (a soft ask like "years of experience" that internships rarely enforce 
  literally) — set ignorable true/false accordingly
- For "met" requirements, set ignorable to null
- Give a one-sentence reason for each

Respond ONLY with valid JSON, no other text, in this exact format:
{
  "requirements": [
    { "requirement": "...", "status": "met" | "unmet", "ignorable": true | false | null, "reason": "..." }
  ]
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
            max_tokens: 800,
            messages: [
                {
                    role: 'user',
                    content: [detailsBlock, jobBlock],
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

    if (data.usage) {
        const cacheRead = data.usage.cache_read_input_tokens || 0;
        const cacheWrite = data.usage.cache_creation_input_tokens || 0;
        if (cacheRead > 0) {
            console.log(`    (cache hit: ${cacheRead} tokens read at 10% price)`)
        } else if (cacheWrite > 0) {
            console.log(`    (cache write: ${cacheWrite} tokens cached for next call)`)
        }
    }

    const requirements: RequirementCheck[] = parsed.requirements;
    const hasHardBlocker = requirements.some((r) => r.ignorable === false);

    return {
        job_id: job.id,
        requirements,
        has_hard_blocker: hasHardBlocker,
        decision: hasHardBlocker ? 'rejected' : 'proceed',
    }
}

function saveGapCheckResult(result: GapCheckResult) {
    if (!existsSync(GAP_CHECK_DIR)) mkdirSync(GAP_CHECK_DIR, { recursive: true });
    writeFileSync(join(GAP_CHECK_DIR, `${result.job_id}.json`),
        JSON.stringify(result, null, 2)
    );
}

async function main() {
    if (!process.env.ANTHROPIC_API_KEY) {
        console.error('ANTHROPIC_API_KEY environment variable is not set. Exiting.');
        process.exit(1);
    }

    if (!existsSync(EVALUATIONS_DIR)) {
        console.log('No data/evaluations/ directory found — run score.ts first.');
        return;
    }

    const allDetails = loadAllDetails();
    const evaluationFiles = readdirSync(EVALUATIONS_DIR).filter((f) => f.endsWith('.json'));

    let checked = 0;
    let proceeded = 0;
    let rejected = 0;
    let skipped = 0;
    let skippedNotProceeded = 0;

    for (const file of evaluationFiles) {
        const evaluation: ScoreResult = JSON.parse(readFileSync(join(EVALUATIONS_DIR, file), 'utf-8'));

        if (evaluation.decision !== 'proceed') {
            skippedNotProceeded++;
            continue;
        }

        if (alreadyChecked(evaluation.job_id)) {
            skipped++;
            continue;
        }

        const rawJobPath = join(RAW_JOBS_DIR, `${evaluation.job_id}.json`);
        if (!existsSync(rawJobPath)) {
            console.error(`  -> Missing raw job file for ${evaluation.job_id}, skipping`);
            continue;
        }

        const job: RawJobs = JSON.parse(readFileSync(rawJobPath, 'utf-8'));

        console.log(`Gap-checking: ${job.title} @ ${job.company}...`);

        try {
            const result = await checkGap(job, allDetails);
            saveGapCheckResult(result);
            checked++;

            if (result.decision === 'proceed') {
                proceeded++;
                console.log(`  -> PROCEED (no hard blockers)`)
            } else {
                rejected++;
                console.log(`  -> REJECTED (hard blocker found)`)
            }
        } catch (err) {
            console.error(`  -> Failed to check ${job.id}:`, err)
        }
    }

    console.log(
        `\nDone. ${checked} newly gap-checked (${proceeded} proceed, ${rejected} rejected), ` +
        `${skipped} already checked, ${skippedNotProceeded} skipped (didn't pass Stage A).`
    );
}

main();