// The daemon as snapd would run it: a process and a socket.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const DAEMON = path.join(__dirname, '..', 'dist', 'daemon.js');
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'quilt-core-'));
const sock = path.join(home, 'run', 'quilt-core.sock');
const env = { ...process.env, SNAP_COMMON: home, SNAP_DATA: home };
let daemon;

const rpc = (method, params) => new Promise((resolve, reject) => {
  const c = net.connect(sock);
  let buf = '';
  c.on('error', reject);
  c.on('connect', () => c.write(JSON.stringify({ id: '1', method, params }) + '\n'));
  c.on('data', (d) => {
    buf += d;
    if (buf.includes('\n')) { c.destroy(); resolve(JSON.parse(buf)); }
  });
});

before(async () => {
  daemon = spawn(process.execPath, [DAEMON, 'daemon'], { env, stdio: 'ignore' });
  for (let i = 0; i < 100; i++) {
    if (await rpc('ping').then(() => true, () => false)) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('the daemon never answered');
});

after(async () => {
  daemon.kill('SIGTERM');
  if (daemon.exitCode === null) await new Promise((r) => daemon.once('exit', r));
  fs.rmSync(home, { recursive: true, force: true });
});

test('the doctor finds it well', async () => {
  const { result } = await rpc('doctor');
  assert.equal(result.ok, true, JSON.stringify(result.checks));
});

test('a cell starts, restarts and stops', async () => {
  const start = await rpc('cell.start', { id: 'c1', command: 'sleep', args: ['60'] });
  assert.equal(start.result?.status, 'running', JSON.stringify(start));
  const again = await rpc('cell.restart', { id: 'c1' });
  assert.notEqual(again.result.pid, start.result.pid);
  assert.equal((await rpc('cell.stop', { id: 'c1' })).ok, true);
  assert.equal((await rpc('cell.get', { id: 'c1' })).result.status, 'stopped');
});

test('a command that is not there is an error, not the end of the daemon', async () => {
  assert.equal((await rpc('cell.start', { id: 'c2', command: '/no/such/command' })).ok, false);
  assert.equal((await rpc('ping')).ok, true);
});

test('configcheck leaves the running daemon its socket', async () => {
  const check = spawnSync(process.execPath, [DAEMON, 'configcheck'], { env });
  assert.equal(check.status, 0, String(check.stderr));
  assert.equal((await rpc('ping')).ok, true);
});
