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
