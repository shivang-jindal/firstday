// adapters.test.js — `firstday adapters [path] [--json]` (SPEC §2, §3.1).
//
// The list is the honest inventory of what detect.js can actually detect; with
// a path, confidence comes from the same detect() the pipeline uses.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { main } from '../src/cli.js';
import { fixturePath, tmpdir } from './helpers.js';

const deps = () => ({ exec: null, now: () => 1_000, env: {}, ctxcCli: '', radarCli: '', dxlintCli: '' });

async function run(argv) {
  const out = [];
  const err = [];
  const code = await main(argv, {
    ...deps(),
    stdout: (s) => { out.push(String(s)); return true; },
    stderr: (s) => { err.push(String(s)); return true; },
  });
  return { code, stdout: out.join(''), stderr: err.join('') };
}

test('adapters: lists every supported adapter without a path', async () => {
  const r = await run(['adapters']);
  assert.equal(r.code, 0);
  assert.equal(r.stderr, '');
  assert.match(r.stdout, /^firstday adapters · 7 supported adapters/);
  for (const id of ['node', 'python', 'go', 'rust', 'devcontainer', 'nix', 'mise-asdf']) {
    assert.match(r.stdout, new RegExp(id));
  }
  assert.match(r.stdout, /pass a path to see live detection confidence/);
});

test('adapters <path>: live confidence comes from detect(), never guessed', async () => {
  const r = await run(['adapters', fixturePath('node-pnpm')]);
  assert.equal(r.code, 0);
  assert.match(r.stdout, /node\s+JavaScript \/ TypeScript\s+yes\s+high/);
  // .nvmrc pins a version but is not a mise/asdf signal.
  assert.match(r.stdout, /mise-asdf\s+mise \/ asdf\s+no/);
  assert.match(r.stdout, /matched: node \(high\)/);
});

test('adapters --json: machine-readable matrix and per-repo detection', async () => {
  const matrix = JSON.parse((await run(['adapters', '--json'])).stdout);
  assert.equal(matrix.adapters.length, 7);
  assert.equal(matrix.adapters[0].confidence, 'supported');
  assert.equal(matrix.adapters[0].detected, null);

  const det = JSON.parse((await run(['adapters', fixturePath('go'), '--json'])).stdout);
  assert.equal(det.root, path.resolve(fixturePath('go')));
  const go = det.adapters.find((a) => a.id === 'go');
  assert.equal(go.detected, true);
  assert.equal(go.confidence, 'high');
  const node = det.adapters.find((a) => a.id === 'node');
  assert.equal(node.detected, false);
});

test('adapters usage errors: extra args and a non-directory (exit 2)', async () => {
  const extra = await run(['adapters', fixturePath('go'), 'extra']);
  assert.equal(extra.code, 2);
  assert.match(extra.stderr, /unexpected extra argument: extra/);
  const noDir = await run(['adapters', path.join(tmpdir('adapters'), 'nope')]);
  assert.equal(noDir.code, 2);
  assert.match(noDir.stderr, /not a directory/);
});
