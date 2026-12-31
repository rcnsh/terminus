export const wholeText = (text: string): string => text.replace(/\p{Surrogate}/gu, '');

export const cutText = (text: string, max: number): string => wholeText(text.slice(0, max));

export function wellFormed<T>(value: T): T {
  if (typeof value === 'string') return wholeText(value) as T;
  if (Array.isArray(value)) return value.map(wellFormed) as T;
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, wellFormed(v)])) as T;
  return value;
}

export function fromStored(json: string): unknown {
  const value: unknown = JSON.parse(json);
  return /\\ud[89a-f]/i.test(json) ? wellFormed(value) : value;
}

// oxlint-disable-next-line no-control-regex
const GAPS = /[\s\x00-\x1f\x7f]+/g;

export const oneLine = (text: string): string => wholeText(text).replace(GAPS, ' ').trim();
