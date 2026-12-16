// scaffold.js — SPEC §5 stage 7: branch · failing test · hooks · draft PR.
//
// The mutation half is strictly opt-in (--scaffold) and every mutation goes
// through the injected exec (git/gh) or a confined writer, so tests never
// touch a real remote. Invariants:
//   * never force-push, never reuse a branch, never overwrite a hook or test
//   * never claim "red" without a nonzero test run (green is a failure)
//   * a dry-run executes only read-only probes and lists the exact commands
//   * without an authenticated gh and a fork remote, the draft PR is prepared
//     as a patch file + PR body instead of pushing anywhere
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { createConfinedWriter, readJsonSafe, readText, statOrNull } from './fsx.js';
import { parseRemote } from './target.js';

const KNOWN_TYPES = [
  'feat', 'feature', 'fix', 'bugfix', 'hotfix', 'chore', 'docs', 'doc',
  'refactor', 'perf', 'test', 'build', 'ci', 'style', 'release',
];

const CONVENTIONAL_RE = /^(feat|fix|chore|docs|refactor|perf|test|build|ci|style|revert)(\([^)]+\))?!?: \S/;

const CONTRIBUTING_CANDIDATES = [
  'CONTRIBUTING.md',
  '.github/CONTRIBUTING.md',
  'docs/CONTRIBUTING.md',
  'README.md',
];

const PR_TEMPLATE_CANDIDATES = [
  '.github/PULL_REQUEST_TEMPLATE.md',
  '.github/pull_request_template.md',
  'PULL_REQUEST_TEMPLATE.md',
  'pull_request_template.md',
  'docs/PULL_REQUEST_TEMPLATE.md',
  'docs/pull_request_template.md',
];

// --- small pure helpers -----------------------------------------------------

const byStr = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/** Quote for both cmd.exe and POSIX sh: double quotes, inner quotes dropped. */
export function dq(s) {
  return `"${String(s ?? '').replace(/"/g, '').replace(/[\r\n]+/g, ' ')}"`;
}

