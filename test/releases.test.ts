import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { renderChangelog, validateReleases, type Release } from '../scripts/release';
import releases from '../data/releases.json';
import pkg from '../package.json';

// data/releases.json is the one source for the version: package.json, CHANGELOG.md and the map's What's new follow it.
describe('releases', () => {
  it('data/releases.json is valid: versions, real dates, newest first, notes', () => {
    expect(validateReleases(releases)).toEqual([]);
  });

  it('catches a bad list', () => {
    const good: Release = { version: '1.1.0', date: '2026-12-21', title: 'T', notes: ['n'] };
    const older: Release = { version: '1.0.0', date: '2026-11-06', title: 'T', notes: ['n'] };
    expect(validateReleases([good, older])).toEqual([]);
    expect(validateReleases([])).toHaveLength(1);
    expect(validateReleases([{ ...good, version: 'v1.1' }])).toHaveLength(1);
    expect(validateReleases([{ ...good, date: '2026-02-30' }])).toHaveLength(1);
    expect(validateReleases([{ ...good, notes: [] }])).toHaveLength(1);
    expect(validateReleases([{ ...good, notes: [' '] }])).toHaveLength(1);
    expect(validateReleases([older, good])).not.toEqual([]); // oldest first
    expect(validateReleases([good, { ...good }])).not.toEqual([]); // duplicate version
    expect(validateReleases([good, null])).not.toEqual([]); // null item, no throw
    expect(validateReleases([good, 'x', 3])).not.toEqual([]); // non-object items, no throw
    expect(validateReleases({ version: '1.0.0' })).toHaveLength(1); // not an array
    expect(validateReleases([{ ...good, date: '2026-11-01' }, older])).toHaveLength(1); // newer version dated before the older one
    expect(validateReleases([{ ...good, version: '1.0.10' }, { ...older, version: '1.0.9' }])).toEqual([]); // numeric, not string order
  });

  it('package.json carries the latest version', () => {
    expect(pkg.version).toBe(releases[0]!.version);
  });

  it('CHANGELOG.md is rendered from data/releases.json', () => {
    expect(readFileSync(new URL('../CHANGELOG.md', import.meta.url), 'utf8')).toBe(renderChangelog(releases));
  });

  it('renders a heading and a bullet per note', () => {
    const md = renderChangelog([{ version: '2.0.0', date: '2027-01-01', title: 'Big', notes: ['One', 'Two'] }]);
    expect(md).toContain('## v2.0.0 (2027-01-01): Big\n\n- One\n- Two\n');
    expect(md).not.toMatch(/—/);
  });
});
