// scaffold.test.js — SPEC §5: branch · failing test · hooks · draft PR.
//
// The mutation half is opt-in and fully injectable. git runs for real against
// throwaway repos; gh and git push are ALWAYS mocked (no test may reach a real
// remote), and a dry-run must execute zero mutating commands.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { main } from '../src/cli.js';
import {
  COMMIT_MSG_HOOK,
  alternateTestFile,
  detectBranchConvention,
  detectTestAdapter,
  parseBranchList,
  parseRemotes,
  planBranchName,
  planPrTargets,
  planTestFile,
  renderTestSkeleton,
  scaffold,
  slugify,
  usesConventionalCommits,
} from '../src/scaffold.js';
import { createRunner, fingerprintTree, tmpdir } from './helpers.js';

// --- helpers ----------------------------------------------------------------

function sh(cmd, cwd) {
  const r = spawnSync(cmd, { cwd, shell: true, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`${cmd} failed\n${r.stdout}\n${r.stderr}`);
  return r.stdout;
}

function ok(command, stdout = '') {
  return { command, code: 0, signal: null, stdout, stderr: '', timedOut: false, ms: 1, error: null };
}

function bad(command, stderr = 'boom', code = 1) {
  return { command, code, signal: null, stdout: '', stderr, timedOut: false, ms: 1, error: null };
}

/** A real git repo in a tmpdir with a green node:test suite. */
function makeRepo(t, opts = {}) {
  const root = tmpdir('scaffold');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'package.json'), `${JSON.stringify({
    name: 'widgets',
    type: 'module',
    scripts: { test: opts.testScript ?? 'node --test' },
    ...(opts.pkg ?? {}),
  }, null, 2)}\n`);
  fs.mkdirSync(path.join(root, 'src'), { recursive: true });
  fs.writeFileSync(path.join(root, 'src', 'widget.js'), opts.src ?? 'export function add(a, b) { return a + b; }\n');
  fs.mkdirSync(path.join(root, 'test'), { recursive: true });
  fs.writeFileSync(path.join(root, 'test', 'widget.test.js'), opts.testBody ?? [
    "import { test } from 'node:test';",
    "import assert from 'node:assert/strict';",
    "import { add } from '../src/widget.js';",
    '',
    "test('adds', () => assert.equal(add(2, 2), 4));",
    '',
  ].join('\n'));
  sh('git init -q', root);
  sh('git symbolic-ref HEAD refs/heads/main', root);
  sh('git config user.email test@example.com', root);
  sh('git config user.name "Test User"', root);
  sh('git add -A', root);
  sh('git commit -qm "feat: initial widget"', root);
  return root;
}

/**
 * exec for scaffold tests: real git (except push), mocked gh.
 * gh = null -> gh is not installed; { authed, login, prFails }
 */
function routedExec({ gh = null, push = 'ok' } = {}) {
  const real = createRunner();
  const calls = [];
  const prCalls = [];
  const pushCalls = [];
  const exec = async (cmd, opts = {}) => {
    calls.push(cmd);
    if (cmd.startsWith('gh ')) {
      if (!gh) return bad(cmd, 'gh: command not found', 127);
      if (cmd.startsWith('gh --version')) return ok(cmd, 'gh version 2.0.0\n');
      if (cmd.startsWith('gh auth status')) return gh.authed ? ok(cmd, '') : bad(cmd, 'not logged in');
      if (cmd.startsWith('gh api user')) return gh.login ? ok(cmd, `${gh.login}\n`) : bad(cmd, 'no login');
      if (cmd.startsWith('gh pr create')) {
        prCalls.push(cmd);
        return gh.prFails ? bad(cmd, 'pr create failed') : ok(cmd, 'https://github.com/acme/widgets/pull/9\n');
      }
      return bad(cmd, 'unexpected gh command');
    }
    if (cmd.startsWith('git push')) {
      pushCalls.push(cmd);
      return push === 'ok' ? ok(cmd, '') : bad(cmd, 'remote refused');
    }
    // A nested `node --test` would otherwise inherit the outer test runner's
    // NODE_TEST_CONTEXT and refuse to run files (exit 0). undefined drops the
    // key from the merged spawn env.
    return real(cmd, { ...opts, env: { ...(opts?.env ?? {}), NODE_TEST_CONTEXT: undefined } });
  };
  exec.calls = calls;
  exec.prCalls = prCalls;
  exec.pushCalls = pushCalls;
  return exec;
}

