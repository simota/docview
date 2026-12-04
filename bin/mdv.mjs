#!/usr/bin/env node

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile, fork } from 'node:child_process';
import { EXTENSIONS_BY_TYPE, CRON_FILENAMES } from '../lib/file-types.mjs';

const __dirname = fileURLToPath(new URL('.', import.meta.url));
const pkgPath = join(__dirname, '..', 'package.json');
const pkg = JSON.parse(readFileSync(pkgPath, 'utf-8'));

const args = process.argv.slice(2);

// --help groups the shared file-type table (lib/file-types.mjs) by label.
const FORMAT_GROUPS = [
  ['Markdown', ['markdown']],
  ['HTML', ['html']],
  ['Diagrams', ['mermaid']],
  ['Data', ['data', 'jsonl', 'csv']],
  ['Config', ['config']],
  ['Logs', ['log']],
  ['Crontab', ['cron']],
  ['Images', ['image']],
  ['Videos', ['video']],
  ['Documents', ['pdf', 'office']],
];

function formatList() {
  return FORMAT_GROUPS.map(([label, types]) => {
    const names = types.flatMap((type) => EXTENSIONS_BY_TYPE[type]);
    if (types.includes('cron')) names.push(...CRON_FILENAMES);
    return `    ${label.padEnd(10)} ${names.join(' ')}`;
  }).join('\n');
}

// Help
if (args.includes('--help') || args.includes('-h')) {
  console.log(`
  ${pkg.name} v${pkg.version}
  ${pkg.description}

  Usage:
    docview [path] [options]
    mdv [path] [options]

  Arguments:
    path               File or directory to view (default: current directory)

  Options:
    -p, --port <port>         Port number (default: 4000)
    --host <address>          Bind address (default: 127.0.0.1). Use 0.0.0.0
                              to expose the viewer on the LAN (opt-in).
    --allowed-host <name>     Also accept this Host header name (repeatable),
                              e.g. a LAN hostname. IPs and localhost are
                              always accepted; other names are refused to
                              block DNS rebinding.
    --no-open                 Don't auto-open browser
    --single                  With a file path: serve only that file (no
                              sibling listing, search or watching), for
                              directories with very many files
    --no-remote               Disable the remote URL fetcher (Cmd+L remote mode)
    --allow-private-remote    Also fetch private/loopback remote URLs (opt-in)
    --remote-max-size <bytes> Max remote response size in bytes (default: 5242880)
    --remote-strict-tls       Enforce strict TLS cert verification for remote
                              URLs. By default verification is relaxed so
                              self-signed / corporate-MITM CAs don't block
                              fetches.
    -h, --help                Show this help
    -v, --version             Show version

  Supported formats:
${formatList()}

  Examples:
    docview                  # View current directory
    docview ./docs           # View ./docs directory
    docview README.md        # Open specific file
    docview huge/log.md --single  # Open only this file
    mdv config.yaml -p 8080  # Custom port
`);
  process.exit(0);
}

// Version
if (args.includes('--version') || args.includes('-v')) {
  console.log(pkg.version);
  process.exit(0);
}

// Parse args for --no-open
const noOpen = args.includes('--no-open');
const filteredArgs = args.filter((a) => a !== '--no-open');

// Auto-open browser after server starts
const serverPath = join(__dirname, '..', 'server.mjs');

// Start server as a child process to detect the actual port

const child = fork(serverPath, filteredArgs, { stdio: ['inherit', 'pipe', 'inherit', 'ipc'] });

child.stdout.on('data', (data) => {
  process.stdout.write(data);
});

// The server already reports readiness over IPC. Parsing stdout can match a
// document directory containing "localhost:1234", or miss a split log chunk.
let opened = false;
child.on('message', (message) => {
  if (message?.type !== 'listening' || noOpen || opened) return;
  opened = true;
  const url = message.url || `http://localhost:${message.port}/`;
  const platform = process.platform;
  // `start` is a cmd.exe builtin, not an executable accepted by execFile.
  const cmd = platform === 'darwin' ? 'open' : platform === 'win32' ? 'explorer.exe' : 'xdg-open';
  execFile(cmd, [url], () => {});
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => child.kill(signal));
}

child.on('error', (err) => {
  process.stderr.write(`Failed to start DocView server: ${err.message}\n`);
  process.exit(1);
});

child.on('exit', (code) => process.exit(code ?? 0));
