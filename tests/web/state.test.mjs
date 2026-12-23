import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  STALE_AFTER_MS, TRACK_GAP_MS, stateOf, isNewer, formatDuration, statusText, markerLabel,
  countStates, sortForPanel, matches, segments, raceTime,
} from '../../web/state.js';

const NOW = Date.UTC(2026, 11, 23, 12, 0, 0);
const MIN = 60_000;
const pos = (token, agoMs, extra = {}) =>
  ({ token, ts: NOW - agoMs, lat: 52, lon: 21, battery: 0.7, stationary: false, finished: false, ...extra });
const tokens = list => list.map(p => p.token);

test('race clock', () => {
  assert.equal(raceTime({ startedAt: null }, NOW), null);
  assert.equal(raceTime({}, NOW), null); // the server leaves out an empty startedAt or sends null
  assert.equal(raceTime({ startedAt: NOW }, NOW), '0:00:00');
  assert.equal(raceTime({ startedAt: NOW - 3_723_999, speed: 1 }, NOW), '1:02:03');
  assert.equal(raceTime({ startedAt: NOW - 180_000, speed: 20 }, NOW), '1:00:00');
  assert.equal(raceTime({ startedAt: NOW + 5000 }, NOW), '0:00:00'); // clocks of two computers differ a little
});

test('recent fix: moving', () => assert.equal(stateOf(pos('1', 5000), NOW), 'moving'));

test('no signal starts just after the 2 minute limit', () => {
  assert.equal(stateOf(pos('1', STALE_AFTER_MS), NOW), 'moving');
  assert.equal(stateOf(pos('1', STALE_AFTER_MS + 1), NOW), 'stale');
});

test('standing participant never turns into "no signal"', () => {
  assert.equal(stateOf(pos('1', 0, { stationary: true }), NOW), 'still');
  assert.equal(stateOf(pos('1', 60 * MIN, { stationary: true }), NOW), 'still');
});

test('finished participant never turns into "no signal", and wins over standing', () => {
  assert.equal(stateOf(pos('1', 60 * MIN, { finished: true }), NOW), 'done');
  assert.equal(stateOf(pos('1', 0, { finished: true, stationary: true }), NOW), 'done');
});

test('whole session: start, stand, move, stop, start again', () => {
  let current;
  const receive = p => { if (isNewer(current, p)) current = p; return stateOf(current, NOW); };
  assert.equal(receive(pos('1', 50_000)), 'moving');
  assert.equal(receive(pos('1', 40_000, { stationary: true })), 'still');
  assert.equal(receive(pos('1', 30_000)), 'moving');
  assert.equal(receive(pos('1', 20_000, { finished: true })), 'done');
  // Regression: a cached fix from before Stop must not bring the participant back...
  assert.equal(receive(pos('1', 25_000)), 'done');
  // ...but a fresh one after the next Start does.
  assert.equal(receive(pos('1', 10_000)), 'moving');
});

test('durations', () => {
  assert.equal(formatDuration(-5000), '0 s'); // phone clock slightly ahead
  assert.equal(formatDuration(59_999), '59 s');
  assert.equal(formatDuration(MIN), '1 min');
  assert.equal(formatDuration(60 * MIN), '1 h');
  assert.equal(formatDuration(90 * MIN), '1 h 30 min');
});

test('texts in the panel', () => {
  assert.equal(statusText(pos('1', 12_000), NOW), '12 s temu');
  assert.equal(statusText(pos('1', 5 * MIN, { stationary: true }), NOW), 'stoi od 5 min');
  assert.equal(statusText(pos('1', 14 * MIN), NOW), 'brak sygnału 14 min');
  assert.match(statusText(pos('1', 0, { finished: true }), NOW), /^zakończył \d{2}:\d{2}$/);
});

test('texts on the marker', () => {
  assert.equal(markerLabel(pos('42', 0), NOW), '42');
  assert.equal(markerLabel(pos('42', 5 * MIN, { stationary: true }), NOW), '42 · 5 min');
  assert.equal(markerLabel(pos('42', 5 * MIN), NOW), '42 · 5 min');
  assert.equal(markerLabel(pos('42', 5 * MIN, { finished: true }), NOW), '42 ✓');
});

const field = [
  pos('10', 1000), pos('9', 90_000), pos('done-1', 30 * MIN, { finished: true }),
  pos('still-short', 3 * MIN, { stationary: true }), pos('still-long', 11 * MIN, { stationary: true }),
  pos('lost-short', 4 * MIN), pos('lost-long', 14 * MIN),
];

test('counters add up', () => {
  assert.deepEqual(countStates(field, NOW), { all: 7, moving: 2, still: 2, stale: 2, done: 1 });
  assert.deepEqual(countStates([], NOW), { all: 0, moving: 0, still: 0, stale: 0, done: 0 });
});

test('problems first, longest first; bibs in numeric order; input left untouched', () => {
  const before = tokens(field);
  assert.deepEqual(tokens(sortForPanel(field, NOW)),
    ['lost-long', 'lost-short', 'still-long', 'still-short', '9', '10', 'done-1']);
  assert.deepEqual(tokens(field), before);
});

test('filter by state and search', () => {
  const found = filter => tokens(field.filter(p => matches(p, filter, NOW)));
  assert.equal(found({}).length, 7);
  assert.deepEqual(found({ state: 'stale' }), ['lost-short', 'lost-long']);
  assert.deepEqual(found({ query: ' LONG ' }), ['still-long', 'lost-long']);
  assert.deepEqual(found({ state: 'still', query: 'long' }), ['still-long']);
});

test('track breaks only at gaps longer than the limit; lone points are dropped', () => {
  const pt = (lon, ts) => ({ lon, lat: 0, ts });
  assert.deepEqual(segments([]), []);
  assert.deepEqual(segments([pt(0, 0)]), []);
  assert.deepEqual(segments([pt(0, 0), pt(1, TRACK_GAP_MS)]), [[[0, 0], [1, 0]]]);
  const t = TRACK_GAP_MS + 1;
  assert.deepEqual(segments([pt(0, 0), pt(1, 1000), pt(2, 1000 + t), pt(3, 1000 + 2 * t), pt(4, 2000 + 2 * t)]),
    [[[0, 0], [1, 0]], [[3, 0], [4, 0]]]);
});
