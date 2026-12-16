// target.js — resolve the CLI's <repo|path> argument (SPEC §2).
//
// Local paths are used exactly as given (firstday never mutates the user's
// tree; all writes stay under <path>/.firstday). Remote references
// (owner/repo, https://github.com/owner/repo, git@github.com:owner/repo.git)
// are cloned into a managed cache instead, so the user's checkout is never
// touched and a second run reuses the clone.
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { statOrNull } from './fsx.js';

const SEGMENT_RE = /^[A-Za-z0-9_.-]+$/;

/**
 * Parse a remote repo reference -> { owner, repo, slug, url } | null.
 * Pure: no filesystem, no network. Accepted forms:
 *   owner/repo
 *   https://github.com/owner/repo(.git)(/)
 *   ssh://git@github.com/owner/repo(.git)
 *   git@github.com:owner/repo(.git)
 */
export function parseRemote(input) {
  const s = String(input ?? '').trim();
  if (!s) return null;
  let owner;
  let repo;
  let m;
  if ((m = s.match(/^(?:https?|ssh):\/\/(?:[^@/]+@)?github\.com[/:]([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/))) {
    [, owner, repo] = m;
  } else if ((m = s.match(/^git@github\.com:([^/\s]+)\/([^/\s]+?)(?:\.git)?$/))) {
    [, owner, repo] = m;
  } else if ((m = s.match(/^([^/\s]+)\/([^/\s]+)$/))) {
    [, owner, repo] = m;
  } else {
    return null;
  }
  if (!SEGMENT_RE.test(owner) || !SEGMENT_RE.test(repo)) return null;
  if (owner === '.' || owner === '..' || repo === '.' || repo === '..') return null;
  return { owner, repo, slug: `${owner}/${repo}`, url: `https://github.com/${owner}/${repo}.git` };
}

/** Cache root for managed clones: FIRSTDAY_CACHE_DIR > ~/.cache/firstday/repos. */
export function defaultCacheDir(env = process.env) {
  if (env.FIRSTDAY_CACHE_DIR) return path.resolve(env.FIRSTDAY_CACHE_DIR);
  return path.join(os.homedir(), '.cache', 'firstday', 'repos');
}

/**
 * resolveTarget(input, { exec, cacheDir, timeoutMs })
 *   -> { ok: true, root, remote: { owner, repo, slug, url, reused } | null }
 *    | { ok: false, kind: 'usage' | 'clone', error }
 *
 * An existing local directory always wins over remote parsing (so a checked
 * out `./acme/widgets` is used, not cloned). A remote input is cloned with
 * `git clone --depth 1` into <cacheDir>/<owner>/<repo>; an existing clone is
 * reused, never overwritten.
 */
export async function resolveTarget(input, opts = {}) {
  const { exec = null, cacheDir = defaultCacheDir(), timeoutMs = 120_000 } = opts;
  const raw = String(input ?? '');

  const st = await statOrNull(raw);
  if (st?.isDirectory()) return { ok: true, root: path.resolve(raw), remote: null };
  if (st) return { ok: false, kind: 'usage', error: `not a directory: ${path.resolve(raw)}` };

  const remote = parseRemote(raw);
  if (!remote) {
    return { ok: false, kind: 'usage', error: `not a directory or GitHub repo: ${raw}` };
  }

  const dest = path.join(path.resolve(cacheDir), remote.owner, remote.repo);
  const destStat = await statOrNull(dest);
  if (destStat) {
    if (!destStat.isDirectory()) {
      return { ok: false, kind: 'clone', error: `cache path exists but is not a directory: ${dest}` };
    }
    if (!(await statOrNull(path.join(dest, '.git')))) {
      return { ok: false, kind: 'clone', error: `cache path exists but is not a git clone: ${dest} (remove it and retry)` };
    }
    return { ok: true, root: dest, remote: { ...remote, reused: true } };
  }

  if (!exec) return { ok: false, kind: 'clone', error: 'cannot clone without an exec runner' };
  await fs.mkdir(path.dirname(dest), { recursive: true });
  const r = await exec(`git clone --depth 1 "${remote.url}" "${dest}"`, {
    cwd: path.dirname(dest),
    timeoutMs,
    env: {},
  });
  if (r.timedOut || r.error || r.code !== 0) {
    const why = r.timedOut ? 'timed out' : (r.error || `git exited ${r.code}`);
    const tail = String(r.stderr ?? '').trim().split('\n').slice(-5).join('\n');
    return {
      ok: false,
      kind: 'clone',
      error: `git clone ${remote.url} failed (${why})${tail ? `\n${tail}` : ''}`,
    };
  }
  return { ok: true, root: dest, remote: { ...remote, reused: false } };
}
