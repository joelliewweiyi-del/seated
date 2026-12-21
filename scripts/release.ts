// Wave releases from data/releases.json, the one source (Joel, 21 Dec 2026). Modes: none (draft), --sync, --check.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface Release {
  version: string;
  date: string;
  title: string;
  notes: string[];
}

const ROOT = new URL('..', import.meta.url);
const RELEASES = new URL('data/releases.json', ROOT);
const CHANGELOG = new URL('CHANGELOG.md', ROOT);
const PACKAGE = new URL('package.json', ROOT);

const SEMVER = /^(\d+)\.(\d+)\.(\d+)$/;

function semver(v: string): [number, number, number] {
  const m = SEMVER.exec(v);
  if (!m) throw new Error(`"${v}" is not a version like 1.2.3`);
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function newer(a: string, b: string): boolean {
  const [x, y] = [semver(a), semver(b)];
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i]! > y[i]!;
  return false;
}

function realDate(d: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return false;
  const t = new Date(`${d}T00:00:00Z`);
  return !Number.isNaN(t.getTime()) && t.toISOString().slice(0, 10) === d;
}

/** Every problem with the list, as lines to fix in data/releases.json. Empty means valid. */
export function validateReleases(releases: unknown): string[] {
  if (!Array.isArray(releases) || releases.length === 0) return ['data/releases.json must be a non-empty array, newest first.'];
  const out: string[] = [];
  releases.forEach((r: Partial<Release>, i) => {
    const at = `release ${i} (${r?.version ?? '?'})`;
    if (typeof r?.version !== 'string' || !SEMVER.test(r.version)) out.push(`${at}: version must look like 1.2.3.`);
    if (typeof r?.date !== 'string' || !realDate(r.date)) out.push(`${at}: date must be a real YYYY-MM-DD day.`);
    if (typeof r?.title !== 'string' || !r.title.trim()) out.push(`${at}: title is empty.`);
    if (!Array.isArray(r?.notes) || r.notes.length === 0 || r.notes.some((n) => typeof n !== 'string' || !n.trim()))
      out.push(`${at}: notes must be a non-empty list of non-empty lines.`);
    const next = releases[i + 1] as Partial<Release> | undefined;
    if (next && typeof r?.version === 'string' && typeof next.version === 'string' && SEMVER.test(r.version) && SEMVER.test(next.version)) {
      if (!newer(r.version, next.version)) out.push(`${at}: must be newer than ${next.version}; keep the list newest first.`);
      if (typeof r.date === 'string' && typeof next.date === 'string' && r.date < next.date) out.push(`${at}: date is before ${next.version}'s.`);
    }
  });
  return out;
}

export function renderChangelog(releases: Release[]): string {
  const parts = ['# Changelog', '', 'Generated from data/releases.json by `npm run release -- --sync`. Edit that file, not this one.'];
  for (const r of releases) parts.push('', `## v${r.version} (${r.date}): ${r.title}`, '', ...r.notes.map((n) => `- ${n}`));
  return parts.join('\n') + '\n';
}

function readReleases(): Release[] {
  const releases = JSON.parse(readFileSync(RELEASES, 'utf8')) as Release[];
  const problems = validateReleases(releases);
  if (problems.length) {
    console.error(`data/releases.json is invalid. Fix these lines, then run again:\n- ${problems.join('\n- ')}`);
    process.exit(1);
  }
  return releases;
}

function git(...args: string[]): string {
  return execFileSync('git', args, { cwd: fileURLToPath(ROOT), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
}

function draft(): void {
  let tag = '';
  try {
    tag = git('describe', '--tags', '--abbrev=0', '--match', 'v*');
  } catch {
    /* no v* tag yet */
  }
  const log = tag ? git('log', '--no-merges', '--format=- %s', `${tag}..HEAD`) : git('log', '--no-merges', '--format=- %s', '-n', '30');
  console.log(tag ? `Commits since ${tag}:` : 'No v* tag yet. The last 30 commits:');
  console.log(log || '(none)');
  console.log('\nAdd the next wave at the top of data/releases.json, then run: npm run release -- --sync');
}

function sync(): void {
  const releases = readReleases();
  const latest = releases[0]!;
  writeFileSync(CHANGELOG, renderChangelog(releases));
  const pkg = readFileSync(PACKAGE, 'utf8');
  writeFileSync(PACKAGE, pkg.replace(/"version": "[^"]*"/, `"version": "${latest.version}"`));
  console.log(`CHANGELOG.md and package.json now say v${latest.version}. After the commit, tag it:`);
  console.log(`git tag -a v${latest.version} -m ${JSON.stringify(`v${latest.version}: ${latest.title}`)}`);
}

function check(): void {
  const releases = readReleases();
  const problems: string[] = [];
  const version = (JSON.parse(readFileSync(PACKAGE, 'utf8')) as { version: string }).version;
  if (version !== releases[0]!.version) problems.push(`package.json says ${version}, data/releases.json says ${releases[0]!.version}.`);
  let changelog = '';
  try {
    changelog = readFileSync(CHANGELOG, 'utf8');
  } catch {
    /* missing counts as out of date */
  }
  if (changelog !== renderChangelog(releases)) problems.push('CHANGELOG.md is out of date.');
  if (problems.length) {
    console.error(`${problems.join('\n')}\nFix: npm run release -- --sync`);
    process.exit(1);
  }
  console.log(`Releases in sync at v${releases[0]!.version}.`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const flag = process.argv[2];
  if (flag === '--sync') sync();
  else if (flag === '--check') check();
  else if (!flag) draft();
  else {
    console.error(`Unknown flag ${flag}. Use no flag, --sync or --check.`);
    process.exit(1);
  }
}
