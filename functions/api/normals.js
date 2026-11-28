/**
 * GET /api/normals?lat=XX&lon=YY
 *
 * Fetches daily weather from NASA POWER (MERRA-2, AG community) for
 * 1981–last year. Monthly normals use 2000–last year and return
 * { high, low, rain, sun, wind, windGust, snow, uv, frostDays } — 12 values
 * each. The whole record gives `extremes` (history.html's records cards):
 * { hot, cold, rain, snow, wind } each { value, date: 'YYYYMMDD' } (snow = heaviest
 * one-day snowfall across the grid cell, not settled depth), snow null
 * if it never snowed. `period` gives both year ranges.
 *
 * Extremes are MERRA-2 grid-cell values (~50 km): local station records run
 * higher. wind is the strongest hourly mean (WS10M_MAX), not a gust; snow is
 * daily snowfall water (PRECSNO, mm) shown as ≈ cm of snow (1 mm ≈ 1 cm).
 *
 * sun is derived from ALLSKY_SFC_SW_DWN (solar radiation MJ/m²/day)
 * divided by 2.5 as an approximation of sunshine hours per month.
 * windGust is not available in NASA POWER and returns null for all months.
 *
 * KV binding: CLIMATE_CACHE · TTL: 90 days
 */

const UPSTREAM  = 'https://power.larc.nasa.gov/api/temporal/daily/point';
const CACHE_TTL = 60 * 60 * 24 * 90; // 90 days
const EXTREMES_FROM = 1981;
const NORMALS_FROM  = 2000;

