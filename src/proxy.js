// The secrets / API proxy: a public per-resource path (/p/:id/<path>) that
// forwards requests to a configured upstream with secret headers injected
// server-side, so shipped client-side apps never contain the secret.

import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { ApiError, badRequest } from './errors.js';

// Client headers worth passing through. Everything else — cookies, auth,
// host, connection state — stays on our side by construction.
const FORWARD_REQUEST_HEADERS = ['content-type', 'accept', 'accept-language', 'user-agent'];
const FORWARD_RESPONSE_HEADERS = ['content-type', 'cache-control', 'etag'];

function isPrivateAddress(addr) {
  if (addr.includes(':')) {
    // IPv6: loopback, link-local, unique-local, v4-mapped private.
    const a = addr.toLowerCase();
    return a === '::1' || a === '::' || a.startsWith('fe80:') || a.startsWith('fc') || a.startsWith('fd')
      || (a.startsWith('::ffff:') && isPrivateAddress(a.slice(7)));
  }
  const [o1, o2] = addr.split('.').map(Number);
  return o1 === 10 || o1 === 127 || o1 === 0
    || (o1 === 172 && o2 >= 16 && o2 <= 31)
    || (o1 === 192 && o2 === 168)
    || (o1 === 169 && o2 === 254)
    || (o1 === 100 && o2 >= 64 && o2 <= 127);
}

// Validate a proxy target at configuration time. Returns the normalized
// origin string or throws a prompt-shaped error.
export async function validateTarget(target, config, baseUrl) {
  let url;
  try {
    url = new URL(target);
  } catch {
    throw badRequest(baseUrl, `"${target}" is not a valid URL. The proxy target must be an absolute base URL like "https://api.example.com".`);
  }
  if (!['http:', 'https:'].includes(url.protocol)) {
    throw badRequest(baseUrl, `Proxy targets must be http(s), got "${url.protocol}".`);
  }
  if (!config.proxyAllowPrivateTargets) {
    const host = url.hostname;
    const addrs = isIP(host) ? [{ address: host }] : await lookup(host, { all: true }).catch(() => []);
    if (addrs.length === 0) {
      throw badRequest(baseUrl, `The proxy target host "${host}" does not resolve. Check the URL and retry.`);
    }
    if (addrs.some((a) => isPrivateAddress(a.address))) {
      throw badRequest(baseUrl, `The proxy target "${host}" resolves to a private or loopback address, which this server refuses to proxy to. Point the proxy at a public API host.`);
    }
  }
  return url.origin + url.pathname.replace(/\/+$/, '');
}

// Forward one public request through a configured proxy resource.
export async function forward(req, res, resource, subPath, query, body, config, baseUrl) {
  if (!resource.proxy_target) {
    throw new ApiError(409, 'proxy_not_configured',
      `This proxy has no upstream configured yet. Its owner configures it with PUT ${baseUrl}/v1/proxy/${resource.resource_id} ` +
      `{"target":"https://api.example.com","headers":{"Authorization":"Bearer sk-..."}} (authenticated with the proxy's API key).`);
  }

  const origins = resource.proxy_origins ? JSON.parse(resource.proxy_origins) : null;
  if (origins && origins.length) {
    const origin = req.headers.origin || '';
    if (!origins.includes(origin)) {
      throw new ApiError(403, 'origin_not_allowed',
        `This proxy only accepts browser requests from: ${origins.join(', ')}. ` +
        `The proxy's owner can change the allow-list with PUT ${baseUrl}/v1/proxy/${resource.resource_id} {"allowed_origins":[...]}.`);
    }
  }

  const target = `${resource.proxy_target}${subPath ? `/${subPath}` : ''}${query ? `?${query}` : ''}`;
  const headers = {};
  for (const name of FORWARD_REQUEST_HEADERS) {
    if (req.headers[name]) headers[name] = req.headers[name];
  }
  Object.assign(headers, JSON.parse(resource.proxy_headers || '{}'));

  let upstream;
  try {
    upstream = await fetch(target, {
      method: req.method,
      headers,
      body: ['GET', 'HEAD'].includes(req.method) ? undefined : body,
      redirect: 'manual',
      signal: AbortSignal.timeout(config.proxyTimeoutMs),
    });
  } catch (err) {
    throw new ApiError(502, 'upstream_unreachable',
      `The upstream API behind this proxy did not respond (${err.cause?.code ?? err.name}). ` +
      `This is not a problem with your request — retry shortly, or the proxy's owner can check the target with GET ${baseUrl}/v1/proxy/${resource.resource_id}.`);
  }

  const buf = Buffer.from(await upstream.arrayBuffer());
  if (buf.length > config.proxyMaxResponseBytes) {
    throw new ApiError(502, 'upstream_too_large',
      `The upstream response was ${buf.length} bytes; this proxy passes through at most ${config.proxyMaxResponseBytes} bytes. ` +
      `Request less data per call (pagination, filters). Limits: ${baseUrl}/llms.txt.`);
  }
  const outHeaders = {};
  for (const name of FORWARD_RESPONSE_HEADERS) {
    const v = upstream.headers.get(name);
    if (v) outHeaders[name] = v;
  }
  res.writeHead(upstream.status, outHeaders);
  res.end(buf);
}

// Redact secrets for GET /v1/proxy/:id — names visible, values last-4 only.
export function redactHeaders(headersJson) {
  const out = {};
  for (const [name, value] of Object.entries(JSON.parse(headersJson || '{}'))) {
    out[name] = `••••${String(value).slice(-4)}`;
  }
  return out;
}
