/**
 * Whether her window shows on some screen: the part above the screen's edge she stands at (her upper body, the
 * window's top 1 - waist of it) at least half on one display. A place kept from a larger screen (another
 * monitor, a remote desktop's smaller one) can be wholly off every screen.
 */
export type Rect = { x: number; y: number; width: number; height: number };

export function onScreen(win: Rect, displays: readonly Rect[], waist: number): boolean {
  const top = { x: win.x, y: win.y, width: win.width, height: win.height * (1 - waist) };
  const area = top.width * top.height;
  if (area <= 0) return false;
  return displays.some((d) => {
    const w = Math.min(top.x + top.width, d.x + d.width) - Math.max(top.x, d.x);
    const h = Math.min(top.y + top.height, d.y + d.height) - Math.max(top.y, d.y);
    return w > 0 && h > 0 && (w * h) / area >= 0.5;
  });
}

/**
 * Her window moved to a screen of another size: as big for that screen as she was for the old one (height in
 * proportion, the same shape), her right edge at the same share of its width, her top at the same share of its
 * height. A place kept in pixels from a small screen (a remote desktop) would make her small on a big one.
 */
export function rescale(win: Rect, from: Rect, to: Rect): Rect {
  if (from.width <= 0 || from.height <= 0) return win;
  const k = to.height / from.height;
  const width = Math.round(win.width * k);
  const height = Math.round(win.height * k);
  const right = to.x + ((win.x + win.width - from.x) / from.width) * to.width;
  return { x: Math.round(right - width), y: Math.round(to.y + (win.y - from.y) * k), width, height };
}

/** Where her window is a share t (0 to 1) of the way from one place to another, eased (ease: in, out). */
export function between(from: Rect, to: Rect, t: number, ease: 'in' | 'out'): Rect {
  const k = Math.min(1, Math.max(0, t));
  const e = ease === 'in' ? k * k * k : 1 - (1 - k) ** 3;
  const at = (a: number, b: number) => Math.round(a + (b - a) * e);
  return { x: at(from.x, to.x), y: at(from.y, to.y), width: at(from.width, to.width), height: at(from.height, to.height) };
}

/** How much of her window shows above a line on the screen (she sinks below the bottom of her place in the GUI). */
export function shownAbove(win: Rect, lineY: number): number {
  return Math.max(0, Math.min(win.height, lineY - win.y));
}

/**
 * The part of her window inside a box on the screen, in the window's own coordinates (her place in the GUI shows
 * her only inside its frame: she may be larger than it, cut at its edges). Null when none of her is inside.
 */
export function shownIn(win: Rect, view: Rect): Rect | null {
  const x0 = Math.max(win.x, view.x);
  const y0 = Math.max(win.y, view.y);
  const x1 = Math.min(win.x + win.width, view.x + view.width);
  const y1 = Math.min(win.y + win.height, view.y + view.height);
  if (x1 <= x0 || y1 <= y0) return null;
  return { x: x0 - win.x, y: y0 - win.y, width: x1 - x0, height: y1 - y0 };
}

/** A rectangle with holes cut out of it, as rectangles (what is left of her window where the GUI's boxes are over her). */
export function cutOut(r: Rect, holes: Rect[]): Rect[] {
  let parts = [r];
  for (const h of holes) {
    const next: Rect[] = [];
    for (const p of parts) {
      const x0 = Math.max(p.x, h.x), y0 = Math.max(p.y, h.y);
      const x1 = Math.min(p.x + p.width, h.x + h.width), y1 = Math.min(p.y + p.height, h.y + h.height);
      if (x1 <= x0 || y1 <= y0) {
        next.push(p);
        continue;
      }
      const bottom = p.y + p.height, right = p.x + p.width;
      if (y0 > p.y) next.push({ x: p.x, y: p.y, width: p.width, height: y0 - p.y });
      if (y1 < bottom) next.push({ x: p.x, y: y1, width: p.width, height: bottom - y1 });
      if (x0 > p.x) next.push({ x: p.x, y: y0, width: x0 - p.x, height: y1 - y0 });
      if (x1 < right) next.push({ x: x1, y: y0, width: right - x1, height: y1 - y0 });
    }
    parts = next;
  }
  return parts;
}