/** Lowercase, kebab-case, ASCII-only slug (deterministic across locales). */
export function slugify(text, max = 48) {
  let s = String(text ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (s.length > max) s = s.slice(0, max).replace(/-+$/g, '');
  return s || 'firstday';
}

function ident(text, maxWords = 6) {
  const words = String(text ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, maxWords);
  return words.length ? words.join('_') : 'firstday';
}

function pascal(text) {
  return ident(text)
    .split('_')
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join('');
}

function jsStr(s) {
  return `'${String(s ?? '').replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/[\r\n]+/g, ' ')}'`;
}

function comment(prefix, lines, indent = '') {
  return lines.filter(Boolean).map((l) => `${indent}${prefix} ${l}`);
}

// --- branch conventions -----------------------------------------------------

function conventionHit(name, types) {
  const m = /^([a-z][a-z-]*)([/_-])/.exec(String(name ?? ''));
  if (!m || !types.includes(m[1])) return null;
  return { type: m[1], separator: m[2] === '/' ? '/' : '-' };
}

/**
 * detectBranchConvention({ contributingText, branches, commitSubjects })
 *   -> { type, separator, conventionalCommits, source }
 *
 * Evidence order: explicit examples in CONTRIBUTING/README (weight 2), real
 * branch names (weight 1), then conventional-commit types from the log.
 * Defaults are feats with a slash; nothing is ever guessed silently.
 */
export function detectBranchConvention({ contributingText = '', branches = [], commitSubjects = [] } = {}) {
  const typeTally = new Map();
  const sepTally = new Map();
  const add = (hit, weight) => {
    if (!hit) return;
    typeTally.set(hit.type, (typeTally.get(hit.type) ?? 0) + weight);
    sepTally.set(hit.separator, (sepTally.get(hit.separator) ?? 0) + weight);
  };

  let docHits = 0;
  for (const type of KNOWN_TYPES) {
    const m = new RegExp(`(?:^|[^a-z])${type}([/-])`, 'i').exec(String(contributingText ?? ''));
    if (m) {
      add({ type, separator: m[1] }, 2);
      docHits += 1;
    }
  }
  for (const b of branches) add(conventionHit(b, KNOWN_TYPES), 1);

  const usable = commitSubjects.filter((s) => !/^Merge\b/.test(s));
  const conventional = usable.filter((s) => CONVENTIONAL_RE.test(s));
  const conventionalCommits = conventional.length >= 1 && conventional.length * 2 >= usable.length;
  // Commit types are the weakest evidence: only consulted when no branch or
  // doc convention exists (a single "ci:" commit must not outvote real branches).
  if (typeTally.size === 0) {
    for (const s of conventional) add({ type: CONVENTIONAL_RE.exec(s)[1], separator: '/' }, 1);
  }

  const topType = [...typeTally.entries()].sort((a, b) => b[1] - a[1] || byStr(a[0], b[0]))[0]?.[0] ?? null;
  const topSep = [...sepTally.entries()].sort((a, b) => b[1] - a[1] || byStr(a[0], b[0]))[0]?.[0] ?? '/';
  let source = 'default (no evidence)';
  if (docHits > 0) source = 'CONTRIBUTING/README examples';
  else if (branches.length > 0 && topType) source = 'existing branch names';
  else if (conventional.length > 0) source = 'commit history (conventional commits)';
  return { type: topType, separator: topSep === '-' ? '-' : '/', conventionalCommits, source };
}

/**
 * detectRepoConvention(root, { exec }) -> convention
 * Read-only repo probe (branches + commit subjects + CONTRIBUTING text) used
 * by scaffold and the onboard generator. Without an exec runner it degrades
 * to the contributing docs alone.
 */
export async function detectRepoConvention(root, { exec = null, timeoutMs = 10_000 } = {}) {
  const { text } = await readFirst(root, CONTRIBUTING_CANDIDATES);
  const branches = [];
  const subjects = [];
  if (exec) {
    const git = (args) => exec(`git ${args}`, { cwd: root, timeoutMs, env: {} });
    try {
      const b = await git('branch -a');
      if (b && !b.timedOut && !b.error && b.code === 0) branches.push(...parseBranchList(b.stdout).all);
      const l = await git('log --format=%s -50');
      if (l && !l.timedOut && !l.error && l.code === 0) {
        subjects.push(...String(l.stdout ?? '').split(/\r?\n/).filter(Boolean));
      }
    } catch { /* a convention probe must never sink the caller */ }
  }
  return detectBranchConvention({ contributingText: text ?? '', branches, commitSubjects: subjects });
}

/**
 * planBranchName({ issue, title, convention }) -> 'fix/61234-route-handler-docs'
 * A numbered issue is a fix; without one the repo's dominant type is used
 * (default feat). The issue number is prefixed, per SPEC §5.1.
 */
export function planBranchName({ issue = null, title = '', convention = {} } = {}) {
  const separator = convention.separator === '-' ? '-' : '/';
  const convType = convention.type === 'bugfix' || convention.type === 'hotfix' ? 'fix'
    : convention.type === 'feature' ? 'feat'
      : convention.type;
  const type = issue?.number != null ? 'fix' : (convType ?? 'feat');
  const number = issue?.number != null ? `${issue.number}-` : '';
  return `${type}${separator}${number}${slugify(title, 48)}`;
}

/** git branch -a output -> { all, local } (remote prefixes and HEAD stripped). */
export function parseBranchList(text) {
  const all = [];
  const local = [];
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    let line = raw.trim();
    if (!line) continue;
    if (line.startsWith('* ')) line = line.slice(2).trim();
    if (!line || line.startsWith('(')) continue;
    if (line.startsWith('remotes/')) {
      const rest = line.slice('remotes/'.length);
      const slash = rest.indexOf('/');
      const name = slash === -1 ? rest : rest.slice(slash + 1);
      if (name && name !== 'HEAD' && !name.includes('->')) all.push(name);
    } else {
      all.push(line);
      local.push(line);
    }
  }
  return { all: [...new Set(all)], local: [...new Set(local)] };
}

export function usesConventionalCommits(commitSubjects = []) {
  const usable = commitSubjects.filter((s) => !/^Merge\b/.test(s));
  const conventional = usable.filter((s) => CONVENTIONAL_RE.test(s));
  return conventional.length >= 1 && conventional.length * 2 >= usable.length;
}

// --- failing-test skeleton ---------------------------------------------------

const JS_EXT = new Set(['.js', '.mjs', '.cjs', '.jsx', '.ts', '.tsx']);

function jsExtFor({ map, primary }) {
  const tests = map?.tests?.files ?? [];
  if (tests.some((f) => /\.tsx?$/.test(f))) return '.ts';
  if (primary === 'typescript') return '.ts';
  return '.js';
}

function jsAdapter(id, ext) {
  return { id, language: 'javascript', framework: id, ext };
}

