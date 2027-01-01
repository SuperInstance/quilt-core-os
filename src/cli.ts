#!/usr/bin/env node
/**
 * src/cli.ts — the quilt-core command line client.
 *
 * The daemon owns the state; this is a thin client that speaks the
 * daemon's line-delimited JSON RPC over the unix socket (QUILT_SOCK).
 * The protocol is one JSON object per line in each direction:
 *
 *   request   { "id": "<n>", "method": "<m>", "params": { ... } }
 *   response  { "id": "<n>", "ok": true,  "result": ... }
 *             { "id": "<n>", "ok": false, "error": { "code": ..., "message": ... } }
 *
 * The bash shim (snap/local-bin/quilt-core) decides which command runs
 * and execs `node cli.js <args>`; this file maps those arguments onto
 * daemon methods.  It used to be missing entirely: the snap declared
 * a CLI app whose entry point was never written.
 */

import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';

// ---------------------------------------------------------------------------
// Environment.
// ---------------------------------------------------------------------------
const SNAP_COMMON = process.env.SNAP_COMMON ?? path.join(os.homedir(), '.quilt-common');
const SOCK = process.env.QUILT_SOCK ?? path.join(SNAP_COMMON, 'run', 'quilt-core.sock');
const TIMEOUT_MS = 10_000;

interface RpcResponse {
  id: string;
  ok: boolean;
  result?: unknown;
  error?: { code: number; message: string };
}

interface Call {
  method: string;
  params: Record<string, unknown>;
}

/** A command line that does not make sense. */
class UsageError extends Error {}

const USAGE = `quilt-core — control the quilt-core daemon

usage:
  quilt-core status                 daemon status (version, uptime, cells, ota)
  quilt-core version                daemon version and revision
  quilt-core ping                   check that the daemon answers
  quilt-core doctor                 run the daemon's own health checks
  quilt-core telemetry [limit]      recent telemetry records
  quilt-core config reload          re-read the configuration
  quilt-core cell list              list the cells the daemon runs
  quilt-core cell get <id>          one cell
  quilt-core cell start <id> [-- <command> [args...]]
  quilt-core cell stop <id>
  quilt-core cell restart <id>
  quilt-core cell logs <id> [tail]
  quilt-core logs <id> [tail]       shorthand for "cell logs"
  quilt-core fleet ping             ask the fleet controller whether it is there
  quilt-core fleet register         register this node with the fleet
  quilt-core ota check              check for an update
  quilt-core ota refresh            refresh the update channel
  quilt-core ota history [limit]    past update checks

The daemon is reached over $SOCK.
`;

// ---------------------------------------------------------------------------
// RPC.
// ---------------------------------------------------------------------------
let requestSeq = 0;

function rpc(method: string, params: Record<string, unknown>): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const id = `cli-${++requestSeq}`;
    const sock = net.connect(SOCK);
    let buf = '';

    sock.setTimeout(TIMEOUT_MS, () => {
      sock.destroy();
      reject(new Error(`the daemon at ${SOCK} did not answer within ${TIMEOUT_MS} ms`));
    });
    sock.on('error', (e: Error) => {
      reject(new Error(`cannot reach the daemon at ${SOCK}: ${e.message}`));
    });
    sock.on('connect', () => {
      sock.write(JSON.stringify({ id, method, params }) + '\n');
    });
    sock.on('data', (chunk: Buffer) => {
      buf += chunk.toString('utf8');
      const nl = buf.indexOf('\n');
      if (nl === -1) return;
      sock.destroy();
      const line = buf.slice(0, nl).trim();
      let res: RpcResponse;
      try {
        res = JSON.parse(line) as RpcResponse;
      } catch {
        reject(new Error('the daemon sent a line that is not JSON'));
        return;
      }
      if (res.ok) {
        resolve(res.result);
      } else {
        reject(new Error(res.error?.message ?? `the daemon refused ${method}`));
      }
    });
  });
}

