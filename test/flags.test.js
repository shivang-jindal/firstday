// flags.test.js — --issue, --no-tour and --editor (SPEC §2, §5).
//
// --issue skips matching without inventing metadata, --no-tour removes the
// tour stage entirely, and --editor only ever opens an editor on a successful
// --apply (a dry-run or a failed run must stay side-effect free).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { main } from '../src/cli.js';
import { run } from '../src/pipeline.js';
import { editorCommand, openEditor } from '../src/editor.js';
import { fakeRunner, fingerprintTree, stageFixture } from './helpers.js';

const frozenClock = () => 1_000;
const green = () => fakeRunner(() => ({ code: 0 }));

function deps(extra = {}) {
  return { exec: green(), now: frozenClock, env: {}, ctxcCli: '', radarCli: '', ...extra };
}

const runCli = async (argv, d = deps()) => {
  const out = [];
  const err = [];
  const code = await main(argv, {
    ...d,
    stdout: (s) => { out.push(String(s)); return true; },
    stderr: (s) => { err.push(String(s)); return true; },
  });
  return { code, stdout: out.join(''), stderr: err.join('') };
};

// --- --issue ----------------------------------------------------------------

test('cli --issue: requires a positive number (exit 2)', async () => {
  const root = stageFixture('node-match');
  for (const bad of ['abc', '0', '-1', '1.5']) {
    const r = await runCli([root, '--issue', bad]);
    assert.equal(r.code, 2, `--issue ${bad} must be rejected`);
    assert.match(r.stderr, /--issue requires a positive issue number/);
  }
  const missing = await runCli([root, '--issue']);
  assert.equal(missing.code, 2);
  assert.match(missing.stderr, /--issue requires a positive issue number/);
});

test('cli --issue: skips matching, uses the requested number, invents no metadata', async () => {
  const root = stageFixture('node-match');
  const r = await runCli([root, '--issue', '42', '--json']);
  assert.equal(r.code, 0, 'a requested issue is not a warning');
  const out = JSON.parse(r.stdout);
  assert.equal(out.match.source, 'requested');
  assert.equal(out.match.issue.number, 42);
  assert.equal(out.match.issue.title, null, 'no title is fabricated');
  assert.equal(out.match.issue.url, null);
  assert.deepEqual(out.warnings, []);

  const human = await runCli([root, '--issue', '42']);
  assert.match(human.stdout, /── your issue .*#42 requested \(requested\)/);
});

// --- --no-tour --------------------------------------------------------------

test('pipeline --no-tour: no tour stage, no TOUR.md, no warning', async () => {
  const root = stageFixture('node-match');
  const report = await run(root, { dryRun: true, noTour: true }, deps());
  assert.equal(report.tour, null);
  assert.equal(report.tourSkipped, true);
  assert.equal(report.state.stages.tour, undefined);
  assert.deepEqual(report.warnings, []);
  assert.equal(report.exitCode, 0);
});

test('cli --no-tour --apply: writes state + plan only and says so on the card', async () => {
  const root = stageFixture('node-match');
  const r = await runCli([root, '--apply', '--no-tour', '--json']);
  assert.equal(r.code, 0);
  const out = JSON.parse(r.stdout);
  assert.equal(out.tour, null);
  assert.equal(out.tourSkipped, true);
  assert.deepEqual(out.written, ['.firstday/state.json', '.firstday/plan.json']);
  assert.equal(fs.existsSync(path.join(root, '.firstday', 'TOUR.md')), false);

  const human = await runCli([root, '--no-tour']);
  assert.match(human.stdout, /── tour .*skipped \(--no-tour\)/);
});

// --- --editor ---------------------------------------------------------------

test('editor: command mapping is explicit and none is a no-op', async () => {
  assert.equal(editorCommand('vscode', '/r'), 'code "/r"');
  assert.equal(editorCommand('cursor', '/r'), 'cursor "/r"');
  assert.equal(editorCommand('zed', '/r'), 'zed "/r"');
  assert.equal(editorCommand('jetbrains', '/r'), 'idea "/r"');
  assert.equal(editorCommand('none', '/r'), null);
  assert.equal(editorCommand('sublime', '/r'), null);

  const exec = fakeRunner(() => { throw new Error('none must not execute anything'); });
  const r = await openEditor('none', '/r', { exec });
  assert.equal(r.opened, false);
  assert.equal(r.command, null);
  assert.equal(exec.calls.length, 0);
});

test('cli --editor: rejects unknown names and a missing value (exit 2)', async () => {
  const root = stageFixture('node-match');
  const bad = await runCli([root, '--editor', 'sublime']);
  assert.equal(bad.code, 2);
  assert.match(bad.stderr, /--editor must be one of: vscode, cursor, zed, jetbrains, none/);
  const missing = await runCli([root, '--editor']);
  assert.equal(missing.code, 2);
});

test('cli --editor: dry-run reports the command but never executes it', async () => {
  const root = stageFixture('node-match');
  const exec = green();
  const before = await fingerprintTree(root);
  const r = await runCli([root, '--editor', 'vscode'], deps({ exec }));
  assert.equal(r.code, 0);
  assert.match(r.stdout, /would open vscode: code ".*" \(dry-run\)/);
  assert.equal(exec.calls.filter((c) => c.command.startsWith('code ')).length, 0);
  assert.deepEqual(await fingerprintTree(root), before);
});

test('cli --editor --apply: opens the editor after a successful run', async () => {
  const root = stageFixture('node-match');
  const exec = green();
  const r = await runCli([root, '--apply', '--editor', 'vscode', '--json'], deps({ exec }));
  assert.equal(r.code, 0);
  const out = JSON.parse(r.stdout);
  assert.equal(out.editor.opened, true);
  assert.equal(out.editor.command, `code "${root}"`);
  assert.ok(exec.calls.some((c) => c.command === `code "${root}"`), 'the editor command actually ran');
});

test('cli --editor --apply: a failed run opens nothing', async () => {
  const root = stageFixture('red-test-suite');
  const exec = fakeRunner(() => ({ code: 1, stdout: 'not ok\n' }));
  const r = await runCli([root, '--apply', '--editor', 'vscode', '--json'], deps({ exec }));
  assert.equal(r.code, 3);
  const out = JSON.parse(r.stdout);
  assert.equal(out.editor.opened, false);
  assert.equal(out.editor.skipped, 'stage failed');
  assert.equal(exec.calls.filter((c) => c.command.startsWith('code ')).length, 0);
});

test('editor: a missing binary is reported, never retried and never fatal', async () => {
  const exec = fakeRunner(() => ({ code: 127, stderr: 'code: not found\n' }));
  const r = await openEditor('vscode', '/r', { exec });
  assert.equal(r.opened, false);
  assert.equal(r.code, 127);
  assert.match(r.error, /exited 127/);
  assert.equal(exec.calls.length, 1);
});
