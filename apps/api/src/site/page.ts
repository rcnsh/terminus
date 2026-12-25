import type { Env } from '../types.ts';
import { matchesEtag, pageHeaders, shortDigest } from '../http.ts';
import { timed } from '../timing.ts';

const COUNTER = 'https://static.cloudflareinsights.com/beacon.min.js';
const NOT_COUNTED = ['/admin', '/auth/', '/pair'];
const TOKEN = /^[0-9a-f]{32}$/;

export function visitCounter(env: Env, path: string): string {
  const token = env.WEB_ANALYTICS_TOKEN ?? '';
  if (!TOKEN.test(token) || NOT_COUNTED.some((p) => path.startsWith(p))) return '';
  return `<script type="module" src="${COUNTER}" data-cf-beacon='{"token": "${token}"}'></script>\n`;
}

export function withCounter(html: string, counter: string): string {
  const end = html.lastIndexOf('</body>');
  return end < 0 ? html : html.slice(0, end) + counter + html.slice(end);
}

export const isPage = (res: Response): boolean => res.ok && (res.headers.get('content-type') ?? '').startsWith('text/html');

export function wholeFile(req: Request): Request {
  return new Request(req.url, { method: req.method, redirect: 'manual', headers: { accept: req.headers.get('accept') ?? 'text/html' } });
}

export async function filledPage(
  req: Request,
  file: Response,
  { madeFrom, fill }: { madeFrom: unknown[]; fill: ((html: string) => string) | null },
): Promise<Response> {
  const headers = new Headers(file.headers);
  const fileEtag = file.headers.get('etag');
  for (const h of ['etag', 'last-modified', 'content-length']) headers.delete(h);
  if (fileEtag) {
    const etag = `W/"${await shortDigest(JSON.stringify([fileEtag, pageHeaders(new URL(req.url).pathname), ...madeFrom]))}"`;
    headers.set('etag', etag);
    if (matchesEtag(req, etag.slice(2))) {
      await file.body?.cancel();
      headers.delete('content-type');
      return new Response(null, { status: 304, headers });
    }
  }
  if (req.method === 'HEAD') return new Response(null, { status: file.status, headers });
  const body = fill ? fill(await timed('assets', () => file.text())) : file.body;
  return new Response(body, { status: file.status, headers });
}

export async function sitePage(req: Request, assets: Fetcher, env: Env, shell: string | null): Promise<Response> {
  const { pathname: path, search } = new URL(req.url);
  const counter = visitCounter(env, path);
  const res = await assets.fetch(path.endsWith('/') ? wholeFile(req) : req);
  if (isPage(res)) return filledPage(req, res, { madeFrom: [counter, shell], fill: counter ? (html) => withCounter(html, counter) : null });
  if (res.status !== 404 || !(req.headers.get('accept') ?? '').includes('text/html')) return res;
  const page = await assets.fetch(wholeFile(new Request(new URL('/not-found/', req.url))));
  if (!page.ok) return res;
  return new Response(counter && !search ? withCounter(await page.text(), counter) : page.body, {
    status: 404,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      ...(search ? { 'referrer-policy': 'no-referrer' } : {}),
    },
  });
}
