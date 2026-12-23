// Simulates runners sending positions, for testing the map without phones.
// Usage: node tools/simulate.mjs [serverUrl] [runners] [intervalSec] [mixed]
//   node tools/simulate.mjs http://localhost:8080 5 2
//   node tools/simulate.mjs http://localhost:8080 200 5 mixed
// "mixed": within the first minute some runners stand still, lose signal or finish, like the real app:
//   standing = one fix marked stationary, then silence for 3-6 min, then running again,
//   lost     = plain silence with a low battery (shown as "no signal" after 2 min),
//   finished = one fix marked finished, then silence.
const server = process.argv[2] ?? 'http://localhost:8080';
const runners = Number(process.argv[3] ?? 5);
const intervalSec = Number(process.argv[4] ?? 2);
const mixed = process.argv[5] === 'mixed';

// A ~3 km loop around Pole Mokotowskie, Warsaw.
const center = { lat: 52.2125, lon: 20.9975 };
const radiusM = 500;
const mPerDegLat = 111_320;
const mPerDegLon = 111_320 * Math.cos(center.lat * Math.PI / 180);

function roleOf(i) {
  if (!mixed) return 'running';
  if (i % 10 === 3) return 'finished';
  if (i % 25 === 7) return 'standing';
  if (i % 40 === 11) return 'lost';
  return 'running';
}

const startedAt = Date.now();
const state = Array.from({ length: runners }, (_, i) => ({
  role: roleOf(i),
  eventAt: startedAt + Math.random() * 60_000, // when the role's event happens
  silentUntil: 0,
  token: `SIM${100 + i}`,
  angle: (i / runners) * Math.PI * 2,
  speed: 2.5 + Math.random() * 1.5, // m/s
  battery: roleOf(i) === 'lost' ? 0.04 : 1 - Math.random() * 0.3,
}));

async function tick() {
  await Promise.all(state.map(async r => {
    const now = Date.now();
    if (now < r.silentUntil) return;
    const flags = {};
    if (r.role !== 'running' && now >= r.eventAt) {
      if (r.role === 'standing') {
        flags.stationary = true;
        r.silentUntil = now + (3 + Math.random() * 3) * 60_000;
      } else {
        if (r.role === 'finished') flags.finished = true;
        r.silentUntil = Infinity;
        if (r.role === 'lost') return;
      }
      r.role = 'running';
    }
    r.angle += (r.speed * intervalSec) / radiusM;
    r.battery = Math.max(0, r.battery - 0.0005);
    const jitter = () => (Math.random() - 0.5) * 6; // a few metres of GPS noise
    const lat = center.lat + (Math.sin(r.angle) * radiusM + jitter()) / mPerDegLat;
    const lon = center.lon + (Math.cos(r.angle) * radiusM + jitter()) / mPerDegLon;
    const body = { token: r.token, positions: [{ ts: now, lat, lon, acc: 5 + Math.random() * 10, speed: r.speed, battery: r.battery, ...flags }] };
    try {
      const res = await fetch(`${server}/api/positions`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      if (!res.ok) console.error(r.token, res.status, await res.text());
    } catch (e) {
      console.error(r.token, e.message);
    }
  }));
}

console.log(`Simulating ${runners} runners → ${server} every ${intervalSec}s${mixed ? ', mixed states' : ''} (Ctrl+C to stop)`);
await tick();
setInterval(tick, intervalSec * 1000);
