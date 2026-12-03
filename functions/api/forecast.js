/**
 * GET /api/forecast?lat=XX&lon=YY&tz=Europe/London
 *
 * Proxies MET Norway locationforecast/2.0/compact (ECMWF-based, global, ~9 days).
 * Transforms the timeseries into daily + hourly arrays matching the shape the
 * frontend expects. MET Norway's symbol codes are translated here into
 * ClimaLens conditions (see MET_SYMBOLS), so the frontend never sees a
 * provider's codes: `condition` picks the icon, `condition_label` carries the
 * intensity ("Light rain showers"), `is_day` is 1/0 where the symbol says so
 * and null where it doesn't (the browser then checks the sunset).
 *
 * Days follow the city's own clock (`tz`, an IANA zone; UTC if omitted), so
 * "Sunday" in Sydney is Sydney's Sunday. Hourly `time` stays in UTC; each
 * hour's local day is in `local_date`.
 *
 * Wind speed: converted from m/s to km/h.
 * Daily condition: summarised from the day's local daytime hours (daySummary).
 * Hourly resolution: true hourly for first ~48 h, 6-hourly thereafter
 * (`duration` per step; a 6-hour step's precipitation is its 6-hour total).
 *
 * KV binding: CLIMATE_CACHE · TTL: 1 hour
 */

const MET_URL  = 'https://api.met.no/weatherapi/locationforecast/2.0/compact';
const CACHE_TTL = 60 * 60; // 1 hour

// MET Norway symbol (without _day / _night / _polartwilight) → [condition, label].
// The condition is the type of weather and picks the icon; the label keeps the
// intensity. Conditions are shared by every provider, so adding a source means
// adding its own table, not touching the frontend. Two spellings below
// ("lightssleet…", "lightssnow…") are MET Norway's own typos and must stay.
// Full list: https://api.met.no/weatherapi/weathericon/2.0/documentation
const MET_SYMBOLS = {
  clearsky:                       ['clear',         'Clear'],
  fair:                           ['partly_cloudy', 'Mostly clear'],
  partlycloudy:                   ['partly_cloudy', 'Partly cloudy'],
  cloudy:                         ['overcast',      'Cloudy'],
  fog:                            ['fog',           'Fog'],

  lightrain:                      ['drizzle',       'Light rain'],
  rain:                           ['rain',          'Rain'],
  heavyrain:                      ['rain',          'Heavy rain'],
  lightrainshowers:               ['showers',       'Light rain showers'],
  rainshowers:                    ['showers',       'Rain showers'],
  heavyrainshowers:               ['showers',       'Heavy rain showers'],

  lightsleet:                     ['sleet',         'Light sleet'],
  sleet:                          ['sleet',         'Sleet'],
  heavysleet:                     ['sleet',         'Heavy sleet'],
  lightsleetshowers:              ['sleet_showers', 'Light sleet showers'],
  sleetshowers:                   ['sleet_showers', 'Sleet showers'],
  heavysleetshowers:              ['sleet_showers', 'Heavy sleet showers'],

  lightsnow:                      ['snow',          'Light snow'],
  snow:                           ['snow',          'Snow'],
  heavysnow:                      ['snow',          'Heavy snow'],
  lightsnowshowers:               ['snow_showers',  'Light snow showers'],
  snowshowers:                    ['snow_showers',  'Snow showers'],
  heavysnowshowers:               ['snow_showers',  'Heavy snow showers'],

  lightrainandthunder:            ['thunderstorm',  'Light rain and thunder'],
  rainandthunder:                 ['thunderstorm',  'Rain and thunder'],
  heavyrainandthunder:            ['thunderstorm',  'Heavy rain and thunder'],
  lightrainshowersandthunder:     ['thunderstorm',  'Light rain showers and thunder'],
  rainshowersandthunder:          ['thunderstorm',  'Rain showers and thunder'],
  heavyrainshowersandthunder:     ['thunderstorm',  'Heavy rain showers and thunder'],
  lightsleetandthunder:           ['thunderstorm',  'Light sleet and thunder'],
  sleetandthunder:                ['thunderstorm',  'Sleet and thunder'],
  heavysleetandthunder:           ['thunderstorm',  'Heavy sleet and thunder'],
  lightssleetshowersandthunder:   ['thunderstorm',  'Light sleet showers and thunder'],
  sleetshowersandthunder:         ['thunderstorm',  'Sleet showers and thunder'],
  heavysleetshowersandthunder:    ['thunderstorm',  'Heavy sleet showers and thunder'],
  lightsnowandthunder:            ['thunderstorm',  'Light snow and thunder'],
  snowandthunder:                 ['thunderstorm',  'Snow and thunder'],
  heavysnowandthunder:            ['thunderstorm',  'Heavy snow and thunder'],
  lightssnowshowersandthunder:    ['thunderstorm',  'Light snow showers and thunder'],
  snowshowersandthunder:          ['thunderstorm',  'Snow showers and thunder'],
  heavysnowshowersandthunder:     ['thunderstorm',  'Heavy snow showers and thunder'],
};

