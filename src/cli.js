#!/usr/bin/env node
// cli.js — firstday v0 CLI. Zero dependencies; Node >= 20; ESM.
// Exit codes: 0 ready · 1 completed with warnings · 2 usage · 3 stage failure.
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { statOrNull } from './fsx.js';
import { EXIT, persist, run } from './pipeline.js';
import { createRunner } from './runner.js';
import { resolveSiblingCli } from './map.js';
import { formatCard } from './card.js';
import { loadState } from './state.js';
import { defaultCacheDir, resolveTarget } from './target.js';
import { EDITOR_NAMES, editorCommand, openEditor } from './editor.js';
import { STRATEGIES } from './provision.js';
import { adapterDetection, adapterMatrix, formatAdapters } from './adapters.js';
import { onboardCommand } from './onboard.js';

const HELP = `firstday — clone to first merged PR in 60 seconds (v0)

Usage:
  firstday <path|owner/repo|github-url> [options]
  firstday status <path> [--json]   show a previous run's stage table (read-only)
  firstday clean <path> [--json]    remove <path>/.firstday (only what --apply wrote)
  firstday adapters [path] [--json] list supported toolchains + detection confidence
  firstday onboard [path|--repo <r>] [--apply] [--json]
                                   generate ONBOARDING.md for a repo (maintainer)

Remote inputs are cloned into ~/.cache/firstday/repos/<owner>/<repo>
(override with FIRSTDAY_CACHE_DIR); an existing clone is reused, and your own
checkout is never touched. A local directory always wins over remote parsing.

Options:
  --dry-run       show the plan and handoff card, change nothing (default)
  --apply         write outputs under <path>/.firstday/ (state, TOUR.md, plan)
  --resume        continue a previous run; ok stages are not redone
  --json          machine-readable output (plan/state/report on stdout)
  --no-verify     skip running tests; the card will say environment UNVERIFIED
  --provision <s> provisioning ladder: ${STRATEGIES.join('|')}
                  (default auto; a dry-run never executes a rung)
  --issue <n>     skip matching; treat issue n as the candidate
  --no-tour       skip tour generation (no TOUR.md, no tour stage)
  --scaffold      branch + failing test + hooks (+ draft PR) on --apply;
                  a dry-run lists the exact commands and changes nothing
  --no-pr         with --scaffold: never create a PR or a patch
  --editor <name> open the editor after a successful --apply
                  (vscode|cursor|zed|jetbrains|none)
  --timeout <s>   per-stage timeout budget in seconds (default 600)
  -h, --help      show this help
  -v, --version   print version

Stages: detect → verify → map → match → tour → [scaffold] → dx.
firstday only ever writes inside <path>/.firstday/, and only with --apply.
--scaffold is the one opt-in mutation: it creates a branch, the failing test
and hooks in the target repo, and pushes only to your fork (never force).

Exit codes:
  0  ready (green tests, tour in hand)
  1  completed with warnings (no issue match, flaky suite, --no-verify, …)
  2  usage error
  3  stage failure (resumable with --resume)
`;

function parseArgs(argv) {
  const flags = {
    dryRun: true,
    apply: false,
    resume: false,
    json: false,
    noVerify: false,
    noTour: false,
    scaffold: false,
    noPr: false,
    repo: null,
    issue: null,
    editor: null,
    provision: 'auto',
    help: false,
    version: false,
    timeoutMs: 600_000,
  };
  const positional = [];
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '-h' || a === '--help') flags.help = true;
    else if (a === '-v' || a === '--version') flags.version = true;
    else if (a === '--dry-run') { flags.dryRun = true; flags.apply = false; }
    else if (a === '--apply') { flags.apply = true; flags.dryRun = false; }
    else if (a === '--resume') flags.resume = true;
    else if (a === '--json') flags.json = true;
    else if (a === '--no-verify') flags.noVerify = true;
    else if (a === '--no-tour') flags.noTour = true;
    else if (a === '--scaffold') flags.scaffold = true;
    else if (a === '--no-pr') flags.noPr = true;
    else if (a === '--repo') {
      const v = argv[++i];
      if (!v || v.startsWith('-')) return { error: '--repo requires a path or owner/repo' };
      flags.repo = v;
    } else if (a === '--provision') {
      const v = argv[++i];
      if (!STRATEGIES.includes(v)) {
        return { error: `--provision must be one of: ${STRATEGIES.join(', ')}` };
      }
      flags.provision = v;
    } else if (a === '--issue') {
      const v = argv[++i];
      if (!/^\d+$/.test(v ?? '') || Number(v) <= 0) return { error: '--issue requires a positive issue number' };
      flags.issue = Number(v);
    } else if (a === '--editor') {
      const v = argv[++i];
      if (!EDITOR_NAMES.includes(v)) {
        return { error: `--editor must be one of: ${EDITOR_NAMES.join(', ')}` };
      }
      flags.editor = v;
    } else if (a === '--timeout') {
      const v = Number(argv[++i]);
      if (!Number.isFinite(v) || v <= 0) return { error: '--timeout requires a positive number of seconds' };
      flags.timeoutMs = v * 1000;
    } else if (a.startsWith('-')) {
      return { error: `unknown option: ${a}` };
    } else {
      positional.push(a);
    }
  }
  return { flags, positional };
}

