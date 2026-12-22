import { timedFetch } from './http.ts';

const TRACE_URL = 'https://www.cloudflare.com/cdn-cgi/trace';

export const PROBE_PING = '/probe/ping';
export const PROBE_WHERE = '/probe/where';

export async function runningColo(): Promise<string | null> {
  try {
    const res = await timedFetch('trace', TRACE_URL, {});
    return res.ok ? (/^colo=([A-Z]{3})$/m.exec(await res.text())?.[1] ?? null) : null;
  } catch {
    return null;
  }
}

export function probeAnswer(req: Request): Response | Promise<Response> | null {
  const { pathname } = new URL(req.url);
  if (pathname === PROBE_PING) return new Response(null, { status: 204 });
  if (pathname === PROBE_WHERE) return runningColo().then((colo) => Response.json({ colo }));
  return null;
}
