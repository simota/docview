import test from 'node:test';
import assert from 'node:assert/strict';
import { FileDerivedCache, fileIdentity, isStableStat, RACY_WINDOW_MS } from '../lib/file-cache.mjs';

const NS = 1000000n;
const st = (over = {}) => ({ dev: 1n, ino: 10n, size: 100n, mtimeNs: 1000n * NS, ctimeNs: 1000n * NS, ...over });
const LATER = 1000 + RACY_WINDOW_MS + 1; // "now" well after the file's last change

test('cached values are returned only while the file identity is unchanged', () => {
  const cache = new FileDerivedCache(1 << 20);
  assert.equal(cache.set('/a', st(), 'lower', 'text', 8, LATER), true);
  assert.equal(cache.get('/a', st(), 'lower'), 'text');
  for (const change of [{ size: 101n }, { mtimeNs: 1001n * NS }, { ctimeNs: 1000n * NS + 1n }, { ino: 11n }, { dev: 2n }]) {
    cache.set('/a', st(), 'lower', 'text', 8, LATER);
    assert.equal(cache.get('/a', st(change), 'lower'), undefined, JSON.stringify(change, (_, v) => String(v)));
  }
  assert.notEqual(fileIdentity(st()), fileIdentity(st({ mtimeNs: 1000n * NS + 1n })));
});

test('recently modified files are not cached (racy timestamps)', () => {
  const cache = new FileDerivedCache(1 << 20);
  assert.equal(isStableStat(st(), 1000 + RACY_WINDOW_MS - 1), false);
  assert.equal(cache.set('/a', st(), 'lower', 'x', 2, 1000 + 10), false);
  assert.equal(cache.get('/a', st(), 'lower'), undefined);
  // A recent ctime alone (e.g. chmod, or a same-mtime rewrite) also counts.
  assert.equal(isStableStat(st({ ctimeNs: BigInt(LATER - 5) * NS }), LATER), false);
});

test('the byte budget is respected and freed by deletes and replacements', () => {
  const cache = new FileDerivedCache(100);
  assert.equal(cache.set('/a', st(), 'lower', 'a', 60, LATER), true);
  assert.equal(cache.set('/b', st({ ino: 2n }), 'lower', 'b', 60, LATER), false); // over budget: not stored
  assert.equal(cache.get('/b', st({ ino: 2n }), 'lower'), undefined);
  assert.equal(cache.get('/a', st(), 'lower'), 'a'); // existing entries kept
  cache.delete('/a');
  assert.equal(cache.bytes, 0);
  assert.equal(cache.set('/b', st({ ino: 2n }), 'lower', 'b', 60, LATER), true);
  // A changed file drops its old values (and their bytes) on access.
  assert.equal(cache.get('/b', st({ ino: 2n, size: 5n }), 'lower'), undefined);
  assert.equal(cache.bytes, 0);
  // Several fields per file share one identity.
  cache.set('/c', st(), 'lower', 'x', 10, LATER);
  cache.set('/c', st(), 'links', [1], 20, LATER);
  assert.deepEqual(cache.get('/c', st(), 'links'), [1]);
  assert.equal(cache.bytes, 30);
});
