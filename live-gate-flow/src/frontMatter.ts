/**
 * YAML-ish front matter parser (vscode-free).
 * Nested indent → dotted keys; empty-value keys may own block lists or mappings.
 */

/** Parse YAML-ish front matter (nested indent → dotted keys). */
export function parseFrontMatter(text: string): Record<string, string> {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  if (!m) return {};
  const out: Record<string, string> = {};
  const lists: Record<string, string[]> = {};
  const maps: Record<string, string[]> = {};
  let nestedParent: string | null = null;
  let pendingListKey: string | null = null;
  for (const raw of m[1].split(/\r?\n/)) {
    if (!raw.trim()) continue;
    // Block list items under an empty-value key (e.g. changed_files: / - path).
    const listItem = /^[ \t]*-\s+(.*)$/.exec(raw);
    if (listItem && pendingListKey) {
      nestedParent = null;
      const item = listItem[1].replace(/^["']|["']$/g, '').trim();
      if (item) (lists[pendingListKey] ??= []).push(item);
      continue;
    }
    // Nested keys under a block mapping (e.g. implementation_approval.status, gate_results.G-BUILD).
    const nested = /^[ \t]+([A-Za-z0-9_-]+):\s*(.*)$/.exec(raw);
    if (nested && nestedParent) {
      pendingListKey = null;
      const key = nested[1];
      const val = nested[2].replace(/^["']|["']$/g, '').trim();
      (maps[nestedParent] ??= []).push(`${key}=${val}`);
      out[`${nestedParent}.${key}`] = val;
      continue;
    }
    // Top-level only — indented lines must not overwrite flat keys like `status`.
    if (/^[ \t]/.test(raw)) continue;
    const top = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(raw);
    if (!top) continue;
    const key = top[1];
    const val = top[2].replace(/^["']|["']$/g, '').trim();
    if (val === '' || val === '|' || val === '>') {
      nestedParent = key;
      pendingListKey = key;
    } else {
      nestedParent = null;
      pendingListKey = null;
      out[key] = val;
    }
  }
  for (const [k, items] of Object.entries(lists)) {
    if (items.length) out[k] = items.join(', ');
  }
  for (const [k, kvs] of Object.entries(maps)) {
    if (kvs.length && !out[k]) out[k] = kvs.join(', ');
  }
  return out;
}