/** detectTestAdapter({ plan, map, pkg }) -> adapter | null */
export function detectTestAdapter({ plan = null, map = null, pkg = null } = {}) {
  const primary = plan?.languages?.value?.primary ?? null;
  const testCmd = String(plan?.test?.value ?? '');
  const deps = { ...(pkg?.devDependencies ?? {}), ...(pkg?.dependencies ?? {}) };
  const has = (name) => Object.prototype.hasOwnProperty.call(deps, name);
  const ext = jsExtFor({ map, primary });

  if (primary === 'go' && plan?.go?.value) return { id: 'go', language: 'go', framework: 'go test', ext: '.go' };
  if (primary === 'rust' && plan?.rust?.value) return { id: 'cargo', language: 'rust', framework: 'cargo test', ext: '.rs' };
  if (primary === 'python') return { id: 'pytest', language: 'python', framework: 'pytest', ext: '.py' };

  if (plan?.js?.present) {
    if (has('vitest') || /\bvitest\b/.test(testCmd)) return jsAdapter('vitest', ext);
    if (has('jest') || /\bjest\b/.test(testCmd)) return jsAdapter('jest', ext);
    if (has('mocha') || /\bmocha\b/.test(testCmd)) return jsAdapter('mocha', ext);
    return jsAdapter('node-test', ext);
  }
  if (plan?.go?.value) return { id: 'go', language: 'go', framework: 'go test', ext: '.go' };
  if (plan?.rust?.value) return { id: 'cargo', language: 'rust', framework: 'cargo test', ext: '.rs' };
  if (plan?.python?.value) return { id: 'pytest', language: 'python', framework: 'pytest', ext: '.py' };
  return null;
}

function stripExt(file) {
  const base = path.posix.basename(file);
  const i = base.lastIndexOf('.');
  return i <= 0 ? base : base.slice(0, i);
}

function testDirFor({ adapter, anchor, map }) {
  const dirs = map?.tests?.dirs ?? [];
  const anchorDir = anchor ? path.posix.dirname(anchor) : '';
  if (adapter.id === 'go') return anchorDir === '.' ? '' : anchorDir;
  if (adapter.id === 'cargo') return 'tests';
  // Co-located tests: an existing test dir that lives inside the anchor's dir.
  if (anchorDir && dirs.some((d) => d === anchorDir || anchorDir.startsWith(`${d}/`))) return anchorDir;
  const topLevel = dirs.filter((d) => d && d !== '.' && !d.includes('/'));
  if (topLevel.length > 0) return topLevel.sort(byStr)[0];
  const nested = dirs.filter((d) => d && d !== '.');
  if (nested.length > 0) return nested.sort(byStr)[0];
  return adapter.id === 'pytest' ? 'tests' : 'test';
}

function mirrorDir({ anchor, testDir }) {
  if (!anchor) return testDir;
  const anchorDir = path.posix.dirname(anchor);
  if (anchorDir === '.' || testDir === anchorDir) return testDir;
  const sourceRoots = ['src', 'lib', 'app', 'internal', 'pkg'];
  let rel = anchorDir;
  const first = rel.split('/')[0];
  if (sourceRoots.includes(first)) rel = rel.slice(first.length + 1);
  if (!rel) return testDir;
  return path.posix.join(testDir, rel);
}

/** planTestFile({ adapter, anchor, map }) -> preferred repo-relative path. */
export function planTestFile({ adapter, anchor = null, map = null }) {
  const base = anchor ? stripExt(anchor) : 'firstday';
  const dir = mirrorDir({ anchor, testDir: testDirFor({ adapter, anchor, map }) });
  const spec = map?.tests?.pattern?.includes('spec') && !map?.tests?.pattern?.includes('test');
  switch (adapter.id) {
    case 'node-test':
    case 'vitest':
    case 'jest':
    case 'mocha':
      return path.posix.join(dir, `${base}${spec ? '.spec' : '.test'}${adapter.ext}`);
    case 'pytest':
      return path.posix.join(dir, `test_${base}.py`);
    case 'go':
      return path.posix.join(dir, `${base}_test.go`);
    case 'cargo':
      return path.posix.join(dir, `${base}.rs`);
    default:
      return path.posix.join(dir, `${base}.test${adapter.ext}`);
  }
}

/** Collision-safe alternative; never overwrites an existing file. */
export function alternateTestFile(file, adapter) {
  const dir = path.posix.dirname(file);
  const base = path.posix.basename(file);
  if (adapter.id === 'pytest') return path.posix.join(dir, base.replace(/^test_(.*)\.py$/, 'test_$1_firstday.py'));
  if (adapter.id === 'go') return path.posix.join(dir, base.replace(/_test\.go$/, '_firstday_test.go'));
  if (adapter.id === 'cargo') return path.posix.join(dir, base.replace(/\.rs$/, '_firstday.rs'));
  return path.posix.join(dir, base.replace(/\.(test|spec)(\.[^.]+)$/, '.firstday.$1$2'));
}

