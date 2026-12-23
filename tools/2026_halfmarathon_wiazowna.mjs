// Load test: a replay of a real half marathon (finish times from the 2026 results) in which every
// runner uses the app. Phones behave like the real one: a fix every 20 s, an upload every 60 s,
// one marked fix when standing or finished.
//
//   node tools/2026_halfmarathon_wiazowna.mjs                          # all 3386 runners, 60th minute of the race, runs 90 s
//   node tools/2026_halfmarathon_wiazowna.mjs --runners 5000           # the entry limit
//   node tools/2026_halfmarathon_wiazowna.mjs --runners 500 --at 0 --duration 0    # from the gun, until Ctrl+C
//   node tools/2026_halfmarathon_wiazowna.mjs --at 0 --duration 0 --speed 20       # for a demo: the whole race in about 10 minutes
//
// --speed also speeds up the phones, so 20 means 20 times more uploads per second.
// Exits with 1 when any upload failed or p95 latency is over --max-p95 ms.
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { createClock, createCourse, createRunners, fixesBetween, progressAt, seededRandom } from './race.mjs';

const { values: o } = parseArgs({ options: {
  server: { type: 'string', default: 'http://localhost:8080' },
  course: { type: 'string', default: new URL('./courses/2026_halfmarathon_wiazowna.course.json', import.meta.url).pathname },
  results: { type: 'string', default: new URL('./courses/2026_halfmarathon_wiazowna.times.json', import.meta.url).pathname },
  runners: { type: 'string' },                  // default: as many as in the results
  at: { type: 'string', default: '60' },        // minute of the race to begin with
  duration: { type: 'string', default: '90' },  // seconds; 0 = until Ctrl+C
  speed: { type: 'string', default: '1' },      // race seconds per real second
  sample: { type: 'string', default: '20' },
  upload: { type: 'string', default: '60' },
  'max-p95': { type: 'string', default: '500' },
  seed: { type: 'string', default: '47' },
} });
const [runnerCount, at, duration, speed, sample, upload, maxP95, seed] =
  [o.runners ?? NaN, o.at, o.duration, o.speed, o.sample, o.upload, o['max-p95'], o.seed].map(Number);

const { name, points } = JSON.parse(readFileSync(o.course, 'utf8'));
const course = createCourse(points);
const runners = createRunners(JSON.parse(readFileSync(o.results, 'utf8')), seededRandom(seed), runnerCount || undefined);
if (!(speed > 0)) throw new Error('--speed must be a positive number');
const clock = createClock(Date.now(), at * 60, speed);
const now = () => clock.raceTime(Date.now());

// The race clock on the map shows this race while it runs; the previous clock comes back at the end.
async function raceClock(value) {
  const res = await fetch(`${o.server}/api/race`, value && {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value),
  });
  if (!res.ok) throw new Error(`/api/race: ${res.status}`);
  return res.json();
}
const previousClock = await raceClock();
await raceClock({ startedAt: clock.wallTime(0), speed });

const latencies = [];
let sent = 0, fixes = 0, failed = 0, inFlight = 0, maxInFlight = 0, lastError = '';

async function uploadFor(r) {
  const to = now();
  // First upload: only the newest state, not an hour of history.
  let batch = fixesBetween(r, r.sentTo ?? 0, to, sample);
  if (r.sentTo === undefined) batch = batch.slice(-1);
  r.sentTo = to;
  if (batch.length === 0) return;
  const positions = batch.map(f => {
    const { lat, lon } = course.positionAt(progressAt(r, f.t) * course.length);
    const noise = () => (Math.random() - 0.5) * 8e-5; // ±4 m
    return {
      ts: clock.wallTime(f.t), lat: lat + noise(), lon: lon + noise(), acc: 5,
      speed: f.stationary ? 0 : course.length / r.runTime, battery: Math.max(0.02, r.battery - f.t / 36_000),
      stationary: !!f.stationary, finished: !!f.finished,
    };
  });
  const t0 = performance.now();
  maxInFlight = Math.max(maxInFlight, ++inFlight);
  try {
    const res = await fetch(`${o.server}/api/positions`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: r.token, positions }),
      signal: AbortSignal.timeout(15_000),
    });
    const body = await res.text();
    if (!res.ok) throw new Error(`${res.status} ${body}`);
    latencies.push(performance.now() - t0);
    sent++;
    fixes += positions.length;
  } catch (e) {
    failed++;
    lastError = e.cause?.message ?? e.message;
  } finally {
    inFlight--;
  }
}

const percentile = p => {
  const s = [...latencies].sort((a, b) => a - b);
  return s.length ? s[Math.min(s.length - 1, Math.floor(s.length * p))] : NaN;
};

const startedAt = Date.now();
const elapsed = () => (Date.now() - startedAt) / 1000;
// The first round is squeezed into 15 s to fill the map, then everyone keeps their own 60 s rhythm.
runners.forEach((r, i) => { r.next = (i / runners.length) * 15; r.phase = ((i * 7919) % runners.length) / runners.length; });

console.log(`2026_halfmarathon_wiazowna – ${name}: ${(course.length / 1000).toFixed(2)} km, ${runners.length} runners, minute ${at}, speed ${speed}x → ${o.server}`);
const report = () => console.log(
  `${elapsed().toFixed(0).padStart(4)} s  race minute ${(now() / 60).toFixed(0)}  uploads ${sent}  fixes ${fixes}  failed ${failed}  in flight ${inFlight}`);
const reporter = setInterval(report, 15_000);
const ticker = setInterval(() => {
  const t = elapsed();
  for (const r of runners) {
    if (t < r.next) continue;
    r.next = r.sentTo === undefined ? 15 + r.phase * upload / speed : r.next + upload / speed;
    uploadFor(r);
  }
}, 100);

async function finish() {
  clearInterval(ticker);
  clearInterval(reporter);
  while (inFlight > 0) await new Promise(r => setTimeout(r, 50));
  report();
  await raceClock(previousClock).catch(e => console.log(`race clock not restored: ${e.message}`));
  const p95 = percentile(0.95);
  console.log(`latency ms: p50 ${percentile(0.5).toFixed(1)}  p95 ${p95.toFixed(1)}  p99 ${percentile(0.99).toFixed(1)}  max ${percentile(1).toFixed(1)}; max in flight ${maxInFlight}`);
  if (failed) console.log(`last error: ${lastError}`);
  const ok = sent > 0 && failed === 0 && p95 <= maxP95;
  console.log(ok ? 'PASS' : `FAIL (needs 0 failed uploads and p95 <= ${maxP95} ms)`);
  process.exit(ok ? 0 : 1);
}
if (duration > 0) setTimeout(finish, duration * 1000);
process.on('SIGINT', finish);
