// Organizer map: live positions, panel with state counters, search and one selected track.
/* global maplibregl */
import {
  stateOf, needsAttention, isNewer, statusText, markerLabel, countStates, sortForPanel, matches, segments, raceTime,
} from './state.js';

const RENDER_EVERY_MS = 1000;       // the panel is rebuilt at most this often, however many fixes arrive
const TRACK_REFRESH_MS = 5000;      // the selected track is re-read at most this often
const COMPACT_FROM = 30;            // with more visible participants than this...
const COMPACT_BELOW_ZOOM = 15.5;    // ...labels turn into dots below this zoom
const RACE_REFRESH_MS = 5000;       // how soon other open panels notice the start or a reset
const LOW_BATTERY = 0.2;

const $ = id => document.getElementById(id);
const people = new Map(); // token -> { pos, marker, el, row }
const filter = { state: 'all', query: '' };
let selected = null;
let fitted = false;

const map = new maplibregl.Map({
  container: 'map',
  style: {
    version: 8,
    sources: {
      osm: {
        type: 'raster',
        tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'],
        tileSize: 256,
        attribution: '© OpenStreetMap contributors',
      },
    },
    layers: [{ id: 'osm', type: 'raster', source: 'osm' }],
  },
  center: [21.0, 52.2], // Warsaw until the first position arrives
  zoom: 10,
});

// ---- participants

function createRow(token) {
  const row = document.createElement('li');
  const button = document.createElement('button');
  button.type = 'button';
  for (const cls of ['token', 'meta', 'meta battery']) {
    const span = document.createElement('span');
    span.className = cls;
    button.append(span);
  }
  button.children[0].textContent = token;
  button.onclick = () => select(token);
  row.append(button);
  return row;
}

function upsert(pos) {
  let p = people.get(pos.token);
  if (!p) {
    const el = document.createElement('div');
    el.className = 'bib';
    el.onclick = () => select(pos.token, false);
    const marker = new maplibregl.Marker({ element: el }).setLngLat([pos.lon, pos.lat]).addTo(map);
    p = { pos, marker, el, row: createRow(pos.token) };
    people.set(pos.token, p);
  } else if (isNewer(p.pos, pos)) {
    p.pos = pos;
    p.marker.setLngLat([pos.lon, pos.lat]);
  }
  if (pos.token === selected) refreshTrack();
  scheduleRender();
}

/** Selecting again clears the selection. */
function select(token, fly = true) {
  selected = selected === token ? null : token;
  drawTrack([]);
  if (selected) {
    const { lon, lat } = people.get(selected).pos;
    if (fly) map.flyTo({ center: [lon, lat], zoom: Math.max(map.getZoom(), 15) });
    loadTrack();
  }
  render();
}

// ---- track of the selected participant

let trackTimer = null;

function drawTrack(points) {
  map.getSource('track')?.setData({
    type: 'Feature', properties: {}, geometry: { type: 'MultiLineString', coordinates: segments(points) },
  });
}

// Read from the server instead of appending live fixes: a live message carries only the newest fix of a batch.
async function loadTrack() {
  const token = selected;
  if (!token) return;
  try {
    const res = await fetch('/api/track/' + encodeURIComponent(token));
    if (res.ok && token === selected) drawTrack(await res.json());
  } catch { /* offline: the status line already says so, the next fix retries */ }
}

function refreshTrack() {
  trackTimer ??= setTimeout(() => { trackTimer = null; loadTrack(); }, TRACK_REFRESH_MS);
}

// ---- rendering

let renderTimer = null;
let lastRender = 0;

function scheduleRender() {
  renderTimer ??= setTimeout(render, Math.max(0, lastRender + RENDER_EVERY_MS - Date.now()));
}

function section(text) {
  const li = document.createElement('li');
  li.className = 'section';
  li.textContent = text;
  return li;
}
const attentionHeader = section('Wymaga uwagi');
const othersHeader = section('Pozostali');

function render() {
  clearTimeout(renderTimer);
  renderTimer = null;
  lastRender = Date.now();
  const now = lastRender;
  const positions = [...people.values()].map(p => p.pos);

  const counts = countStates(positions, now);
  for (const button of $('filters').children) {
    button.querySelector('b').textContent = counts[button.dataset.filter];
    button.setAttribute('aria-pressed', button.dataset.filter === filter.state);
  }

  let onMap = 0;
  for (const p of people.values()) {
    const state = stateOf(p.pos, now);
    const isSelected = p.pos.token === selected;
    const visible = isSelected || matches(p.pos, { state: filter.state }, now); // search narrows the list only
    if (visible) onMap++;
    p.el.dataset.state = state;
    p.el.textContent = markerLabel(p.pos, now);
    p.el.title = `${p.pos.token}: ${statusText(p.pos, now)}`;
    p.el.classList.toggle('selected', isSelected);
    p.el.classList.toggle('filtered', !visible);

    const button = p.row.firstChild;
    const [, meta, battery] = button.children;
    button.dataset.state = state;
    button.setAttribute('aria-pressed', isSelected);
    meta.textContent = statusText(p.pos, now);
    battery.textContent = p.pos.battery == null ? '' : `🔋${Math.round(p.pos.battery * 100)}%`;
    battery.classList.toggle('low', p.pos.battery != null && p.pos.battery < LOW_BATTERY);
  }
  crowded = onMap > COMPACT_FROM;
  updateCompact();

  const shown = sortForPanel(positions.filter(p => matches(p, filter, now)), now);
  const split = shown.findIndex(p => !needsAttention(stateOf(p, now)));
  const attention = split === -1 ? shown : shown.slice(0, split);
  const others = split === -1 ? [] : shown.slice(split);
  const rows = list => list.map(p => people.get(p.token).row);
  syncList([
    ...(attention.length ? [attentionHeader, ...rows(attention)] : []),
    ...(attention.length && others.length ? [othersHeader] : []),
    ...rows(others),
  ]);
  $('empty').hidden = shown.length > 0;
  $('empty').textContent = people.size ? 'Nikt nie pasuje do filtra.' : 'Czekam na pierwszą pozycję…';

  if (!fitted && people.size > 0) {
    const b = new maplibregl.LngLatBounds();
    positions.forEach(p => b.extend([p.lon, p.lat]));
    map.fitBounds(b, { padding: 80, maxZoom: 15, duration: 0 });
    fitted = true;
  }
}