function issueLabel(issue, title) {
  if (issue?.number != null) return `#${issue.number}${issue.title ? ` ${issue.title}` : ''}`;
  return issue?.title ?? title ?? 'firstday skeleton';
}

/** Lines worth quoting from the issue (body when the source has one, else the match reasons). */
export function reproLines(issue) {
  const lines = [];
  const push = (l) => {
    const t = String(l ?? '').trim();
    if (t && lines.length < 10) lines.push(t);
  };
  if (issue?.body) {
    for (const l of String(issue.body).split(/\r?\n/)) {
      push(l);
      if (lines.length >= 8) break;
    }
  }
  for (const r of issue?.reasons ?? []) push(r);
  if (issue?.path) push(`candidate points at ${issue.path}${issue.line ? `:${issue.line}` : ''}`);
  return lines;
}

/**
 * renderTestSkeleton({ adapter, issue, anchor, title, packageName })
 *   -> string
 * The skeleton is intentionally red: the reproduction is a TODO with an
 * always-failing assertion, seeded with every repro line firstday knows.
 */
export function renderTestSkeleton({ adapter, issue = null, anchor = null, title = '', packageName = 'main' }) {
  const label = issueLabel(issue, title);
  const repro = reproLines(issue);
  const anchorNote = `TODO: import the code under test (tour anchor: ${anchor ?? 'unknown'})`;
  const todo = `TODO: replace this failure with the real assertion for ${label}`;
  const head = (prefix) => [
    `${prefix} Generated by firstday for ${issue?.number != null ? `issue #${issue.number}` : 'the matched candidate'}: ${issue?.title ?? title}`,
    `${prefix} Expected to FAIL until the issue is fixed (red is the proof).`,
  ];

  switch (adapter.id) {
    case 'node-test':
      return [
        ...head('//'),
        "import { test } from 'node:test';",
        "import assert from 'node:assert/strict';",
        '',
        `test(${jsStr(label)}, () => {`,
        ...comment('//', [anchorNote, todo], '  '),
        ...repro.map((l) => `  // ${l}`),
        `  assert.fail(${jsStr(`TODO: reproduce ${label}`)});`,
        '});',
        '',
      ].join('\n');
    case 'vitest':
      return [
        ...head('//'),
        "import { describe, it } from 'vitest';",
        '',
        `describe(${jsStr(label)}, () => {`,
        "  it('reproduces the issue', () => {",
        ...comment('//', [anchorNote, todo], '    '),
        ...repro.map((l) => `    // ${l}`),
        `    throw new Error(${jsStr(`TODO: reproduce ${label}`)});`,
        '  });',
        '});',
        '',
      ].join('\n');
    case 'jest':
      return [
        ...head('//'),
        '',
        `describe(${jsStr(label)}, () => {`,
        "  it('reproduces the issue', () => {",
        ...comment('//', [anchorNote, todo], '    '),
        ...repro.map((l) => `    // ${l}`),
        `    throw new Error(${jsStr(`TODO: reproduce ${label}`)});`,
        '  });',
        '});',
        '',
      ].join('\n');
    case 'mocha':
      return [
        ...head('//'),
        "import assert from 'node:assert/strict';",
        '',
        `describe(${jsStr(label)}, () => {`,
        "  it('reproduces the issue', () => {",
        ...comment('//', [anchorNote, todo], '    '),
        ...repro.map((l) => `    // ${l}`),
        `    assert.fail(${jsStr(`TODO: reproduce ${label}`)});`,
        '  });',
        '});',
        '',
      ].join('\n');
    case 'pytest':
      return [
        ...head('#'),
        'import pytest',
        '',
        `def test_${ident(label)}():`,
        ...comment('#', [anchorNote, todo], '    '),
        ...repro.map((l) => `    # ${l}`),
        `    pytest.fail(${JSON.stringify(`TODO: reproduce ${label}`)})`,
        '',
      ].join('\n');
    case 'go':
      return [
        ...head('//'),
        `package ${packageName}`,
        '',
        "import \"testing\"",
        '',
        `func TestFirstday${pascal(label)}(t *testing.T) {`,
        ...comment('//', [anchorNote, todo], '\t'),
        ...repro.map((l) => `\t// ${l}`),
        `\tt.Fatalf(${JSON.stringify(`TODO: reproduce ${label}`)})`,
        '}',
        '',
      ].join('\n');
    case 'cargo':
      return [
        ...head('//'),
        '#[test]',
        `fn ${ident(label)}() {`,
        ...comment('//', [anchorNote, todo], '    '),
        ...repro.map((l) => `    // ${l}`),
        `    panic!(${JSON.stringify(`TODO: reproduce ${label}`)});`,
        '}',
        '',
      ].join('\n');
    default:
      return `${head('//').join('\n')}\n`;
  }
}