// How each day is summarised: from the hours between 06:00 and 18:00 local
// (each forecast step weighted by the hours it covers: 1, or 6 further out).
// Precipitation of 2 hours or more beats dry weather, so a dry morning doesn't
// hide an afternoon of rain; thunder of 2 hours or more beats other rain.
// Otherwise the condition that lasts longest wins; ties go to the more
// significant one (later in RANK). A day with no daytime hours left (today,
// in the evening) is summarised from the hours it has.
const PRECIP = new Set(['drizzle', 'rain', 'showers', 'sleet', 'sleet_showers', 'snow', 'snow_showers', 'thunderstorm']);
const RANK = ['clear', 'partly_cloudy', 'overcast', 'fog', 'drizzle', 'showers', 'rain',
              'sleet_showers', 'sleet', 'snow_showers', 'snow', 'thunderstorm'];
const DAY_START = 6, DAY_END = 18;

function daySummary(de) {
  let pool = de.map(e => ({ c: metCondition(e.sym), h: Math.max(0, Math.min(e.hour + e.dur, DAY_END) - Math.max(e.hour, DAY_START)) }))
               .filter(x => x.h > 0);
  if (!pool.length) pool = de.map(e => ({ c: metCondition(e.sym), h: e.dur }));

  const hours = {};
  for (const { c, h } of pool) hours[c.condition] = (hours[c.condition] ?? 0) + h;

  const wet = Object.keys(hours).filter(c => PRECIP.has(c) && hours[c] >= 2);
  const dry = Object.keys(hours).filter(c => !PRECIP.has(c));
  const candidates = hours.thunderstorm >= 2 ? ['thunderstorm'] : wet.length ? wet : dry.length ? dry : Object.keys(hours);
  const condition = candidates.reduce((a, b) =>
    hours[b] > hours[a] || (hours[b] === hours[a] && RANK.indexOf(b) > RANK.indexOf(a)) ? b : a);

  // Label: the intensity that lasts longest within the chosen condition
  const labels = {};
  for (const { c, h } of pool) if (c.condition === condition) labels[c.label] = (labels[c.label] ?? 0) + h;
  const label = Object.keys(labels).reduce((a, b) => labels[b] > labels[a] ? b : a);
  return { condition, label };
}

function metCondition(sym) {
  const [base, period] = sym.split('_');
  const [condition, label] = MET_SYMBOLS[base] ?? ['overcast', 'Cloudy'];
  // polartwilight = sun just below the horizon: shown as night, as before
  return { condition, label, isDay: period === 'day' ? 1 : period ? 0 : null };
}

