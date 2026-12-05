// Keyframe selection for lip reading: from a dense, high-res capture keep the frames where the mouth changes most
// (peaks = transitions, valleys = held shapes such as closures), plus evenly spaced anchors so brief shapes aren't
// lost. Mirrored in public/live.js (selectKeyframes) — keep the two in sync.
export function selectKeyframes(n: number, energy: number[], k = 12): number[] {
  if (n <= k) return [...Array(n).keys()];
  const e = Array.from({ length: n }, (_, i) => energy[i - (n - energy.length)] ?? 0);
  const sm = e.map((v, i) => (e[Math.max(0, i - 1)] + v + e[Math.min(n - 1, i + 1)]) / 3);
  const mean = sm.reduce((a, b) => a + b, 0) / n;
  const ext: [number, number][] = [];
  for (let i = 1; i < n - 1; i++) {
    const peak = sm[i] >= sm[i - 1] && sm[i] > sm[i + 1];
    const valley = sm[i] <= sm[i - 1] && sm[i] < sm[i + 1];
    if (peak || valley) ext.push([i, Math.abs(sm[i] - mean)]);
  }
  ext.sort((a, b) => b[1] - a[1]);
  const pick = new Set<number>([0]);
  const anchors = 4;
  for (const [i] of ext) {
    if (pick.size >= k - anchors) break;
    if ([...pick].every((p) => Math.abs(p - i) >= 2)) pick.add(i);
  }
  // Evenly spaced anchors fill the rest.
  for (let j = 1; pick.size < k && j <= k * 2; j++) {
    const i = Math.round((j * (n - 1)) / (k + 1));
    if ([...pick].every((p) => p !== i)) pick.add(i);
  }
  for (let i = 0; pick.size < k && i < n; i++) pick.add(i);
  return [...pick].sort((a, b) => a - b).slice(0, k);
}

export function uniformIndices(n: number, k: number): number[] {
  if (n <= k) return [...Array(n).keys()];
  return Array.from({ length: k }, (_, j) => Math.round((j * (n - 1)) / (k - 1)));
}
