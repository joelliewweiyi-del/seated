// Where each sign stands on the screen: a named board, a pin, a numbered pin, or folded into a board's +n tab.
// Pure (no canvas): render.ts measures and draws, test/mapSignLayout.test.ts checks the geometry.

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface SignMarker {
  id: string;
  rank: number;
  pin?: boolean;
  michelin?: string | null;
  dim: boolean;
}

/** A marker at its screen anchor (the foot of its post). */
export interface Spot<M extends SignMarker> {
  m: M;
  x: number;
  y: number;
}

export interface Board<M extends SignMarker> {
  d: Spot<M>;
  left: number;
  top: number;
  w: number;
  h: number;
  /** Pins hidden under this board, shown as a +n tab. */
  folded: number;
  /** Where those pins stand (their mean foot), so a tap on the tab zooms in on them; null with none. */
  foldedAt: { x: number; y: number } | null;
}

export interface Cluster<M extends SignMarker> {
  x: number;
  y: number;
  n: number;
  members: Array<Spot<M>>;
}

export interface Layout<M extends SignMarker> {
  /** In draw order: higher boards first (their posts pass behind lower boards), the hovered one, the selected one last. */
  boards: Array<Board<M>>;
  /** Pins drawn on their own, in draw order. */
  pins: Array<Spot<M>>;
  clusters: Array<Cluster<M>>;
}

export interface LayoutOptions<M extends SignMarker> {
  z: number;
  W: number;
  H: number;
  safe: { top: number; right: number; bottom: number; left: number };
  controls: Rect[];
  selected: string | null;
  hovered: string | null;
  /** The board's width, the same number paintSign draws. */
  width: (m: M) => number;
  /** Width of a pin's MICHELIN tag plus its gap, 0 without one. */
  tag: (m: M) => number;
}

export const SIGN_H = 22;
/** Pins whose boxes come closer than this (screen pixels) merge into one numbered pin. */
const CLUSTER_GAP = 2;
/** A board climbs at most this many boards above its neighbours. */
const MAX_LIFTS = 2;

const meets = (a: Rect, b: Rect, gap: number) => a.x < b.x + b.w + gap && a.x + a.w + gap > b.x && a.y < b.y + b.h + gap && a.y + a.h + gap > b.y;

/** A pin's drawn box: the stud, plus its MICHELIN tag on the right. */
export function studBox(x: number, y: number, tag: number): Rect {
  return { x: x - 7, y: y - 23, w: 14 + tag, h: 23 };
}

/** A board's hit boxes: the board, and a narrow column along its post. Nothing else under the board takes the tap. */
export function signHits(x: number, y: number, b: { left: number; top: number; w: number; h: number }): Rect[] {
  return [
    { x: b.left, y: b.top, w: b.w, h: b.h },
    { x: x - 5, y: b.top + b.h, w: 10, h: Math.max(0, y - (b.top + b.h)) },
  ];
}

/** The +n tab on a board's top-right corner, `tw` wide (its text plus padding). */
export function tabRect(b: { left: number; top: number; w: number }, tw: number): Rect {
  return { x: b.left + b.w - tw + 3, y: b.top - 7, w: tw, h: 14 };
}

