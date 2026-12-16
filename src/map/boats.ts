// Boats on open water, our art only (render.ts): launches and a cargo barge on the IJ, the ferry from Centraal to
// Buiksloterweg, and launches on two open stretches of the Amstel. No narrow canals, so a boat never sails over a
// bridge or a houseboat. Each boat goes to and fro along its route, a step every BOAT_TICK_MS.

/** One step of every boat (2 a second): the map draws again only then, and only with a boat on screen. */
export const BOAT_TICK_MS = 500;
/** One sprite cell in world pixels (about 1.3 m): 2, 4, 8, 12 and 16 screen pixels at zoom 0.5 to 4. */
export const BOAT_CELL = 4;

const OUTLINE = '#2b2733';
const WOOD = '#b97a52';
const CREAM = '#f4efe4';
const FERRY = '#2b6b94';
const WAKE = '#d8edf2';
/** Every colour a boat uses. None is a fog tone or the near-me grey (e2e/near.spec.ts), so pixel counts stay true. */
export const BOAT_PALETTE: readonly string[] = [OUTLINE, WOOD, CREAM, FERRY, WAKE];

export type BoatKind = 'launch' | 'cargo' | 'ferry';

interface Route {
  kind: BoatKind;
  /** WGS84 waypoints on open water. */
  path: Array<[number, number]>;
  /** World pixels a second (about 3 world pixels a metre east-west). */
  speed: number;
  /** Seconds it waits at each end. */
  dwell: number;
  /** Where in its trip it starts, 0..1, so the boats do not move in step. */
  phase: number;
}

export const BOAT_ROUTES: readonly Route[] = [
  // IJ, west channel.
  { kind: 'launch', path: [[52.3808, 4.9095], [52.3822, 4.902], [52.3865, 4.8955], [52.3905, 4.8915]], speed: 12, dwell: 4, phase: 0.2 },
  // IJ, east channel.
  { kind: 'cargo', path: [[52.3828, 4.9005], [52.3802, 4.911], [52.3792, 4.9225], [52.3782, 4.933]], speed: 8, dwell: 4, phase: 0.65 },
  // The ferry, Centraal to Buiksloterweg and back.
  { kind: 'ferry', path: [[52.3808, 4.9012], [52.3827, 4.9025]], speed: 10, dwell: 20, phase: 0 },
  // Amstel between the Blauwbrug and the Magere Brug.
  { kind: 'launch', path: [[52.366, 4.9016], [52.3641, 4.9022]], speed: 8, dwell: 6, phase: 0.4 },
  // Amstel between the Nieuwe Amstelbrug and the Berlagebrug.
  { kind: 'launch', path: [[52.354, 4.9078], [52.3476, 4.9122]], speed: 10, dwell: 6, phase: 0.8 },
];

export interface Boat {
  kind: BoatKind;
  pts: Array<{ x: number; y: number }>;
  /** Distance along the route at each point, world pixels. */
  at: number[];
  length: number;
  speed: number;
  dwell: number;
  phase: number;
}

/** The routes in world pixels (World.project). */
export function projectBoats(project: (lat: number, lng: number) => { x: number; y: number }): Boat[] {
  return BOAT_ROUTES.map((r) => {
    const pts = r.path.map(([lat, lng]) => project(lat, lng));
    const at = [0];
    for (let i = 1; i < pts.length; i++) at.push(at[i - 1]! + Math.hypot(pts[i]!.x - pts[i - 1]!.x, pts[i]!.y - pts[i - 1]!.y));
    return { kind: r.kind, pts, at, length: at.at(-1)!, speed: r.speed, dwell: r.dwell, phase: r.phase };
  });
}

/** Where a boat is at a time (ms), and which way it heads (a unit vector; the last one while it waits at an end). */
export function boatAt(b: Boat, ms: number): { x: number; y: number; dx: number; dy: number } {
  const leg = (b.length / b.speed) * 1000;
  const wait = b.dwell * 1000;
  const trip = 2 * (leg + wait);
  const t = (((ms + b.phase * trip) % trip) + trip) % trip;
  // Out (leg), wait, back (leg), wait.
  let d: number, back: boolean;
  if (t < leg) [d, back] = [(t / leg) * b.length, false];
  else if (t < leg + wait) [d, back] = [b.length, false];
  else if (t < 2 * leg + wait) [d, back] = [b.length - ((t - leg - wait) / leg) * b.length, true];
  else [d, back] = [0, true];
  let i = 1;
  while (i < b.pts.length - 1 && b.at[i]! < d) i++;
  const p = b.pts[i - 1]!, q = b.pts[i]!;
  const seg = b.at[i]! - b.at[i - 1]! || 1;
  const f = Math.max(0, Math.min(1, (d - b.at[i - 1]!) / seg));
  const s = back ? -1 : 1;
  return { x: p.x + (q.x - p.x) * f, y: p.y + (q.y - p.y) * f, dx: (s * (q.x - p.x)) / seg, dy: (s * (q.y - p.y)) / seg };
}

/** The longest boat, in world pixels: the margin a view needs so a boat half on screen counts. */
export const BOAT_REACH = 24 * BOAT_CELL;

/** Whether any boat is inside a view (world pixels), with room for a boat's length. */
export function boatsInView(boats: Boat[], ms: number, v: { x0: number; y0: number; x1: number; y1: number }): boolean {
  return boats.some((b) => {
    const p = boatAt(b, ms);
    return p.x > v.x0 - BOAT_REACH && p.x < v.x1 + BOAT_REACH && p.y > v.y0 - BOAT_REACH && p.y < v.y1 + BOAT_REACH;
  });
}

/** A boat as cells: a along its heading (0 the stern), c across it (0 the middle), and a colour; the wake trails behind. */
export function boatCells(kind: BoatKind): Array<[number, number, string]> {
  const cells: Array<[number, number, string]> = [];
  const long = kind === 'ferry' ? 22 : kind === 'cargo' ? 18 : 12;
  const half = kind === 'cargo' ? 2 : 1; // the ferry is long and narrow: north-south the art halves its length
  const deck = kind === 'ferry' ? CREAM : WOOD;
  for (let a = 0; a < long; a++) {
    // A pointed bow over its last half + 1 cells (-1: the single tip cell); the ferry is blunt at both ends.
    const w = kind === 'ferry' ? (a === 0 || a === long - 1 ? half - 1 : half) : Math.min(half, long - a - 2);
    for (let c = -w - 1; c <= w + 1; c++) cells.push([a, c, Math.abs(c) === w + 1 || a === 0 || a === long - 1 ? OUTLINE : deck]);
  }
  if (kind === 'launch') for (let a = 2; a < long - 4; a++) cells.push([a, 0, CREAM]); // a cream bench along the middle
  if (kind === 'cargo') for (let a = 2; a < 6; a++) for (let c = -1; c <= 1; c++) cells.push([a, c, c === 0 && a > 2 && a < 5 ? CREAM : OUTLINE]); // the wheelhouse
  if (kind === 'ferry') {
    for (let a = 1; a < long - 1; a++) for (const c of [-1, 1]) cells.push([a, c, FERRY]); // the blue band along both sides
    for (let a = 9; a < 13; a++) cells.push([a, 0, FERRY]); // the bridge in the middle
  }
  // The wake: a V of two cells on each side, opening behind the stern.
  for (const [a, c] of [[-1, half], [-2, half + 1]] as const) for (const s of [-1, 1]) cells.push([a, s * c, WAKE]);
  return cells;
}
