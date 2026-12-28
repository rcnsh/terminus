import { isBeta, STABLE_ORIGIN } from '../origin.ts';
import type { Env } from '../types.ts';

export const SITEMAP_PAGES = ['/', '/privacy/', '/privacy/zh/', '/privacy/policy/', '/privacy/policy/zh/', '/status/', '/docs'];

export const SITEMAP = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${SITEMAP_PAGES.map((p) => `  <url><loc>${STABLE_ORIGIN}${p}</loc></url>`).join('\n')}
</urlset>
`;

export function robotsTxt(env: Env): string {
  if (isBeta(env)) return 'User-agent: *\nDisallow: /\n';
  return [
    'User-agent: *',
    'Allow: /',
    'Allow: /api/openapi.json',
    'Allow: /api/status.json',
    'Disallow: /api/',
    'Disallow: /auth/',
    'Disallow: /admin',
    'Disallow: /pair',
    'Disallow: /download/',
    '',
    `Sitemap: ${STABLE_ORIGIN}/sitemap.xml`,
    '',
  ].join('\n');
}

export function llmsTxt(origin: string): string {
  return `# terminus

> terminus tells NUS students which internal shuttle bus to catch, from which stop, and when to leave for their next class (or whether walking is faster). It reads their NUSMods timetable and NUS's live shuttle feed. It's a free, independent student project, not affiliated with NUS.

Arrivals are ready to show: each row of a stop's board has the time in words in \`eta\` (such as \`4 min\`) and where the bus goes in \`toText\`. Every time has a \`quality\`: \`live\` from NUS's feed, \`scheduled\` (an estimate from how often the bus runs, when the feed has no live time) and so on. Don't present an estimate as live.

Many NUS stops come in pairs on opposite sides of the road, a few metres apart (\`KR-MRT\` and \`KR-MRT-OPP\`); others have one side. \`/api/campus\` gives each stop's \`opposite\` and the order each service calls at them, and each side has its own board.

## Using the API

- Arrivals, buses and campus data need an API key. A person signs in at ${origin}/account, creates one under API keys, and gives it to you. Only they can create one. Send it in the \`x-api-key\` header or as a bearer token.
- Each key may make 60 requests a minute. Arrivals are cached 15 s per stop and live buses 5 s per service, so asking more often gets the same answer. Please don't poll many stops in bulk: every miss reaches NUS's own feed.
- Stops are codes such as \`COM3\`, \`UTOWN\` and \`KR-MRT\`; \`/api/campus\` lists them all, with their names and services.

## Endpoints

- [GET /api/arrivals?stop=COM3](${origin}/docs#/operations/getArrivals): every service's next buses at one stop
- [GET /api/buses?svc=D2](${origin}/docs#/operations/getBuses): one service's live buses for a map, each at a stop or between two
- [GET /api/line?svc=D1&stop=YIH](${origin}/docs#/operations/getLine): one service's stops in order, its buses on them, and its next bus at one stop
- [GET /api/lines](${origin}/docs#/operations/getLines): how many buses are out on every service
- [GET /api/campus](${origin}/docs#/operations/getCampus): stops, route lines and colours, and destinations to search
- [GET /api/status.json](${origin}/api/status.json): whether NUS's feed is working, without a key

## Reference

- [OpenAPI 3.1 spec](${origin}/api/openapi.json): every endpoint, parameter and answer, with examples
- [API docs](${origin}/docs): the same spec, rendered (needs JavaScript)
- [Status](${origin}/status/): the feed's health and past outages
- [Privacy](${origin}/privacy/): what's stored, and how to delete it
`;
}