export function layoutSigns<M extends SignMarker>(spots: Array<Spot<M>>, o: LayoutOptions<M>): Layout<M> {
  const { z, W, H, safe: s, selected, hovered } = o;
  const near = z >= 1;
  const special = (m: M) => m.id === selected || m.id === hovered;
  // Far out the selected and hovered places go first and their neighbours give way (one calm slot each). Near, the order
  // is rank alone, so pointing at a sign never makes its neighbours jump.
  const order = [...spots].sort(
    near
      ? (a, b) => b.m.rank - a.m.rank || a.m.id.localeCompare(b.m.id)
      : (a, b) => {
          const pa = a.m.id === selected ? 1e9 : a.m.id === hovered ? 1e8 : a.m.rank;
          const pb = b.m.id === selected ? 1e9 : b.m.id === hovered ? 1e8 : b.m.rank;
          return pb - pa;
        },
  );
  // Names from the city view in; zoomed further out only free places keep theirs.
  const named = (m: M) => !m.pin && (z >= 0.25 || m.rank >= 300);
  // Under a panel: not drawn at all, unless selected.
  const shown = order.filter((d) => d.m.id === selected || !(d.y < s.top || d.y > H - s.bottom + 20 || d.x < s.left || d.x > W - s.right));

  // What is already on the screen: the zoom buttons, and near in, the pins that never get a name (off the lens), so a
  // board steps clear of them. `id` lets a sign ignore its own pin.
  const placed: Array<Rect & { id?: string }> = o.controls.map((c) => ({ ...c }));
  if (near) for (const d of shown) if (!named(d.m)) placed.push({ ...studBox(d.x, d.y, o.tag(d.m)), id: d.m.id });
  const blockers = (r: Rect, id: string) => placed.filter((p) => p.id !== id && meets(r, p, 2));
  const clipped = (r: Rect, y: number) => r.x < s.left + 4 || r.y < s.top + 4 || r.x + r.w > W - s.right - 4 || y > H - s.bottom;
  const free = (r: Rect, d: Spot<M>) => !clipped(r, d.y) && !blockers(r, d.m.id).length;

  /** Centred; else hung to one side of its post (a flag); else lifted above what blocks it, at most MAX_LIFTS times. */
  const slot = (d: Spot<M>, w: number): Rect | null => {
    const { x, y } = d;
    const at = (left: number, top: number): Rect => ({ x: left, y: top, w, h: SIGN_H });
    // The post stays 8 px inside the board's end.
    const sides = (towardRight: boolean) => {
      if (w < 16) return [Math.round(x - w / 2)];
      return towardRight ? [x - 8, x - w + 8] : [x - w + 8, x - 8];
    };
    let top = y - 32;
    for (let lift = 0; lift <= MAX_LIFTS; lift++) {
      const centred = at(Math.round(x - w / 2), top);
      if (free(centred, d)) return centred;
      const bl = blockers(centred, d.m.id);
      // Hang away from the nearest blocker first; with none (the screen edge), try both sides.
      const nearest = [...bl].sort((a, b) => Math.abs(a.x + a.w / 2 - x) - Math.abs(b.x + b.w / 2 - x))[0];
      for (const left of sides(!nearest || nearest.x + nearest.w / 2 <= x)) {
        const r = at(left, top);
        if (free(r, d)) return r;
      }
      if (!bl.length) return null; // clipped, not blocked: climbing does not help
      top = Math.min(...bl.map((b) => b.y)) - SIGN_H - 3;
    }
    return null;
  };

  const boards: Array<Board<M>> = [];
  const pins: Array<Spot<M>> = [];
  const late: Array<Spot<M>> = [];
  const add = (d: Spot<M>, r: Rect) => {
    boards.push({ d, left: r.x, top: r.y, w: r.w, h: r.h, folded: 0, foldedAt: null });
    placed.push(r);
  };
  for (const d of shown) {
    if (near) {
      if (!named(d.m)) {
        if (special(d.m)) late.push(d);
        else pins.push(d);
        continue;
      }
      const r = slot(d, o.width(d.m));
      if (r) add(d, r);
      else if (special(d.m)) late.push(d);
      else pins.push(d);
      continue;
    }
    if (!named(d.m) && !special(d.m)) {
      pins.push(d);
      continue;
    }
    const w = o.width(d.m);
    const r = { x: Math.round(d.x - w / 2), y: d.y - 32, w, h: SIGN_H };
    // Further out than the first step the map only goes to show a few places at once (FRAME_MIN in render.ts), some of
    // them at the screen's edge: their boards hang inward.
    const hung = z < 0.125 && !special(d.m) ? slot(d, w) : null;
    if (hung) add(d, hung);
    else if (free(r, d) || special(d.m)) add(d, r);
    else pins.push(d);
  }
  // Near in, the selected and hovered signs take a slot after everyone else, so they never push a neighbour; with no
  // slot left they stand centred on top.
  for (const d of late) {
    const w = o.width(d.m);
    add(d, slot(d, w) ?? { x: Math.round(d.x - w / 2), y: d.y - 32, w, h: SIGN_H });
  }

  // A pin under a board would be buried and unclickable: it folds into the nearest covering board's +n tab.
  const loose: Array<Spot<M>> = [];
  const boxes = new Map<Spot<M>, Rect>();
  for (const d of pins) {
    const b = studBox(d.x, d.y, o.tag(d.m));
    const over = boards.filter((B) => meets(b, { x: B.left, y: B.top, w: B.w, h: B.h }, 0));
    if (!over.length) {
      loose.push(d);
      boxes.set(d, b);
      continue;
    }
    const dist = (B: Board<M>) => Math.hypot(B.left + B.w / 2 - d.x, B.top + B.h / 2 - (d.y - 10));
    const B = over.sort((a, b) => dist(a) - dist(b))[0]!;
    const n = ++B.folded;
    const at = B.foldedAt ?? { x: 0, y: 0 };
    B.foldedAt = { x: at.x + (d.x - at.x) / n, y: at.y + (d.y - at.y) / n };
  }
  for (const B of boards) if (B.foldedAt) B.foldedAt = { x: Math.round(B.foldedAt.x), y: Math.round(B.foldedAt.y) };

  // Pins whose boxes touch merge into one numbered pin (union-find, so a chain becomes one group).
  const root = loose.map((_, i) => i);
  const find = (i: number): number => (root[i] === i ? i : (root[i] = find(root[i]!)));
  for (let i = 0; i < loose.length; i++)
    for (let j = i + 1; j < loose.length; j++) if (meets(boxes.get(loose[i]!)!, boxes.get(loose[j]!)!, CLUSTER_GAP)) root[find(i)] = find(j);
  const byRoot = new Map<number, Array<Spot<M>>>();
  loose.forEach((d, i) => byRoot.set(find(i), [...(byRoot.get(find(i)) ?? []), d]));
  const groups = [...byRoot.values()]
    .filter((ms) => ms.length > 1)
    .map((ms) => ({
      n: ms.length,
      x: Math.round(ms.reduce((t, d) => t + d.x, 0) / ms.length),
      y: Math.round(ms.reduce((t, d) => t + d.y, 0) / ms.length),
      members: ms,
    }));
  const inGroup = new Set(groups.flatMap((g) => g.members));
  // A numbered pin under the zoom buttons is not drawn, like a sign under a panel.
  const underControls = (g: { x: number; y: number }) => o.controls.some((c) => meets({ x: g.x - 12, y: g.y - 25, w: 24, h: 25 }, c, 2));
  const clusters = groups.filter((g) => !underControls(g));

  // Low ranks first, so a higher rank draws over it.
  const solo = loose.filter((d) => !inGroup.has(d)).reverse();
  const rankOf = new Map(order.map((d, i) => [d.m.id, i]));
  const tier = (b: Board<M>) => (b.d.m.id === selected ? 2 : b.d.m.id === hovered ? 1 : 0);
  boards.sort((a, b) => tier(a) - tier(b) || a.top - b.top || rankOf.get(b.d.m.id)! - rankOf.get(a.d.m.id)!);
  return { boards, pins: solo, clusters };
}
