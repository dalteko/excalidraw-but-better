// Minimal routing and body-parsing helpers over node:http. The whole API is
// small enough that a framework would add more surface than it removes.

import { badRequest, tooLarge } from './errors.js';

export class Router {
  constructor() {
    this.routes = [];
  }

  add(method, pattern, handler) {
    const names = [];
    const regex = new RegExp('^' + pattern
      .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      .replace(/\\\*/g, '(.*)')
      .replace(/:(\w+)/g, (_, name) => {
        names.push(name);
        return '([^/]+)';
      }) + '$');
    if (pattern.includes('*')) names.push('wildcard');
    this.routes.push({ method, regex, names, handler });
  }

  get(p, h) { this.add('GET', p, h); }
  post(p, h) { this.add('POST', p, h); }
  put(p, h) { this.add('PUT', p, h); }

  match(method, path) {
    for (const r of this.routes) {
      if (r.method !== method) continue;
      const m = r.regex.exec(path);
      if (!m) continue;
      const params = {};
      r.names.forEach((name, i) => { params[name] = decodeURIComponent(m[i + 1]); });
      return { handler: r.handler, params };
    }
    return null;
  }

  // True if the path exists under some other method (for 405-style hints).
  matchesAnyMethod(path) {
    return this.routes.some((r) => r.regex.test(path));
  }
}

export function readBody(req, maxBytes, baseUrl) {
  // Over-limit bodies are drained (so the client still receives the 413
  // instead of a connection reset) up to a hard abort threshold.
  const hardLimit = Math.max(maxBytes * 4, 32 * 1024 * 1024);
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let overLimit = false;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > hardLimit) {
        reject(tooLarge(baseUrl, `Request body exceeds the ${maxBytes} byte limit for this endpoint.`));
        req.destroy();
        return;
      }
      if (size > maxBytes) {
        overLimit = true;
        chunks.length = 0;
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (overLimit) reject(tooLarge(baseUrl, `Request body exceeds the ${maxBytes} byte limit for this endpoint.`));
      else resolve(Buffer.concat(chunks));
    });
    req.on('error', reject);
  });
}

export function parseJson(buf, baseUrl) {
  try {
    return JSON.parse(buf.toString('utf8'));
  } catch {
    throw badRequest(baseUrl, 'The request body is not valid JSON.');
  }
}

export function parseFormEncoded(buf) {
  const out = {};
  for (const [k, v] of new URLSearchParams(buf.toString('utf8'))) out[k] = v;
  return out;
}

export function sendJson(res, status, obj) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj, null, 2));
}

export function sendHtml(res, status, html, extraHeaders = {}) {
  res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', ...extraHeaders });
  res.end(html);
}

export function sendText(res, status, text, contentType = 'text/plain; charset=utf-8') {
  res.writeHead(status, { 'Content-Type': contentType });
  res.end(text);
}

export function clientIp(req) {
  const fwd = req.headers['x-forwarded-for'];
  if (fwd) return fwd.split(',')[0].trim();
  return req.socket.remoteAddress || 'unknown';
}

export function parseCookies(req) {
  const out = {};
  const header = req.headers.cookie;
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx > 0) out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
  }
  return out;
}

// Content negotiation: browsers ask for text/html; agents and curl get JSON.
export function wantsHtml(req) {
  return (req.headers.accept || '').includes('text/html');
}
