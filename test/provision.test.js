// provision.test.js — the provision ladder (SPEC §3.2).
//
// Every rung is exercised through an injected exec: probes and prepare
// commands are asserted by exact command string, and the returned wrap() is
// proven to reach verify. No docker/nix/mise install is required anywhere.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { main } from '../src/cli.js';
import { persist, run } from '../src/pipeline.js';
import { plannedLadder, provision, wrapFor } from '../src/provision.js';
import { fakeRunner, stageFixture } from './helpers.js';

const plan = (over = {}) => ({
  devcontainer: { value: false },
  nix: { value: false },
  toolVersions: { value: null },
  ...over,
});

const ok = { code: 0 };

test('provision auto: devcontainer is first and wraps later commands', async () => {
  const exec = fakeRunner((cmd) => {
    if (cmd === 'devcontainer --version') return ok;
    if (cmd === 'devcontainer up --workspace-folder "/repo"') return ok;
    throw new Error(`unexpected command: ${cmd}`);
  });
  const r = await provision('/repo', plan({ devcontainer: { value: true }, nix: { value: true } }), { exec });
  assert.equal(r.ok, true);
  assert.equal(r.strategy, 'devcontainer');
  assert.deepEqual(r.attempted.map((a) => a.strategy), ['devcontainer']);
  assert.equal(r.wrap('npm test'), 'devcontainer exec --workspace-folder "/repo" -- npm test');
  // Compound commands stay entirely inside the environment.
  assert.equal(
    r.wrap('npm ci && npm test'),
    `devcontainer exec --workspace-folder "/repo" -- sh -c 'npm ci && npm test'`,
  );
});

test('provision auto: a missing devcontainer CLI falls through to nix', async () => {
  const exec = fakeRunner((cmd) => {
    if (cmd === 'devcontainer --version') return { code: 127 };
    if (cmd === 'nix --version') return ok;
    if (cmd === 'nix develop --command true') return ok;
    throw new Error(`unexpected command: ${cmd}`);
  });
  const r = await provision('/repo', plan({ devcontainer: { value: true }, nix: { value: true } }), { exec });
  assert.equal(r.ok, true);
  assert.equal(r.strategy, 'nix');
  assert.deepEqual(r.attempted.map((a) => a.strategy), ['devcontainer', 'nix']);
  assert.equal(r.attempted[0].ok, false);
  assert.match(r.attempted[0].reason, /devcontainer CLI not available/);
  assert.equal(r.wrap('npm test'), 'nix develop --command npm test');
});

test('provision auto: a failed prepare falls through to the next rung', async () => {
  const exec = fakeRunner((cmd) => {
    if (cmd === 'devcontainer --version') return ok;
    if (cmd === 'devcontainer up --workspace-folder "/repo"') return { code: 1, stderr: 'docker boom' };
    return ok;
  });
  const r = await provision('/repo', plan({ devcontainer: { value: true } }), { exec });
  assert.equal(r.ok, true);
  assert.equal(r.strategy, 'local');
  // Every examined rung is recorded for diagnostics; only local succeeded.
  assert.deepEqual(r.attempted.map((a) => a.strategy), ['devcontainer', 'nix', 'mise', 'asdf', 'local']);
  assert.equal(r.attempted[0].ok, false);
  assert.match(r.attempted[0].error, /devcontainer up .* failed \(exited 1\)/);
  assert.deepEqual(r.attempted.filter((a) => a.ok).map((a) => a.strategy), ['local']);
});

test('provision auto: nothing applicable -> local, exec is never called', async () => {
  const exec = fakeRunner(() => { throw new Error('local needs no commands'); });
  const r = await provision('/repo', plan(), { exec });
  assert.equal(r.ok, true);
  assert.equal(r.strategy, 'local');
  assert.equal(r.wrap('npm test'), 'npm test');
  assert.equal(exec.calls.length, 0);
});

test('provision explicit: devcontainer without a devcontainer config is refused', async () => {
  const r = await provision('/repo', plan(), { strategy: 'devcontainer', exec: fakeRunner(() => ok) });
  assert.equal(r.ok, false);
  assert.match(r.error, /devcontainer requested but no \.devcontainer\/devcontainer\.json detected/);
});

test('provision explicit: a missing nix CLI is fatal, never silently downgraded', async () => {
  const exec = fakeRunner((cmd) => (cmd === 'nix --version' ? { code: 127 } : ok));
  const r = await provision('/repo', plan({ nix: { value: true } }), { strategy: 'nix', exec });
  assert.equal(r.ok, false);
  assert.match(r.error, /nix requested but nix CLI not available/);
  assert.equal(r.attempted.at(-1).strategy, 'nix');
});

test('provision explicit: local wins with no probing at all', async () => {
  const exec = fakeRunner(() => { throw new Error('local must not probe'); });
  const r = await provision('/repo', plan({ devcontainer: { value: true } }), { strategy: 'local', exec });
  assert.equal(r.ok, true);
  assert.equal(r.strategy, 'local');
  assert.equal(exec.calls.length, 0);
});

test('provision: an unknown strategy is an honest error', async () => {
  const r = await provision('/repo', plan(), { strategy: 'docker', exec: fakeRunner(() => ok) });
  assert.equal(r.ok, false);
  assert.match(r.error, /unknown provision strategy: docker/);
});

test('plannedLadder: applicable rungs in ladder order', () => {
  assert.deepEqual(plannedLadder(plan()), ['local']);
  assert.deepEqual(
    plannedLadder(plan({ devcontainer: { value: true }, nix: { value: true }, toolVersions: { value: { '.nvmrc': '20' } } })),
    ['devcontainer', 'nix', 'mise', 'asdf', 'local'],
  );
});