export async function onRequestGet({ request, env, waitUntil }) {
  try {
    const url = new URL(request.url);
    const lat = url.searchParams.get('lat');
    const lon = url.searchParams.get('lon');
    if (!lat || !lon) return json({ error: 'lat and lon required' }, 400);

    const latN = parseFloat(lat).toFixed(4);
    const lonN = parseFloat(lon).toFixed(4);
    const cacheKey = `normals_v5_${latN}_${lonN}`;

    if (env.CLIMATE_CACHE) {
      const cached = await env.CLIMATE_CACHE.get(cacheKey);
      if (cached) return json(cached, 200, { 'X-Cache': 'HIT' });
    }

    const endYear = new Date().getFullYear() - 1;
    const query = `parameters=T2M_MAX,T2M_MIN,PRECTOTCORR,ALLSKY_SFC_SW_DWN,WS10M_MAX,PRECSNO,ALLSKY_SFC_UV_INDEX&community=AG&longitude=${lonN}&latitude=${latN}&start=${EXTREMES_FROM}0101&end=${endYear}1231&format=JSON`;

    const upstream = await fetch(`${UPSTREAM}?${query}`, {
      headers: { 'User-Agent': 'ClimaLens/1.0' },
    });
    const body = await upstream.text();

    if (!upstream.ok) {
      let reason = `HTTP ${upstream.status}`;
      try { reason = JSON.parse(body).errors?.[0] || reason; } catch { /* non-JSON */ }
      return json({ error: reason }, 503);
    }

    const raw = JSON.parse(body);
    if (raw.errors && raw.errors.length > 0) {
      return json({ error: raw.errors[0] }, 503);
    }

    const p    = raw.properties.parameter;
    const tmax = p.T2M_MAX;
    const tmin = p.T2M_MIN;
    const prec = p.PRECTOTCORR;
    const rad  = p.ALLSKY_SFC_SW_DWN;
    const wind = p.WS10M_MAX;
    const snow = p.PRECSNO;
    const uvi  = p.ALLSKY_SFC_UV_INDEX;

    // Daily-averaged-per-month accumulators (temperature, wind)
    const sumHigh = Array(12).fill(0), sumLow  = Array(12).fill(0);
    const sumWind = Array(12).fill(0);
    const count   = Array(12).fill(0);

    // Per year-month total accumulators (precipitation, radiation, snow)
    // and per year-month UV / frost day accumulators
    const ymPrec = {}, ymRad = {}, ymSnow = {}, ymUv = {}, ymFrost = {};

    // Records over the whole 1981– series
    const ext = { hot: null, cold: null, rain: null, snow: null, wind: null };
    const keep = (k, v, date, higher) => {
      if (v <= -998) return;
      if (!ext[k] || (higher ? v > ext[k].value : v < ext[k].value)) ext[k] = { value: v, date };
    };

    for (const dateKey of Object.keys(tmax)) {
      const mx = tmax[dateKey];
      keep('hot',  mx,              dateKey, true);
      keep('cold', tmin[dateKey],   dateKey, false);
      keep('rain', prec[dateKey],   dateKey, true);
      keep('snow', snow[dateKey],   dateKey, true);
      keep('wind', wind[dateKey],   dateKey, true);
      if (mx <= -998) continue;

      const yr = +dateKey.slice(0, 4);
      if (yr < NORMALS_FROM) continue;
      const mo = +dateKey.slice(4, 6) - 1; // 0–11
      const ym = yr * 12 + mo;

      sumHigh[mo] += mx;
      count[mo]++;

      const mn = tmin[dateKey];
      if (mn > -998) {
        sumLow[mo] += mn;
        if (mn < 0) ymFrost[ym] = (ymFrost[ym] || 0) + 1;
      }

      const ws = wind[dateKey];
      if (ws > -998) sumWind[mo] += ws;

      const uv = uvi[dateKey];
      if (uv > -998) ymUv[ym] = (ymUv[ym] || { sum: 0, n: 0 }), ymUv[ym].sum += uv, ymUv[ym].n++;

      ymPrec[ym] = (ymPrec[ym] || 0) + (prec[dateKey] > -998 ? prec[dateKey] : 0);
      ymRad[ym]  = (ymRad[ym]  || 0) + (rad[dateKey]  > -998 ? rad[dateKey]  : 0);
      ymSnow[ym] = (ymSnow[ym] || 0) + (snow[dateKey] > -998 ? snow[dateKey] : 0);
    }

    // Average monthly totals from year-month buckets
    const rainTot = Array(12).fill(0), radTot = Array(12).fill(0), snowTot = Array(12).fill(0);
    const uvAvg = Array(12).fill(0), uvCount = Array(12).fill(0);
    const frostAvg = Array(12).fill(0);
    const ymCount = Array(12).fill(0);
    for (const ym in ymPrec) {
      const mo = ym % 12;
      rainTot[mo]  += ymPrec[ym];
      radTot[mo]   += ymRad[ym]   || 0;
      snowTot[mo]  += ymSnow[ym]  || 0;
      frostAvg[mo] += ymFrost[ym] || 0;
      ymCount[mo]++;
    }
    for (const ym in ymUv) {
      const mo = ym % 12;
      uvAvg[mo] += ymUv[ym].sum / ymUv[ym].n;
      uvCount[mo]++;
    }

    const result = {
      high:      sumHigh.map((v, m) => count[m]   > 0 ? Math.round(v / count[m])          : null),
      low:       sumLow.map((v, m)  => count[m]   > 0 ? Math.round(v / count[m])          : null),
      rain:      rainTot.map((v, m) => ymCount[m] > 0 ? Math.round(v / ymCount[m])        : null),
      sun:       radTot.map((v, m)  => ymCount[m] > 0 ? Math.round(v / ymCount[m] / 2.5) : null),
      wind:      sumWind.map((v, m) => count[m]   > 0 ? Math.round(v / count[m] * 3.6)    : null),
      windGust:  Array(12).fill(null),
      snow:      snowTot.map((v, m) => ymCount[m] > 0 ? +(v / ymCount[m]).toFixed(1)      : null),
      uv:        uvAvg.map((v, m)   => uvCount[m] > 0 ? +(v / uvCount[m]).toFixed(1)      : null),
      frostDays: frostAvg.map((v, m) => ymCount[m] > 0 ? +(v / ymCount[m]).toFixed(1)    : null),
      period:    { normals: [NORMALS_FROM, endYear], extremes: [EXTREMES_FROM, endYear] },
      extremes:  ext.hot && ext.cold && ext.rain && ext.wind ? {
        hot:  { value: +ext.hot.value.toFixed(1),  date: ext.hot.date },
        cold: { value: +ext.cold.value.toFixed(1), date: ext.cold.date },
        rain: { value: Math.round(ext.rain.value), date: ext.rain.date },
        snow: ext.snow && ext.snow.value >= 0.5 ? { value: Math.round(ext.snow.value), date: ext.snow.date } : null,
        wind: { value: Math.round(ext.wind.value * 3.6), date: ext.wind.date },
      } : null,
    };

    const out = JSON.stringify(result);
    if (env.CLIMATE_CACHE) waitUntil(env.CLIMATE_CACHE.put(cacheKey, out, { expirationTtl: CACHE_TTL }));

    return json(out, 200, { 'X-Cache': 'MISS' });

  } catch (err) {
    return json({ error: err.message }, 503);
  }
}

function json(body, status = 200, extra = {}) {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  return new Response(text, {
    status,
    headers: { 'Content-Type': 'application/json;charset=UTF-8', 'Access-Control-Allow-Origin': '*', ...extra },
  });
}
