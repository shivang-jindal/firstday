// firstday × dxlint integration: the advisory contributor-experience stage.
// dxlint findings must enrich the card, never fail the run.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EXIT, run, persist } from '../src/pipeline.js';
import { formatCard } from '../src/card.js';
import { fakeRunner, stageFixture } from './helpers.js';

const frozenClock = () => 1_000;
const DXLINT_JSON = JSON.stringify({
  grade: { letter: 'B+', score: 71 },
  findings: [
    { ruleId: 'community/license', severity: 'error', message: 'no LICENSE file', location: { path: 'LICENSE' } },
    { ruleId: 'community/contributing', severity: 'warning', message: 'no CONTRIBUTING.md', location: { path: 'CONTRIBUTING.md' } },
  ],
});

function deps(handler, extra = {}) {
  return { exec: fakeRunner(handler), now: frozenClock, env: {}, ctxcCli: null, radarCli: null, ...extra };
}

test('dx stage records dxlint grade and findings without changing the exit code', async () => {
  const root = stageFixture('node-match');
  const report = await run(root, { dryRun: true }, deps((command) => (
    command.includes('dxlint') ? { code: 0, stdout: DXLINT_JSON } : { code: 0 }
  ), { dxlintCli: 'C:/x/dxlint/src/cli.js' }));

  assert.equal(report.exitCode, EXIT.READY);
  assert.equal(report.dx.grade, 'B+');
  assert.equal(report.dx.findings.length, 2);
  assert.equal(report.state.stages.dx.status, 'ok');
  assert.equal(report.state.stages.dx.findings, 2);

  const card = formatCard(report, { dxlintCli: 'C:/x/dxlint/src/cli.js' });
  assert.match(card, /contributor UX/);
  assert.match(card, /B\+ · 2 findings/);
  assert.match(card, /community\/license/);
});

test('dxlint failure is advisory: recorded on the card, exit code unchanged', async () => {
  const root = stageFixture('node-match');
  const report = await run(root, { dryRun: true }, deps((command) => (
    command.includes('dxlint') ? { code: 2, stderr: 'usage error' } : { code: 0 }
  ), { dxlintCli: 'C:/x/dxlint/src/cli.js' }));

  assert.equal(report.failure, null);
  assert.equal(report.exitCode, EXIT.READY, 'an advisory tool must not flip the exit code');
  assert.match(report.dx.error, /dxlint failed/);
  assert.equal(report.state.stages.dx.status, 'failed');
  const card = formatCard(report, { dxlintCli: 'C:/x/dxlint/src/cli.js' });
  assert.match(card, /contributor UX.*skipped/);
});

test('unreadable dxlint JSON is advisory, not a crash', async () => {
  const root = stageFixture('node-match');
  const report = await run(root, { dryRun: true }, deps((command) => (
    command.includes('dxlint') ? { code: 0, stdout: 'not json' } : { code: 0 }
  ), { dxlintCli: 'C:/x/dxlint/src/cli.js' }));

  assert.equal(report.failure, null);
  assert.equal(report.exitCode, EXIT.READY);
  assert.match(report.dx.error, /unreadable JSON/);
});

test('a rejecting exec cannot sink the run', async () => {
  const root = stageFixture('node-match');
  const exec = fakeRunner((command) => {
    if (command.includes('dxlint')) throw new Error('boom');
    return { code: 0 };
  });
  const report = await run(root, { dryRun: true }, {
    exec, now: frozenClock, env: {}, ctxcCli: null, radarCli: null, dxlintCli: 'C:/x/dxlint/src/cli.js',
  });
  assert.equal(report.failure, null);
  assert.match(report.dx.error, /could not run: boom/);
});

test('no dxlint CLI means no stage and an honest hint on the card', async () => {
  const root = stageFixture('node-match');
  const report = await run(root, { dryRun: true }, deps(() => ({ code: 0 })));
  assert.equal(report.dx, null);
  assert.equal(report.state.stages.dx, undefined);

  const card = formatCard(report, { ctxcCli: 'x', radarCli: 'y', dxlintCli: null });
  assert.match(card, /dxlint not found/);
});

test('--resume skips a completed dx stage', async () => {
  const root = stageFixture('node-match');
  const first = await run(root, { apply: true }, deps((command) => (
    command.includes('dxlint') ? { code: 0, stdout: DXLINT_JSON } : { code: 0 }
  ), { dxlintCli: 'C:/x/dxlint/src/cli.js' }));
  await persist(first);
  const second = await run(root, { apply: true, resume: true }, {
    ...deps(() => { throw new Error('no stage may re-run on resume'); }),
    dxlintCli: 'C:/x/dxlint/src/cli.js',
  });
  assert.equal(second.dx.grade, first.dx.grade);
  assert.equal(second.state.stages.dx.skipped, 'resumed');
});
