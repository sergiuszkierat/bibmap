import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createClock, createCourse, createRunners, finishTime, fixesBetween, progressAt, seededRandom } from '../../tools/race.mjs';

const read = file => JSON.parse(readFileSync(new URL(`../../tools/courses/${file}`, import.meta.url)));
const { points } = read('2026_halfmarathon_wiazowna.course.json');
const results = read('2026_halfmarathon_wiazowna.times.json');
const course = createCourse(points);
const runner = extra => ({ token: 'X', delay: 10, runTime: 6000, stop: null, lostAt: Infinity, quitAt: Infinity, battery: 1, ...extra });

test('course is a half marathon that starts and finishes in the same place', () => {
  assert.ok(Math.abs(course.length - 21_097.5) < 30, `length ${course.length}`);
  assert.deepEqual(course.positionAt(0), course.positionAt(course.length));
  assert.deepEqual(course.positionAt(-5), course.positionAt(0));
});

test('course has no jumps between points', () => {
  let prev = course.positionAt(0);
  for (let d = 10; d <= course.length; d += 10) {
    const p = course.positionAt(d);
    assert.ok(Math.hypot((p.lat - prev.lat) * 111_195, (p.lon - prev.lon) * 68_230) < 10.5);
    prev = p;
  }
});

test('field matches the 2026 results: 3369 finishers with their real times, 17 who gave up', () => {
  const field = createRunners(results, seededRandom(47));
  assert.deepEqual(field, createRunners(results, seededRandom(47)));
  const finishers = field.filter(r => r.quitAt === Infinity);
  assert.equal(finishers.length, 3369);
  assert.equal(field.length - finishers.length, 17);
  assert.deepEqual(finishers.map(r => Math.round(finishTime(r))), results.finishTimesSec);
  assert.ok(field.some(r => r.stop) && field.some(r => r.lostAt < Infinity));
  assert.ok(finishers.every(r => course.length / r.runTime < 5.8), 'nobody faster than the half marathon world record');
});

test('field can be scaled down or up to the 5000 entry limit', () => {
  for (const n of [1, 200, 5000]) {
    const field = createRunners(results, seededRandom(1), n);
    assert.equal(field.length, n);
    assert.equal(new Set(field.map(r => r.token)).size, n);
  }
});

test('who gives up sends the finished fix on the course, before the finish line', () => {
  const r = createRunners(results, seededRandom(47)).find(x => x.quitAt < Infinity);
  const last = fixesBetween(r, 0, 20_000, 20).at(-1);
  assert.ok(last.finished && last.t === r.quitAt);
  assert.ok(progressAt(r, last.t) < 1);
});

test('regular fixes, then exactly one finished fix, then silence', () => {
  const r = runner();
  assert.deepEqual(fixesBetween(r, 100, 160, 20).map(f => f.t), [120, 140, 160]);
  const all = fixesBetween(r, 0, 20_000, 20);
  assert.deepEqual(all.filter(f => f.finished), [{ t: 6010, finished: true }]);
  assert.equal(all.at(-1).t, finishTime(r));
  assert.deepEqual(fixesBetween(r, 6010, 20_000, 20), []);
});

test('standing: one stationary fix, silence, no progress, later finish', () => {
  const r = runner({ stop: { at: 1000, duration: 300 } });
  const during = fixesBetween(r, 990, 1290, 20);
  assert.deepEqual(during, [{ t: 1000, stationary: true }]);
  assert.ok(Math.abs(progressAt(r, 1000) - progressAt(r, 1300)) < 1e-9);
  assert.equal(finishTime(r), 6310);
  assert.equal(progressAt(r, 6310), 1);
});

test('lost signal: nothing after the moment of loss, not even the finish', () => {
  const all = fixesBetween(runner({ lostAt: 1000 }), 0, 20_000, 20);
  assert.ok(all.every(f => f.t <= 1000 && !f.finished));
});

test('clock: 20x speed moves the race faster, timestamps stay in real time', () => {
  const clock = createClock(1_000_000, 3600, 20);
  assert.equal(clock.raceTime(1_000_000), 3600);
  assert.equal(clock.raceTime(1_003_000), 3660);
  assert.equal(clock.wallTime(3660), 1_003_000);
  assert.equal(clock.wallTime(3000), 970_000);
  assert.equal(createClock(1_000_000, 3600).raceTime(1_060_000), 3660);
});

test('batches cover the race without gaps or duplicates', () => {
  const r = runner({ stop: { at: 1005, duration: 300 } });
  const batches = [];
  for (let t = 0; t < 7000; t += 61.3) batches.push(...fixesBetween(r, t, t + 61.3, 20));
  assert.deepEqual(batches.map(f => f.t), fixesBetween(r, 0, 7000, 20).map(f => f.t));
});
