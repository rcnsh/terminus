const SYSTEMS: [RegExp, string][] = [
  [/iPhone|iPod/, 'iPhone'],
  [/iPad/, 'iPad'],
  [/Android/, 'Android'],
  [/CrOS/, 'ChromeOS'],
  [/Windows/, 'Windows'],
  [/Macintosh/, 'Mac'],
  [/Linux/, 'Linux'],
];

const BROWSERS: [RegExp, string][] = [
  [/Edg(?:A|iOS)?\//, 'Edge'],
  [/OPR\/|OPiOS\/|OPT\//, 'Opera'],
  [/SamsungBrowser\//, 'Samsung Internet'],
  [/Firefox\/|FxiOS\//, 'Firefox'],
  [/; wv\)/, ''],
  [/Chrome\/|CriOS\//, 'Chrome'],
  [/Version\/\S+ .*Safari\//, 'Safari'],
];

export const ANY_BROWSER = 'Browser';

const named = (list: [RegExp, string][], agent: string): string => list.find(([seen]) => seen.test(agent))?.[1] ?? '';

export function browserName(agent: string | null): string {
  const browser = named(BROWSERS, agent ?? '') || ANY_BROWSER;
  const system = named(SYSTEMS, agent ?? '');
  return system ? `${browser} on ${system}` : browser;
}
