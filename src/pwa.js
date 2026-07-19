// PWA-by-default: every hosted site gets a web-app manifest, a generated
// icon (deterministic per-app color + initial), and the install/mobile tags
// injected into its HTML — so "Add to Home Screen" gives a clean full-screen
// app with zero effort from the builder. Anything the site provides itself
// (own manifest link, own icons, own viewport) is respected and not injected.

import { encodePng } from './png.js';

// 5x7 bitmap glyphs (rows, bit 4 = leftmost pixel) for a-z and 0-9 — enough
// to render a slug's initial on the default icon.
const FONT = {
  a: [0x0e, 0x11, 0x11, 0x1f, 0x11, 0x11, 0x11],
  b: [0x1e, 0x11, 0x11, 0x1e, 0x11, 0x11, 0x1e],
  c: [0x0e, 0x11, 0x10, 0x10, 0x10, 0x11, 0x0e],
  d: [0x1e, 0x11, 0x11, 0x11, 0x11, 0x11, 0x1e],
  e: [0x1f, 0x10, 0x10, 0x1e, 0x10, 0x10, 0x1f],
  f: [0x1f, 0x10, 0x10, 0x1e, 0x10, 0x10, 0x10],
  g: [0x0e, 0x11, 0x10, 0x17, 0x11, 0x11, 0x0f],
  h: [0x11, 0x11, 0x11, 0x1f, 0x11, 0x11, 0x11],
  i: [0x0e, 0x04, 0x04, 0x04, 0x04, 0x04, 0x0e],
  j: [0x07, 0x02, 0x02, 0x02, 0x02, 0x12, 0x0c],
  k: [0x11, 0x12, 0x14, 0x18, 0x14, 0x12, 0x11],
  l: [0x10, 0x10, 0x10, 0x10, 0x10, 0x10, 0x1f],
  m: [0x11, 0x1b, 0x15, 0x15, 0x11, 0x11, 0x11],
  n: [0x11, 0x19, 0x15, 0x13, 0x11, 0x11, 0x11],
  o: [0x0e, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0e],
  p: [0x1e, 0x11, 0x11, 0x1e, 0x10, 0x10, 0x10],
  q: [0x0e, 0x11, 0x11, 0x11, 0x15, 0x12, 0x0d],
  r: [0x1e, 0x11, 0x11, 0x1e, 0x14, 0x12, 0x11],
  s: [0x0f, 0x10, 0x10, 0x0e, 0x01, 0x01, 0x1e],
  t: [0x1f, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04],
  u: [0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0e],
  v: [0x11, 0x11, 0x11, 0x11, 0x0a, 0x0a, 0x04],
  w: [0x11, 0x11, 0x11, 0x15, 0x15, 0x1b, 0x11],
  x: [0x11, 0x11, 0x0a, 0x04, 0x0a, 0x11, 0x11],
  y: [0x11, 0x11, 0x0a, 0x04, 0x04, 0x04, 0x04],
  z: [0x1f, 0x01, 0x02, 0x04, 0x08, 0x10, 0x1f],
  0: [0x0e, 0x11, 0x13, 0x15, 0x19, 0x11, 0x0e],
  1: [0x04, 0x0c, 0x04, 0x04, 0x04, 0x04, 0x0e],
  2: [0x0e, 0x11, 0x01, 0x06, 0x08, 0x10, 0x1f],
  3: [0x1f, 0x02, 0x04, 0x02, 0x01, 0x11, 0x0e],
  4: [0x02, 0x06, 0x0a, 0x12, 0x1f, 0x02, 0x02],
  5: [0x1f, 0x10, 0x1e, 0x01, 0x01, 0x11, 0x0e],
  6: [0x06, 0x08, 0x10, 0x1e, 0x11, 0x11, 0x0e],
  7: [0x1f, 0x01, 0x02, 0x04, 0x08, 0x08, 0x08],
  8: [0x0e, 0x11, 0x11, 0x0e, 0x11, 0x11, 0x0e],
  9: [0x0e, 0x11, 0x11, 0x0f, 0x01, 0x02, 0x0c],
};

// Deterministic, pleasant per-app color from the slug.
export function slugColor(slug) {
  let hash = 0;
  for (const ch of slug) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  const h = hash % 360;
  const [r, g, b] = hslToRgb(h / 360, 0.62, 0.48);
  return { hex: `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`, r, g, b };
}