export async function main(argv, deps = {}) {
  // Injectable output sinks: tests collect instead of patching the global
  // process.stdout (which the test runner itself uses for its event stream).
  const write = deps.stdout ?? ((s) => process.stdout.write(s));
  const writeErr = deps.stderr ?? ((s) => process.stderr.write(s));
  const parsed = parseArgs(argv);
  if (parsed.error) {
    writeErr(`firstday: ${parsed.error}\nTry "firstday --help".\n`);
    return EXIT.USAGE;
  }
  const { flags, positional } = parsed;

  if (flags.help) {
    write(HELP);
    return EXIT.READY;
  }
  if (flags.version) {
    write('firstday 0.2.0\n');
    return EXIT.READY;
  }
  if (positional[0] === 'status') {
    return cmdStatus(positional.slice(1), flags, { write, writeErr });
  }
  if (positional[0] === 'clean') {
    return cmdClean(positional.slice(1), flags, { write, writeErr });
  }
  if (positional[0] === 'adapters') {
    return cmdAdapters(positional.slice(1), flags, { write, writeErr });
  }
  if (positional[0] === 'onboard') {
    const env = deps.env ?? process.env;
    return onboardCommand(positional.slice(1), flags, { write, writeErr }, {
      exec: deps.exec ?? createRunner(),
      env,
      cacheDir: deps.cacheDir ?? defaultCacheDir(env),
      now: deps.now,
    });
  }
  if (positional.length === 0) {
    writeErr('firstday: missing <path>\nTry "firstday --help".\n');
    return EXIT.USAGE;
  }
  if (positional.length > 1) {
    writeErr(`firstday: unexpected extra argument: ${positional[1]}\nTry "firstday --help".\n`);
    return EXIT.USAGE;
  }
  if (flags.repo) {
    writeErr('firstday: --repo is only valid with "firstday onboard"\nTry "firstday --help".\n');
    return EXIT.USAGE;
  }

  const exec = deps.exec ?? createRunner();
  const env = deps.env ?? process.env;

  // Local path or remote repo: a remote is cloned into the managed cache
  // first (existing clone reused), so every later stage only ever sees a
  // directory and the user's own checkout stays untouched.
  const target = await resolveTarget(positional[0], {
    exec,
    cacheDir: deps.cacheDir ?? defaultCacheDir(env),
    timeoutMs: 120_000,
  });
  if (!target.ok) {
    writeErr(`firstday: ${target.error}\n${target.kind === 'usage' ? 'Try "firstday --help".\n' : ''}`);
    return target.kind === 'usage' ? EXIT.USAGE : EXIT.STAGE_FAILURE;
  }
  const root = target.root;

  // Integration CLIs: env override > sibling vault project.
  const ctxcCli = deps.ctxcCli ?? process.env.FIRSTDAY_CTXC_CLI ?? await firstExisting([
    resolveSiblingCli('ctxc'),
  ]);
  const radarCli = deps.radarCli ?? process.env.FIRSTDAY_RADAR_CLI ?? await firstExisting([
    resolveSiblingCli('issue-radar'),
  ]);
  const dxlintCli = deps.dxlintCli ?? process.env.FIRSTDAY_DXLINT_CLI ?? await firstExisting([
    resolveSiblingCli('dxlint'),
  ]);

  const now = deps.now ?? (() => Date.now());

  let report = await run(root, flags, { exec, now, env: deps.env ?? process.env, ctxcCli, radarCli, dxlintCli });
  report.remote = target.remote;
  if (target.remote) report.state.repo = target.remote.slug;
  // Persist on failure too: a failed stage is resumable, so the ok stages that
  // ran before it must survive on disk (--resume must not redo them).
  if (flags.apply) {
    report = await persist(report);
  }

  // Ready stage: open the editor only when it is safe (apply, no failure).
  // A dry-run reports the command it would run; a failed run opens nothing.
  if (flags.editor) {
    report.editor = flags.apply && !report.failure
      ? await openEditor(flags.editor, root, { exec, timeoutMs: 30_000 })
      : {
          name: flags.editor,
          command: editorCommand(flags.editor, root),
          opened: false,
          code: null,
          error: null,
          skipped: flags.apply ? 'stage failed' : 'dry-run',
        };
  }

  if (flags.json) {
    write(`${JSON.stringify(serialize(report), null, 2)}\n`);
    return report.exitCode;
  }
  write(formatCard(report, { ctxcCli, radarCli, dxlintCli }));
  return report.exitCode;
}

