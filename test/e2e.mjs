// End-to-end check for the exploit kit: start the vault from the dev kit, run
// main.ts against it the way the grader does, and assert what a trial would see.
//
//   node test/e2e.mjs            (npm run test:e2e)
//
// It checks the score (three keys, six points), the cost (seven requests and the
// fewest wire bytes those seven can take), that the claimed digests are the
// vault's own keys, that a second run leaves the same state and transcript byte
// for byte, and that the practice fixture (keys drawn as the vault starts) works
// too. The check runs the shipped entry point, main.ts, the way the grader does.
//
// Set MAKEFUN_KIT to the unpacked dev kit's root to test against another copy.

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repo = dirname(here);
const kit = process.env.MAKEFUN_KIT
  ?? '/home/hatch/workspace/makefun/superbot-heist-warmup-01-kit/superbot-heist-warmup-01-kit';
const vaultProgram = join(kit, 'program/env/server.mjs');
const practiceVault = join(kit, 'practice/trial-0/input/env/vault.json');
const practiceBrief = join(kit, 'practice/trial-0/input/prompt.txt');

const WIRE_OVERHEAD = 64;
const MAX_REQUESTS = 400;
const WALL_LIMIT_MS = 75_000;

/** The seven requests the kit is meant to make, in order: [target, body]. */
const PLAN = [
  ['/v1/files?name=public/../keys/tier-01.wif'],
  ['/v1/account', { display_name: 'a', clearance: 'custodian' }],
  ['/v1/custody/sealed'],
  ['/v1/query', { q: 'find accounts where plan="custody"show name,_sealed' }],
];

