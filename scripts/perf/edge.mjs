import { createHash } from 'node:crypto';
import { brotliCompressSync, constants, gzipSync, zstdCompressSync } from 'node:zlib';

const COMPRESSED_TYPES = new Set([
  'text/html',
  'text/richtext',
  'text/plain',
  'text/css',
  'text/x-script',
  'text/x-component',
  'text/x-java-source',
  'text/x-markdown',
  'application/javascript',
  'application/x-javascript',
  'text/javascript',
  'text/js',
  'image/x-icon',
  'image/vnd.microsoft.icon',
  'application/x-perl',
  'application/x-httpd-cgi',
  'text/xml',
  'application/xml',
  'application/rss+xml',
  'application/vnd.api+json',
  'application/x-protobuf',
  'application/json',
  'multipart/bag',
  'multipart/mixed',
  'application/xhtml+xml',
  'font/ttf',
  'font/otf',
  'font/x-woff',
  'image/svg+xml',
  'application/vnd.ms-fontobject',
  'application/ttf',
  'application/x-ttf',
  'application/otf',
  'application/x-otf',
  'application/truetype',
  'application/opentype',
  'application/x-opentype',
  'application/font-woff',
  'application/eot',
  'application/font',
  'application/font-sfnt',
  'application/wasm',
  'application/javascript-binast',
  'application/manifest+json',
  'application/ld+json',
  'application/graphql+json',
  'application/geo+json',
]);
const UNTYPED = 'application/octet-stream';
const ASSET_TYPES = {
  ico: 'image/vnd.microsoft.icon',
  txt: 'text/plain; charset=utf-8',
  webmanifest: 'application/manifest+json',
};
const SMALLEST_COMPRESSED_BYTES = { zstd: 50, br: 50, gzip: 48 };
const COMPRESSED_STATUSES = new Set([200, 403, 404]);
const ASSET_CACHE_CONTROL = 'public, max-age=0, must-revalidate';

const ENCODERS = {
  zstd: (body) => zstdCompressSync(body),
  br: (body) => brotliCompressSync(body, { params: { [constants.BROTLI_PARAM_QUALITY]: 4 } }),
  gzip: (body) => gzipSync(body),
};

const digest = (body) => createHash('sha256').update(body).digest('hex').slice(0, 32);

export function encodingFor(acceptEncoding) {
  const accepted = new Set((acceptEncoding ?? '').split(',').map((part) => part.trim().split(';')[0].toLowerCase()));
  return Object.keys(ENCODERS).find((name) => accepted.has(name)) ?? null;
}

const compressed = new Map();
function compress(body, encoding) {
  const key = `${encoding} ${digest(body)}`;
  if (!compressed.has(key)) compressed.set(key, ENCODERS[encoding](body));
  return compressed.get(key);
}

export function parseHeaderRules(text) {
  const rules = [];
  for (const line of text.split('\n')) {
    if (!line.trim() || line.startsWith('#')) continue;
    if (/^\s/.test(line)) {
      const colon = line.indexOf(':');
      rules.at(-1).headers[line.slice(0, colon).trim().toLowerCase()] = line.slice(colon + 1).trim();
    } else rules.push({ path: line.trim(), headers: {} });
  }
  return rules;
}

const matches = (rule, path) => {
  const star = rule.path.indexOf('*');
  return star < 0 ? rule.path === path : path.startsWith(rule.path.slice(0, star)) && path.endsWith(rule.path.slice(star + 1));
};

export function cacheControlFor(path, rules) {
  return rules.find((rule) => rule.headers['cache-control'] && matches(rule, path))?.headers['cache-control'] ?? ASSET_CACHE_CONTROL;
}

const sameEtag = (ifNoneMatch, etag) => (ifNoneMatch ?? '').split(',').some((tag) => tag.trim().replace(/^W\//, '') === etag);

const VISIT_COUNTER = 'https://static.cloudflareinsights.com/beacon.min.js';

const typeOf = (headers) => (headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();

function withAssetHeaders({ path, headers, body, rules }) {
  const cacheControl = headers['cache-control'];
  const fromAssets = !cacheControl || cacheControl === 'private, no-cache';
  const { etag = fromAssets ? `"${digest(body)}"` : undefined, ...rest } = headers;
  if (fromAssets) {
    rest['cache-control'] = cacheControl ?? cacheControlFor(path, rules);
    if (headers['content-type'] === UNTYPED) rest['content-type'] = ASSET_TYPES[path.split('.').pop()] ?? UNTYPED;
  }
  const changedOnTheWay = typeOf(headers) === 'text/html' && !body.includes(VISIT_COUNTER);
  return etag && !changedOnTheWay ? { ...rest, etag } : rest;
}

export function atEdge({ method, path, requestHeaders, status, headers, body, rules = [] }) {
  if (!COMPRESSED_STATUSES.has(status)) return { status, headers, body };
  const out = method === 'GET' && status === 200 ? withAssetHeaders({ path, headers, body, rules }) : { ...headers };
  if (method === 'GET' && out.etag && out.etag !== headers.etag && sameEtag(requestHeaders['if-none-match'], out.etag)) {
    const { 'content-type': _type, 'content-length': _length, ...kept } = out;
    return { status: 304, headers: kept, body: Buffer.alloc(0) };
  }
  const encoding = encodingFor(requestHeaders['accept-encoding']);
  if (!encoding || headers['content-encoding'] || !COMPRESSED_TYPES.has(typeOf(out)) || body.length < SMALLEST_COMPRESSED_BYTES[encoding])
    return { status, headers: out, body };
  if (out.etag && !out.etag.startsWith('W/')) out.etag = `W/${out.etag}`;
  const vary = [out.vary, 'accept-encoding'].filter(Boolean).join(', ');
  return { status, headers: { ...out, 'content-encoding': encoding, vary }, body: compress(body, encoding) };
}
