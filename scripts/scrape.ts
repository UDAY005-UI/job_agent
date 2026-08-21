// scripts/scrape.ts
import { writeFileSync, existsSync, mkdirSync } from 'fs';
import { join } from 'path';

// Confirmed companies from config/job_portals.md
// platform: 'greenhouse' | 'lever'
const companies: { name: string; platform: 'greenhouse' | 'lever'; slug: string }[] = [
  { name: 'Postman', platform: 'greenhouse', slug: 'postman' },
  { name: 'Figma', platform: 'greenhouse', slug: 'figma' },
  { name: 'Airtable', platform: 'greenhouse', slug: 'airtable' },
  { name: 'Vercel', platform: 'greenhouse', slug: 'vercel' },
  { name: 'Stripe', platform: 'greenhouse', slug: 'stripe' },
  { name: 'Scale AI', platform: 'greenhouse', slug: 'scaleai' },
  { name: 'Anthropic', platform: 'greenhouse', slug: 'anthropic' },
  { name: 'Databricks', platform: 'greenhouse', slug: 'databricks' },
  { name: 'Discord', platform: 'greenhouse', slug: 'discord' },
  { name: 'PhonePe', platform: 'greenhouse', slug: 'phonepe' },
  { name: 'Groww', platform: 'greenhouse', slug: 'groww' },
  { name: 'Slintel', platform: 'greenhouse', slug: 'slintel' },
  { name: 'Razorpay', platform: 'greenhouse', slug: 'razorpaysoftwareprivatelimited' },
  { name: 'Meesho', platform: 'lever', slug: 'meesho' },
  { name: 'CRED', platform: 'lever', slug: 'cred' },
  { name: 'Freshworks', platform: 'lever', slug: 'freshworks' },
  { name: 'Hevo Data', platform: 'lever', slug: 'hevodata' },
];

// Keywords that mark a listing as internship-relevant.
// Tune this list based on what job_preference is set to in config/search_criteria.md
const INTERNSHIP_KEYWORDS = ['intern', 'internship', 'co-op', 'apprentice'];

interface RawJob {
  id: string | number;
  title: string;
  company: string;
  platform: string;
  location?: string;
  url?: string;
  content?: string;
}

// Match whole words only, not substrings — avoids "internal", "international",
// "internals" etc. falsely matching on "intern"
function isInternship(title: string): boolean {
  const lower = title.toLowerCase();
  return INTERNSHIP_KEYWORDS.some((kw) => {
    const pattern = new RegExp(`\\b${kw}\\b`, 'i');
    return pattern.test(lower);
  });
}

async function fetchGreenhouse(slug: string): Promise<any[]> {
  try {
    const res = await fetch(`https://boards-api.greenhouse.io/v1/boards/${slug}/jobs?content=true`);
    if (res.status !== 200) return [];
    const data = await res.json();
    return data.jobs || [];
  } catch {
    return [];
  }
}

async function fetchLever(slug: string): Promise<any[]> {
  try {
    const res = await fetch(`https://api.lever.co/v0/postings/${slug}?mode=json`);
    if (res.status !== 200) return [];
    return await res.json();
  } catch {
    return [];
  }
}

function alreadySaved(id: string | number): boolean {
  const path = join('data', 'jobs_raw', `${id}.json`);
  return existsSync(path);
}

function saveJob(job: RawJob) {
  const dir = join('data', 'jobs_raw');
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${job.id}.json`), JSON.stringify(job, null, 2));
}

async function main() {
  let totalFound = 0;
  let totalNew = 0;

  for (const company of companies) {
    console.log(`Scraping ${company.name} (${company.platform})...`);

    let rawJobs: any[] = [];
    if (company.platform === 'greenhouse') {
      rawJobs = await fetchGreenhouse(company.slug);
    } else {
      rawJobs = await fetchLever(company.slug);
    }

    for (const raw of rawJobs) {
      const title: string = company.platform === 'greenhouse' ? raw.title : raw.text;
      if (!title || !isInternship(title)) continue;

      totalFound++;

      const id =
        company.platform === 'greenhouse'
          ? `greenhouse_${company.slug}_${raw.id}`
          : `lever_${company.slug}_${raw.id}`;

      if (alreadySaved(id)) continue;

      const job: RawJob = {
        id,
        title,
        company: company.name,
        platform: company.platform,
        location:
          company.platform === 'greenhouse'
            ? raw.location?.name
            : raw.categories?.location,
        url: company.platform === 'greenhouse' ? raw.absolute_url : raw.hostedUrl,
        content:
          company.platform === 'greenhouse'
            ? raw.content
            : raw.descriptionPlain,
      };

      saveJob(job);
      totalNew++;
      console.log(`  + New: ${title}`);
    }
  }

  console.log(`\nDone. ${totalFound} internship postings matched, ${totalNew} new (saved to data/jobs_raw/).`);
}

main();