function deps(exec, extra = {}) {
  return { exec, now: () => 1_000, env: {}, ctxcCli: '', radarCli: '', dxlintCli: '', ...extra };
}

async function run(argv, d) {
  const out = [];
  const err = [];
  const code = await main(argv, {
    ...d,
    stdout: (s) => { out.push(String(s)); return true; },
    stderr: (s) => { err.push(String(s)); return true; },
  });
  const stdout = out.join('');
  return {
    code,
    stdout,
    stderr: err.join(''),
    json() { return JSON.parse(stdout); },
  };
}

const plan = {
  languages: { value: { primary: 'javascript', counts: { javascript: 3 }, codeFiles: 3 }, source: 'census', confidence: 'high' },
  js: { present: true, value: 'npm', source: 'package-lock.json', confidence: 'high' },
  go: { value: false }, rust: { value: false }, python: { value: null },
  test: { value: 'node --test', source: 'package.json scripts.test', confidence: 'high', kind: 'script' },
  steps: [{ stage: 'test', command: 'node --test' }],
};

const tour = { steps: [{ path: 'src/widget.js', line: null, role: 'entry point' }], title: 'widget tour' };

const map = {
  tests: { dirs: ['test'], pattern: '*.test.js', files: ['test/widget.test.js'] },
  hotspots: [{ file: 'src/widget.js', loc: 1, importDegree: 1 }],
  entryPoints: [],
};

// --- pure planning ----------------------------------------------------------

test('scaffold: slugify is ascii, kebab-case and bounded', () => {
  assert.equal(slugify('Fix greeting bug!'), 'fix-greeting-bug');
  assert.equal(slugify('   '), 'firstday');
  assert.equal(slugify('x'.repeat(80), 10), 'xxxxxxxxxx');
  assert.match(slugify('Ünïcode Ça va'), /^[a-z0-9]+(-[a-z0-9]+)*$/);
});

test('scaffold: branch convention reads docs first, branches next, commits last', () => {
  const fromDocs = detectBranchConvention({
    contributingText: 'Name branches like fix/<issue>-<slug>.',
    branches: ['ci/thing'],
    commitSubjects: [],
  });
  assert.equal(fromDocs.type, 'fix');
  assert.equal(fromDocs.separator, '/');
  assert.equal(fromDocs.source, 'CONTRIBUTING/README examples');

  const fromBranches = detectBranchConvention({ branches: ['feature/a', 'feature/b', 'fix/c'] });
  assert.equal(fromBranches.type, 'feature');
  assert.equal(fromBranches.source, 'existing branch names');

  const fromCommits = detectBranchConvention({ commitSubjects: ['feat: a', 'feat: b'] });
  assert.equal(fromCommits.type, 'feat');
  assert.equal(fromCommits.conventionalCommits, true);
  assert.equal(fromCommits.source, 'commit history (conventional commits)');

  // One stray "ci:" commit must never outvote real branch names.
  const mixed = detectBranchConvention({ branches: ['fix/a'], commitSubjects: ['ci: run tests'] });
  assert.equal(mixed.type, 'fix');
});

test('scaffold: branch names follow the convention and prefix the issue number', () => {
  assert.equal(
    planBranchName({ issue: { number: 61234, title: 'Route handler docs' }, title: 'Route handler docs' }),
    'fix/61234-route-handler-docs',
  );
  assert.equal(
    planBranchName({ issue: { number: 7 }, title: 'Greeting bug', convention: { separator: '-' } }),
    'fix-7-greeting-bug',
  );
  assert.equal(planBranchName({ title: 'Add caching', convention: { type: 'perf' } }), 'perf/add-caching');
  assert.equal(planBranchName({}), 'feat/firstday');
});

test('scaffold: branch list parsing strips remotes and HEAD markers', () => {
  const parsed = parseBranchList([
    '* main',
    '  remotes/origin/HEAD -> origin/main',
    '  remotes/origin/feat/x',
    '  feature/y',
    '  (HEAD detached at abc1234)',
    '',
  ].join('\n'));
  assert.deepEqual(parsed.local, ['main', 'feature/y']);
  assert.deepEqual(parsed.all, ['main', 'feat/x', 'feature/y']);
});

