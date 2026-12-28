import { registerHooks } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { Window } from 'happy-dom';

export const PUBLIC = new URL('../public/', import.meta.url);
export const read = (p) => fs.readFileSync(new URL(p.replace(/^\//, ''), PUBLIC), 'utf8');

export function importsOf(file) {
  return [...read(file).matchAll(/(?:^|[;\s])import\s*(?:[\w$*{}\s,]+?\s*from\s*)?(['"])([^'"]+)\1/gm)].map((m) =>
    m[2].startsWith('/') ? m[2] : path.posix.join(path.posix.dirname(file), m[2]),
  );
}

registerHooks({
  resolve(spec, ctx, next) {
    if (spec.startsWith('/') && !spec.startsWith('//') && ctx.parentURL?.startsWith(PUBLIC.href))
      return next(new URL(spec.slice(1), PUBLIC).href, ctx);
    return next(spec, ctx);
  },
});

export function memoryStorage(entries = {}) {
  const m = new Map(Object.entries(entries));
  return {
    get length() {
      return m.size;
    },
    key: (i) => [...m.keys()][i] ?? null,
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => void m.set(k, String(v)),
    removeItem: (k) => void m.delete(k),
    clear: () => m.clear(),
  };
}

Object.defineProperty(globalThis, 'window', { value: globalThis, configurable: true, writable: true });
Object.defineProperty(globalThis, 'localStorage', { value: memoryStorage(), configurable: true, writable: true });
globalThis.matchMedia ??= () => ({ matches: false, addEventListener() {}, removeEventListener() {} });

const browser = new Window({ url: 'https://terminus.run/' });
for (const k of ['document', 'history', 'addEventListener', 'removeEventListener', 'requestAnimationFrame']) {
  const v = browser[k];
  Object.defineProperty(globalThis, k, { value: typeof v === 'function' ? v.bind(browser) : v, configurable: true, writable: true });
}

export const web = (path) => import(new URL(path, PUBLIC).href);

let zhTable = null;
export function zh() {
  if (!zhTable) {
    const box = { window: {} };
    vm.runInNewContext(read('assets/zh.js'), box);
    zhTable = box.window.TERMINUS_ZH;
  }
  return zhTable;
}

export function loadI18n({
  stored = null,
  cookie = '',
  languages = ['en-SG', 'en'],
  language = languages[0],
  withZh = true,
  search = '',
  alt = {},
  footer = null,
} = {}) {
  const storage = memoryStorage(stored ? { 'terminus-lang': stored } : {});
  const written = [];
  const classes = new Set();
  const documentElement = { dataset: alt, lang: '', classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c) } };
  const document = {
    documentElement,
    cookie,
    readyState: 'complete',
    title: 'terminus',
    body: null,
    write: (s) => written.push(s),
    querySelector: (sel) => (sel === 'footer nav' ? footer : null),
    createElement: () => ({ addEventListener: (_, press) => footer.press.push(press) }),
    addEventListener() {},
  };
  const went = [];
  const box = {
    document,
    localStorage: storage,
    navigator: { languages, language },
    location: { search, replace: (to) => went.push(to), assign: (to) => went.push(to), reload: () => went.push('reload') },
    setTimeout: () => 0,
  };
  box.window = box;
  if (withZh) box.TERMINUS_ZH = zh();
  vm.runInNewContext(read('assets/i18n.js'), box);
  return { i18n: box.i18n, document, storage, written, classes, went };
}

export function useLang(lang) {
  globalThis.i18n = loadI18n({ stored: lang }).i18n;
}