// --- hooks ------------------------------------------------------------------

export const COMMIT_MSG_HOOK = String.raw`#!/bin/sh
# firstday: enforce conventional commits (detected from this repo's history).
# Installed by firstday; remove with: rm .git/hooks/commit-msg
msg_file="$1"
subject=$(head -n 1 "$msg_file")
case "$subject" in
  Merge*|Revert*|fixup!*|squash!*) exit 0 ;;
esac
pattern='^(feat|fix|chore|docs|refactor|perf|test|build|ci|style|revert)(\([^)]+\))?!?: .+'
if ! printf '%s' "$subject" | grep -Eq "$pattern"; then
  echo "commit-msg: use a conventional commit message, e.g. 'fix: describe the change'" >&2
  exit 1
fi
`;

// --- commit + PR text -------------------------------------------------------

export function commitMessage({ conventional = false, issue = null, title = '' }) {
  const ref = issue?.number != null ? `#${issue.number} ` : '';
  const clean = String(title ?? 'firstday scaffold').replace(/[\r\n]+/g, ' ').slice(0, 72);
  return conventional ? `test: reproduce ${ref}${clean}` : `Add failing test reproducing ${ref}${clean}`;
}

export function prTitle({ issue = null, title = '', conventional = false }) {
  const clean = String(issue?.title ?? title ?? 'firstday scaffold').replace(/[\r\n]+/g, ' ').slice(0, 80);
  const ref = issue?.number != null ? `#${issue.number} ` : '';
  return conventional ? `test: reproduce ${ref}${clean}` : `Add failing test for ${ref}${clean}`;
}

export function renderPrBody({ issue = null, tour = null, testFile = null, branch = null, template = null }) {
  const lines = [];
  lines.push(issue?.number != null ? `Closes #${issue.number}` : 'Related: matched candidate from firstday');
  lines.push('');
  lines.push('## What');
  lines.push(`- adds a failing test (\`${testFile ?? 'see the branch'}\`) that reproduces ${issue?.number != null ? `issue #${issue.number}` : 'the matched candidate'}${issue?.title ? `: ${issue.title}` : ''}`);
  lines.push('- the test is red on purpose: it proves the bug before the fix');
  lines.push('');
  lines.push('## Tour');
  if (tour?.steps?.length) {
    lines.push(`Files to read, in order (\`TOUR.md\` on \`${branch}\`):`);
    for (const s of tour.steps.slice(0, 8)) lines.push(`- \`${s.line ? `${s.path}:${s.line}` : s.path}\` — ${s.role}`);
  } else {
    lines.push('_No tour was generated._');
  }
  lines.push('');
  lines.push('## Checklist');
  lines.push('- [x] failing test added and verified red');
  lines.push('- [ ] make the test green with the smallest change');
  lines.push('- [ ] run the full suite');
  if (template) {
    lines.push('');
    lines.push('## Repository template');
    lines.push('');
    lines.push(template.trim());
  }
  return `${lines.join('\n')}\n`;
}

// --- remotes ----------------------------------------------------------------

/** `git remote -v` -> [{ name, url, owner, repo, slug }] (push URLs only). */
export function parseRemotes(text) {
  const byName = new Map();
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const m = /^(\S+)\s+(\S+)\s+\((fetch|push)\)$/.exec(line.trim());
    if (!m || m[3] !== 'push') continue;
    const parsed = parseRemote(m[2]);
    if (!parsed) continue;
    byName.set(m[1], { name: m[1], url: m[2], ...parsed });
  }
  return [...byName.values()].sort((a, b) => byStr(a.name, b.name));
}

/** Which remote to push to and which repo the draft PR targets. */
export function planPrTargets(remotes, login) {
  const push = remotes.find((r) => r.owner === login) ?? null;
  const origin = remotes.find((r) => r.name === 'origin') ?? remotes[0] ?? null;
  const upstream = push && origin && push.name === origin.name
    ? origin
    : remotes.find((r) => r.name === 'upstream') ?? origin;
  return { push, upstream, suitable: Boolean(push && upstream) };
}

// --- the stage --------------------------------------------------------------

async function readFirst(root, candidates) {
  for (const rel of candidates) {
    const text = await readText(path.join(root, rel)).catch(() => null);
    if (text) return { rel, text };
  }
  return { rel: null, text: null };
}

function tail(r, lines = 20) {
  if (!r) return null;
  const text = `${r.stdout ?? ''}\n${r.stderr ?? ''}`.trim();
  if (!text) return null;
  return text.split('\n').slice(-lines).join('\n');
}

