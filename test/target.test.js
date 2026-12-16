// target.test.js — <repo|path> resolution and managed clones (SPEC §2, §6).
//
// The clone is exercised through an injected exec: no network, and the fake
// clone copies a pinned fixture into the cache destination so the rest of the
// pipeline runs against real files.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { main } from '../src/cli.js';
import { defaultCacheDir, parseRemote, resolveTarget } from '../src/target.js';
import { fakeRunner, fixturePath, stageFixture, tmpdir } from './helpers.js';

test('parseRemote: owner/repo and GitHub URL forms normalize to one slug', () => {
  const expected = { owner: 'acme', repo: 'widgets', slug: 'acme/widgets', url: 'https://github.com/acme/widgets.git' };
  for (const input of [
    'acme/widgets',
    'https://github.com/acme/widgets',
    'https://github.com/acme/widgets.git',
    'https://github.com/acme/widgets/',
    'ssh://git@github.com/acme/widgets.git',
    'git@github.com:acme/widgets.git',
  ]) {
    assert.deepEqual(parseRemote(input), expected, `${input} must parse`);
  }
});

test('parseRemote: non-remote references are rejected, not guessed', () => {
  for (const input of [
    '', 'widgets', 'acme/widgets/extra', './acme/widgets', '../widgets',
    'acme/', '/widgets', 'C:/widgets', 'https://gitlab.com/acme/widgets',
    'https://github.com/acme', 'acme widget/thing',
  ]) {
    assert.equal(parseRemote(input), null, `${JSON.stringify(input)} must be rejected`);
  }
});

test('defaultCacheDir: FIRSTDAY_CACHE_DIR override wins over the home cache', () => {
  const override = path.join(tmpdir('cache-env'), 'repos');
  assert.equal(defaultCacheDir({ FIRSTDAY_CACHE_DIR: override }), path.resolve(override));
  assert.equal(
    defaultCacheDir({}),
    path.join(os.homedir(), '.cache', 'firstday', 'repos'),
  );
});

test('resolveTarget: an existing local directory is used as-is (no clone)', async () => {
  const root = stageFixture('node-pnpm');
  const exec = fakeRunner(() => { throw new Error('exec must not run for a local path'); });
  const r = await resolveTarget(root, { exec, cacheDir: tmpdir('cache') });
  assert.equal(r.ok, true);
  assert.equal(r.root, path.resolve(root));
  assert.equal(r.remote, null);
  assert.equal(exec.calls.length, 0);
});

test('resolveTarget: an existing file is a usage error, never a clone target', async () => {
  const dir = tmpdir('target-file');
  const file = path.join(dir, 'thing.txt');
  fs.writeFileSync(file, 'x');
  const r = await resolveTarget(file, { exec: fakeRunner(() => ({ code: 0 })) });
  assert.equal(r.ok, false);
  assert.equal(r.kind, 'usage');
  assert.match(r.error, /not a directory/);
});

test('resolveTarget: a remote clones into <cache>/<owner>/<repo> with --depth 1', async () => {
  const cacheDir = tmpdir('cache-clone');
  const exec = fakeRunner((cmd) => {
    const m = cmd.match(/^git clone --depth 1 "([^"]+)" "(.+)"$/);
    assert.ok(m, `unexpected command: ${cmd}`);
    assert.equal(m[1], 'https://github.com/acme/widgets.git');
    fs.mkdirSync(path.join(m[2], '.git'), { recursive: true });
    return { code: 0, stdout: "Cloning into 'widgets'...\n" };
  });
  const r = await resolveTarget('acme/widgets', { exec, cacheDir });
  assert.equal(r.ok, true);
  assert.equal(r.root, path.join(cacheDir, 'acme', 'widgets'));
  assert.deepEqual(r.remote, {
    owner: 'acme', repo: 'widgets', slug: 'acme/widgets',
    url: 'https://github.com/acme/widgets.git', reused: false,
  });
  assert.equal(exec.calls.length, 1);
});