function hslToRgb(h, s, l) {
  const f = (n) => {
    const k = (n + h * 12) % 12;
    const a = s * Math.min(l, 1 - l);
    return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
  };
  return [f(0), f(8), f(4)];
}

const iconCache = new Map();

// Full-bleed square icon: solid app color + the app's initial. iOS rounds the
// corners itself and Android maskable-crops, so full-bleed is the safe shape.
export function renderIcon(slug, size) {
  const cacheKey = `${slug}:${size}`;
  if (iconCache.has(cacheKey)) return iconCache.get(cacheKey);

  const { r, g, b } = slugColor(slug);
  const rgba = Buffer.alloc(size * size * 4);
  for (let i = 0; i < size * size; i++) {
    rgba[i * 4] = r;
    rgba[i * 4 + 1] = g;
    rgba[i * 4 + 2] = b;
    rgba[i * 4 + 3] = 255;
  }

  const glyph = FONT[slug[0]] ?? FONT.p;
  // Glyph height ≈ 48% of the icon (inside the maskable safe zone).
  const unit = Math.max(1, Math.floor((size * 0.48) / 7));
  const gw = 5 * unit;
  const gh = 7 * unit;
  const x0 = Math.floor((size - gw) / 2);
  const y0 = Math.floor((size - gh) / 2);
  for (let row = 0; row < 7; row++) {
    for (let col = 0; col < 5; col++) {
      if (!(glyph[row] & (1 << (4 - col)))) continue;
      for (let dy = 0; dy < unit; dy++) {
        for (let dx = 0; dx < unit; dx++) {
          const idx = ((y0 + row * unit + dy) * size + x0 + col * unit + dx) * 4;
          rgba[idx] = 255;
          rgba[idx + 1] = 255;
          rgba[idx + 2] = 255;
        }
      }
    }
  }

  const png = encodePng(size, size, rgba);
  if (iconCache.size > 500) iconCache.clear();
  iconCache.set(cacheKey, png);
  return png;
}

// The auto-served manifest. basePath is '' in host mode, '/s/<slug>' in
// path mode, so start_url/scope/icons are correct for the running environment.
export function buildManifest(slug, title, basePath, themeHex) {
  const name = (title || slug).slice(0, 45);
  return {
    name,
    short_name: name.length <= 12 ? name : slug.split('-')[0].slice(0, 12),
    start_url: `${basePath}/`,
    scope: `${basePath}/`,
    display: 'standalone',
    background_color: themeHex,
    theme_color: themeHex,
    icons: [
      { src: `${basePath}/__icon-192.png`, sizes: '192x192', type: 'image/png', purpose: 'any maskable' },
      { src: `${basePath}/__icon-512.png`, sizes: '512x512', type: 'image/png', purpose: 'any maskable' },
    ],
  };
}

export function extractTitle(files) {
  const index = files['index.html'];
  if (!index || index.t !== 'text') return null;
  const m = /<title>([^<]{1,80})<\/title>/i.exec(index.c);
  return m ? m[1].trim() : null;
}

// Inject install/mobile tags into served HTML — each one only when the page
// doesn't already provide its own.
export function injectPwaTags(html, basePath, themeHex) {
  const tags = [];
  if (!/rel=["']?manifest/i.test(html)) {
    tags.push(`<link rel="manifest" href="${basePath}/__manifest.json">`);
  }
  if (!/name=["']?viewport/i.test(html)) {
    tags.push('<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">');
  }
  if (!/name=["']?theme-color/i.test(html)) {
    tags.push(`<meta name="theme-color" content="${themeHex}">`);
  }
  if (!/rel=["']?apple-touch-icon/i.test(html)) {
    tags.push(`<link rel="apple-touch-icon" href="${basePath}/__icon-180.png">`);
  }
  if (!/name=["']?(apple-)?mobile-web-app-capable/i.test(html)) {
    tags.push('<meta name="mobile-web-app-capable" content="yes">');
    tags.push('<meta name="apple-mobile-web-app-capable" content="yes">');
    tags.push('<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">');
  }
  if (!tags.length) return html;
  const block = `\n${tags.join('\n')}\n`;
  const headIdx = html.search(/<head[^>]*>/i);
  if (headIdx !== -1) {
    const insertAt = html.indexOf('>', headIdx) + 1;
    return html.slice(0, insertAt) + block + html.slice(insertAt);
  }
  // No <head>: prepend so the tags still apply.
  return block + html;
}
