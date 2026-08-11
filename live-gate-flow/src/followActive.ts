/**
 * Follow Active helpers (vscode-free).
 * Decide whether a progress.jsonl change should auto-select a session.
 */

export type SessionFollowMode = 'follow' | 'pin';

const SESSION_ID_RE = /^[A-Za-z0-9._-]+$/;
const PROGRESS_SUFFIX = '.progress.jsonl';

/**
 * `.../{sessionId}.progress.jsonl` → sessionId.
 * Returns null for turns/json/other paths or invalid ids.
 */
export function sessionIdFromProgressPath(
  fsPath: string,
  pathSep: string = '/',
): string | null {
  if (!fsPath) return null;
  const sep = pathSep === '\\' ? '\\' : '/';
  // Normalize Windows paths for basename extraction.
  const normalized = fsPath.replace(/\\/g, '/');
  const base = normalized.slice(normalized.lastIndexOf('/') + 1);
  if (!base.endsWith(PROGRESS_SUFFIX)) return null;
  const id = base.slice(0, -PROGRESS_SUFFIX.length);
  if (!id || !SESSION_ID_RE.test(id)) return null;
  // Reject paths that looked like progress but used wrong sep semantics only when
  // the original had an unexpected basename shape (already handled).
  void sep;
  return id;
}

/**
 * progress 末尾テキストから Follow すべきか判定。
 * - 末尾 chunk 内のいずれかの JSON 行が kind==="prompt" → true
 * - 不正 JSON 行は無視
 */
export function shouldFollowFromProgressTail(tailText: string): boolean {
  if (!tailText || !tailText.trim()) return false;
  for (const line of tailText.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const obj = JSON.parse(trimmed) as { kind?: unknown };
      if (obj && obj.kind === 'prompt') return true;
    } catch {
      /* ignore bad lines */
    }
  }
  return false;
}

/**
 * バイト差分から新規追記分だけを切り出す（size 減少時は全文扱い）。
 */
export function sliceNewBytes(prevSize: number, buf: Uint8Array): string {
  const size = buf.byteLength;
  if (prevSize <= 0 || prevSize > size) {
    return Buffer.from(buf).toString('utf8');
  }
  if (prevSize === size) return '';
  return Buffer.from(buf.subarray(prevSize)).toString('utf8');
}
