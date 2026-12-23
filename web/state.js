// Participant state as the organizer sees it. Pure functions: no DOM, no map, time passed in,
// so everything here is covered by tests/web/state.test.mjs.

/** How long without a fix before a participant is shown as "no signal". */
export const STALE_AFTER_MS = 2 * 60 * 1000;
/** A longer gap between two fixes breaks the drawn track (no straight line across the gap). */
export const TRACK_GAP_MS = 2 * 60 * 1000;

/**
 * 'done'   – tapped Stop,
 * 'still'  – the phone reported standing still (it sends nothing more until it moves, so silence is expected),
 * 'stale'  – silent for too long without any of the above: dead battery, no coverage, killed app,
 * 'moving' – everything else.
 */
export function stateOf(pos, now) {
  if (pos.finished) return 'done';
  if (pos.stationary) return 'still';
  return now - pos.ts > STALE_AFTER_MS ? 'stale' : 'moving';
}

/** States the organizer should look at. */
export const needsAttention = state => state === 'stale' || state === 'still';

/** Late uploads can carry older fixes; only a fix at least as new replaces the current one. */
export const isNewer = (current, incoming) => !current || incoming.ts >= current.ts;

export function formatDuration(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s} s`;
  const min = Math.floor(s / 60);
  if (min < 60) return `${min} min`;
  return min % 60 === 0 ? `${min / 60} h` : `${Math.floor(min / 60)} h ${min % 60} min`;
}

/** Time since the gun as on a race clock, "1:02:03"; null before the start. `speed` > 1 only in simulations. */
export function raceTime({ startedAt, speed = 1 }, now) {
  if (startedAt == null) return null;
  const s = Math.max(0, Math.floor((now - startedAt) * speed / 1000));
  const two = n => String(n).padStart(2, '0');
  return `${Math.floor(s / 3600)}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}`;
}

const clock = ts => new Date(ts).toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' });

/** Text next to the bib in the panel. */
export function statusText(pos, now) {
  const since = formatDuration(now - pos.ts);
  switch (stateOf(pos, now)) {
    case 'done': return `zakończył ${clock(pos.ts)}`;
    case 'still': return `stoi od ${since}`;
    case 'stale': return `brak sygnału ${since}`;
    default: return `${since} temu`;
  }
}

/** Text on the map marker. */
export function markerLabel(pos, now) {
  const state = stateOf(pos, now);
  if (state === 'done') return `${pos.token} ✓`;
  if (needsAttention(state)) return `${pos.token} · ${formatDuration(now - pos.ts)}`;
  return pos.token;
}

export function countStates(positions, now) {
  const counts = { all: positions.length, moving: 0, still: 0, stale: 0, done: 0 };
  positions.forEach(p => counts[stateOf(p, now)]++);
  return counts;
}

const byToken = (a, b) => a.token.localeCompare(b.token, 'pl', { numeric: true });
const RANK = { stale: 0, still: 1, moving: 2, done: 3 };

/** Problems first (no signal, then standing; longest first), then moving, then finished, by bib. */
export function sortForPanel(positions, now) {
  return [...positions].sort((a, b) => {
    const sa = stateOf(a, now), sb = stateOf(b, now);
    if (sa !== sb) return RANK[sa] - RANK[sb];
    return (needsAttention(sa) ? a.ts - b.ts : 0) || byToken(a, b);
  });
}

/** `state`: one of the states or 'all'; `query`: part of the bib/code, case-insensitive. */
export function matches(pos, { state = 'all', query = '' }, now) {
  return (state === 'all' || stateOf(pos, now) === state)
    && pos.token.toLowerCase().includes(query.trim().toLowerCase());
}

/** Split a track (oldest first) into line segments wherever fixes are more than TRACK_GAP_MS apart. */
export function segments(track) {
  const out = [];
  let cur = [];
  track.forEach((pt, i) => {
    if (i > 0 && pt.ts - track[i - 1].ts > TRACK_GAP_MS) {
      if (cur.length > 1) out.push(cur);
      cur = [];
    }
    cur.push([pt.lon, pt.lat]);
  });
  if (cur.length > 1) out.push(cur);
  return out;
}
