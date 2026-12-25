export function onlyCookie(header: string | null, name: string): string | null {
  const start = `${name}=`;
  const values = new Set<string>();
  for (const part of (header ?? '').split(';')) {
    const pair = part.replace(/^[ \t]+/, '');
    if (pair.startsWith(start)) values.add(pair.slice(start.length));
  }
  const [value, ...others] = values;
  return others.length ? null : value || null;
}