test('wrapFor: rebuilds the recorded rung without serializing functions', () => {
  assert.equal(wrapFor('nix', '/repo')('npm test'), 'nix develop --command npm test');
  assert.equal(wrapFor('local', '/repo')('npm test'), 'npm test');
  assert.equal(wrapFor('gone', '/repo')('npm test'), 'npm test', 'unknown rung degrades to identity');
});

// --- pipeline integration ----------------------------------------------------

function deps(exec) {
  return { exec, now: () => 1_000, env: {}, ctxcCli: null, radarCli: null };
}

test('pipeline --apply: devcontainer rung wraps the real verify command', async () => {
  const root = stageFixture('devcontainer');
  const exec = fakeRunner((cmd) => {
    if (cmd === 'devcontainer --version') return ok;
    if (cmd.startsWith('devcontainer up')) return ok;
    return ok;
  });
  const report = await run(root, { apply: true }, deps(exec));
  assert.equal(report.failure, null);
  assert.equal(report.state.stages.provision.status, 'ok');
  assert.equal(report.state.stages.provision.strategy, 'devcontainer');
  const testCall = exec.calls.map((c) => c.command).find((c) => c.includes('npm run test'));
  assert.match(testCall, /^devcontainer exec --workspace-folder ".*" -- npm run test$/);
});

test('pipeline --apply: --provision local skips the ladder entirely', async () => {
  const root = stageFixture('devcontainer');
  const exec = fakeRunner(() => ok);
  const report = await run(root, { apply: true, provision: 'local' }, deps(exec));
  assert.equal(report.state.stages.provision.strategy, 'local');
  assert.equal(exec.calls.filter((c) => c.command.includes('devcontainer')).length, 0);
});

test('pipeline --apply: a provision failure stops the run before verify', async () => {
  const root = stageFixture('node-match');
  const exec = fakeRunner(() => ok);
  const report = await run(root, { apply: true, provision: 'devcontainer' }, deps(exec));
  assert.equal(report.exitCode, 3);
  assert.equal(report.failure.stage, 'provision');
  assert.match(report.failure.message, /devcontainer requested/);
  assert.equal(report.verify, null);
  assert.equal(report.map, null);
  assert.equal(report.state.stages.provision.status, 'failed');
  assert.equal(exec.calls.filter((c) => /run test|node --test/.test(c.command)).length, 0);
});

test('pipeline dry-run: provision is recorded as planned, not executed', async () => {
  const root = stageFixture('devcontainer');
  const exec = fakeRunner(() => ok);
  const report = await run(root, { dryRun: true }, deps(exec));
  const prov = report.state.stages.provision;
  assert.equal(prov.status, 'skipped');
  assert.equal(prov.skipped, 'dry-run');
  assert.deepEqual(prov.planned, ['devcontainer', 'nix', 'local']);
  assert.equal(exec.calls.filter((c) => c.command.includes('devcontainer')).length, 0);
  // Verify ran on the host: no environment to wrap into.
  assert.ok(exec.calls.some((c) => c.command === 'npm run test'));
});

test('pipeline --resume: a provisioned environment is reconstructed for the rerun', async () => {
  const root = stageFixture('devcontainer');
  let failTest = true;
  const exec = fakeRunner((cmd) => {
    if (cmd === 'devcontainer --version') return ok;
    if (cmd.startsWith('devcontainer up')) return ok;
    if (cmd.includes('npm run test')) return failTest ? { code: 1 } : ok;
    return ok;
  });

  const first = await persist(await run(root, { apply: true }, deps(exec)));
  assert.equal(first.failure.stage, 'verify');
  assert.equal(first.state.stages.provision.status, 'ok');

  failTest = false;
  exec.calls.length = 0;
  const second = await persist(await run(root, { apply: true, resume: true }, deps(exec)));
  assert.equal(second.failure, null);
  assert.equal(second.state.stages.provision.skipped, 'resumed');
  assert.equal(exec.calls.filter((c) => c.command === 'devcontainer --version').length, 0, 'provision is not redone');
  const testCall = exec.calls.map((c) => c.command).find((c) => c.includes('npm run test'));
  assert.match(testCall, /^devcontainer exec /, 'wrap() is rebuilt from the recorded strategy');
});

// --- CLI flag ---------------------------------------------------------------

const runCli = async (argv, exec) => {
  const out = [];
  const err = [];
  const code = await main(argv, {
    exec,
    now: () => 1_000,
    env: {},
    ctxcCli: '',
    radarCli: '',
    stdout: (s) => { out.push(String(s)); return true; },
    stderr: (s) => { err.push(String(s)); return true; },
  });
  return { code, stdout: out.join(''), stderr: err.join('') };
};

test('cli --provision: rejects unknown strategies (exit 2)', async () => {
  const root = stageFixture('node-match');
  const r = await runCli([root, '--provision', 'docker'], fakeRunner(() => ok));
  assert.equal(r.code, 2);
  assert.match(r.stderr, /--provision must be one of: auto, devcontainer, nix, mise, asdf, local/);
});

test('cli --provision local: forces the host toolchain on the card', async () => {
  const root = stageFixture('node-match');
  const exec = fakeRunner(() => ok);
  const r = await runCli([root, '--apply', '--provision', 'local'], exec);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /── provision .*local \(host toolchain\)/);
  assert.equal(exec.calls.filter((c) => c.command.includes('--version')).length, 0);
});
