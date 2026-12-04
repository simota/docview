import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';

// Keep user-supplied regular expressions off the HTTP event loop. Pattern
// heuristics cannot reliably identify every exponential or polynomial case.
if (!isMainThread && workerData?.docviewRegex) {
  const regex = new RegExp(workerData.pattern, 'i');
  const matchLines = (lines, limit) => {
    const matches = [];
    for (let i = 0; i < lines.length && matches.length < limit; i++) {
      if (regex.test(lines[i])) matches.push(i);
    }
    return matches;
  };
  parentPort.on('message', (msg) => {
    if (msg.contents) {
      // Batch: files in order, sharing one result limit. A progress message
      // after every file lets the caller time each file separately.
      let remaining = msg.limit;
      for (let f = 0; f < msg.contents.length; f++) {
        // CRLF files would otherwise keep a trailing \r on every line, which
        // breaks `$` anchors (same split as the caller uses for results).
        const matches = remaining > 0 ? matchLines(msg.contents[f].split(/\r?\n/), remaining) : [];
        remaining -= matches.length;
        parentPort.postMessage({ file: f, matches });
      }
      parentPort.postMessage({ done: true });
      return;
    }
    parentPort.postMessage(matchLines(msg.lines, msg.limit));
  });
}

export function createRegexSearch(pattern, timeoutMs = 1000) {
  const worker = new Worker(new URL(import.meta.url), {
    workerData: { docviewRegex: true, pattern },
  });
  let pending;
  function finish(error, matches) {
    if (!pending) return;
    const { resolve, reject, timer } = pending;
    pending = undefined;
    clearTimeout(timer);
    if (error) reject(Object.assign(error, { regexSearch: true }));
    else resolve(matches);
  }
  function startTimer() {
    return setTimeout(() => {
      finish(Object.assign(new Error('Regex search took too long'), { status: 400 }));
      void worker.terminate();
    }, timeoutMs);
  }
  worker.on('message', (msg) => {
    if (pending?.batch) {
      if (msg.done) { finish(null, pending.batch); return; }
      pending.batch[msg.file] = msg.matches;
      // Each file gets the full timeout, exactly like one findMatches call.
      clearTimeout(pending.timer);
      pending.timer = startTimer();
      return;
    }
    finish(null, msg);
  });
  worker.on('error', (error) => finish(error));
  worker.on('exit', () => finish(new Error('Regex search worker stopped')));

  return {
    /** Indices of matching lines (at most `limit`). */
    findMatches(lines, limit) {
      return new Promise((resolve, reject) => {
        pending = { resolve, reject, timer: startTimer() };
        worker.postMessage({ lines, limit });
      });
    },
    /**
     * For each text in `contents` (split into lines on \r?\n), the indices of
     * its matching lines, files in order and at most `limit` in total — the
     * same as calling findMatches per file with the remaining limit, in one
     * round trip. The timeout applies to each file.
     */
    findMatchesInTexts(contents, limit) {
      return new Promise((resolve, reject) => {
        pending = { resolve, reject, timer: startTimer(), batch: new Array(contents.length) };
        worker.postMessage({ contents, limit });
      });
    },
    close() { return worker.terminate(); },
  };
}
