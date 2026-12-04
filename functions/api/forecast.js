/**
 * GET /api/forecast?lat=XX&lon=YY&tz=Europe/London
 *
 * Two sources, one response shape:
 * - UK cities in js/config.js (tz Europe/London): Met Office Weather DataHub,
 *   site-specific "Global Spot" (hourly for ~48 h, then 3-hourly, ~7 days).
 *   Free plan: 360 calls a day, and each refresh costs 2 (hourly + 3-hourly),
 *   so 6 cities refreshed hourly use at most 288. Only config cities qualify,
 *   so arbitrary coordinates can't spend the allowance. Any failure (no key,
 *   quota, outage) falls back to MET Norway.
 * - Everywhere else: MET Norway locationforecast/2.0/compact (ECMWF-based,
 *   hourly for ~60 h, then 6-hourly, ~9 days).
 * `source` names the one used. Each provider's weather codes are translated
 * into ClimaLens conditions (MET_SYMBOLS, MO_CODES), so the frontend never
 * sees a provider's codes: `condition` picks the icon, `condition_label` carries the
 * intensity ("Light rain showers"), `is_day` is 1/0 where the symbol says so
 * and null where it doesn't (the browser then checks the sunset).
 *
 * Days follow the city's own clock (`tz`, an IANA zone; UTC if omitted), so
 * "Sunday" in Sydney is Sydney's Sunday. Hourly `time` stays in UTC; each
 * hour's local day is in `local_date`.
 *
 * Wind speed: converted from m/s to km/h.
 * Daily condition: summarised from the day's local daytime hours (daySummary).
 * `duration` per step (1, 3 or 6 h); a step's precipitation is its total.
 *
 * KV binding: CLIMATE_CACHE · TTL: 1 hour · Secret: METOFFICE_API_KEY
 */

const MET_URL  = 'https://api.met.no/weatherapi/locationforecast/2.0/compact';
const MO_URL   = 'https://data.hub.api.metoffice.gov.uk/sitespecific/v0/point';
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
const PRECIP = new Set(['drizzle', 'rain', 'showers', 'sleet', 'sleet_showers', 'hail', 'snow', 'snow_showers', 'thunderstorm']);
const RANK = ['clear', 'partly_cloudy', 'overcast', 'fog', 'drizzle', 'showers', 'rain',
              'sleet_showers', 'sleet', 'hail', 'snow_showers', 'snow', 'thunderstorm'];
const DAY_START = 6, DAY_END = 18;

