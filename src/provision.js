// provision.js — SPEC §3.2: execute the provisioning ladder.
//
// Rungs, highest fidelity first: devcontainer -> nix -> mise -> asdf -> local.
// Each rung is probed with a read-only --version check, then prepared
// (`devcontainer up`, `nix develop --command true`, `mise install`, ...).
// The chosen rung returns wrap(command), so verify runs install+test inside the
// provisioned environment instead of on the bare host.
//
// Dry-runs never execute a rung: the pipeline records the planned ladder
// instead (see plannedLadder). A failed rung falls through in auto mode and is
// fatal when explicitly requested. Codespaces are intentionally not part of
// this ladder yet (they create remote, billable resources).
import path from 'node:path';

export const LADDER = ['devcontainer', 'nix', 'mise', 'asdf', 'local'];
export const STRATEGIES = ['auto', ...LADDER];

// Quote a command for a POSIX shell (only used inside provisioned
// environments, which are POSIX; the local rung never wraps).
function quoteForShell(s) {
  return `'${String(s).replace(/'/g, `'\\''`)}'`;
}

// A compound command (`a && b`) must run entirely inside the environment;
// prefixing it directly would execute `b` on the host.
function wrapCommand(prefix, cmd) {
  return /[&|;<>]/.test(cmd) ? `${prefix} sh -c ${quoteForShell(cmd)}` : `${prefix} ${cmd}`;
}

const RUNGS = {
  devcontainer: {
    applies: (plan) => Boolean(plan?.devcontainer?.value),
    notApplicable: 'no .devcontainer/devcontainer.json detected',
    probe: 'devcontainer --version',
    prepare: (root) => `devcontainer up --workspace-folder "${root}"`,
    prefix: (root) => `devcontainer exec --workspace-folder "${root}" --`,
  },
  nix: {
    applies: (plan) => Boolean(plan?.nix?.value),
    notApplicable: 'no flake.nix detected',
    probe: 'nix --version',
    prepare: () => 'nix develop --command true',
    prefix: () => 'nix develop --command',
  },
  mise: {
    applies: (plan) => Boolean(plan?.toolVersions?.value),
    notApplicable: 'no tool-version file detected',
    probe: 'mise --version',
    prepare: () => 'mise install',
    prefix: () => 'mise exec --',
  },
  asdf: {
    applies: (plan) => Boolean(plan?.toolVersions?.value),
    notApplicable: 'no tool-version file detected',
    probe: 'asdf --version',
    prepare: () => 'asdf install',
    prefix: () => 'asdf exec',
  },
  local: {
    applies: () => true,
    notApplicable: null,
    probe: null,
    prepare: null,
    prefix: () => null,
  },
};

/** The rungs that could run for this plan, in ladder order (dry-run report). */
export function plannedLadder(plan) {
  return LADDER.filter((name) => RUNGS[name].applies(plan));
}

/** Rebuild wrap() for a strategy recorded in state.json (functions are not serializable). */
export function wrapFor(strategy, root) {
  const rung = RUNGS[strategy];
  const prefix = rung ? rung.prefix(root) : null;
  return prefix ? (cmd) => wrapCommand(prefix, cmd) : (cmd) => cmd;
}

/**
 * provision(root, plan, { strategy, exec, timeoutMs, env, now })
 *   -> { ok, strategy, requested, attempted, wrap, note } | { ok: false, ..., error }
 *
 * attempted = [{ strategy, ok, available, ms, reason?, command?, error? }]
 * The first rung that probes + prepares successfully wins.
 */
export async function provision(root, plan, opts = {}) {
  const {
    strategy = 'auto',
    exec = null,
    timeoutMs = 600_000,
    env = {},
    now = () => Date.now(),
  } = opts;
  const requested = strategy || 'auto';
  const attempted = [];

  if (!STRATEGIES.includes(requested)) {
    return {
      ok: false, strategy: null, requested,
      attempted, wrap: (cmd) => cmd,
      error: `unknown provision strategy: ${requested} (expected ${STRATEGIES.join(', ')})`,
    };
  }

  const order = requested === 'auto' ? LADDER : [requested];
  for (const name of order) {
    const rung = RUNGS[name];
    const started = now();
    const ms = () => now() - started;
    const failRung = (fields) => {
      attempted.push({ strategy: name, ok: false, ms: ms(), ...fields });
      return requested !== 'auto'
        ? {
            ok: false, strategy: null, requested, attempted,
            wrap: (cmd) => cmd,
            error: `${name} requested but ${fields.error ?? fields.reason ?? 'unavailable'}`,
          }
        : null;
    };

    if (!rung.applies(plan)) {
      const failed = failRung({ available: false, reason: rung.notApplicable });
      if (failed) return failed;
      continue;
    }
    if (name !== 'local' && !exec) {
      const failed = failRung({ available: false, reason: 'no exec runner' });
      if (failed) return failed;
      continue;
    }
    if (rung.probe && exec) {
      const p = await exec(rung.probe, { cwd: root, timeoutMs: Math.min(timeoutMs, 30_000), env: {} });
      if (p.timedOut || p.error || p.code !== 0) {
        const why = p.timedOut ? 'timed out' : (p.error || `${rung.probe} exited ${p.code}`);
        const failed = failRung({ available: false, reason: `${name} CLI not available (${why})` });
        if (failed) return failed;
        continue;
      }
    }
    const command = rung.prepare ? rung.prepare(root) : null;
    if (command && exec) {
      const r = await exec(command, { cwd: root, timeoutMs, env });
      if (r.timedOut || r.error || r.code !== 0) {
        const why = r.timedOut ? 'timed out' : (r.error || `exited ${r.code}`);
        const failed = failRung({ available: true, command, error: `${command} failed (${why})` });
        if (failed) return failed;
        continue;
      }
    }
    attempted.push({ strategy: name, ok: true, available: true, ms: ms(), command });
    const prefix = rung.prefix(root);
    return {
      ok: true,
      strategy: name,
      requested,
      attempted,
      wrap: prefix ? (cmd) => wrapCommand(prefix, cmd) : (cmd) => cmd,
      note: name === 'local'
        ? 'local host toolchain (no provisioning needed)'
        : `${name} environment ready${command ? ` via ${command}` : ''}`,
    };
  }

  return {
    ok: false, strategy: null, requested, attempted,
    wrap: (cmd) => cmd,
    error: `no provision strategy succeeded for ${path.basename(root)} (tried: ${attempted.map((a) => a.strategy).join(', ')})`,
  };
}
