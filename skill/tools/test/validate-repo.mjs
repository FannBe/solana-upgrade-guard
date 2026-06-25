// Repo sanity checks: every relative markdown link resolves, every JSON parses,
// every SKILL.md has valid frontmatter. Run: node test/validate-repo.mjs (from repo root or anywhere)
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { join, dirname, resolve, relative } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", ".."); // repo root
let errors = 0;
const log = (s) => process.stdout.write(s + "\n");

function walk(dir, out = []) {
  for (const e of readdirSync(dir)) {
    if (e === "node_modules" || e === ".git") continue;
    const p = join(dir, e);
    const st = statSync(p);
    if (st.isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

const files = walk(ROOT);

// 1. JSON files parse
for (const f of files.filter((f) => f.endsWith(".json"))) {
  try { JSON.parse(readFileSync(f, "utf8")); }
  catch (e) { errors++; log(`JSON PARSE FAIL: ${relative(ROOT, f)} — ${e.message}`); }
}

// 2. Markdown relative links resolve (skip http/anchor-only/mailto)
const linkRe = /\[[^\]]+\]\(([^)]+)\)/g;
for (const f of files.filter((f) => f.endsWith(".md"))) {
  // strip fenced code blocks — links inside ``` are examples, not real links
  const txt = readFileSync(f, "utf8").replace(/```[\s\S]*?```/g, "");
  let m;
  while ((m = linkRe.exec(txt))) {
    let target = m[1].trim();
    if (/^(https?:|mailto:|#)/.test(target)) continue;
    target = target.split("#")[0];
    if (!target) continue;
    const resolved = resolve(dirname(f), target);
    if (!existsSync(resolved)) { errors++; log(`BROKEN LINK: ${relative(ROOT, f)} -> ${m[1]}`); }
  }
}

// 3. SKILL.md frontmatter has name + description + user-invocable
for (const f of files.filter((f) => f.endsWith("SKILL.md"))) {
  const txt = readFileSync(f, "utf8");
  const fm = txt.match(/^---\n([\s\S]*?)\n---/);
  if (!fm) { errors++; log(`NO FRONTMATTER: ${relative(ROOT, f)}`); continue; }
  for (const key of ["name:", "description:", "user-invocable:"]) {
    if (!fm[1].includes(key)) { errors++; log(`FRONTMATTER missing ${key} in ${relative(ROOT, f)}`); }
  }
}

if (errors === 0) log(`OK — ${files.filter(f=>f.endsWith(".md")).length} md, ${files.filter(f=>f.endsWith(".json")).length} json validated, 0 problems`);
process.exit(errors ? 1 : 0);