// ---------------------------------------------------------------------------
// Argument mapping.
// ---------------------------------------------------------------------------
function need(value: string | undefined, usage: string): string {
  if (!value) throw new UsageError(`missing argument — usage: ${usage}`);
  return value;
}

function count(value: string | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  const n = Number.parseInt(value, 10);
  if (!Number.isFinite(n) || n < 0) throw new UsageError(`${value} is not a count`);
  return n;
}

function parse(args: string[]): Call {
  const group = args[0];

  switch (group) {
    case 'status':
      return { method: 'status', params: {} };
    case 'version':
      return { method: 'version', params: {} };
    case 'ping':
      return { method: 'ping', params: {} };
    case 'doctor':
      return { method: 'doctor', params: {} };
    case 'telemetry':
      return { method: 'telemetry.recent', params: { limit: count(args[1], 100) } };
    case 'config':
      if (args[1] === 'reload') return { method: 'reload-config', params: {} };
      throw new UsageError('config: expected "reload"');
    case 'logs':
      return {
        method: 'cell.logs',
        params: { id: need(args[1], 'logs <id> [tail]'), tail: count(args[2], 100) },
      };
    case 'cell':
      return parseCell(args);
    case 'fleet':
      if (args[1] === 'ping') return { method: 'fleet.ping', params: {} };
      if (args[1] === 'register') return { method: 'fleet.register', params: {} };
      throw new UsageError('fleet: expected "ping" or "register"');
    case 'ota':
      if (args[1] === 'check') return { method: 'ota.check', params: {} };
      if (args[1] === 'refresh') return { method: 'ota.refresh', params: {} };
      if (args[1] === 'history') return { method: 'ota.history', params: { limit: count(args[2], 50) } };
      throw new UsageError('ota: expected "check", "refresh" or "history"');
    default:
      throw new UsageError(`unknown command: ${group ?? '(none)'}`);
  }
}

function parseCell(args: string[]): Call {
  const action = args[1];
  switch (action) {
    case 'list':
      return { method: 'cell.list', params: {} };
    case 'get':
      return { method: 'cell.get', params: { id: need(args[2], 'cell get <id>') } };
    case 'stop':
      return { method: 'cell.stop', params: { id: need(args[2], 'cell stop <id>') } };
    case 'restart':
      return { method: 'cell.restart', params: { id: need(args[2], 'cell restart <id>') } };
    case 'start': {
      const id = need(args[2], 'cell start <id> [-- <command> [args...]]');
      const tail = args.slice(3);
      return {
        method: 'cell.start',
        params: {
          id,
          command: tail[0] ?? 'quilt-base',
          args: tail.slice(1),
        },
      };
    }
    case 'logs':
      return {
        method: 'cell.logs',
        params: { id: need(args[2], 'cell logs <id> [tail]'), tail: count(args[3], 100) },
      };
    default:
      throw new UsageError(`cell: unknown action ${action ?? '(none)'}`);
  }
}

// ---------------------------------------------------------------------------
// Entry point.
// ---------------------------------------------------------------------------
async function main(argv: string[]): Promise<number> {
  if (argv.length === 0 || argv[0] === '--help' || argv[0] === '-h' || argv[0] === 'help') {
    process.stdout.write(USAGE);
    return 0;
  }

  let call: Call;
  try {
    call = parse(argv);
  } catch (e) {
    process.stderr.write(`quilt-core: ${(e as Error).message}\n\n${USAGE}`);
    return 2;
  }

  try {
    const result = await rpc(call.method, call.params);
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    return 0;
  } catch (e) {
    process.stderr.write(`quilt-core: ${(e as Error).message}\n`);
    return 1;
  }
}

main(process.argv.slice(2))
  .then((code: number) => {
    process.exitCode = code;
  })
  .catch((e: unknown) => {
    process.stderr.write(`quilt-core: fatal: ${(e as Error).message}\n`);
    process.exitCode = 1;
  });
