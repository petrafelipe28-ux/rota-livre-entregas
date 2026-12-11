// Pure, local adaptive frame scheduler. No DOM, network, or authentication data.
const profiles = Object.freeze([
  { fps: 15, dpr: 0.5, maxCells: 20000 },
  { fps: 24, dpr: 0.5, maxCells: 25000 },
  { fps: 30, dpr: 0.5, maxCells: 30000 },
  { fps: 45, dpr: 0.5, maxCells: 35000 },
  { fps: 60, dpr: 0.5, maxCells: 35000 },
  { fps: 60, dpr: 0.65, maxCells: 50000 },
  { fps: 60, dpr: 0.85, maxCells: 65000 },
  { fps: 60, dpr: 1, maxCells: 80000 },
  { fps: 120, dpr: 1, maxCells: 80000 },
].map(Object.freeze));
const mean = a => a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0;
function percentile(a, p) {
  if (!a.length) return 0;
  const s = [...a].sort((x, y) => x - y);
  return s[Math.max(0, Math.ceil(p * s.length) - 1)];
}
const bounded = (x, fallback, lo, hi) => Number.isFinite(x) ? Math.max(lo, Math.min(hi, x)) : fallback;

// Active elapsed time: callers reset the previous timestamp on visibility/context suspension.
export function activeDelta(previous, now) {
  return Number.isFinite(previous) && Number.isFinite(now) ? Math.max(0, now - previous) / 1000 : 0;
}

export function createQualityController({ maxFps = 60, dpr = 1, maxCells = 80000 } = {}) {
  const cap = { fps: bounded(maxFps, 60, 1, 120), dpr: bounded(dpr, 1, 0.05, 2), maxCells: bounded(maxCells, 80000, 1000, 200000) };
  const levels = [];
  for (const p of profiles) {
    const q = Object.freeze({ fps: Math.min(p.fps, cap.fps), dpr: Math.min(p.dpr, cap.dpr), maxCells: Math.min(p.maxCells, cap.maxCells) });
    const previous = levels.at(-1);
    if (!previous || Object.keys(q).some(k => q[k] !== previous[k])) levels.push(q);
  }
  let index = Math.min(levels.length - 1, levels.findLastIndex(q => q.fps <= 60 && q.dpr <= 0.65 && q.maxCells <= 50000));
  index = Math.max(0, index);
  let deadline = null, lastRaf = null, lastFrame = null, start = null, changedAt = -Infinity;
  let intervals = [], cpu = [], rafIntervals = [], longTasks = 0, good = 0, bad = 0;
  let fastestCadence = Infinity, smoothedRatio = null, report = null, frames = 0;
  const clearWindow = now => { start = now; intervals = []; cpu = []; rafIntervals = []; longTasks = 0; };
  function reset() {
    deadline = lastRaf = lastFrame = null;
    clearWindow(null); good = bad = 0; smoothedRatio = null;
  }
  function tick(now) {
    if (!Number.isFinite(now)) return false;
    if (lastRaf !== null && now < lastRaf) reset();
    if (lastRaf !== null && now > lastRaf) rafIntervals.push(now - lastRaf);
    lastRaf = now;
    if (start === null) start = now;
    const period = 1000 / levels[index].fps;
    if (deadline === null) deadline = now;
    if (now + 0.75 < deadline) return false;
    // A deadline accumulator avoids 45 FPS becoming 30 FPS on a 60 Hz display.
    // Never issue catch-up renders in a burst after a missed deadline.
    deadline += (Math.max(0, Math.floor((now - deadline + 0.75) / period)) + 1) * period;
    return true;
  }
  function recordFrame(now, cpuMs) {
    if (!Number.isFinite(now) || !Number.isFinite(cpuMs)) return null;
    if (lastFrame !== null && now > lastFrame) intervals.push(now - lastFrame);
    lastFrame = now; frames++; cpu.push(Math.max(0, cpuMs));
    if (start === null || now - start < 2000 || intervals.length < 2) return null;
    const q = levels[index];
    const cadence = percentile(rafIntervals, 0.2);
    if (cadence > 0) fastestCadence = Math.min(fastestCadence, cadence);
    // Observed callback cadence is an estimate, not a measured monitor refresh rate.
    const target = Math.min(q.fps, 1000 / fastestCadence);
    const fps = 1000 / mean(intervals);
    const ratio = fps / Math.max(1, target);
    smoothedRatio = smoothedRatio === null ? ratio : 0.65 * smoothedRatio + 0.35 * ratio;
    const budget = 1000 / q.fps;
    const p95 = percentile(intervals, 0.95);
    const cpuP95 = percentile(cpu, 0.95);
    const missed = Math.max(0, Math.round(intervals.reduce((a, b) => a + b, 0) * target / 1000) - intervals.length);
    const overloaded = smoothedRatio < 0.84 || p95 > Math.max(2.1 * budget, 2.1 * fastestCadence) || cpuP95 > 0.72 * budget || longTasks >= 2;
    const healthy = !overloaded && ratio >= 0.93 && cpuP95 < 0.38 * budget && longTasks === 0;
    bad = overloaded ? bad + 1 : 0;
    good = healthy ? good + 1 : 0;
    // Do not seek 120 FPS on a display whose observed callback cadence cannot sustain it.
    const next = levels[index + 1];
    const canRaise = next && (next.fps <= q.fps || next.fps <= Math.max(30, 1000 / fastestCadence) * 1.08);
    let transition = 'none';
    if (now - changedAt >= 4000) {
      if (bad >= 2 && index > 0) { index--; transition = 'down'; }
      else if (good >= 3 && canRaise) { index++; transition = 'up'; }
    }
    report = Object.freeze({ fps, meanFrameMs: mean(intervals), p95FrameMs: p95, cpuP95Ms: cpuP95, estimatedMissedFrames: missed, longTasks, frames, sampledQuality: q, quality: levels[index], transition });
    if (transition !== 'none') { changedAt = now; good = bad = 0; smoothedRatio = null; deadline = null; }
    clearWindow(now);
    return report;
  }
  return {
    get quality() { return levels[index]; },
    get report() { return report; },
    tick, recordFrame, reset,
    noteLongTask(duration) { if (Number.isFinite(duration) && duration >= 50) longTasks++; },
  };
}