function errText(r) {
  if (!r) return 'no result';
  if (r.timedOut) return 'timed out';
  if (r.error) return String(r.error);
  const last = String(r.stderr ?? '').trim().split('\n').filter(Boolean).slice(-3).join(' ');
  return `exit ${r.code}${last ? `: ${last}` : ''}`;
}

function failed(r) {
  return !r || Boolean(r.timedOut) || Boolean(r.error) || r.code !== 0;
}

function stdout(r) {
  return r && !r.timedOut && !r.error ? String(r.stdout ?? '').trim() : '';
}

async function pickAnchor(root, { map, match, tour }) {
  const candidates = [
    match?.issue?.path,
    ...(tour?.steps ?? []).map((s) => s.path),
    ...(map?.hotspots ?? []).map((h) => h.file),
    ...(map?.entryPoints ?? []).map((e) => e.file),
  ];
  for (const c of candidates) {
    if (c && (await statOrNull(path.join(root, c)))) return c;
  }
  return null;
}

async function goPackageName(root, anchor) {
  if (!anchor || !anchor.endsWith('.go')) return 'main';
  const text = await readText(path.join(root, anchor)).catch(() => '');
  const m = /^package\s+(\w+)/m.exec(text);
  return m ? m[1] : 'main';
}

async function plannedTestFile(root, { adapter, anchor, map }) {
  const preferred = planTestFile({ adapter, anchor, map });
  if (!(await statOrNull(path.join(root, preferred)))) return preferred;
  const alternate = alternateTestFile(preferred, adapter);
  if (alternate !== preferred && !(await statOrNull(path.join(root, alternate)))) return alternate;
  return null;
}

async function installCommitMsgHook({ git, root, conventional }) {
  if (!conventional) return { installed: false, path: null, reason: 'repo does not use conventional commits' };
  const r = await git('rev-parse --git-path hooks');
  const rel = stdout(r);
  if (!rel) return { installed: false, path: null, reason: 'could not resolve the hooks directory' };
  const dir = path.resolve(root, rel);
  const hookPath = path.join(dir, 'commit-msg');
  if (await statOrNull(hookPath)) {
    return { installed: false, path: hookPath, reason: 'existing commit-msg hook left untouched' };
  }
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(hookPath, COMMIT_MSG_HOOK);
  await fs.chmod(hookPath, 0o755).catch(() => {});
  return { installed: true, path: hookPath, reason: null };
}

async function rollback({ git, root, testFile, base, branch }) {
  await git('reset --mixed HEAD');
  await fs.rm(path.join(root, testFile), { force: true });
  const co = await git(`checkout ${dq(base)}`);
  if (failed(co)) return false;
  const del = await git(`branch -D ${dq(branch)}`);
  return !failed(del);
}

/**
 * scaffold(root, opts) -> result
 * opts = { plan, map, match, tour, exec, timeoutMs, env, dryRun, noPr, now }
 */
