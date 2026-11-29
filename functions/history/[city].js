/**
 * GET /history/<city-slug>  (e.g. /history/birmingham-uk)
 *
 * One indexable page per city: serves history.html with the city's own title,
 * description, canonical URL and h1, plus the climate sentence, records cards
 * and typical-year table rendered into the HTML, so search engines see them
 * without running JavaScript. The page's scripts then run as on history.html;
 * js/config.js picks the city from the URL.
 *
 * Cities come from js/config.js (one-line `{ name: '…', lat: …, lon: … }`
 * entries, the same format warm-cache.sh relies on). Slugs and all summary
 * text come from js/city-summary.js, shared with the browser.
 * Data comes from the /api/climate and /api/normals handlers (KV-cached,
 * preloaded by warm-cache.sh), /api/enso for the current El Niño / La Niña
 * phase, and the static data/enso-cities.json. If either fails, the page is served without
 * that part and the browser fills it in.
 */

import '../../js/city-summary.js';
import { onRequestGet as climateGet } from '../api/climate.js';
import { onRequestGet as normalsGet } from '../api/normals.js';
import { onRequestGet as ensoGet } from '../api/enso.js';

const CS = globalThis.CitySummary;
const ORIGIN = 'https://climalens.org';

export async function onRequestGet(context) {
  const { params, env, request, waitUntil } = context;

  const cities = await loadCities(env, request);
  const city = cities.find(c => CS.citySlug(c.name) === params.city);
  if (!city) return new Response('Not found', { status: 404, headers: { 'Content-Type': 'text/plain' } });

  const api = (handler, path) => handler({
    request: new Request(new URL(`${path}?lat=${city.lat}&lon=${city.lon}`, request.url)),
    env, waitUntil,
  }).then(r => (r.ok ? r.json() : null)).catch(() => null);

  const [page, climate, normals, ensoCities, enso] = await Promise.all([
    env.ASSETS.fetch(new URL('/history', request.url)),
    api(climateGet, '/api/climate'),
    api(normalsGet, '/api/normals'),
    env.ASSETS.fetch(new URL('/data/enso-cities.json', request.url))
      .then(r => (r.ok ? r.json() : null)).catch(() => null),
    ensoGet({ env, waitUntil }).then(r => (r.ok ? r.json() : null)).catch(() => null),
  ]);
  if (!page.ok) return page;

  const name = city.name;
  const url = `${ORIGIN}/history/${params.city}`;
  const title = `${name} Climate Trends Since 1981 | ClimaLens`;
  const desc = `Climate change in ${name} since 1981: the warming trend, warmest years, ` +
    'record hot, cold, wet, snowy and windy days, and a typical year month by month.';
  const sentence = climate && !climate.error ? CS.climateSentence(name, climate) : null;
  const hasYear = normals && !normals.error && normals.extremes;

  const attr = (a, v) => ({ element: el => el.setAttribute(a, v) });
  const text = v => ({ element: el => el.setInnerContent(v) });
  const html = v => ({ element: el => el.setInnerContent(v, { html: true }) });

  let rw = new HTMLRewriter()
    .on('title', text(title))
    .on('meta[name="description"]', attr('content', desc))
    .on('meta[property="og:title"]', attr('content', title))
    .on('meta[property="og:description"]', attr('content', desc))
    .on('meta[property="og:url"]', attr('content', url))
    .on('meta[name="twitter:title"]', attr('content', title))
    .on('meta[name="twitter:description"]', attr('content', desc))
    .on('link[rel="canonical"]', attr('href', url))
    .on('h1.page-title', text(`History: climate in ${name}`))
    .on('#climateSectionTitle', text(`${name} — Climate Trends`))
    .on('#locationSelectLabel', text(name));
  if (sentence) rw = rw.on('#climateDesc', html(sentence));
  const ensoText = ensoCities && enso && enso.oni && CS.ensoNowSentence(name, ensoCities[name], enso.oni.value);
  if (ensoText) {
    rw = rw
      .on('#cityEnsoText', html(ensoText))
      .on('#cityEnso', { element: el => el.removeAttribute('hidden') });
  }
  if (hasYear) {
    rw = rw
      .on('#extremesRow', html(CS.extremesHTML(normals)))
      .on('#normalsTable', html(CS.normalsTableHTML(normals)))
      .on('#normalsTitle', html(CS.normalsTitle(name)))
      .on('#normalsSub', text(CS.normalsSub(normals)))
      .on('#cityYear', { element: el => el.removeAttribute('hidden') });
  }

  const res = rw.transform(page);
  const headers = new Headers(res.headers);
  headers.set('Content-Type', 'text/html; charset=utf-8');
  headers.set('Cache-Control', 'public, max-age=3600');
  return new Response(res.body, { status: 200, headers });
}

async function loadCities(env, request) {
  const res = await env.ASSETS.fetch(new URL('/js/config.js', request.url));
  const src = await res.text();
  const re = /\{\s*name:\s*'([^']+)',\s*lat:\s*(-?[\d.]+),\s*lon:\s*(-?[\d.]+)/g;
  const out = [];
  let m;
  while ((m = re.exec(src))) out.push({ name: m[1], lat: +m[2], lon: +m[3] });
  return out;
}
