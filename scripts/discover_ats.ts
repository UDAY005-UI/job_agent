// scripts/discover_ats.ts
import { writeFileSync } from 'fs';

const companies = [
  "razorpay", "postman", "notion", "figma", "airtable", "vercel",
  "stripe", "ramp", "scaleai", "perplexityai", "anthropic",
  "databricks", "miro", "discord", "canva", "phonepe", "meesho",
  "cred", "groww", "chargebee", "freshworks", "browserstack",
  "innovaccer", "clevertap", "hasura", "whatfix", "cashfree",
  "darwinbox", "rocketlane", "juspay", "neysa", "kreditbee",
  "skyrootaerospace", "sarvamai", "dhan", "emergent", "setu",
  "signzy", "leadsquared", "hevodata", "cogoport", "slintel"
];

// Common slug variants to try per company, since slugs rarely match 
// the plain name exactly (e.g. Razorpay = "razorpaysoftwareprivatelimited")
function slugVariants(name: string): string[] {
  const base = name.toLowerCase().replace(/\s+/g, '');
  return [
    base,
    `${base}inc`,
    `${base}technologies`,
    `${base}software`,
    `${base}privatelimited`,
  ];
}

async function checkGreenhouse(slug: string): Promise<boolean> {
  try {
    const res = await fetch(`https://boards-api.greenhouse.io/v1/boards/${slug}/jobs`);
    return res.status === 200;
  } catch { return false; }
}

async function checkLever(slug: string): Promise<boolean> {
  try {
    const res = await fetch(`https://api.lever.co/v0/postings/${slug}`);
    return res.status === 200;
  } catch { return false; }
}

async function main() {
  const results: Record<string, any> = {};

  for (const company of companies) {
    console.log(`Checking ${company}...`);
    let found = false;

    for (const slug of slugVariants(company)) {
      if (await checkGreenhouse(slug)) {
        results[company] = { platform: 'greenhouse', slug };
        found = true;
        break;
      }
      if (await checkLever(slug)) {
        results[company] = { platform: 'lever', slug };
        found = true;
        break;
      }
    }

    if (!found) {
      results[company] = { platform: 'none', slug: null };
    }
  }

  writeFileSync('data/ats_discovery_results.json', JSON.stringify(results, null, 2));
  console.log('Done. Results saved to data/ats_discovery_results.json');
}

main();