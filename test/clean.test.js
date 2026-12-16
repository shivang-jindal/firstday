// clean.test.js — `firstday clean <path>`: the exact inverse of --apply.
//
// v0 creates exactly one thing (the <path>/.firstday/ directory), so clean must
// remove that and nothing else. The inverse property is asserted with tree
// fingerprints, mirroring the dry-run read-only tests.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { main } from '../src/cli.js';
import { fingerprintTree } from '../src/fsx.js';
import { fakeRunner, stageFixture, tmpdir } from './helpers.js';

const frozenClock = () => 1_000;
const green = () => fakeRunner(() => ({ code: 0 }));

function deps(extra = {}) {
  return { exec: green(), now: frozenClock, env: {}, ctxcCli: '', radarCli: '', ...extra };
}

async function run(argv, d = deps()) {
  const out = [];
  const err = [];
  const code = await main(argv, {
    ...d,
    stdout: (s) => { out.push(String(s)); return true; },
    stderr: (s) => { err.push(String(s)); return true; },
  });
  return { code, stdout: out.join(''), stderr: err.join('') };
}

function staged(t) {
  const root = stageFixture('node-match');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

test('clean is the exact inverse of --apply (only .firstday is removed)', async (t) => {
  const root = staged(t);
  const before = await fingerprintTree(root);

  const applied = await run([root, '--apply']);
  assert.equal(applied.code, 0, applied.stdout + applied.stderr);
  assert.ok(fs.existsSync(path.join(root, '.firstday', 'state.json')));

  const cleaned = await run(['clean', root]);
  assert.equal(cleaned.code, 0);
  assert.match(cleaned.stdout, /^removed .*\.firstday\r?\n$/);
  assert.equal(fs.existsSync(path.join(root, '.firstday')), false);

  assert.deepEqual(await fingerprintTree(root), before, 'the working tree is byte-identical to before --apply');
});

test('clean --json reports whether anything was removed', async (t) => {
  const root = staged(t);
  fs.mkdirSync(path.join(root, '.firstday'));

  const first = await run(['clean', root, '--json']);
  assert.equal(first.code, 0);
  assert.deepEqual(JSON.parse(first.stdout), {
    root: path.resolve(root),
    path: path.join(path.resolve(root), '.firstday'),
    removed: true,
  });

  const again = await run(['clean', root, '--json']);
  assert.equal(again.code, 0);
  assert.equal(JSON.parse(again.stdout).removed, false);
});

test('clean without .firstday is an honest no-op', async (t) => {
  const root = staged(t);
  const before = await fingerprintTree(root);
  const r = await run(['clean', root]);
  assert.equal(r.code, 0);
  assert.match(r.stdout, /nothing to remove/);
  assert.match(r.stdout, /does not exist/);
  assert.deepEqual(await fingerprintTree(root), before);
});

test('clean usage errors: missing path, extra args, not a directory', async () => {
  const missing = await run(['clean']);
  assert.equal(missing.code, 2);
  assert.match(missing.stderr, /usage: firstday clean <path>/);

  const extra = await run(['clean', '.', 'extra']);
  assert.equal(extra.code, 2);
  assert.match(extra.stderr, /unexpected extra argument: extra/);

  const notDir = await run(['clean', path.join(tmpdir('clean-nodir'), 'no-such-thing')]);
  assert.equal(notDir.code, 2);
  assert.match(notDir.stderr, /not a directory/);
});
