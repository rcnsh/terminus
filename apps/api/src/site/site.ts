import type { Env } from '../types.ts';
import { lang } from '../i18n.ts';
import { isBeta } from '../origin.ts';

export function appSiteAssociation(env: Env): Record<string, unknown> | null {
  const team = env.APPLE_TEAM_ID?.trim();
  if (!team) return null;
  const appID = `${team}.sh.rcn.terminus${isBeta(env) ? '.beta' : ''}`;
  return {
    applinks: {
      details: [
        {
          appIDs: [appID],
          components: [
            { '/': '/pair', comment: 'pairing links' },
            { '/': '/pair/', comment: 'pairing links' },
          ],
        },
      ],
    },
  };
}

export const mailName = (env: Env): string => (isBeta(env) ? 'terminus beta' : 'terminus');

const CHINESE = '</assets/zh.js>; rel=preload; as=script';

export function preloadChinese(res: Response): Response {
  if (lang() !== 'zh' || res.status !== 200 || !(res.headers.get('content-type') ?? '').startsWith('text/html')) return res;
  const out = new Response(res.body, res);
  out.headers.append('link', CHINESE);
  return out;
}

export function markBeta(res: Response, env: Env): Response {
  if (!isBeta(env) || !(res.headers.get('content-type') ?? '').startsWith('text/html')) return res;
  const marked = new HTMLRewriter()
    .on('html', { element: (e) => void e.setAttribute('data-site', 'beta') })
    .on('.wordmark', { element: (e) => void e.after('<span class="beta-tag">beta</span>', { html: true }) })
    .transform(res);
  const out = new Response(marked.body, marked);
  out.headers.set('x-robots-tag', 'noindex');
  return out;
}