export async function onRequestGet({ request, env, waitUntil }) {
  try {
    const url = new URL(request.url);
    const lat = url.searchParams.get('lat');
    const lon = url.searchParams.get('lon');

    if (!lat || !lon) return json({ error: 'lat and lon query parameters are required' }, 400);

    const tz = url.searchParams.get('tz') || 'UTC';
    let localParts;
    try {
      const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
      localParts = d => Object.fromEntries(fmt.formatToParts(d).map(p => [p.type, p.value]));
    } catch {
      return json({ error: `Unknown time zone: ${tz}` }, 400);
    }

    const latN = parseFloat(lat).toFixed(4);
    const lonN = parseFloat(lon).toFixed(4);
    const cacheKey = `forecast_met_v2_${latN}_${lonN}_${tz}_${hourKey()}`;

    if (env.CLIMATE_CACHE) {
      const cached = await env.CLIMATE_CACHE.get(cacheKey);
      if (cached) return json(cached, 200, { 'X-Cache': 'HIT' });
    }

    const upstream = await fetch(`${MET_URL}?lat=${latN}&lon=${lonN}`, {
      headers: { 'User-Agent': 'ClimaLens/1.0 contact@climalens.org' },
    });
    if (!upstream.ok) return json({ error: `MET Norway returned HTTP ${upstream.status}` }, 503);

    const met = await upstream.json();
    const timeseries = met.properties?.timeseries;
    if (!Array.isArray(timeseries) || !timeseries.length) {
      return json({ error: 'Empty timeseries from MET Norway' }, 503);
    }

    // Parse each timeseries entry into a flat record
    const entries = [];
    for (const entry of timeseries) {
      const t    = entry.time;              // "2024-01-01T12:00:00Z"
      const lp   = localParts(new Date(t));
      const date = `${lp.year}-${lp.month}-${lp.day}`;   // the city's local day
      const hour = +lp.hour + lp.minute / 60;            // local, fractional for zones like +05:30
      const inst = entry.data.instant.details;
      const n1   = entry.data.next_1_hours;
      const n6   = entry.data.next_6_hours;

      const sym = n1?.summary?.symbol_code ?? n6?.summary?.symbol_code ?? null;
      if (!sym) continue; // last entry has no next-period data

      entries.push({
        date,
        timeStr: t.slice(0, 16),  // "2024-01-01T12:00"
        hour,
        dur:     n1 ? 1 : 6,       // hours this step's symbol and precip cover
        temp:    inst.air_temperature,
        wind:    (inst.wind_speed ?? 0) * 3.6,
        humid:   inst.relative_humidity ?? 0,
        sym,
        // For 6-hourly entries the precip covers 6 h; for hourly it covers 1 h.
        // We sum raw period amounts for the daily total, which is correct in both cases.
        precip:  n1 ? (n1.details?.precipitation_amount ?? 0) : (n6?.details?.precipitation_amount ?? 0),
        tempMax: n6?.details?.air_temperature_max ?? null,
        tempMin: n6?.details?.air_temperature_min ?? null,
      });
    }

    if (!entries.length) return json({ error: 'No usable forecast data in MET Norway response' }, 503);

    // Group by local date, take the first 9 days (today is partial)
    const dayMap = {};
    for (const e of entries) {
      (dayMap[e.date] ??= []).push(e);
    }
    const days = Object.keys(dayMap).sort().slice(0, 9);

    const daily = {
      time:               days,
      condition:          [],
      condition_label:    [],
      temperature_2m_max: [],
      temperature_2m_min: [],
      precipitation_sum:  [],
      wind_speed_10m_max: [],
    };

    for (const date of days) {
      const de = dayMap[date];

      // Always drawn as a day icon, so is_day isn't sent for days
      const c = daySummary(de);
      daily.condition.push(c.condition);
      daily.condition_label.push(c.label);

      // Temperature: combine instant readings with next_6h max/min for accuracy
      const temps = de.map(e => e.temp);
      const maxes = de.map(e => e.tempMax).filter(v => v !== null);
      const mins  = de.map(e => e.tempMin).filter(v => v !== null);
      daily.temperature_2m_max.push(+Math.max(...temps, ...maxes).toFixed(1));
      daily.temperature_2m_min.push(+Math.min(...temps, ...mins).toFixed(1));

      daily.precipitation_sum.push(+(de.reduce((s, e) => s + e.precip, 0)).toFixed(1));
      daily.wind_speed_10m_max.push(+Math.max(...de.map(e => e.wind)).toFixed(1));
    }

    // Hourly: all entries within the 9-day window
    const cutoff = days[days.length - 1];
    const hourlyEntries = entries.filter(e => e.date <= cutoff);

    const hourlyConds = hourlyEntries.map(e => metCondition(e.sym));
    const hourly = {
      time:                 hourlyEntries.map(e => e.timeStr),
      local_date:           hourlyEntries.map(e => e.date),
      duration:             hourlyEntries.map(e => e.dur),   // hours each step covers: 1, or 6 further out
      condition:            hourlyConds.map(c => c.condition),
      condition_label:      hourlyConds.map(c => c.label),
      is_day:               hourlyConds.map(c => c.isDay),
      temperature_2m:       hourlyEntries.map(e => e.temp),
      precipitation:        hourlyEntries.map(e => +e.precip.toFixed(1)),
      wind_speed_10m:       hourlyEntries.map(e => +e.wind.toFixed(1)),
      relative_humidity_2m: hourlyEntries.map(e => e.humid),
    };

    const result = JSON.stringify({ daily, hourly });
    if (env.CLIMATE_CACHE) {
      waitUntil(env.CLIMATE_CACHE.put(cacheKey, result, { expirationTtl: CACHE_TTL }));
    }
    return json(result, 200, { 'X-Cache': 'MISS' });

  } catch (err) {
    return json({ error: err.message }, 503);
  }
}

function hourKey() {
  const d = new Date();
  return `${d.toISOString().slice(0, 10)}_${d.getUTCHours()}`;
}

function json(body, status = 200, extra = {}) {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  return new Response(text, {
    status,
    headers: { 'Content-Type': 'application/json;charset=UTF-8', 'Access-Control-Allow-Origin': '*', ...extra },
  });
}
