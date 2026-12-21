import { describe, expect, it } from 'vitest';
import { matches } from '../src/map/marks';

const r = (name: string, area = 'Centrum', kind = 'bistro', michelin: '1' | 'bib' | null = null) => ({ name, area, kind, michelin });

// Joel typed "Christian Smit" for Christiaan Smit (21 Dec 2026) and got nothing until the AI answer came.
describe('instant name search', () => {
  it('finds a name typed with one letter of a double', () => {
    expect(matches(r('Christiaan Smit'), 'christian smit')).toBe(true);
    expect(matches(r('Restobar Massalia'), 'masalia')).toBe(true);
    expect(matches(r('Restobar Massalia'), 'massalia')).toBe(true);
  });

  it('finds a name without its accents', () => {
    expect(matches(r('Café de Klepel'), 'cafe klepel')).toBe(true);
    expect(matches(r('Élan'), 'elan')).toBe(true);
    expect(matches(r('Elan'), 'élan')).toBe(true);
  });

  it('still needs every word', () => {
    expect(matches(r('Christiaan Smit'), 'christian jansen')).toBe(false);
    expect(matches(r('Café de Klepel'), 'pizza')).toBe(false);
  });

  it('still searches area, kind and MICHELIN', () => {
    expect(matches(r('Kamer', 'Jordaan', 'wine'), 'wine jordaan')).toBe(true);
    expect(matches(r('Flore', 'Burgwallen Oude Zijde', 'fine', '1'), 'michelin star')).toBe(true);
    expect(matches(r('Gitane', 'Oud-West', 'bistro', 'bib'), 'bib gourmand')).toBe(true);
  });

  // e2e/you.spec.ts typed "zzzz" and found Zoldering and Euro Pizza when any run collapsed to one letter.
  it('collapses only a pair, never a longer run', () => {
    expect(matches(r('Zoldering'), 'zzzz')).toBe(false);
    expect(matches(r('Euro Pizza'), 'zzzz')).toBe(false);
    expect(matches(r('Christiaan Smit'), 'christian smit')).toBe(true);
    expect(matches(r('Kaagman & Kortekaas'), 'kortekas')).toBe(true);
    expect(matches(r('Café de Klepel'), 'cafe')).toBe(true);
    expect(matches(r('Élan'), 'elan')).toBe(true);
  });
});
