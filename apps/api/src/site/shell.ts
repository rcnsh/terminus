import type { Env } from '../types.ts';
import { matchesEtag, withSecurityHeaders } from '../http.ts';

export const SHELL_HEADER = 'x-terminus-shell';
const APP = '/app/';

const hex = async (text: string): Promise<string> => {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
  return Array.from(digest.slice(0, 8), (b) => b.toString(16).padStart(2, '0')).join('');
};

const pageHeaders = (): string =>
  JSON.stringify([...withSecurityHeaders(new Response('', { headers: { 'content-type': 'text/html' } }), APP).headers]);

let known: { hashes: string; id: Promise<string> } | null = null;

export function shellId(env: Env): Promise<string> | null {
  const hashes = env.SHELL_HASHES;
  if (!hashes) return null;
  if (known?.hashes !== hashes) known = { hashes, id: hex(hashes + pageHeaders()) };
  return known.id;
}

export async function markShell(res: Response, path: string, env: Env): Promise<Response> {
  const id = path === APP && res.ok ? await shellId(env) : null;
  if (!id) return res;
  const out = new Response(res.body, res);
  out.headers.set(SHELL_HEADER, id);
  return out;
}

export async function serviceWorker(req: Request, assets: Fetcher, env: Env): Promise<Response> {
  const res = await assets.fetch(new Request(req.url, { method: req.method }));
  const id = await shellId(env);
  if (!res.ok || !id) return res;
  const headers = new Headers(res.headers);
  headers.delete('content-length');
  headers.set('cache-control', 'public, max-age=0, must-revalidate');
  const asset = res.headers.get('etag')?.replace(/^W\//, '').replaceAll('"', '');
  if (asset) {
    const etag = `"${asset}-${id}"`;
    headers.set('etag', etag);
    if (matchesEtag(req, etag)) {
      await res.body?.cancel();
      headers.delete('content-type');
      return new Response(null, { status: 304, headers });
    }
  } else headers.delete('etag');
  if (req.method === 'HEAD') return new Response(null, { headers });
  const shell = JSON.stringify({ id, hashes: env.SHELL_HASHES?.split(' ') });
  return new Response(`self.terminusShell = ${shell};\n${await res.text()}`, { headers });
}
