// Bounded concurrency for fan-out work (e.g. filesystem syscalls).

/**
 * Map `items` through async `fn(item, index)` with at most `max` calls in
 * flight, resolving to results in input order (like Promise.all over
 * `items.map(fn)`). Only `max` workers exist at a time, so no promise or
 * closure is allocated per pending item. Rejects with the first error; workers
 * stop picking up new items once an error has occurred.
 */
export async function mapWithConcurrency(items, max, fn) {
  if (!Number.isInteger(max) || max < 1) throw new RangeError('max must be a positive integer');
  const results = new Array(items.length);
  let next = 0;
  let failed = false;
  async function worker() {
    while (!failed && next < items.length) {
      const index = next++;
      try {
        results[index] = await fn(items[index], index);
      } catch (err) {
        failed = true;
        throw err;
      }
    }
  }
  const workers = [];
  for (let i = 0; i < Math.min(max, items.length); i++) workers.push(worker());
  await Promise.all(workers);
  return results;
}

/**
 * Run async `load(item, index)` for the items of `source` (an array or an
 * async iterable) with at most `max` loads in flight, and hand each result to
 * `consume(result, item, index)` strictly in source order, one at a time
 * (consume may be async). Loads start ahead of the consumer, so I/O overlaps
 * while results are still processed sequentially — the output is exactly what
 * a plain sequential loop would produce.
 * `consume` returning `false` stops the run: no further items are pulled or
 * loaded and no further results are consumed (loads already in flight are
 * awaited and dropped). An error from `source` is raised only when the
 * consumer reaches that position, as in a sequential loop; errors from `load`
 * or `consume` reject the run.
 */
export async function forEachOrdered(source, max, load, consume) {
  if (!Number.isInteger(max) || max < 1) throw new RangeError('max must be a positive integer');
  const it = source[Symbol.asyncIterator] ? source[Symbol.asyncIterator]() : source[Symbol.iterator]();
  const inflight = [];
  let index = 0;
  let exhausted = false;
  let stopped = false;
  async function fill() {
    while (!stopped && !exhausted && inflight.length < max) {
      let step;
      try {
        step = await it.next();
      } catch (error) {
        exhausted = true;
        inflight.push({ error });
        break;
      }
      if (step.done) { exhausted = true; break; }
      const i = index++;
      const item = step.value;
      const p = Promise.resolve().then(() => load(item, i));
      p.catch(() => {}); // dropped loads must not become unhandled rejections
      inflight.push({ p, item, i });
    }
  }
  try {
    await fill();
    while (inflight.length > 0) {
      const head = inflight.shift();
      if (head.error) throw head.error;
      const result = await head.p;
      if ((await consume(result, head.item, head.i)) === false) break;
      await fill();
    }
  } finally {
    stopped = true;
    if (!exhausted) await it.return?.();
    await Promise.allSettled(inflight.map((x) => x.p));
  }
}