test('scaffold: fork detection decides the push remote and PR target', () => {
  const remotes = parseRemotes([
    'origin\thttps://github.com/acme/widgets.git (fetch)',
    'origin\thttps://github.com/acme/widgets.git (push)',
    'fork\thttps://github.com/newcomer/widgets.git (fetch)',
    'fork\thttps://github.com/newcomer/widgets.git (push)',
    '',
  ].join('\n'));
  assert.deepEqual(remotes.map((r) => r.name), ['fork', 'origin']);
  const t = planPrTargets(remotes, 'newcomer');
  assert.equal(t.push.name, 'fork');
  assert.equal(t.upstream.slug, 'acme/widgets');
  assert.equal(t.suitable, true);

  // No fork: never push into someone else's repo.
  const noFork = planPrTargets(parseRemotes('origin\thttps://github.com/acme/widgets.git (push)\n'), 'newcomer');
  assert.equal(noFork.suitable, false);
  assert.equal(noFork.push, null);

  // The user's own repo: origin is both the push remote and the PR target.
  const own = planPrTargets(parseRemotes('origin\thttps://github.com/newcomer/widgets.git (push)\n'), 'newcomer');
  assert.equal(own.suitable, true);
  assert.equal(own.push.name, 'origin');
  assert.equal(own.upstream.slug, 'newcomer/widgets');
});

test('scaffold: test adapters come from the repo, not from wishes', () => {
  const base = { ...plan };
  assert.equal(detectTestAdapter({ plan: base }).id, 'node-test');
  assert.equal(detectTestAdapter({ plan: base, pkg: { devDependencies: { vitest: '1' } } }).id, 'vitest');
  assert.equal(detectTestAdapter({ plan: base, pkg: { devDependencies: { jest: '1' } } }).id, 'jest');
  assert.equal(detectTestAdapter({ plan: base, pkg: { devDependencies: { mocha: '1' } } }).id, 'mocha');
  const go = { ...base, js: { present: false }, languages: { value: { primary: 'go' } }, go: { value: true } };
  assert.equal(detectTestAdapter({ plan: go }).id, 'go');
  const rust = { ...base, js: { present: false }, languages: { value: { primary: 'rust' } }, rust: { value: true } };
  assert.equal(detectTestAdapter({ plan: rust }).id, 'cargo');
  const py = { ...base, js: { present: false }, languages: { value: { primary: 'python' } } };
  assert.equal(detectTestAdapter({ plan: py }).id, 'pytest');
  assert.equal(detectTestAdapter({ plan: { languages: { value: { primary: null } } } }), null);
});

test('scaffold: the test file mirrors src/ under the existing test dir', () => {
  const adapter = { id: 'node-test', ext: '.js' };
  assert.equal(
    planTestFile({ adapter, anchor: 'src/docs/routes.js', map }),
    'test/docs/routes.test.js',
  );
  const colocated = { tests: { dirs: ['src'], pattern: '*.test.ts', files: ['src/a.test.ts'] } };
  assert.equal(
    planTestFile({ adapter: { ...adapter, ext: '.ts' }, anchor: 'src/greet.ts', map: colocated }),
    'src/greet.test.ts',
  );
  assert.equal(
    planTestFile({ adapter: { id: 'go', ext: '.go' }, anchor: 'pkg/server/handler.go', map }),
    'pkg/server/handler_test.go',
  );
  assert.equal(
    planTestFile({ adapter: { id: 'pytest', ext: '.py' }, anchor: 'app/core/thing.py', map: { tests: { dirs: ['tests'] } } }),
    'tests/core/test_thing.py',
  );
});

test('scaffold: existing test files are never overwritten', () => {
  assert.equal(alternateTestFile('test/a.test.js', { id: 'node-test' }), 'test/a.firstday.test.js');
  assert.equal(alternateTestFile('test/a.spec.ts', { id: 'vitest' }), 'test/a.firstday.spec.ts');
  assert.equal(alternateTestFile('tests/test_a.py', { id: 'pytest' }), 'tests/test_a_firstday.py');
  assert.equal(alternateTestFile('pkg/a_test.go', { id: 'go' }), 'pkg/a_firstday_test.go');
  assert.equal(alternateTestFile('tests/a.rs', { id: 'cargo' }), 'tests/a_firstday.rs');
});

