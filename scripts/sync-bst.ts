/**
 * One-command timetable & edge-distance sync from Mick235711/Beijing-Subway-Tools.
 *
 * Usage:
 *   pnpm sync:timetables                # fetch latest main tarball -> .cache/bst -> rebuild network & timetables
 *   pnpm sync:timetables -- --no-build  # only sync .cache/bst/*.json5 without rebuilding
 *   pnpm sync:timetables -- --dir /path/to/Beijing-Subway-Tools/data/beijing
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';

const ROOT = process.cwd();
const CACHE_DIR = path.join(ROOT, '.cache', 'bst');
const CONFIG_PATH = path.join(ROOT, 'data', 'lines.config.json');

interface LineConfigEntry {
  code: string;
  name: string;
  bstFile?: string;
}

function parseArgs(argv: string[]) {
  let noBuild = false;
  let localDir: string | null = null;
  let branch = process.env.BST_BRANCH || 'main';
  let repo = process.env.BST_REPO || 'Mick235711/Beijing-Subway-Tools';

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--no-build') noBuild = true;
    else if (arg === '--dir' && argv[i + 1]) localDir = argv[++i];
    else if (arg === '--branch' && argv[i + 1]) branch = argv[++i];
    else if (arg === '--repo' && argv[i + 1]) repo = argv[++i];
  }
  return { noBuild, localDir, branch, repo };
}

function syncFromLocalDir(srcDir: string): number {
  const abs = path.resolve(srcDir);
  if (!fs.existsSync(abs)) {
    throw new Error(`Source directory not found: ${abs}`);
  }
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  const files = fs.readdirSync(abs).filter((f) => f.endsWith('.json5'));
  for (const file of files) {
    fs.copyFileSync(path.join(abs, file), path.join(CACHE_DIR, file));
  }
  return files.length;
}

async function syncFromGitHub(repo: string, branch: string): Promise<number> {
  const url = `https://codeload.github.com/${repo}/tar.gz/refs/heads/${branch}`;
  console.log(`Downloading ${url} ...`);
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Failed to fetch tarball (${res.status} ${res.statusText})`);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bst-sync-'));
  const tarPath = path.join(tmpDir, 'bst.tar.gz');
  try {
    fs.writeFileSync(tarPath, buf);
    execFileSync('tar', ['-xzf', tarPath, '-C', tmpDir], { stdio: 'inherit' });
    const topEntries = fs.readdirSync(tmpDir).filter((e) => e !== 'bst.tar.gz');
    if (topEntries.length === 0) {
      throw new Error('Downloaded tarball contained no root folder');
    }
    const candidateDirs = [
      path.join(tmpDir, topEntries[0], 'data', 'beijing'),
      path.join(tmpDir, topEntries[0], 'data'),
    ];
    const beijingDir = candidateDirs.find((d) => fs.existsSync(d));
    if (!beijingDir) {
      throw new Error(`Could not locate data/beijing inside ${topEntries[0]}`);
    }
    return syncFromLocalDir(beijingDir);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function reportUnregisteredLines() {
  if (!fs.existsSync(CONFIG_PATH) || !fs.existsSync(CACHE_DIR)) return;
  const parsed = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')) as
    | LineConfigEntry[]
    | { lines?: LineConfigEntry[] };
  const entries = Array.isArray(parsed) ? parsed : (parsed.lines ?? []);
  const known = new Set(entries.map((l) => l.bstFile).filter(Boolean));
  const ignored = new Set(['carriage_types.json5', 'fare_rules.json5', 'metadata.json5']);
  const diskFiles = fs.readdirSync(CACHE_DIR).filter((f) => f.endsWith('.json5'));
  const newFiles = diskFiles.filter((f) => !known.has(f) && !ignored.has(f));
  if (newFiles.length > 0) {
    console.log('\nDetected unregistered line files in .cache/bst (add to data/lines.config.json to enable):');
    for (const f of newFiles) console.log(`  - ${f}`);
  }
}

async function main() {
  const { noBuild, localDir, branch, repo } = parseArgs(process.argv.slice(2));
  const count = localDir
    ? syncFromLocalDir(localDir)
    : await syncFromGitHub(repo, branch);
  console.log(`Synced ${count} .json5 files into ${path.relative(ROOT, CACHE_DIR)}/`);
  reportUnregisteredLines();

  if (!noBuild) {
    console.log('\nRebuilding network topology and weekday/weekend binary timetables...');
    const r = spawnSync('pnpm', ['build:network'], { cwd: ROOT, stdio: 'inherit' });
    if (r.status !== 0) process.exit(r.status ?? 1);
    const r2 = spawnSync('pnpm', ['build:timetables'], { cwd: ROOT, stdio: 'inherit' });
    if (r2.status !== 0) process.exit(r2.status ?? 1);
    console.log('Timetable sync & rebuild complete.');
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
