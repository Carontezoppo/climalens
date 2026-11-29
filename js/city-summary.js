// City climate summary for history.html: the climate sentence, the extremes
// cards and the "typical year" table. Shared by the browser (plain <script>)
// and the /history/<city> Cloudflare Function (imported for its side effect),
// so the server-rendered page and the client render the same text.
// Also owns citySlug(), the one place city URLs are made.

(function () {
  const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July',
                  'August', 'September', 'October', 'November', 'December'];

  function esc(s) {
    return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  // 'Birmingham, UK' → 'birmingham-uk'; 'Zürich, Switzerland' → 'zurich-switzerland'
  function citySlug(name) {
    return name.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
      .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  }

  const shortName = name => name.split(',')[0];

  function fmtDate(yyyymmdd) {
    const y = yyyymmdd.slice(0, 4), m = +yyyymmdd.slice(4, 6), d = +yyyymmdd.slice(6, 8);
    return `${d} ${MONTHS[m - 1]} ${y}`;
  }

  const minus = v => String(v).replace('-', '−');

  // "In Birmingham, the last ten years averaged 1.3 °C warmer than the 1980s,
  //  and 5 of the 10 warmest years since 1981 came in the last decade."
  // Figures the summary cards don't show. Null if the series is too short.
  function climateSentence(name, climate) {
    const { years, anomalies } = climate || {};
    if (!years || years.length < 20 || years[0] > 1981) return null;
    const an = {};
    years.forEach((y, i) => { an[y] = anomalies[i]; });
    const last = years[years.length - 1];
    const mean = ys => ys.reduce((s, y) => s + an[y], 0) / ys.length;
    const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
    const diff = mean(range(last - 9, last)) - mean(range(1981, 1990));
    const top10 = years.slice().sort((a, b) => an[b] - an[a]).slice(0, 10);
    const recent = top10.filter(y => y > last - 10).length;

    const d = Math.abs(diff).toFixed(1);
    const change = d === '0.0'
      ? 'about the same as the 1980s'
      : `<strong>${d}&nbsp;°C ${diff > 0 ? 'warmer' : 'cooler'}</strong> than the 1980s`;
    const count = recent === 0 ? 'none' : recent;
    return `In ${esc(shortName(name))}, the last ten years averaged ${change}, and ` +
      `<strong>${count} of the 10 warmest years</strong> since 1981 came in the last decade. ` +
      'When a season feels unseasonably warm or cold, this long-term trend is the wider context.';
  }

  function card(label, value, unit, note, colour) {
    return `<div class="climate-stat-card">
      <div class="climate-stat-label">${label}</div>
      <div class="climate-stat-value" style="color:var(${colour})">${value}${unit ? `<span class="climate-stat-unit"> ${unit}</span>` : ''}</div>
      <div class="climate-stat-note">${note}</div>
    </div>`;
  }

  // Five cards in the .climate-stats-row style, from normals.extremes
  function extremesHTML(normals) {
    const x = normals && normals.extremes;
    if (!x) return '';
    const since = `since ${normals.period.extremes[0]}`;
    const snow = x.snow
      ? card('Heaviest snowfall', `~${x.snow.value}`, 'cm', fmtDate(x.snow.date), '--snow')
      : card('Heaviest snowfall', 'None', '', `no snowfall ${since}`, '--snow');
    return card('Hottest day', minus(x.hot.value.toFixed(1)), '°C', fmtDate(x.hot.date), '--temp-high') +
      card('Coldest night', minus(x.cold.value.toFixed(1)), '°C', fmtDate(x.cold.date), '--temp-low') +
      card('Wettest day', x.rain.value, 'mm', fmtDate(x.rain.date), '--rain') +
      snow +
      card('Windiest day', x.wind.value, 'km/h', fmtDate(x.wind.date), '--wind');
  }

  function normalsTableHTML(normals) {
    if (!normals || !normals.high) return '';
    const head = MONTHS.map(m => `<th scope="col">${m.slice(0, 3)}</th>`).join('');
    const row = (label, cls, vals) => `<tr${cls ? ` class="${cls}"` : ''}><th scope="row">${label}</th>` +
      vals.map(v => `<td>${v == null ? '–' : minus(v)}</td>`).join('') + '</tr>';
    return `<table class="normals-table">
      <thead><tr><th scope="col"><span class="sr-only">Measure</span></th>${head}</tr></thead>
      <tbody>
        ${row('High °C', 'nt-high', normals.high)}
        ${row('Low °C', 'nt-low', normals.low)}
        ${row('Rain mm', 'nt-rain', normals.rain)}
        ${row('Frost days', '', normals.frostDays.map(v => v == null ? null : Math.round(v)))}
      </tbody>
    </table>`;
  }

  // El Niño / La Niña rainfall sentences, from data/enso-cities.json
  // (scripts/build_enso_impacts.py): 24 values per city, El Niño seasons 0–11
  // then La Niña. Shared by the map panel on sea.html and the History pages,
  // so both say the same thing for the same phase and season.
  const ENSO_SEASONS = ['Dec–Feb', 'Jan–Mar', 'Feb–Apr', 'Mar–May', 'Apr–Jun', 'May–Jul',
                        'Jun–Aug', 'Jul–Sep', 'Aug–Oct', 'Sep–Nov', 'Oct–Dec', 'Nov–Jan'];
  const ENSO_PHASES = ['El Niño', 'La Niña'];
  // The season starting this month (November → Nov–Jan): this month and the
  // next two. What the map opens on, and what History pages describe
  const ensoComingSeason = (date = new Date()) => (date.getUTCMonth() + 1) % 12;

  function ensoSeasonSentence(name, phase, season, code) {
    if (!code) return null;
    const city = esc(shortName(name)), p = ENSO_PHASES[phase], s = ENSO_SEASONS[season];
    if (code === 1) {
      return `In past ${p} events, ${s} in ${city} was no more often wet or dry than in other years: ` +
        '<strong>no clear effect</strong>.';
    }
    if (code === 2) return `${s} is a dry season in ${city}: too little rain falls to tell whether ${p} changes it.`;
    const wetter = code < 130, n = Math.round((wetter ? code - 10 : code - 130) / 10);
    return `In past ${p} events, ${s} in ${city} was <strong>${wetter ? 'wetter' : 'drier'} than usual ` +
      `${n} times out of 10</strong>. In an average year that happens about 3 times out of 10.`;
  }

  // History pages: the current phase (ONI, NOAA's ±0.5 °C thresholds) and the coming season
  function ensoNowSentence(name, codes, oni, date) {
    if (!codes || typeof oni !== 'number') return null;
    if (Math.abs(oni) < 0.5) return 'Neither El Niño nor La Niña is under way at the moment.';
    const phase = oni > 0 ? 0 : 1, season = ensoComingSeason(date);
    return `${ENSO_PHASES[phase]} is under way. ` + ensoSeasonSentence(name, phase, season, codes[phase * 12 + season]);
  }

  const normalsTitle = name => `A typical year in ${esc(shortName(name))}`;
  const normalsSub = normals => normals && normals.period
    ? `Monthly averages ${normals.period.normals[0]}–${normals.period.normals[1]} · NASA POWER (MERRA-2)`
    : 'Monthly averages · NASA POWER (MERRA-2)';

  globalThis.CitySummary = {
    citySlug, shortName, climateSentence, extremesHTML, normalsTableHTML, normalsTitle, normalsSub,
    ENSO_SEASONS, ENSO_PHASES, ensoComingSeason, ensoSeasonSentence, ensoNowSentence,
  };
})();