test('resolveTarget: an existing clone is reused, never re-cloned', async () => {
  const cacheDir = tmpdir('cache-reuse');
  const dest = path.join(cacheDir, 'acme', 'widgets');
  fs.mkdirSync(path.join(dest, '.git'), { recursive: true });
  const exec = fakeRunner(() => { throw new Error('must not clone over an existing checkout'); });
  const r = await resolveTarget('acme/widgets', { exec, cacheDir });
  assert.equal(r.ok, true);
  assert.equal(r.root, dest);
  assert.equal(r.remote.reused, true);
  assert.equal(exec.calls.length, 0);
});

test('resolveTarget: a cache dir that is not a clone is refused (no overwrite)', async () => {
  const cacheDir = tmpdir('cache-junk');
  const dest = path.join(cacheDir, 'acme', 'widgets');
  fs.mkdirSync(dest, { recursive: true });
  fs.writeFileSync(path.join(dest, 'user-work.txt'), 'precious');
  const exec = fakeRunner(() => { throw new Error('must not touch it'); });
  const r = await resolveTarget('acme/widgets', { exec, cacheDir });
  assert.equal(r.ok, false);
  assert.equal(r.kind, 'clone');
  assert.match(r.error, /not a git clone/);
  assert.equal(fs.readFileSync(path.join(dest, 'user-work.txt'), 'utf8'), 'precious');
});

test('resolveTarget: clone failure reports git stderr and does not pretend success', async () => {
  const cacheDir = tmpdir('cache-fail');
  const exec = fakeRunner(() => ({ code: 128, stderr: 'fatal: repository not found\n' }));
  const r = await resolveTarget('acme/nope', { exec, cacheDir });
  assert.equal(r.ok, false);
  assert.equal(r.kind, 'clone');
  assert.match(r.error, /git clone https:\/\/github\.com\/acme\/nope\.git failed \(git exited 128\)/);
  assert.match(r.error, /fatal: repository not found/);
});

// --- CLI wiring --------------------------------------------------------------

const run = async (argv, d) => {
  const out = [];
  const err = [];
  const code = await main(argv, {
    ...d,
    stdout: (s) => { out.push(String(s)); return true; },
    stderr: (s) => { err.push(String(s)); return true; },
  });
  return { code, stdout: out.join(''), stderr: err.join('') };
};

function deps(extra = {}) {
  return { exec: fakeRunner(() => ({ code: 0 })), now: () => 1_000, env: {}, ctxcCli: '', radarCli: '', ...extra };
}

test('cli: owner/repo clones once, runs the pipeline in the clone, then reuses it', async () => {
  const cacheDir = tmpdir('cli-cache');
  const cloneCalls = [];
  const exec = (cmd, opts) => {
    if (cmd.startsWith('git clone ')) {
      cloneCalls.push(cmd);
      const m = cmd.match(/^git clone --depth 1 "[^"]+" "(.+)"$/);
      fs.cpSync(fixturePath('node-match'), m[1], { recursive: true });
      fs.mkdirSync(path.join(m[1], '.git'), { recursive: true });
      return Promise.resolve({
        command: cmd, code: 0, signal: null, stdout: '', stderr: '', timedOut: false, ms: 1, error: null,
      });
    }
    return fakeRunner(() => ({ code: 0 }))(cmd, opts);
  };

  const first = await run(['acme/widgets', '--json'], deps({ exec, cacheDir }));
  assert.equal(first.code, 0, first.stdout + first.stderr);
  const out = JSON.parse(first.stdout);
  assert.equal(out.root, path.join(cacheDir, 'acme', 'widgets'));
  assert.equal(out.remote.slug, 'acme/widgets');
  assert.equal(out.remote.reused, false);
  assert.equal(out.stages.detect.status, 'ok');
  assert.equal(cloneCalls.length, 1);

  const second = await run(['acme/widgets', '--json'], deps({ exec, cacheDir }));
  assert.equal(second.code, 0);
  assert.equal(JSON.parse(second.stdout).remote.reused, true);
  assert.equal(cloneCalls.length, 1, 'the cached clone must be reused');
});

test('cli: an invalid target is a usage error with the path in the message', async () => {
  const r = await run([path.join(tmpdir('target-missing'), 'nope')], deps());
  assert.equal(r.code, 2);
  assert.match(r.stderr, /not a directory or GitHub repo/);
  assert.match(r.stderr, /--help/);
});
