// editor.js — SPEC §5 ready stage: open the contributor's editor.
// Only runs with --apply on a successful run; a dry-run just reports the
// command it would execute. An undetected editor is never guessed.
const EDITORS = {
  vscode: 'code',
  cursor: 'cursor',
  zed: 'zed',
  jetbrains: 'idea',
  none: null,
};

export const EDITOR_NAMES = Object.keys(EDITORS);

export function editorCommand(name, root) {
  const bin = EDITORS[name];
  if (!bin) return null;
  return `${bin} "${root}"`;
}

/**
 * openEditor(name, root, { exec, timeoutMs })
 *   -> { name, command, opened, code, error }
 * `none` is an explicit no-op; a missing/failing binary is reported, never
 * retried and never fatal to the run.
 */
export async function openEditor(name, root, opts = {}) {
  const { exec = null, timeoutMs = 30_000 } = opts;
  const command = editorCommand(name, root);
  if (!command) return { name, command: null, opened: false, code: null, error: null };
  if (!exec) return { name, command, opened: false, code: null, error: 'no exec runner' };
  const r = await exec(command, { cwd: root, timeoutMs, env: {} });
  if (r.timedOut || r.error || r.code !== 0) {
    return {
      name,
      command,
      opened: false,
      code: r.code,
      error: r.timedOut ? 'timed out' : (r.error || `exited ${r.code}`),
    };
  }
  return { name, command, opened: true, code: 0, error: null };
}
