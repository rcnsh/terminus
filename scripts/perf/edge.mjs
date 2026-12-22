import { createHash } from 'node:crypto';
import { brotliCompressSync, constants, gzipSync, zstdCompressSync } from 'node:zlib';

const COMPRESSED_TYPES = new Set([
  'text/html',
  'text/plain',
  'text/css',
  'text/markdown',
  'text/javascript',
  'application/javascript',
  'application/json',
  'application/manifest+json',
  'application/xml',
  'application/x-protobuf',
  'application/wasm',
  'image/svg+xml',
  'image/x-icon',
]);
const SMALLEST_COMPRESSED_BYTES = 50;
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

function withAssetHeaders({ path, headers, body, rules }) {
  const cacheControl = headers['cache-control'];
  const fromAssets = !cacheControl || cacheControl === 'private, no-cache';
  if (headers.etag || !fromAssets) return headers;
  return { ...headers, etag: `"${digest(body)}"`, 'cache-control': cacheControl ?? cacheControlFor(path, rules) };
}

export function atEdge({ method, path, requestHeaders, status, headers, body, rules = [] }) {
  if (status !== 200) return { status, headers, body };
  const out = method === 'GET' ? withAssetHeaders({ path, headers, body, rules }) : { ...headers };
  if (method === 'GET' && out.etag !== headers.etag && sameEtag(requestHeaders['if-none-match'], out.etag)) {
    const { 'content-type': _type, 'content-length': _length, ...kept } = out;
    return { status: 304, headers: kept, body: Buffer.alloc(0) };
  }
  const type = (headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
  const encoding = encodingFor(requestHeaders['accept-encoding']);
  if (!encoding || headers['content-encoding'] || !COMPRESSED_TYPES.has(type) || body.length < SMALLEST_COMPRESSED_BYTES)
    return { status, headers: out, body };
  if (out.etag && !out.etag.startsWith('W/')) out.etag = `W/${out.etag}`;
  const vary = [out.vary, 'accept-encoding'].filter(Boolean).join(', ');
  return { status, headers: { ...out, 'content-encoding': encoding, vary }, body: compress(body, encoding) };
}