export async function scaffold(root, opts = {}) {
  const {
    plan = null,
    map = null,
    match = null,
    tour = null,
    exec = null,
    timeoutMs = 120_000,
    env = {},
    dryRun = true,
    noPr = false,
  } = opts;

  const result = {
    ok: true,
    skipped: null,
    error: null,
    dryRun,
    branch: null,
    base: null,
    branchCreated: false,
    rolledBack: false,
    testFile: null,
    testCommand: null,
    red: false,
    testOutput: null,
    hooks: { installed: false, path: null, reason: null },
    commit: null,
    pr: null,
    files: [],
    commands: [],
    executed: [],
    warnings: [],
  };

  const executed = result.executed;
  const git = async (args, o = {}) => {
    if (!exec) return null;
    const command = `git ${args}`;
    executed.push(command);
    return exec(command, { cwd: root, timeoutMs: o.timeoutMs ?? timeoutMs, env: {} });
  };
  const probe = async (command, o = {}) => {
    if (!exec) return null;
    executed.push(command);
    return exec(command, { cwd: root, timeoutMs: Math.min(timeoutMs, o.timeoutMs ?? 15_000), env: {} });
  };

  // A git repository is the only place a branch can exist.
  if (!(await statOrNull(path.join(root, '.git')))) {
    if (dryRun) return { ...result, skipped: 'not-a-git-repository' };
    return { ...result, ok: false, error: `not a git repository: ${root} (--scaffold needs one)` };
  }
  if (!exec) {
    if (dryRun) return { ...result, skipped: 'no-exec-runner' };
    return { ...result, ok: false, error: 'no exec runner available' };
  }

  // --- read-only probes (dry-run executes only these) ----------------------
  const head = await git('symbolic-ref --short HEAD');
  let base = stdout(head);
  if (!base) base = stdout(await git('rev-parse --short HEAD'));
  if (!base) return { ...result, ok: false, error: 'could not determine the current branch (no commit?)' };
  result.base = base;

  const branchList = parseBranchList(stdout(await git('branch -a')));
  const subjects = stdout(await git('log --format=%s -50')).split(/\r?\n/).filter(Boolean);

  // Never mix the user's uncommitted work into a firstday branch. .firstday/
  // is firstday's own output and is ignored here.
  const status = await git('status --porcelain');
  const dirty = String(status?.stdout ?? '').split(/\r?\n/).filter(Boolean).filter((line) => {
    const p = line.slice(3).trim();
    return !(p === '.firstday' || p.startsWith('.firstday/'));
  });
  if (dirty.length > 0) {
    const why = `working tree is dirty (${dirty.length} path(s)); commit or stash first — firstday never mixes your changes into its branch`;
    if (dryRun) return { ...result, skipped: 'dirty-working-tree', warnings: [why] };
    return { ...result, ok: false, error: why };
  }

  const { text: contributingText } = await readFirst(root, CONTRIBUTING_CANDIDATES);
  const convention = detectBranchConvention({
    contributingText: contributingText ?? '',
    branches: branchList.all,
    commitSubjects: subjects,
  });

  const issue = match?.issue ?? null;
  const title = issue?.title ?? tour?.title ?? 'firstday change';
  const branch = planBranchName({ issue, title, convention });
  result.branch = branch;
  if (branchList.local.includes(branch)) {
    return { ...result, ok: false, error: `branch already exists: ${branch} (firstday never reuses or deletes a branch)` };
  }

  const pkg = await readJsonSafe(path.join(root, 'package.json'));
  const adapter = detectTestAdapter({ plan, map, pkg });
  if (!adapter) {
    return { ...result, ok: false, error: `no test adapter for this repo (languages: ${plan?.languages?.value?.primary ?? 'unknown'})` };
  }

  const anchor = await pickAnchor(root, { map, match, tour });
  const testFile = await plannedTestFile(root, { adapter, anchor, map });
  result.testFile = testFile;
  if (!testFile) {
    return { ...result, ok: false, error: `refusing to overwrite an existing test file next to ${anchor ?? 'the repo root'}` };
  }

  const testStep = plan?.steps?.find((s) => s.stage === 'test') ?? null;
  const testCommand = testStep?.command ?? null;
  result.testCommand = testCommand;
  if (!testCommand) {
    return { ...result, ok: false, error: 'no test command detected; cannot prove the skeleton red' };
  }

  const content = renderTestSkeleton({
    adapter,
    issue,
    anchor,
    title,
    packageName: await goPackageName(root, anchor),
  });

  // --- the planned command list (exact, ordered) ---------------------------
  const conventional = convention.conventionalCommits;
  const msg = commitMessage({ conventional, issue, title });
  result.commands.push(`git checkout -b ${dq(branch)}`);
  result.commands.push(`write ${testFile}`);
  result.commands.push(testCommand);
  if (conventional) result.commands.push('install commit-msg hook (conventional commits detected)');
  result.commands.push(`git add -- ${dq(testFile)}`);
  result.commands.push(`git commit -m ${dq(msg)}`);

  const prCtx = {
    root, exec, git, probe, timeoutMs, branch, base, issue, tour, testFile, convention,
    dryRun, noPr, writer: dryRun ? null : createConfinedWriter(root),
  };

  if (dryRun) {
    await planPr(result, prCtx);
    return result;
  }

  // --- mutations ----------------------------------------------------------
  const checkout = await git(`checkout -b ${dq(branch)}`);
  if (failed(checkout)) return { ...result, ok: false, error: `git checkout -b failed: ${errText(checkout)}` };
  result.branchCreated = true;

  const abs = path.join(root, testFile);
  await fs.mkdir(path.dirname(abs), { recursive: true });
  await fs.writeFile(abs, content);

  const testRun = await exec(testCommand, { cwd: root, timeoutMs, env });
  result.red = Boolean(testRun && !testRun.timedOut && !testRun.error && testRun.code !== 0);
  result.testOutput = tail(testRun);
  if (!result.red) {
    const why = testRun?.timedOut
      ? 'the test run timed out'
      : `the generated test did not fail (exit ${testRun?.code ?? '?'})`;
    result.rolledBack = await rollback({ git, root, testFile, base, branch });
    return {
      ...result,
      ok: false,
      error: `${why} — refusing to call this a reproduction`,
      testOutput: result.testOutput,
    };
  }

  result.hooks = await installCommitMsgHook({ git, root, conventional });

  const add = await git(`add -- ${dq(testFile)}`);
  if (failed(add)) {
    result.rolledBack = await rollback({ git, root, testFile, base, branch });
    return { ...result, ok: false, error: `git add failed: ${errText(add)}` };
  }
  const commit = await git(`commit -m ${dq(msg)}`);
  if (failed(commit)) {
    result.rolledBack = await rollback({ git, root, testFile, base, branch });
    return { ...result, ok: false, error: `git commit failed: ${errText(commit)}` };
  }
  result.commit = { message: msg, sha: stdout(await git('rev-parse --short HEAD')) || null };

  await planPr(result, prCtx);
  return result;
}

