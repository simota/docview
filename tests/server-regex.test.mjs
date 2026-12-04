import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRegexSearch } from '../lib/server-regex.mjs';

test('findMatchesInTexts equals per-file findMatches with the remaining limit', async () => {
  const contents = [
    'alpha\r\nbeta\r\nalphabet',
    '',
    'no hit here',
    'ALPHA one\nalpha two\nalpha three\nalpha four',
    'alpha$\nend alpha',
  ];
  for (const pattern of ['alpha', 'a$', '^alpha', 'beta|four']) {
    for (const limit of [1, 2, 3, 5, 100]) {
      const rs = createRegexSearch(pattern);
      try {
        const expected = [];
        let remaining = limit;
        for (const c of contents) {
          const m = remaining > 0 ? await rs.findMatches(c.split(/\r?\n/), remaining) : [];
          remaining -= m.length;
          expected.push(m);
        }
        assert.deepEqual(await rs.findMatchesInTexts(contents, limit), expected, `${pattern} limit=${limit}`);
      } finally {
        await rs.close();
      }
    }
  }
});

test('findMatchesInTexts rejects a catastrophic pattern with status 400', async () => {
  const rs = createRegexSearch('^(a+)+$', 200);
  try {
    await assert.rejects(
      rs.findMatchesInTexts(['ok', 'a'.repeat(40) + 'b'], 100),
      (err) => err.status === 400 && err.regexSearch === true,
    );
  } finally {
    await rs.close();
  }
});
