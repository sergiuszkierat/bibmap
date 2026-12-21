// Simulates runners sending positions, for testing the map without phones.
// Usage: node tools/simulate.mjs [serverUrl] [runners] [intervalSec]
//   node tools/simulate.mjs http://localhost:8080 5 2
const server = process.argv[2] ?? 'http://localhost:8080';
const runners = Number(process.argv[3] ?? 5);
const intervalSec = Number(process.argv[4] ?? 2);

// A ~3 km loop around Pole Mokotowskie, Warsaw.
const center = { lat: 52.2125, lon: 20.9975 };
const radiusM = 500;
const mPerDegLat = 111_320;
const mPerDegLon = 111_320 * Math.cos(center.lat * Math.PI / 180);

const state = Array.from({ length: runners }, (_, i) => ({
  token: `SIM${100 + i}`,
  angle: (i / runners) * Math.PI * 2,
  speed: 2.5 + Math.random() * 1.5, // m/s
  battery: 1 - Math.random() * 0.3,
}));

async function tick() {
  for (const r of state) {
    r.angle += (r.speed * intervalSec) / radiusM;
    r.battery = Math.max(0, r.battery - 0.0005);
    const jitter = () => (Math.random() - 0.5) * 6; // a few metres of GPS noise
    const lat = center.lat + (Math.sin(r.angle) * radiusM + jitter()) / mPerDegLat;
    const lon = center.lon + (Math.cos(r.angle) * radiusM + jitter()) / mPerDegLon;
    const body = { token: r.token, positions: [{ ts: Date.now(), lat, lon, acc: 5 + Math.random() * 10, speed: r.speed, battery: r.battery }] };
    try {
      const res = await fetch(`${server}/api/positions`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      if (!res.ok) console.error(r.token, res.status, await res.text());
    } catch (e) {
      console.error(r.token, e.message);
    }
  }
}

console.log(`Simulating ${runners} runners → ${server} every ${intervalSec}s (Ctrl+C to stop)`);
await tick();
setInterval(tick, intervalSec * 1000);
