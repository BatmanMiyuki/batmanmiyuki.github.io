/** Courbe des niveaux de trophées PlayStation (1 à 999). */
export function levelFromPoints(total: number) {
  let points = Math.max(0, Number.isFinite(total) ? total : 0);
  let level = 1;
  while (level < 999) {
    const needed = level < 100 ? 60 : level < 200 ? 90 : (Math.floor(level / 100) - 1) * 450;
    if (points < needed) return { level, progress: points, needed, remaining: needed - points, percent: Math.floor(points * 100 / needed) };
    points -= needed;
    level++;
  }
  return { level: 999, progress: 0, needed: 0, remaining: 0, percent: 100 };
}
