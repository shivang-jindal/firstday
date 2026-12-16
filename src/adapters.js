// adapters.js — `firstday adapters [path]`: the toolchain adapters firstday
// can detect (SPEC §3.1) and, for a target repo, their live detection
// confidence. This is the honest inventory: every row maps to real code in
// detect.js/provision.js, nothing aspirational is listed.
import { detect } from './detect.js';

export const ADAPTERS = [
  {
    id: 'node',
    kind: 'toolchain',
    ecosystem: 'JavaScript / TypeScript',
    signals: ['package.json', 'pnpm-lock.yaml | yarn.lock | package-lock.json | bun.lock(b) | deno.lock'],
    tests: 'package.json scripts.test, then vitest/jest/mocha/node --test',
    provision: ['devcontainer', 'nix', 'mise', 'asdf', 'local'],
  },
  {
    id: 'python',
    kind: 'toolchain',
    ecosystem: 'Python',
    signals: ['pyproject.toml', 'uv.lock | poetry.lock | requirements.txt'],
    tests: 'python -m pytest (only when pytest is configured)',
    provision: ['devcontainer', 'nix', 'mise', 'asdf', 'local'],
  },
  {
    id: 'go',
    kind: 'toolchain',
    ecosystem: 'Go',
    signals: ['go.mod'],
    tests: 'go test ./...',
    provision: ['devcontainer', 'nix', 'mise', 'asdf', 'local'],
  },
  {
    id: 'rust',
    kind: 'toolchain',
    ecosystem: 'Rust',
    signals: ['Cargo.toml'],
    tests: 'cargo test',
    provision: ['devcontainer', 'nix', 'mise', 'asdf', 'local'],
  },
  {
    id: 'devcontainer',
    kind: 'environment',
    ecosystem: 'Devcontainer',
    signals: ['.devcontainer/devcontainer.json'],
    tests: null,
    provision: ['devcontainer'],
  },
  {
    id: 'nix',
    kind: 'environment',
    ecosystem: 'Nix',
    signals: ['flake.nix'],
    tests: null,
    provision: ['nix'],
  },
  {
    id: 'mise-asdf',
    kind: 'environment',
    ecosystem: 'mise / asdf',
    signals: ['.tool-versions', 'mise.toml'],
    tests: null,
    provision: ['mise', 'asdf'],
  },
];

/** Static matrix (no target): what is supported, nothing detected yet. */
export function adapterMatrix() {
  return ADAPTERS.map((a) => ({
    ...a,
    detected: null,
    confidence: 'supported',
    source: null,
  }));
}

/**
 * Per-adapter detection for one repo: confidence + evidence come from the
 * same detect() the pipeline uses, so this command can never claim more than
 * a real run would.
 */
export async function adapterDetection(root) {
  const { plan, needsInput } = await detect(root);
  const asked = new Map(needsInput.map((n) => [n.key, n]));
  const row = (id, det, extra = {}) => ({
    ...ADAPTERS.find((a) => a.id === id),
    detected: Boolean(det?.value),
    confidence: det?.confidence ?? 'low',
    source: det?.source ?? null,
    ...extra,
  });
  return {
    root,
    languages: plan.languages,
    test: plan.test,
    adapters: [
      row('node', plan.js, { detail: plan.js.value ?? 'no package manager' }),
      row('python', plan.python),
      row('go', plan.go),
      row('rust', plan.rust),
      row('devcontainer', plan.devcontainer),
      row('nix', plan.nix),
      row('mise-asdf', (() => {
        const keys = Object.keys(plan.toolVersions.value ?? {});
        const files = keys.filter((k) => k === '.tool-versions' || k === 'mise.toml');
        return {
          value: files.length ? plan.toolVersions.value : null,
          confidence: plan.toolVersions.confidence,
          source: files.length ? files.join(', ') : 'no .tool-versions/mise.toml',
        };
      })()),
    ],
    needsInput: needsInput.map((n) => ({ key: n.key, question: n.question, confidence: n.confidence })),
  };
}

function pad(s, n) {
  const str = String(s ?? '');
  return str.length >= n ? str : str + ' '.repeat(n - str.length);
}

export function formatAdapters(matrix, { root = null } = {}) {
  const out = [];
  out.push(root
    ? `firstday adapters · ${root}`
    : `firstday adapters · ${matrix.length} supported adapters`);
  out.push('');
  const headers = ['adapter', 'ecosystem', root ? 'detected' : 'signals', root ? 'confidence' : 'kind'];
  const rows = matrix.map((a) => [
    a.id,
    a.ecosystem,
    root ? (a.detected ? 'yes' : 'no') : (a.signals ?? []).join(' · ') || '—',
    root ? a.confidence : a.kind,
  ]);
  const widths = headers.map((h, i) => Math.max(h.length, ...rows.map((r) => String(r[i]).length)));
  const line = (cells) => cells.map((c, i) => pad(c, widths[i])).join('  ').trimEnd();
  out.push(line(headers));
  out.push(line(widths.map((w) => '-'.repeat(w))));
  for (const r of rows) out.push(line(r));
  if (root) {
    out.push('');
    const matched = matrix.filter((a) => a.detected);
    out.push(matched.length
      ? `matched: ${matched.map((a) => `${a.id} (${a.confidence})`).join(', ')}`
      : 'matched: none');
    out.push('detection never guesses: anything below high confidence is a question, not a decision');
  } else {
    out.push('');
    out.push('pass a path to see live detection confidence: firstday adapters <path>');
  }
  return `${out.join('\n')}\n`;
}
