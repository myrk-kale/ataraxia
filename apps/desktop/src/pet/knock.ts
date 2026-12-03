// Depth is relative to the resting pose. One is the plane of the glass.
const beats = [
  [0, 0], [.30, -.85], [.48, -.85], [.66, 1], [.75, 1],
  [1.03, -.30], [1.16, -.35], [1.30, .94], [1.38, .94], [1.67, -.16], [2.05, 0],
] as const;

export function knockDepth(seconds: number) {
  for (let i = 1; i < beats.length; i++) {
    const [end, to] = beats[i]!;
    if (seconds <= end) {
      const [start, from] = beats[i - 1]!;
      const t = Math.max(0, (seconds - start) / (end - start));
      return from + (to - from) * t * t * (3 - 2 * t);
    }
  }
  return 0;
}

export function glassWave(seconds: number) {
  const age = seconds >= 1.30 ? seconds - 1.30 : seconds - .66;
  const t = Math.max(0, Math.min(1, age / .55));
  return { radius: 10 + 42 * (1 - (1 - t) ** 2), opacity: age < 0 ? 0 : (1 - t) ** 2 };
}