function daySummary(de) {
  let pool = de.map(e => ({ c: e.cond, h: Math.max(0, Math.min(e.hour + e.dur, DAY_END) - Math.max(e.hour, DAY_START)) }))
               .filter(x => x.h > 0);
  if (!pool.length) pool = de.map(e => ({ c: e.cond, h: e.dur }));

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

// Met Office significant weather code → [condition, label, isDay].
// isDay is 1/0 for codes with day and night versions, null otherwise.
// https://datahub.metoffice.gov.uk/docs (Site-specific → significant weather codes)
const MO_CODES = {
  '-1': ['overcast',      'Trace of rain',         null],  // too little to count as rain
  0:  ['clear',           'Clear',                 0],
  1:  ['clear',           'Sunny',                 1],
  2:  ['partly_cloudy',   'Partly cloudy',         0],
  3:  ['partly_cloudy',   'Partly cloudy',         1],
  5:  ['fog',             'Mist',                  null],
  6:  ['fog',             'Fog',                   null],
  7:  ['overcast',        'Cloudy',                null],
  8:  ['overcast',        'Overcast',              null],
  9:  ['showers',         'Light rain showers',    0],
  10: ['showers',         'Light rain showers',    1],
  11: ['drizzle',         'Drizzle',               null],
  12: ['drizzle',         'Light rain',            null],
  13: ['showers',         'Heavy rain showers',    0],
  14: ['showers',         'Heavy rain showers',    1],
  15: ['rain',            'Heavy rain',            null],
  16: ['sleet_showers',   'Sleet showers',         0],
  17: ['sleet_showers',   'Sleet showers',         1],
  18: ['sleet',           'Sleet',                 null],
  19: ['hail',            'Hail showers',          0],
  20: ['hail',            'Hail showers',          1],
  21: ['hail',            'Hail',                  null],
  22: ['snow_showers',    'Light snow showers',    0],
  23: ['snow_showers',    'Light snow showers',    1],
  24: ['snow',            'Light snow',            null],
  25: ['snow_showers',    'Heavy snow showers',    0],
  26: ['snow_showers',    'Heavy snow showers',    1],
  27: ['snow',            'Heavy snow',            null],
  28: ['thunderstorm',    'Thundery showers',      0],
  29: ['thunderstorm',    'Thundery showers',      1],
  30: ['thunderstorm',    'Thunder',               null],
};

function moCondition(code) {
  const [condition, label, isDay] = MO_CODES[code] ?? ['overcast', 'Cloudy', null];
  return { condition, label, isDay };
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
    const cacheKey = `forecast_v3_${latN}_${lonN}_${tz}_${hourKey()}`;

    if (env.CLIMATE_CACHE) {
      const cached = await env.CLIMATE_CACHE.get(cacheKey);
      if (cached) return json(cached, 200, { 'X-Cache': 'HIT' });
    }

    // Each step: local date and hour, the hours it covers (dur), and values.
    // `at` turns a UTC timestamp into the city's local date and fractional hour.
    const at = t => { const lp = localParts(new Date(t)); return { date: `${lp.year}-${lp.month}-${lp.day}`, hour: +lp.hour + lp.minute / 60 }; };

    let entries = null, source = 'MET Norway';
    if (env.METOFFICE_API_KEY && tz === 'Europe/London' && await isUkConfigCity(env, request, +lat, +lon)) {
      try {
        entries = await metOfficeEntries(latN, lonN, env.METOFFICE_API_KEY, at);
        source = 'Met Office';
      } catch (err) {
        console.log(`Met Office failed, using MET Norway: ${err.message}`);
      }
    }
    if (!entries) entries = await metNorwayEntries(latN, lonN, at);

    // Group by local date, take the first 9 days (today is partial). A last day
    // that ends before the end of daytime is dropped: its high, low and
    // condition would come from a few night hours (the Met Office series ends
    // at 06:00 UTC).
    const dayMap = {};
    for (const e of entries) {
      (dayMap[e.date] ??= []).push(e);
    }
    let days = Object.keys(dayMap).sort();
    const last = dayMap[days[days.length - 1]].at(-1);
    if (days.length > 1 && last.hour + last.dur < DAY_END) days.pop();
    days = days.slice(0, 9);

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

      // Temperature: combine instant readings with each step's max/min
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

    const hourlyConds = hourlyEntries.map(e => e.cond);
    const hourly = {
      time:                 hourlyEntries.map(e => e.timeStr),
      local_date:           hourlyEntries.map(e => e.date),
      duration:             hourlyEntries.map(e => e.dur),   // hours each step covers: 1, then 3 or 6 further out
      condition:            hourlyConds.map(c => c.condition),
      condition_label:      hourlyConds.map(c => c.label),
      is_day:               hourlyConds.map(c => c.isDay),
      temperature_2m:       hourlyEntries.map(e => e.temp),
      precipitation:        hourlyEntries.map(e => +e.precip.toFixed(1)),
      wind_speed_10m:       hourlyEntries.map(e => +e.wind.toFixed(1)),
      relative_humidity_2m: hourlyEntries.map(e => e.humid),
    };

    const result = JSON.stringify({ source, daily, hourly });
    if (env.CLIMATE_CACHE) {
      waitUntil(env.CLIMATE_CACHE.put(cacheKey, result, { expirationTtl: CACHE_TTL }));
    }
    return json(result, 200, { 'X-Cache': 'MISS' });

  } catch (err) {
    return json({ error: err.message }, 503);
  }
}

// MET Norway: one call, hourly then 6-hourly. Throws on failure (→ 503).
async function metNorwayEntries(latN, lonN, at) {
  const upstream = await fetch(`${MET_URL}?lat=${latN}&lon=${lonN}`, {
    headers: { 'User-Agent': 'ClimaLens/1.0 contact@climalens.org' },
  });
  if (!upstream.ok) throw new Error(`MET Norway returned HTTP ${upstream.status}`);

  const timeseries = (await upstream.json()).properties?.timeseries;
  if (!Array.isArray(timeseries) || !timeseries.length) throw new Error('Empty timeseries from MET Norway');

  const entries = [];
  for (const entry of timeseries) {
    const t    = entry.time;              // "2024-01-01T12:00:00Z"
    const inst = entry.data.instant.details;
    const n1   = entry.data.next_1_hours;
    const n6   = entry.data.next_6_hours;

    const sym = n1?.summary?.symbol_code ?? n6?.summary?.symbol_code ?? null;
    if (!sym) continue; // last entry has no next-period data

    entries.push({
      ...at(t),
      timeStr: t.slice(0, 16),  // "2024-01-01T12:00"
      dur:     n1 ? 1 : 6,       // hours this step's symbol and precip cover
      temp:    inst.air_temperature,
      wind:    (inst.wind_speed ?? 0) * 3.6,
      humid:   inst.relative_humidity ?? 0,
      cond:    metCondition(sym),
      precip:  n1 ? (n1.details?.precipitation_amount ?? 0) : (n6?.details?.precipitation_amount ?? 0),
      tempMax: n6?.details?.air_temperature_max ?? null,
      tempMin: n6?.details?.air_temperature_min ?? null,
    });
  }
  if (!entries.length) throw new Error('No usable forecast data in MET Norway response');
  return entries;
}

