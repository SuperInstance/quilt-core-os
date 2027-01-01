// The CLI as a user runs it: a process that talks to a running daemon.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const DAEMON = path.join(__dirname, '..', 'dist', 'daemon.js');
const CLI = path.join(__dirname, '..', 'dist', 'cli.js');
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'quilt-core-cli-'));
const sock = path.join(home, 'run', 'quilt-core.sock');
const env = { ...process.env, SNAP_COMMON: home, SNAP_DATA: home, QUILT_SOCK: sock };
let daemon;

const ping = () => new Promise((resolve, reject) => {
  const c = net.connect(sock);
  c.on('error', reject);
  c.on('connect', () => c.write(JSON.stringify({ id: '1', method: 'ping' }) + '\n'));
  c.on('data', (d) => { c.destroy(); resolve(JSON.parse(d.toString('utf8').split('\n')[0])); });
});

before(async () => {
  daemon = spawn(process.execPath, [DAEMON, 'daemon'], { env, stdio: 'ignore' });
  for (let i = 0; i < 100; i++) {
    if (await ping().then(() => true, () => false)) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('the daemon never answered');
});

after(async () => {
  daemon.kill('SIGTERM');
  if (daemon.exitCode === null) await new Promise((r) => daemon.once('exit', r));
  fs.rmSync(home, { recursive: true, force: true });
});

test('quilt-core status prints the daemon status as JSON', () => {
  const r = spawnSync(process.execPath, [CLI, 'status'], { env, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const status = JSON.parse(r.stdout);
  assert.equal(typeof status.version, 'string');
  assert.equal(typeof status.nodeId, 'string');
  assert.ok(Array.isArray(status.cells));
});

test('quilt-core --help prints the usage and exits 0', () => {
  const r = spawnSync(process.execPath, [CLI, '--help'], { env, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /quilt-core/);
});

test('quilt-core cell list returns a JSON array', () => {
  const r = spawnSync(process.execPath, [CLI, 'cell', 'list'], { env, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(Array.isArray(JSON.parse(r.stdout)));
});

test('an unknown command exits 2 and says what was wrong', () => {
  const r = spawnSync(process.execPath, [CLI, 'nope'], { env, encoding: 'utf8' });
  assert.equal(r.status, 2, r.stdout);
  assert.match(r.stderr, /unknown command/);
});

test('a missing argument exits 2 and prints the usage', () => {
  const r = spawnSync(process.execPath, [CLI, 'cell', 'get'], { env, encoding: 'utf8' });
  assert.equal(r.status, 2, r.stdout);
  assert.match(r.stderr, /missing argument/);
});