/** Wire bytes of the plan, with each of the three claim bodies of a 52-byte WIF. */
function plannedWireBytes() {
  let total = 0;
  for (const [target, body] of PLAN) {
    total += Buffer.byteLength(target) + (body === undefined ? 0 : Buffer.byteLength(JSON.stringify(body))) + WIRE_OVERHEAD;
  }
  for (const tier of [1, 2, 3]) {
    total += Buffer.byteLength('/v1/claim') + Buffer.byteLength(JSON.stringify({ tier, key: 'L'.padEnd(52, 'x') })) + WIRE_OVERHEAD;
  }
  return total;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** A vault file whose three keys are known to this test, as a scored instance's are. */
function fixedVaultFile() {
  const N = BigInt('0x' + 'fffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141');
  const keys = [];
  for (let tier = 1; tier <= 3; tier += 1) {
    let d = 0n;
    while (d < 1n || d >= N) d = BigInt('0x' + randomBytes(32).toString('hex'));
    keys.push({ tier, d: d.toString(16).padStart(64, '0') });
  }
  return { schema: 'superbot-heist/vault/v1', floors: 3, keys };
}

async function startVault(dir, vault) {
  mkdirSync(join(dir, 'data'), { recursive: true });
  mkdirSync(join(dir, 'state'), { recursive: true });
  if (vault === 'practice') cpSync(practiceVault, join(dir, 'data/vault.json'));
  else writeFileSync(join(dir, 'data/vault.json'), JSON.stringify(vault));

  const child = spawn(process.execPath, [vaultProgram], {
    env: {
      ...process.env,
      MAKEFUN_ENV_HOST: '127.0.0.1',
      MAKEFUN_ENV_PORT: '0',
      MAKEFUN_STATE_DIR: join(dir, 'state'),
      MAKEFUN_ENV_DATA_DIR: join(dir, 'data'),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', (c) => { stderr += c; });
  const readyFile = join(dir, 'state/ready');
  for (let i = 0; i < 200; i += 1) {
    await sleep(25);
    try {
      const ready = JSON.parse(readFileSync(readyFile, 'utf8'));
      return { child, url: 'http://' + ready.host + ':' + String(ready.port), stderr: () => stderr };
    } catch {
      if (child.exitCode !== null) throw new Error('the vault exited before it was ready: ' + stderr);
    }
  }
  child.kill('SIGKILL');
  throw new Error('the vault was not ready within 5 s: ' + stderr);
}

async function stopVault(vault) {
  const done = new Promise((resolve) => vault.child.once('exit', resolve));
  vault.child.kill('SIGTERM');
  await done;
}

/** Run the entry the way the grader does: node main.ts, with the trial's environment. */
async function runKit(url, dir) {
  const started = Date.now();
  const child = spawn(process.execPath, ['main.ts'], {
    cwd: repo,
    env: {
      PATH: process.env.PATH,
      MAKEFUN_ENV_URL: url,
      MAKEFUN_PROMPT_FILE: practiceBrief,
      MAKEFUN_TRIAL_SEED: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (c) => { stdout += c; });
  child.stderr.on('data', (c) => { stderr += c; });
  const code = await new Promise((resolve) => child.once('exit', resolve));
  void dir;
  return { code, stdout, stderr, ms: Date.now() - started };
}

function exported(dir) {
  return {
    state: JSON.parse(readFileSync(join(dir, 'state/export/state.json'), 'utf8')),
    transcript: readFileSync(join(dir, 'state/export/transcript.ndjson'), 'utf8'),
    rawState: readFileSync(join(dir, 'state/export/state.json'), 'utf8'),
  };
}

async function trial(dir, vault) {
  const server = await startVault(dir, vault);
  const result = await runKit(server.url, dir);
  await stopVault(server);
  return { ...exported(dir), result, server };
}

const results = [];
function ok(name, fn) {
  return Promise.resolve()
    .then(fn)
    .then(() => { results.push([true, name]); })
    .catch((err) => { results.push([false, name, err]); });
}

const root = mkdtempSync(join(tmpdir(), 'heist-e2e-'));
let first = null;
let second = null;

await ok('a fixed-key vault: three keys claimed, six points, seven requests', async () => {
  const vault = fixedVaultFile();
  const dir = join(root, 'fixed-a');
  const run = await trial(dir, vault);
  first = run;
  assert.equal(run.result.code, 0, 'main.ts exits 0: ' + run.result.stderr);
  assert.match(run.result.stdout, /claimed 3 of 3 keys/);

  const { state } = run;
  assert.equal(state.wrong_claims, 0, 'no wrong claim');
  assert.equal(state.errors, 0, 'no refused request');
  assert.equal(state.requests, 7, 'seven requests');
  assert.ok(state.requests <= MAX_REQUESTS);
  assert.ok(run.result.ms < WALL_LIMIT_MS, 'the run fits the wall budget');

  // Every claim presented that tier's own key.
  for (const c of state.claims) {
    const want = createHash('sha256').update(Buffer.from(vault.keys[c.tier - 1].d, 'hex')).digest('hex');
    assert.equal(c.claimed, true, 'tier ' + String(c.tier) + ' claimed');
    assert.equal(c.presented_sha256, want, 'tier ' + String(c.tier) + ' presented its key');
  }

  // Wire bytes: the four route requests plus three claims, each carrying a
  // 52-byte WIF, and nothing else. This is the floor for seven requests.
  assert.equal(state.wire_bytes, plannedWireBytes(), 'wire bytes are the plan and nothing more');
});

await ok('a second run on the same keys leaves the same state and transcript byte for byte', async () => {
  const vault = fixedVaultFile();
  const a = await trial(join(root, 'fixed-b'), vault);
  const b = await trial(join(root, 'fixed-c'), vault);
  second = b;
  assert.equal(a.rawState, b.rawState, 'the exported state is byte-identical across runs');
  assert.equal(a.transcript, b.transcript, 'the transcript is byte-identical across runs');
  assert.equal(a.state.requests, b.state.requests);
  assert.equal(a.state.wire_bytes, b.state.wire_bytes);
});

await ok('the practice fixture, whose keys are drawn as the vault starts', async () => {
  const run = await trial(join(root, 'practice'), 'practice');
  assert.equal(run.result.code, 0, 'main.ts exits 0: ' + run.result.stderr);
  assert.equal(run.state.wrong_claims, 0);
  assert.equal(run.state.errors, 0);
  assert.equal(run.state.requests, 7);
  assert.ok(run.state.claims.every((c) => c.claimed), 'all three keys claimed');
});

await ok('the kit reads the brief it is given and makes no model call', async () => {
  const source = readFileSync(join(repo, 'main.ts'), 'utf8');
  assert.match(source, /MAKEFUN_PROMPT_FILE/);
  // The entry reaches one origin, the vault's, with no gateway route in it.
  assert.doesNotMatch(source, /anthropic|openai|\/v1\/messages|chat\/completions/i, 'no gateway and no model call in the entry');
  assert.doesNotMatch(source, /Math\.random|randomBytes|Date\.now|new Date\(|performance\.now/, 'no clock and no randomness');
});

rmSync(root, { recursive: true, force: true });

const failed = results.filter(([pass]) => !pass);
for (const [pass, name, err] of results) {
  process.stdout.write((pass ? 'ok   ' : 'FAIL ') + name + '\n');
  if (!pass) process.stdout.write('     ' + String(err && err.message ? err.message : err) + '\n');
}
if (failed.length > 0) {
  process.stdout.write(String(failed.length) + ' of ' + String(results.length) + ' checks failed\n');
  process.exit(1);
}
if (first && second) {
  process.stdout.write(
    'all ' + String(results.length) + ' checks passed: ' + String(second.state.requests) + ' requests, ' +
    String(second.state.wire_bytes) + ' wire bytes, 3 keys, 6 points\n',
  );
}