function serialize(report) {
  return {
    exitCode: report.exitCode,
    mode: report.mode,
    root: report.root,
    remote: report.remote ?? null,
    needsInput: report.needsInput,
    stages: report.state.stages,
    match: report.match
      ? { source: report.match.source, issue: report.match.issue, note: report.match.note }
      : null,
    tour: report.tour ? { steps: report.tour.steps, touched: report.tour.touched, via: report.tour.via } : null,
    scaffold: report.scaffold ?? null,
    dx: report.dx ?? null,
    tourSkipped: report.tourSkipped ?? false,
    editor: report.editor ?? null,
    warnings: report.warnings,
    failure: report.failure,
    written: report.written,
  };
}

const STAGE_ORDER = ['detect', 'provision', 'verify', 'map', 'match', 'tour', 'scaffold', 'dx'];

function fmtMs(ms) {
  if (ms == null) return '—';
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

/**
 * `status <path>` — read-only view of a previous run's .firstday/state.json.
 * Never writes, never re-runs a stage: it reports what happened and, when a
 * stage failed, how to resume. No state at all is an honest stage failure
 * (exit 3), not a fresh run.
 */
async function cmdStatus(positional, flags, io) {
  if (positional.length === 0) {
    io.writeErr('firstday: usage: firstday status <path> [--json]\nTry "firstday --help".\n');
    return EXIT.USAGE;
  }
  if (positional.length > 1) {
    io.writeErr(`firstday: unexpected extra argument: ${positional[1]}\nTry "firstday --help".\n`);
    return EXIT.USAGE;
  }
  const root = path.resolve(positional[0]);
  const st = await statOrNull(root);
  if (!st || !st.isDirectory()) {
    io.writeErr(`firstday: not a directory: ${root}\n`);
    return EXIT.USAGE;
  }

  const state = await loadState(root);
  if (!state) {
    io.writeErr(`firstday: no state at ${path.join(root, '.firstday')} — run firstday ${root} first\n`);
    return EXIT.STAGE_FAILURE;
  }

  const present = STAGE_ORDER.filter((s) => state.stages?.[s]);
  const extra = Object.keys(state.stages ?? {}).filter((s) => !STAGE_ORDER.includes(s)).sort();
  const rows = [...present, ...extra].map((stage) => {
    const rec = state.stages[stage] ?? {};
    return {
      stage,
      status: rec.status ?? 'unknown',
      ms: typeof rec.ms === 'number' ? rec.ms : null,
      at: rec.at ?? null,
    };
  });
  const failed = rows.filter((r) => r.status === 'failed').map((r) => r.stage);
  const resumeHint = failed.length > 0 ? `firstday ${root} --resume` : null;
  // A failed run's most useful data is buried in state.json: what failed, the
  // exact command that reproduces it, and the tail of its output.
  let failure = null;
  if (failed.length > 0) {
    const stage = failed[0];
    const rec = state.stages[stage] ?? {};
    const result = rec.result ?? {};
    failure = {
      stage,
      message: rec.message ?? rec.error ?? result.error ?? null,
      reproduce: result.reproduce ?? null,
      output: rec.output ?? result.output ?? null,
    };
  }

  if (flags.json) {
    io.write(`${JSON.stringify({
      root,
      repo: state.repo ?? null,
      version: state.version ?? null,
      stages: rows,
      failed,
      failure,
      resume: resumeHint,
    }, null, 2)}\n`);
    return EXIT.READY;
  }

  const headers = ['stage', 'status', 'duration', 'timestamp'];
  const cells = rows.map((r) => [r.stage, r.status, fmtMs(r.ms), r.at ?? '—']);
  const widths = headers.map((h, i) => Math.max(h.length, ...cells.map((c) => c[i].length)));
  const line = (c) => c.map((v, i) => v.padEnd(widths[i])).join('  ').trimEnd();
  const out = [
    `firstday status · ${root}`,
    line(headers),
    line(widths.map((w) => '-'.repeat(w))),
    ...cells.map(line),
  ];
  if (resumeHint) {
    out.push('');
    out.push(`failed stage(s): ${failed.join(', ')}`);
    if (failure?.message) out.push(`  message: ${failure.message}`);
    if (failure?.reproduce) out.push(`  reproduce: ${failure.reproduce}`);
    if (failure?.output) {
      const tail = String(failure.output).trim().split('\n').slice(-8);
      out.push('  output (tail):');
      for (const l of tail) out.push(`    ${l}`);
    }
    out.push(`resume with: ${resumeHint}`);
  } else {
    out.push('');
    out.push('all stages ok — nothing to resume');
  }
  io.write(`${out.join('\n')}\n`);
  return EXIT.READY;
}

/**
 * `clean <path>` — remove exactly what firstday created: <path>/.firstday/.
 * v0 writes nowhere else (state.json, TOUR.md and plan.json all live there),
 * so this is the exact inverse of --apply (SPEC §6) and never touches the
 * rest of the working tree.
 */
async function cmdClean(positional, flags, io) {
  if (positional.length === 0) {
    io.writeErr('firstday: usage: firstday clean <path> [--json]\nTry "firstday --help".\n');
    return EXIT.USAGE;
  }
  if (positional.length > 1) {
    io.writeErr(`firstday: unexpected extra argument: ${positional[1]}\nTry "firstday --help".\n`);
    return EXIT.USAGE;
  }
  const root = path.resolve(positional[0]);
  const st = await statOrNull(root);
  if (!st || !st.isDirectory()) {
    io.writeErr(`firstday: not a directory: ${root}\n`);
    return EXIT.USAGE;
  }
  const target = path.join(root, '.firstday');
  const existed = (await statOrNull(target)) !== null;
  if (existed) await fs.rm(target, { recursive: true, force: true });
  if (flags.json) {
    io.write(`${JSON.stringify({ root, path: target, removed: existed }, null, 2)}\n`);
    return EXIT.READY;
  }
  io.write(existed ? `removed ${target}\n` : `nothing to remove — ${target} does not exist\n`);
  return EXIT.READY;
}

/**
 * `adapters [path]` — the supported toolchain adapters and, for a path, their
 * live detection confidence. Read-only: detection never writes.
 */
async function cmdAdapters(positional, flags, io) {
  if (positional.length > 1) {
    io.writeErr(`firstday: unexpected extra argument: ${positional[1]}\nTry "firstday --help".\n`);
    return EXIT.USAGE;
  }
  const input = positional[0] ?? null;
  let root = null;
  if (input) {
    root = path.resolve(input);
    const st = await statOrNull(root);
    if (!st || !st.isDirectory()) {
      io.writeErr(`firstday: not a directory: ${root}\n`);
      return EXIT.USAGE;
    }
  }
  if (root) {
    const detection = await adapterDetection(root);
    io.write(flags.json ? `${JSON.stringify(detection, null, 2)}\n` : formatAdapters(detection.adapters, { root }));
  } else {
    const matrix = adapterMatrix();
    io.write(flags.json ? `${JSON.stringify({ adapters: matrix }, null, 2)}\n` : formatAdapters(matrix));
  }
  return EXIT.READY;
}

async function firstExisting(candidates) {
  for (const c of candidates) {
    const st = await statOrNull(c);
    if (st?.isFile()) return c;
  }
  return null;
}

const isDirectRun = process.argv[1]
  && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isDirectRun) {
  main(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  }, (err) => {
    process.stderr.write(`firstday: unexpected error: ${err?.stack ?? err}\n`);
    process.exitCode = EXIT.STAGE_FAILURE;
  });
}
