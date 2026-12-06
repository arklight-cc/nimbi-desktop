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

export type Point = { x: number; y: number };

/** Where in her window she was taken hold of, as shares of its width and height. */
export function grabbedAt(win: Rect, at: Point): Point {
  const share = (v: number, size: number) => (size > 0 ? Math.min(1, Math.max(0, v / size)) : 0.5);
  return { x: share(at.x - win.x, win.width), y: share(at.y - win.y, win.height) };
}

/**
 * Her window of this size with the pointer at the same share of it as where she was taken hold of: dragged
 * between the GUI (small) and the desktop (her own size), the pointer stays on the same part of her.
 */
export function around(at: Point, grab: Point, size: { width: number; height: number }): Rect {
  return { x: Math.round(at.x - grab.x * size.width), y: Math.round(at.y - grab.y * size.height), width: size.width, height: size.height };
}

export function contains(r: Rect, p: Point): boolean {
  return p.x >= r.x && p.x < r.x + r.width && p.y >= r.y && p.y < r.y + r.height;
}