test('scaffold: the skeleton is framework-correct, seeded and always red', () => {
  const issue = { number: 42, title: 'Greeting bug', reasons: ['mentions greet'] };
  const node = renderTestSkeleton({ adapter: { id: 'node-test' }, issue, anchor: 'src/greet.js', title: 'Greeting bug' });
  assert.match(node, /import \{ test \} from 'node:test'/);
  assert.match(node, /assert\.fail\(/);
  assert.match(node, /#42 Greeting bug/);
  assert.match(node, /mentions greet/);
  assert.match(node, /tour anchor: src\/greet\.js/);

  const py = renderTestSkeleton({ adapter: { id: 'pytest' }, issue, anchor: 'app/greet.py', title: 'Greeting bug' });
  assert.match(py, /def test_/);
  assert.match(py, /pytest\.fail\(/);

  const go = renderTestSkeleton({ adapter: { id: 'go' }, issue, anchor: 'pkg/greet.go', title: 'Greeting bug', packageName: 'greet' });
  assert.match(go, /^package greet$/m);
  assert.match(go, /t\.Fatalf\(/);

  const rs = renderTestSkeleton({ adapter: { id: 'cargo' }, issue, anchor: 'src/greet.rs', title: 'Greeting bug' });
  assert.match(rs, /#\[test\]/);
  assert.match(rs, /panic!\(/);
});

test('scaffold: conventional commits need a real majority, not one stray commit', () => {
  assert.equal(usesConventionalCommits(['feat: a']), true);
  assert.equal(usesConventionalCommits(['feat: a', 'x', 'y', 'z']), false);
  assert.equal(usesConventionalCommits(['Merge pull request #1 from x/y']), false);
  assert.equal(usesConventionalCommits([]), false);
});

// --- dry-run ----------------------------------------------------------------

test('scaffold dry-run: read-only probes, exact commands, zero mutations', async (t) => {
  const root = makeRepo(t);
  sh('git remote add origin https://github.com/acme/widgets.git', root);
  sh('git remote add fork https://github.com/newcomer/widgets.git', root);
  const before = await fingerprintTree(root);
  const exec = routedExec({ gh: { authed: true, login: 'newcomer' } });

  const r = await run([root, '--scaffold', '--issue', '7', '--json'], deps(exec));
  assert.notEqual(r.code, 2);
  assert.notEqual(r.code, 3);
  const sc = r.json().scaffold;
  assert.equal(sc.ok, true);
  assert.equal(sc.dryRun, true);
  assert.equal(sc.red, false, 'nothing ran, so nothing may be called red');
  assert.equal(sc.branch.startsWith('fix/7-'), true, sc.branch);

  // Every command the scaffold stage itself executed is a read-only probe.
  const mutating = sc.executed.filter(
    (c) => !/^git (symbolic-ref|rev-parse|branch|log|status|remote)\b/.test(c) && !c.startsWith('gh '),
  );
  assert.deepEqual(mutating, [], 'dry-run must not execute mutations');

  // The exact commands that --apply would run are listed.
  assert.ok(sc.commands.includes(`git checkout -b "${sc.branch}"`), sc.commands.join('\n'));
  assert.ok(sc.commands.includes(sc.testCommand));
  assert.ok(sc.commands.includes(`git add -- "${sc.testFile}"`));
  assert.ok(sc.commands.some((c) => c.startsWith('git commit -m "test: reproduce #7 ')));
  assert.ok(sc.commands.includes(`git push -u fork "${sc.branch}"`));
  assert.ok(sc.commands.some((c) => c.startsWith('gh pr create --draft --title "test: reproduce #7 ')));
  assert.ok(sc.commands.some((c) => c.includes(`--body-file "${path.join(root, '.firstday', 'PR.md')}"`)));

  // Nothing was written, branched or created.
  assert.deepEqual(await fingerprintTree(root), before);
  assert.equal(sh('git branch --show-current', root).trim(), 'main');
  assert.equal(fs.existsSync(path.join(root, sc.testFile)), false);
  assert.equal(fs.existsSync(path.join(root, '.firstday')), false);
});

test('scaffold dry-run: without gh the planned fallback is the patch, not a PR', async (t) => {
  const root = makeRepo(t);
  const exec = routedExec(); // gh not installed
  const r = await run([root, '--scaffold', '--json'], deps(exec));
  const sc = r.json().scaffold;
  assert.equal(sc.pr.created, false);
  assert.match(sc.pr.reason, /gh CLI not available/);
  assert.equal(sc.pr.patch, '.firstday/scaffold.patch');
  assert.ok(sc.commands.includes('git diff main..HEAD'));
  assert.ok(sc.commands.includes('write .firstday/scaffold.patch'));
  assert.ok(!sc.commands.some((c) => c.startsWith('gh pr create')), 'no PR command when a PR is impossible');
});

// --- apply ------------------------------------------------------------------

test('scaffold --apply: branch, red test, hook and commit (gh mocked, never pushed)', async (t) => {
  const root = makeRepo(t);
  const exec = routedExec({ gh: { authed: true, login: 'newcomer' } });
  const r = await run([root, '--apply', '--scaffold', '--issue', '7', '--json'], deps(exec));
  assert.equal(r.code, 1, `PR fallback is a warning\n${r.stdout}\n${r.stderr}`);
  const sc = r.json().scaffold;
  assert.equal(sc.ok, true);
  assert.equal(sc.red, true, 'the generated test was actually run and failed');
  assert.match(sc.branch, /^fix\/7-/);

  // Branch created and committed on.
  assert.equal(sh('git branch --show-current', root).trim(), sc.branch);
  assert.match(sh('git log -1 --format=%s', root), /^test: reproduce #7 /);

  // The test file exists, is the skeleton, and is red on a real run.
  const testAbs = path.join(root, sc.testFile);
  assert.ok(fs.existsSync(testAbs), sc.testFile);
  assert.match(fs.readFileSync(testAbs, 'utf8'), /assert\.fail\(/);
  const rerunEnv = { ...process.env };
  delete rerunEnv.NODE_TEST_CONTEXT;
  const rerun = spawnSync(sc.testCommand, {
    cwd: root,
    shell: true,
    encoding: 'utf8',
    env: rerunEnv,
  });
  assert.notEqual(rerun.status, 0, 'the committed skeleton really is red');

  // Hook installed, byte-identical to the shipped script.
  assert.equal(sc.hooks.installed, true);
  assert.equal(fs.readFileSync(sc.hooks.path, 'utf8'), COMMIT_MSG_HOOK);

  // Draft PR impossible (no fork remote) -> PR body + patch, no push, no gh PR.
  assert.equal(sc.pr.created, false);
  assert.match(sc.pr.reason, /no fork remote/);
  assert.equal(sc.pr.patch, '.firstday/scaffold.patch');
  const body = fs.readFileSync(path.join(root, '.firstday', 'PR.md'), 'utf8');
  assert.match(body, /Closes #7/);
  assert.match(body, /## Checklist/);
  const patch = fs.readFileSync(path.join(root, '.firstday', 'scaffold.patch'), 'utf8');
  assert.ok(patch.includes(sc.testFile.replace(/\//g, '/')), 'the patch contains the generated test');
  assert.deepEqual(exec.pushCalls, []);
  assert.deepEqual(exec.prCalls, []);
});

test('scaffold --apply: an authed gh + fork remote creates the draft PR command (mocked)', async (t) => {
  const root = makeRepo(t);
  sh('git remote add origin https://github.com/acme/widgets.git', root);
  sh('git remote add fork https://github.com/newcomer/widgets.git', root);
  const exec = routedExec({ gh: { authed: true, login: 'newcomer' } });
  const r = await run([root, '--apply', '--scaffold', '--issue', '7', '--json'], deps(exec));
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const sc = r.json().scaffold;
  assert.equal(sc.pr.created, true);
  assert.equal(sc.pr.url, 'https://github.com/acme/widgets/pull/9');
  assert.deepEqual(exec.pushCalls, [`git push -u fork "${sc.branch}"`], 'only the fork is pushed');
  assert.equal(exec.prCalls.length, 1);
  assert.match(exec.prCalls[0], /^gh pr create --draft --title "test: reproduce #7 /);
  assert.ok(exec.prCalls[0].includes(`--body-file "${path.join(root, '.firstday', 'PR.md')}"`));
  assert.equal(fs.existsSync(path.join(root, '.firstday', 'scaffold.patch')), false);
});

test('scaffold --apply --no-pr: no push, no gh, no PR artifacts', async (t) => {
  const root = makeRepo(t);
  const exec = routedExec({ gh: { authed: true, login: 'newcomer' } });
  const r = await run([root, '--apply', '--scaffold', '--no-pr', '--json'], deps(exec));
  assert.notEqual(r.code, 3);
  const sc = r.json().scaffold;
  assert.equal(sc.ok, true);
  assert.equal(sc.pr, null);
  assert.equal(fs.existsSync(path.join(root, '.firstday', 'PR.md')), false);
  assert.equal(fs.existsSync(path.join(root, '.firstday', 'scaffold.patch')), false);
  assert.deepEqual(exec.pushCalls, []);
  assert.deepEqual(exec.prCalls, []);
});

test('scaffold: the installed commit-msg hook really enforces conventional commits', async (t) => {
  const root = makeRepo(t);
  const exec = routedExec();
  const r = await run([root, '--apply', '--scaffold', '--no-pr', '--json'], deps(exec));
  assert.notEqual(r.code, 3, r.stdout + r.stderr);
  assert.equal(r.json().scaffold.hooks.installed, true);

  fs.writeFileSync(path.join(root, 'src', 'more.js'), 'export const x = 1;\n');
  sh('git add src/more.js', root);
  const badCommit = spawnSync('git commit -m "bad message"', { cwd: root, shell: true, encoding: 'utf8' });
  assert.notEqual(badCommit.status, 0, 'the hook must reject a non-conventional message');
  assert.match(`${badCommit.stdout}${badCommit.stderr}`, /commit-msg: use a conventional commit/);
  const goodCommit = spawnSync('git commit -m "fix: a good message"', { cwd: root, shell: true, encoding: 'utf8' });
  assert.equal(goodCommit.status, 0, goodCommit.stderr);
});

test('scaffold: a dirty tree is refused, never mixed into the branch', async (t) => {
  const root = makeRepo(t);
  fs.appendFileSync(path.join(root, 'src', 'widget.js'), '// uncommitted change\n');
  const exec = routedExec();
  const r = await run([root, '--apply', '--scaffold', '--json'], deps(exec));
  assert.equal(r.code, 3);
  const out = r.json();
  assert.equal(out.failure.stage, 'scaffold');
  assert.match(out.failure.message, /working tree is dirty/);
  assert.equal(sh('git branch --show-current', root).trim(), 'main');
  assert.deepEqual(
    sh('git branch --list', root).trim().split(/\r?\n/).map((s) => s.replace('*', '').trim()),
    ['main'],
  );
});

test('scaffold: an existing branch is never reused or deleted', async (t) => {
  const root = makeRepo(t);
  sh('git branch "fix/7-widget-bug"', root);
  const res = await scaffold(root, {
    plan,
    map,
    match: { issue: { number: 7, title: 'Widget bug' } },
    tour,
    exec: routedExec(),
    dryRun: false,
  });
  assert.equal(res.ok, false);
  assert.match(res.error, /branch already exists: fix\/7-widget-bug/);
  assert.equal(sh('git branch --show-current', root).trim(), 'main');
});

test('scaffold: a skeleton that does not fail is rolled back, never called a reproduction', async (t) => {
  const root = makeRepo(t);
  const greenPlan = { ...plan, steps: [{ stage: 'test', command: 'node -e "process.exit(0)"' }] };
  const res = await scaffold(root, {
    plan: greenPlan,
    map,
    match: null,
    tour,
    exec: routedExec(),
    dryRun: false,
  });
  assert.equal(res.ok, false);
  assert.match(res.error, /did not fail .* refusing to call this a reproduction/);
  assert.equal(res.rolledBack, true);
  assert.equal(sh('git branch --show-current', root).trim(), 'main');
  assert.equal(sh('git branch --list "feat/widget-tour"', root).trim(), '');
  assert.equal(fs.existsSync(path.join(root, 'test', 'widget.firstday.test.js')), false);
});
