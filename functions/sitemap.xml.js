/**
 * GET /sitemap.xml
 *
 * The site's pages plus one /history/<city> page per city in js/config.js,
 * so a new city is listed without editing a second list (it replaced a
 * static sitemap.xml). changefreq follows how often each page's data changes.
 */

import '../js/city-summary.js';

const ORIGIN = 'https://climalens.org';
const PAGES = [
  ['/',               'daily',   '1.0'],
  ['/history.html',   'daily',   '0.8'],
  ['/sea.html',       'daily',   '0.8'],
  ['/forest.html',    'yearly',  '0.6'],
  ['/footprint.html', 'daily',   '0.6'],
  ['/about.html',     'monthly', '0.4'],
];

export async function onRequestGet({ env, request }) {
  const src = await (await env.ASSETS.fetch(new URL('/js/config.js', request.url))).text();
  const names = [...src.matchAll(/\{\s*name:\s*'([^']+)',\s*lat:/g)].map(m => m[1]);
  if (!names.length) return new Response('No cities found in js/config.js', { status: 503 });

  const url = (loc, freq, prio) =>
    `  <url>\n    <loc>${ORIGIN}${loc}</loc>\n    <changefreq>${freq}</changefreq>\n    <priority>${prio}</priority>\n  </url>`;
  const body = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...PAGES.map(p => url(...p)),
    ...names.map(n => url(`/history/${globalThis.CitySummary.citySlug(n)}`, 'monthly', '0.5')),
    '</urlset>',
    '',
  ].join('\n');

  return new Response(body, {
    headers: { 'Content-Type': 'application/xml; charset=utf-8', 'Cache-Control': 'public, max-age=86400' },
  });
}
