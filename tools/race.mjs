// Pure race model used by 2026_halfmarathon_wiazowna.mjs: a course, and runners made from real finish times.
const EARTH_M = 111_195;

/** points: [[lat, lon], ...]; returns the length in metres and a position for any distance along the course. */
export function createCourse(points) {
  const at = [0];
  for (let i = 1; i < points.length; i++) {
    const [aLat, aLon] = points[i - 1], [bLat, bLon] = points[i];
    const k = Math.cos((aLat + bLat) / 2 * Math.PI / 180);
    at.push(at[i - 1] + Math.hypot((bLat - aLat) * EARTH_M, (bLon - aLon) * EARTH_M * k));
  }
  const length = at.at(-1);
  return {
    length,
    positionAt(distance) {
      const d = Math.min(Math.max(distance, 0), length);
      let lo = 0, hi = at.length - 1;
      while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (at[mid] <= d) lo = mid; else hi = mid; }
      const t = at[hi] === at[lo] ? 0 : (d - at[lo]) / (at[hi] - at[lo]);
      return {
        lat: points[lo][0] + (points[hi][0] - points[lo][0]) * t,
        lon: points[lo][1] + (points[hi][1] - points[lo][1]) * t,
      };
    },
  };
}

/** Small seeded generator (mulberry32), so the same arguments always give the same race. */
export function seededRandom(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Maps wall-clock ms to race seconds from the gun and back. The race is at `atSec` at `startMs` and runs `speed` times
 * faster than real time. Fixes get wall-clock timestamps, so the map sees a normal live race, only quicker.
 */
export function createClock(startMs, atSec, speed = 1) {
  return {
    raceTime: ms => atSec + (ms - startMs) / 1000 * speed,
    wallTime: sec => Math.round(startMs + (sec - atSec) * 1000 / speed),
  };
}

const MIN = 60;
const START_GAP = 0.06; // seconds between runners crossing the start line: 3400 runners take 3.4 minutes

/**
 * A field built from real results: `finishTimesSec` are gun times, sorted. All other times are seconds from the gun.
 * `count`: how many runners to create; fewer than in the results takes an even sample, more repeats times.
 * Made up, because results do not say: 2% stop for a while, 1% lose signal, and where the non-finishers quit.
 */
export function createRunners({ finishTimesSec, didNotFinish }, random, count = finishTimesSec.length + didNotFinish) {
  const quitters = Math.round(count * didNotFinish / (finishTimesSec.length + didNotFinish));
  const finishers = count - quitters;
  const times = Array.from({ length: finishers }, (_, i) =>
    finishTimesSec[Math.floor(i * finishTimesSec.length / finishers)]);
  const median = finishTimesSec[finishTimesSec.length >> 1];
  for (let i = 0; i < quitters; i++) times.push(median);

  return times.map((time, i) => {
    const quits = i >= finishers;
    const delay = (quits ? Math.floor(random() * finishers) : i) * START_GAP;
    const luck = random();
    // Only the slower half stops, so nobody has to run at world record pace to make up for it.
    const stopFor = !quits && time > median && luck < 0.04 ? (3 + 7 * random()) * MIN : 0;
    const runTime = time - delay - stopFor;
    const eventAt = delay + runTime * (0.1 + 0.8 * random());
    return {
      token: `HM${String(i + 1).padStart(4, '0')}`,
      delay, runTime,
      stop: stopFor ? { at: eventAt, duration: stopFor } : null,
      lostAt: !quits && luck >= 0.99 ? eventAt : Infinity,
      quitAt: quits ? eventAt : Infinity,
      battery: 0.5 + 0.5 * random(),
    };
  });
}

/** When the runner taps Stop: at the finish line, or on the course for those who gave up. */
export const finishTime = r => Math.min(r.quitAt, r.delay + r.runTime + (r.stop?.duration ?? 0));

/** Fraction of the course covered `t` seconds after the gun. */
export function progressAt(r, t) {
  let running = t - r.delay;
  if (r.stop && t > r.stop.at) running -= Math.min(t - r.stop.at, r.stop.duration);
  return Math.min(1, Math.max(0, running / r.runTime));
}

/** Fixes the phone would record in (from, to], every `sample` seconds, like the app: silent while standing. */
export function fixesBetween(r, from, to, sample) {
  const out = [];
  const end = finishTime(r);
  const last = Math.min(to, r.lostAt);
  for (let t = Math.floor(from / sample) * sample + sample; t <= last && t < end; t += sample) {
    if (r.stop && t >= r.stop.at && t < r.stop.at + r.stop.duration) continue;
    out.push({ t });
  }
  if (r.stop && r.stop.at > from && r.stop.at <= last) out.push({ t: r.stop.at, stationary: true });
  if (end > from && end <= last) out.push({ t: end, finished: true });
  return out.sort((a, b) => a.t - b.t);
}