/**
 * Plan or execute the draft-PR step. In dry-run nothing is pushed or created:
 * the exact gh command is recorded, or the patch commands when a PR is not
 * possible (no gh, no auth, no fork remote).
 */
async function planPr(result, ctx) {
  const { root, exec, git, probe, timeoutMs, branch, base, issue, tour, testFile, convention, dryRun, noPr, writer } = ctx;
  if (noPr) {
    result.pr = null;
    return;
  }

  const { text: template } = await readFirst(root, PR_TEMPLATE_CANDIDATES);
  const title = prTitle({ issue, title: issue?.title ?? tour?.title, conventional: convention.conventionalCommits });
  const body = renderPrBody({ issue, tour, testFile, branch, template });
  const bodyRel = '.firstday/PR.md';
  const bodyAbs = path.join(root, bodyRel);
  const ghCommand = `gh pr create --draft --title ${dq(title)} --body-file ${dq(bodyAbs)}`;

  let gh = { ok: false, login: null, reason: null };
  if (!exec) {
    gh.reason = 'no exec runner';
  } else {
    const v = await probe('gh --version');
    if (failed(v)) gh.reason = 'gh CLI not available';
    else {
      const a = await probe('gh auth status');
      if (failed(a)) gh.reason = 'gh is not authenticated';
      else {
        const u = await probe('gh api user --jq .login');
        const login = stdout(u);
        if (login) gh = { ok: true, login, reason: null };
        else gh.reason = 'could not resolve the gh login';
      }
    }
  }

  const remotes = parseRemotes(stdout(await git('remote -v')));
  const targets = gh.ok ? planPrTargets(remotes, gh.login) : { push: null, upstream: null, suitable: false };
  const pushArgs = targets.push ? `push -u ${targets.push.name} ${dq(branch)}` : null;
  const pushCommand = pushArgs ? `git ${pushArgs}` : null;

  const pr = {
    created: false,
    planned: dryRun,
    url: null,
    command: ghCommand,
    push: pushCommand,
    bodyFile: bodyRel,
    patch: null,
    reason: gh.reason ?? (targets.suitable ? null : `no fork remote for ${gh.login ?? 'you'}`),
  };

  if (dryRun) {
    if (pr.reason) {
      result.commands.push(`git diff ${base}..HEAD`, `write .firstday/scaffold.patch`);
      pr.patch = '.firstday/scaffold.patch';
    } else {
      result.commands.push(pushCommand, ghCommand);
    }
    result.pr = pr;
    return;
  }

  // The PR body is written before any gh call: --body-file needs it, and it is
  // useful even when the PR cannot be created.
  await writer.writeFile(bodyRel, body);
  result.files.push(bodyRel);

  if (!pr.reason) {
    const pushed = await git(pushArgs);
    if (failed(pushed)) pr.reason = `git push failed: ${errText(pushed)}`;
    else {
      const r = await exec(ghCommand, { cwd: root, timeoutMs, env: {} });
      if (r && !r.timedOut && !r.error && r.code === 0) {
        pr.created = true;
        pr.url = (String(r.stdout ?? '').match(/https?:\/\/\S+/) ?? [null])[0];
      } else {
        pr.reason = `gh pr create failed: ${errText(r)}`;
      }
    }
  }

  if (!pr.created) {
    const diff = await git(`diff ${base}..HEAD`);
    if (diff && !diff.timedOut && !diff.error && diff.code === 0) {
      await writer.writeFile('.firstday/scaffold.patch', String(diff.stdout ?? ''));
      result.files.push('.firstday/scaffold.patch');
      pr.patch = '.firstday/scaffold.patch';
    }
    result.warnings.push(
      `draft PR not created (${pr.reason})${pr.patch ? ` — wrote ${pr.patch} instead` : ''}`,
    );
  }
  result.pr = pr;
}