// Met Office: two calls (hourly, then 3-hourly after the hourly series ends).
// Throws on any failure, so the caller can fall back to MET Norway.
//
// Its period values (weather code, precipitation, max/min, and in the
// 3-hourly series wind and humidity) describe the period BEFORE their
// timestamp: the 12:00 code is 11:00–12:00. Our steps describe the period
// AFTER (MET Norway's convention), so each step here starts `dur` hours before
// the Met Office timestamp it takes its period values from.
async function metOfficeEntries(latN, lonN, key, at) {
  const get = async step => {
    const res = await fetch(`${MO_URL}/${step}?latitude=${latN}&longitude=${lonN}&excludeParameterMetadata=true&includeLocationName=false`, {
      headers: { apikey: key, accept: 'application/json' },
    });
    if (!res.ok) throw new Error(`Met Office ${step} returned HTTP ${res.status}`);
    const ts = (await res.json()).features?.[0]?.properties?.timeSeries;
    if (!Array.isArray(ts) || !ts.length) throw new Error(`Empty Met Office ${step} series`);
    return ts;
  };
  const [hourly, threeHourly] = await Promise.all([get('hourly'), get('three-hourly')]);

  const hoursBefore = (t, h) => new Date(Date.parse(t) - h * 3600e3).toISOString().slice(0, 16);
  // The series start at the model run, which can be a few hours ago
  const nowHour = new Date().toISOString().slice(0, 13);
  const step = (start, dur, inst, period, temp) => ({
    ...at(start + 'Z'),
    timeStr: start,               // "2026-12-04T10:00", UTC
    dur,
    temp,
    wind:    (inst.windSpeed10m ?? 0) * 3.6,
    humid:   inst.screenRelativeHumidity ?? 0,
    cond:    moCondition(period.significantWeatherCode),
    precip:  period.totalPrecipAmount ?? 0,
    tempMax: period.maxScreenAirTemp ?? null,
    tempMin: period.minScreenAirTemp ?? null,
  });

  // Hourly: instant values (temperature, wind, humidity) at the step's start,
  // period values from the next timestamp
  const entries = [];
  for (let i = 0; i < hourly.length - 1; i++) {
    const start = hourly[i].time.slice(0, 16);
    if (start.slice(0, 13) < nowHour) continue;
    entries.push(step(start, 1, hourly[i], hourly[i + 1], +hourly[i].screenTemperature.toFixed(1)));
  }
  // 3-hourly, after the hourly part: everything describes the previous three
  // hours, and there is no instant temperature, so use the max/min midpoint
  const hourlyEnd = entries.length ? hoursBefore(entries[entries.length - 1].timeStr + 'Z', -1) : nowHour + ':00';
  for (const p of threeHourly) {
    const start = hoursBefore(p.time, 3);
    if (start < hourlyEnd) continue;
    const mid = p.maxScreenAirTemp != null && p.minScreenAirTemp != null ? +((p.maxScreenAirTemp + p.minScreenAirTemp) / 2).toFixed(1) : null;
    if (mid === null) continue;
    entries.push(step(start, 3, p, p, mid));
  }
  if (!entries.length) throw new Error('No usable forecast data in Met Office response');
  return entries;
}

// True only for a city in js/config.js with tz Europe/London: keeps the Met
// Office allowance for the picker's UK cities (same one-line regex as
// warm-cache.sh and functions/history/[city].js).
async function isUkConfigCity(env, request, lat, lon) {
  if (!env.ASSETS) return false;
  const src = await (await env.ASSETS.fetch(new URL('/js/config.js', request.url))).text();
  const re = /\{\s*name:\s*'[^']+',\s*lat:\s*(-?[\d.]+),\s*lon:\s*(-?[\d.]+),\s*tz:\s*'Europe\/London'/g;
  let m;
  while ((m = re.exec(src))) if (Math.abs(+m[1] - lat) < 1e-6 && Math.abs(+m[2] - lon) < 1e-6) return true;
  return false;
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