/** Reuses the row elements and moves only what changed, so scrolling, focus and clicks survive updates. */
function syncList(wanted) {
  const list = $('list');
  const keep = new Set(wanted);
  [...list.children].forEach(el => { if (!keep.has(el)) el.remove(); });
  wanted.forEach((el, i) => { if (list.children[i] !== el) list.insertBefore(el, list.children[i] ?? null); });
}

let crowded = false;
function updateCompact() {
  $('map').classList.toggle('compact', crowded && map.getZoom() < COMPACT_BELOW_ZOOM);
}

// ---- controls

$('filters').onclick = e => {
  const button = e.target.closest('button');
  if (!button) return;
  filter.state = filter.state === button.dataset.filter ? 'all' : button.dataset.filter;
  render();
};
$('search').oninput = e => { filter.query = e.target.value; render(); };
$('search').onkeydown = e => {
  if (e.key !== 'Enter' || !filter.query.trim()) return;
  const now = Date.now();
  const found = sortForPanel([...people.values()].map(p => p.pos).filter(p => matches(p, filter, now)), now);
  const query = filter.query.trim().toLowerCase();
  const hit = found.find(p => p.token.toLowerCase() === query) ?? found[0]; // "10" means 10, not 100
  if (hit && hit.token !== selected) select(hit.token);
};
$('collapse').onclick = () => {
  const collapsed = $('panel').classList.toggle('collapsed');
  $('collapse').textContent = collapsed ? '▼' : '▲';
  $('collapse').setAttribute('aria-expanded', !collapsed);
};

// ---- race clock and time of day

let race = null; // { startedAt, speed } as stored on the server; null until read

function showClocks() {
  const now = Date.now();
  $('day-time').textContent = new Date(now).toLocaleTimeString('pl-PL');
  $('race-time').textContent = (race && raceTime(race, now)) ?? '–:––:––';
}

function setRace(value) {
  race = value;
  const started = race.startedAt != null;
  $('race-label').textContent = started && race.speed !== 1 ? `Czas biegu (symulacja ×${race.speed})` : 'Czas biegu';
  $('race-button').hidden = false;
  $('race-button').textContent = started ? 'Wyzeruj czas biegu' : 'Start biegu';
  showClocks();
}

async function loadRace() {
  try {
    const res = await fetch('/api/race');
    if (res.ok) setRace(await res.json());
  } catch { /* offline: the clock keeps running, the next read corrects it */ }
}

$('race-button').onclick = async () => {
  const started = race.startedAt != null;
  if (started && !confirm('Wyzerować czas biegu? Zniknie u wszystkich, którzy mają otwarty panel.')) return;
  const startedAt = started ? null : Date.now(); // the moment of the click, not of the server's answer
  try {
    const res = await fetch('/api/race', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ startedAt, speed: 1 }),
    });
    if (!res.ok) throw new Error(res.status);
    setRace(await res.json());
  } catch { alert('Nie udało się zapisać czasu biegu. Spróbuj jeszcze raz.'); }
};

// ---- live connection

function setStatus(ok, text) {
  $('status').className = ok ? 'ok' : '';
  $('status').textContent = text;
}

async function loadLatest() {
  try {
    const res = await fetch('/api/positions/latest');
    if (res.ok) (await res.json()).forEach(upsert);
  } catch { /* the socket closes too and reconnects */ }
}

function connect() {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const ws = new WebSocket(`${proto}://${location.host}/api/live`);
  // Read the current state after every (re)connect: fixes sent while disconnected are not replayed.
  ws.onopen = () => { setStatus(true, 'na żywo'); loadLatest(); loadRace(); };
  ws.onmessage = e => upsert(JSON.parse(e.data));
  ws.onclose = () => { setStatus(false, 'rozłączono – ponawiam…'); setTimeout(connect, 3000); };
}

map.on('zoom', updateCompact);
map.on('load', () => {
  map.addSource('track', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  map.addLayer({
    id: 'track', type: 'line', source: 'track',
    paint: { 'line-color': '#1f5fbf', 'line-width': 4, 'line-opacity': .75 },
  });
  loadTrack();
});

render();
connect();
showClocks();
setInterval(showClocks, 200);
setInterval(loadRace, RACE_REFRESH_MS);
setInterval(scheduleRender, RENDER_EVERY_MS); // "x s temu" and "brak sygnału" change without new fixes
