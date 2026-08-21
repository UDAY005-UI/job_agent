// scripts/render_pdf.ts
import { readFileSync, writeFileSync, existsSync, mkdirSync, unlinkSync, readdirSync } from 'fs';
import { join } from 'path';
import { execFileSync } from 'child_process';

const RESUME_DIR = join('data', 'tailored_resumes');
const TEMPLATE_PATH = join('templates', 'resume_template.tex');
const TEMP_DIR = join('data', 'tmp_latex');

interface Contact {
    email: string;
    phone: string;
    linkedin: string;
    github: string;
}

interface SkillCategory {
    category: string; // e.g. "Languages", "Backend", "Databases & ORM"
    items: string[];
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
    skills: SkillCategory[]; // categorized, matching the original resume's layout
    experience: Experience[];
    projects: Project[];
    education: Education;
}

function alreadyRendered(jobId: string): boolean {
    return existsSync(join(RESUME_DIR, `${jobId}_v1.pdf`));
}

function loadResumeJson(jobId: string): Resume {
    return JSON.parse(readFileSync(join(RESUME_DIR, `${jobId}_v1.json`), 'utf-8'));
}

function loadTemplate(): string {
    return readFileSync(TEMPLATE_PATH, 'utf-8');
}

// Escape LaTeX special characters so job/profile text doesn't break compilation
function escapeLatex(text: string): string {
    return text
        .replace(/\\/g, '\\textbackslash{}')
        .replace(/&/g, '\\&')
        .replace(/%/g, '\\%')
        .replace(/\$/g, '\\$')
        .replace(/#/g, '\\#')
        .replace(/_/g, '\\_')
        .replace(/\{/g, '\\{')
        .replace(/\}/g, '\\}');
}

function bulletsToLatex(bullets: string[]): string {
    const items = bullets.map((b) => `    \\item ${escapeLatex(b)}`).join('\n');
    return `\\begin{itemize}\n${items}\n\\end{itemize}`;
}

function skillsToLatex(skillCategories: SkillCategory[]): string {
    return skillCategories
        .map(
            (sc) => `\\textbf{${escapeLatex(sc.category)}:} ${escapeLatex(sc.items.join(', '))}`
        )
        .join(' \\\\\n');
}

function experienceToLatex(experience: Experience[]): string {
    return experience
        .map(
            (e) => `\\textbf{${escapeLatex(e.role)}} \\hfill ${escapeLatex(e.duration)} \\\\
${escapeLatex(e.company)} \\hfill

${bulletsToLatex(e.bullets)}`
        )
        .join('\n\n\\vspace{4pt}\n\n');
}

function projectsToLatex(projects: Project[]): string {
    return projects
        .map(
            (p) => `\\textbf{${escapeLatex(p.name)}} \\hfill

${escapeLatex(p.stack)}

${bulletsToLatex(p.bullets)}`
        )
        .join('\n\n\\vspace{4pt}\n\n');
}

function fillTemplate(template: string, resume: Resume): string {
    return template
        .replace(/{{NAME}}/g, escapeLatex(resume.name))
        .replace(/{{EMAIL}}/g, escapeLatex(resume.contact.email))
        .replace(/{{PHONE}}/g, escapeLatex(resume.contact.phone))
        .replace(/{{LINKEDIN}}/g, resume.contact.linkedin) // URL, don't escape
        .replace(/{{GITHUB}}/g, resume.contact.github) // URL, don't escape
        .replace(/{{SUMMARY}}/g, escapeLatex(resume.summary))
        .replace(/{{SKILLS}}/g, skillsToLatex(resume.skills))
        .replace(/{{EXPERIENCE}}/g, experienceToLatex(resume.experience))
        .replace(/{{PROJECTS}}/g, projectsToLatex(resume.projects))
        .replace(/{{COLLEGE}}/g, escapeLatex(resume.education.college))
        .replace(/{{DEGREE}}/g, escapeLatex(resume.education.degree))
        .replace(/{{EXPECTED}}/g, escapeLatex(resume.education.expected))
        .replace(/{{COURSEWORK}}/g, escapeLatex(resume.education.relatedCourseSubjects));
}

function compileLatex(jobId: string, texContent: string): string {
    if (!existsSync(TEMP_DIR)) mkdirSync(TEMP_DIR, { recursive: true });

    const texPath = join(TEMP_DIR, `${jobId}.tex`);
    writeFileSync(texPath, texContent);

    // Tectonic compiles the .tex and outputs a .pdf in the same directory
    const TECTONIC_PATH = join(process.cwd(), 'tectonic.exe');
    execFileSync(TECTONIC_PATH, [`${jobId}.tex`], { cwd: TEMP_DIR, stdio: 'inherit' });

    const generatedPdfPath = join(TEMP_DIR, `${jobId}.pdf`);
    if (!existsSync(generatedPdfPath)) {
        throw new Error(`Tectonic did not produce a PDF for ${jobId}`);
    }
    return generatedPdfPath;
}

function saveFinalPdf(jobId: string, tempPdfPath: string) {
    if (!existsSync(RESUME_DIR)) mkdirSync(RESUME_DIR, { recursive: true });
    const finalPath = join(RESUME_DIR, `${jobId}_v1.pdf`);
    const pdfBuffer = readFileSync(tempPdfPath);
    writeFileSync(finalPath, pdfBuffer);
}

function cleanupTemp(jobId: string) {
    const extensions = ['.tex', '.pdf', '.log'];
    for (const ext of extensions) {
        const filePath = join(TEMP_DIR, `${jobId}${ext}`);
        if (existsSync(filePath)) unlinkSync(filePath);
    }
}

function main() {
    if (!existsSync(RESUME_DIR)) {
        console.log('No data/tailored_resumes/ directory found — run resume_draft.ts first.');
        return;
    }

    if (!existsSync(TEMPLATE_PATH)) {
        console.error(`Template not found at ${TEMPLATE_PATH}. Exiting.`);
        process.exit(1);
    }

    const template = loadTemplate();
    const files = readdirSync(RESUME_DIR).filter((f) => f.endsWith('_v1.json'));

    let rendered = 0;
    let skipped = 0;
    let failed = 0;

    for (const file of files) {
        const jobId = file.replace('_v1.json', '');

        if (alreadyRendered(jobId)) {
            skipped++;
            continue;
        }

        console.log(`Rendering PDF for ${jobId}...`);

        try {
            const resume = loadResumeJson(jobId);
            const filledTex = fillTemplate(template, resume);
            const tempPdfPath = compileLatex(jobId, filledTex);
            saveFinalPdf(jobId, tempPdfPath);
            cleanupTemp(jobId);
            rendered++;
            console.log(`  -> Saved ${jobId}_v1.pdf`);
        } catch (err) {
            failed++;
            console.error(`  -> Failed to render ${jobId}:`, err);
        }
    }

    console.log(
        `\nDone. ${rendered} PDFs rendered, ${skipped} already rendered, ${failed} failed.`
    );
}

main();