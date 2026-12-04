import test from 'node:test';
import assert from 'node:assert/strict';
import { mapWithConcurrency, forEachOrdered } from '../lib/concurrency.mjs';

const tick = (ms) => new Promise((r) => setTimeout(r, ms));

test('mapWithConcurrency never exceeds max in-flight calls and keeps input order', async () => {
  let active = 0;
  let peak = 0;
  const items = Array.from({ length: 50 }, (_, i) => i);
  const results = await mapWithConcurrency(items, 3, async (item, index) => {
    active++;
    peak = Math.max(peak, active);
    await tick((7 * item) % 4);
    active--;
    return `${item}:${index}`;
  });
  assert.equal(peak, 3);
  assert.deepEqual(results, items.map((i) => `${i}:${i}`));
});

test('mapWithConcurrency starts items in order and handles empty and small inputs', async () => {
  const order = [];
  await mapWithConcurrency([0, 1, 2, 3], 1, async (i) => { order.push(i); await tick(1); });
  assert.deepEqual(order, [0, 1, 2, 3]);
  assert.deepEqual(await mapWithConcurrency([], 4, async () => 1), []);
  assert.deepEqual(await mapWithConcurrency(['a'], 8, (x) => x.toUpperCase()), ['A']);
});

test('mapWithConcurrency rejects with the first error and stops taking new items', async () => {
  const started = [];
  await assert.rejects(mapWithConcurrency([0, 1, 2, 3, 4, 5], 2, async (i) => {
    started.push(i);
    await tick(1);
    if (i === 1) throw new Error('boom');
  }), /boom/);
  await tick(10);
  assert.ok(started.length < 6, `started ${started}`);
  await assert.rejects(mapWithConcurrency([1], 1, () => { throw new Error('sync boom'); }), /sync boom/);
});

test('mapWithConcurrency rejects an invalid max', async () => {
  await assert.rejects(mapWithConcurrency([1], 0, (x) => x), RangeError);
  await assert.rejects(mapWithConcurrency([1], 1.5, (x) => x), RangeError);
});

test('forEachOrdered consumes in source order with bounded concurrent loads', async () => {
  let active = 0;
  let peak = 0;
  const seen = [];
  const items = Array.from({ length: 40 }, (_, i) => i);
  await forEachOrdered(items, 4, async (item) => {
    active++;
    peak = Math.max(peak, active);
    await tick((5 * item) % 4); // later items often finish first
    active--;
    return item * 10;
  }, async (result, item, index) => {
    await tick(0);
    seen.push([result, item, index]);
  });
  assert.equal(peak, 4);
  assert.deepEqual(seen, items.map((i) => [i * 10, i, i]));
});

test('forEachOrdered stops pulling and loading once consume returns false', async () => {
  const loaded = [];
  const pulled = [];
  async function* source() {
    for (let i = 0; i < 100; i++) { pulled.push(i); yield i; }
  }
  const seen = [];
  await forEachOrdered(source(), 3, async (i) => { loaded.push(i); return i; }, (i) => { seen.push(i); return i < 5; });
  assert.deepEqual(seen, [0, 1, 2, 3, 4, 5]);
  assert.ok(Math.max(...loaded) <= 5 + 3, `loaded ${Math.max(...loaded)}`);
  assert.ok(pulled.length <= 5 + 4);
});

test('forEachOrdered raises a source error only when the consumer reaches it', async () => {
  async function* failing() {
    yield 1; yield 2;
    throw new Error('walk failed');
  }
  // Consumer stops before the failure: no error, like a sequential loop.
  const seen = [];
  await forEachOrdered(failing(), 8, async (i) => i, (i) => { seen.push(i); return i < 2 ? true : false; });
  assert.deepEqual(seen, [1, 2]);
  // Consumer would continue: the error surfaces after the items before it.
  const seen2 = [];
  await assert.rejects(forEachOrdered(failing(), 8, async (i) => i, (i) => { seen2.push(i); }), /walk failed/);
  assert.deepEqual(seen2, [1, 2]);
});

test('forEachOrdered propagates load and consume errors without unhandled rejections', async () => {
  await assert.rejects(forEachOrdered([1, 2, 3, 4], 4, async (i) => { if (i === 2) throw new Error('load 2'); return i; }, () => {}), /load 2/);
  await assert.rejects(forEachOrdered([1, 2, 3], 2, async (i) => i, (i) => { if (i === 2) throw new Error('consume 2'); }), /consume 2/);
  await assert.rejects(forEachOrdered([], 0, async () => {}, () => {}), RangeError);
});
