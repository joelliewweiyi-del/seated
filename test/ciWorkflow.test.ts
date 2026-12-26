// The CI workflow, read as text (the repo has no YAML parser): what makes it fast must not be lost in a later edit.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const yml = readFileSync('.github/workflows/ci.yml', 'utf8').replace(/(^|\s)#.*$/gm, '$1');
const [head, body] = yml.split(/^jobs:\s*$/m) as [string, string];
const scripts = (JSON.parse(readFileSync('package.json', 'utf8')) as { scripts: Record<string, string> }).scripts;

interface Job {
  name: string;
  text: string;
  /** One list of commands for each machine the job starts. */
  machines: string[][];
}

const jobs: Job[] = body
  .split(/^ {2}(?=[\w-]+:\s*$)/m)
  .filter((text) => text.trim())
  .map((text) => {
    const runs = [...text.matchAll(/\brun: (.+)$/gm)].map((m) => m[1]!.trim());
    const matrix = /^\s+script: \[(.+)\]\s*$/m.exec(text)?.[1]!.split(',').map((s) => s.trim());
    return {
      name: text.slice(0, text.indexOf(':')),
      text,
      machines: (matrix ?? ['']).map((script) => runs.map((run) => run.replace('${{ matrix.script }}', script))),
    };
  });
const machines = jobs.flatMap((j) => j.machines);
const count = (command: RegExp) => machines.flat().filter((run) => command.test(run)).length;

const TYPECHECK = /^npm run typecheck$/;
const TEST = /^npm (run )?test$/;
const BUILD = /^npm run build$/;

describe('the CI workflow', () => {
  it('stops the run a new push to a pull request replaces, and no other pull request', () => {
    expect(head).toMatch(/^concurrency:/m);
    expect(head).toMatch(/^\s+group: .*github\.(event\.pull_request\.number|event\.number|head_ref|ref)\b/m);
    expect(head).toMatch(/^\s+cancel-in-progress: (true|\$\{\{ github\.event_name == 'pull_request' \}\})\s*$/m);
  });

  it('runs typecheck, tests and build once each, on machines that do not wait for each other', () => {
    for (const command of [TYPECHECK, TEST, BUILD]) {
      expect(count(command), String(command)).toBe(1);
    }
    for (const runs of machines) {
      expect(runs.filter((r) => TYPECHECK.test(r) || TEST.test(r) || BUILD.test(r)).length, runs.join(' | ')).toBeLessThanOrEqual(1);
    }
    for (const job of jobs) expect(job.text, job.name).not.toMatch(/^\s+needs:/m);
  });

  it('runs the e2e tests after that build, without building again', () => {
    expect(scripts['test:e2e']).toContain('npm run build'); // why CI may not call it
    expect(count(/test:e2e/)).toBe(0);
    const e2e = machines.filter((runs) => runs.some((r) => /^npx playwright test\b/.test(r)));
    expect(e2e).toHaveLength(1);
    const built = e2e[0]!.findIndex((r) => BUILD.test(r));
    expect(built).toBeGreaterThanOrEqual(0);
    expect(built).toBeLessThan(e2e[0]!.findIndex((r) => /^npx playwright test\b/.test(r)));
  });

  it('caches the browsers by lock file, system and processor, and downloads them only without a hit', () => {
    const job = jobs.find((j) => /playwright test/.test(j.text))!;
    expect(job.text).toMatch(/uses: actions\/cache@/);
    expect(job.text).toMatch(/^\s+path: ~\/\.cache\/ms-playwright\s*$/m);
    const key = /^\s+key: (.+)$/m.exec(job.text)![1]!;
    for (const part of ['runner.os', 'runner.arch', "hashFiles('package-lock.json')"]) expect(key).toContain(part);

    const id = /^\s+id: ([\w-]+)\s*$/m.exec(job.text)![1]!;
    const install = job.text.split(/^ {6}- /m).filter((step) => /playwright install(?!-deps)/.test(step));
    expect(install).toHaveLength(1);
    expect(install[0]).toContain(`if: steps.${id}.outputs.cache-hit != 'true'`);
    expect(job.text.indexOf('actions/cache@')).toBeLessThan(job.text.indexOf('playwright install'));
  });
});
