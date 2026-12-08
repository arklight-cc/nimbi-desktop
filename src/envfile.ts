/**
 * A character's .env for the GUI's editor: its keys with their values and the comment lines above each, and the
 * file written back with only the changed lines touched (comments, order and blank lines kept). Read by the core
 * with Node's process.loadEnvFile, so a value with spaces or marks goes in quotes it has none of.
 */
export type EnvEntry = { key: string; value: string; note: string };

const LINE = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/;

function unquote(raw: string): string {
  const v = raw.trim();
  const q = v[0];
  if ((q === '"' || q === "'" || q === '`') && v.length >= 2) {
    const end = v.indexOf(q, 1);
    if (end > 0) return v.slice(1, end);
  }
  // an unquoted value ends at a comment
  return v.replace(/\s+#.*$/, '');
}

export function parseEnv(text: string): EnvEntry[] {
  const out: EnvEntry[] = [];
  let note: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const m = LINE.exec(line);
    if (m) {
      out.push({ key: m[1]!, value: unquote(m[2]!), note: note.join('\n') });
      note = [];
    } else if (/^\s*#/.test(line)) note.push(line.replace(/^\s*#\s?/, ''));
    else note = [];
  }
  return out;
}

/** A value as the .env writes it; null when it cannot be one (a line break, or every kind of quote in it). */
export function envValue(v: string): string | null {
  if (/[\r\n]/.test(v)) return null;
  if (/^[A-Za-z0-9_\-.:/+=@,]*$/.test(v)) return v;
  for (const q of ["'", '"', '`']) if (!v.includes(q)) return `${q}${v}${q}`;
  return null;
}

export function checkKey(key: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(key);
}

/**
 * The file with these keys and values: a changed value is rewritten in its own line, a key left out is removed,
 * a new key is added at the end. Throws on a key or value that cannot be written.
 */
export function applyEnv(text: string, entries: { key: string; value: string }[]): string {
  const want = new Map<string, string>();
  for (const e of entries) {
    if (!checkKey(e.key)) throw new Error(`"${e.key}" is not a key (letters, digits and _, not starting with a digit)`);
    if (envValue(e.value) === null) throw new Error(`the value of ${e.key} cannot be written (a line break, or every kind of quote)`);
    want.set(e.key, e.value);
  }
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text === '' ? [] : text.split(/\r?\n/);
  const done = new Set<string>();
  const out: string[] = [];
  for (const line of lines) {
    const m = LINE.exec(line);
    if (!m) {
      out.push(line);
      continue;
    }
    const key = m[1]!;
    if (!want.has(key) || done.has(key)) continue;
    done.add(key);
    const v = want.get(key)!;
    out.push(unquote(m[2]!) === v ? line : `${key}=${envValue(v)}`);
  }
  while (out.length && out.at(-1) === '') out.pop();
  for (const [key, v] of want) if (!done.has(key)) out.push(`${key}=${envValue(v)}`);
  return out.join(eol) + eol;
}
