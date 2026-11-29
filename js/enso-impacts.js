/* ========= EL NIÑO / LA NIÑA RAINFALL MAP (sea.html) ========= */
// What each phase has usually done to seasonal rainfall, 1951–2022, laid out
// like the sea level map: dimmed satellite imagery, the site's cities as
// markers, a city panel on the right. Data from scripts/build_enso_impacts.py:
//   data/enso-contours.json  24 layers (El Niño seasons 0–11, then La Niña) of
//     wetter / drier areas (w, d) and their 7-in-10 inner lines (W, D)
//   data/enso-cities.json    24 values per city (see city-summary.js)
// Sentences come from CitySummary.ensoSeasonSentence, shared with History pages.

let ensoImpMap = null, ensoImpLayer = null, ensoImpContours = null, ensoImpCities = null;
let ensoImpPhase = 0, ensoImpSeason = CitySummary.ensoComingSeason(), ensoImpSelected = null;
const ensoImpMarkers = [];
// Start letter of each season (Dec–Feb → D) for the panel's season strip
const ENSO_IMP_INITIALS = ['D', 'J', 'F', 'M', 'A', 'M', 'J', 'J', 'A', 'S', 'O', 'N'];

function initEnsoImpacts() {
  const el = document.getElementById('ensoImpMap');
  if (!window.L || !el || ensoImpMap) return;

  // maxZoom 5: the outlines come from a 0.5° (~50 km) grid; closer in they
  // would look more precise than the data is
  ensoImpMap = L.map(el, { center: [20, 10], zoom: 2, minZoom: 1, maxZoom: 5, zoomSnap: 0, attributionControl: true });
  L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
    attribution: 'Tiles &copy; Esri &mdash; Source: Esri, USGS, Aerogrid, IGN · Rainfall: IRI', maxZoom: 19,
  }).addTo(ensoImpMap);

  // Open with the whole width of the world in view
  setTimeout(() => {
    ensoImpMap.invalidateSize();
    const z = Math.max(1, Math.log2(el.offsetWidth / 256));
    ensoImpMap.setMinZoom(z);
    ensoImpMap.setView([20, 10], z);
  }, 200);

  // Controls
  document.querySelectorAll('#ensoImpPhaseBar .currents-mode-btn').forEach(btn => {
    btn.addEventListener('click', () => ensoImpSetPhase(+btn.dataset.phase));
  });
  const slider = document.getElementById('ensoImpSlider');
  slider.value = ensoImpSeason;
  updateSliderFill(slider);
  slider.addEventListener('input', () => ensoImpSetSeason(+slider.value));
  const ticks = document.getElementById('ensoImpTicks');
  ticks.style.position = 'relative';
  ticks.style.height = '16px';
  ticks.innerHTML = [0, 3, 6, 9].map(i =>
    // The first label starts at the track's start so it can't overflow the card
    `<span style="position:absolute;left:${(i / 11) * 100}%;transform:translateX(${i ? '-50%' : '0'})">${CitySummary.ENSO_SEASONS[i]}</span>`
  ).join('');
  ensoImpUpdateLabels();

  Promise.all([
    fetch('/data/enso-contours.json').then(r => r.json()),
    fetch('/data/enso-cities.json').then(r => r.json()),
  ]).then(([contours, cities]) => {
    ensoImpContours = contours;
    ensoImpCities = cities;
    ensoImpAddMarkers();
    ensoImpRender();
  }).catch(() => {
    document.getElementById('ensoImpPanel').innerHTML =
      '<div class="wl-panel-placeholder"><div>Rainfall map temporarily unavailable.</div></div>';
  });
}

// Called by enso.js once the ONI is known: open on the current phase
function ensoImpactsSetCurrent(oni) {
  if (Math.abs(oni) < 0.5) return; // neutral: keep El Niño, no "now" marker
  const phase = oni > 0 ? 0 : 1;
  const btn = document.querySelector(`#ensoImpPhaseBar [data-phase="${phase}"]`);
  if (btn) btn.textContent = `${CitySummary.ENSO_PHASES[phase]} · now`;
  ensoImpSetPhase(phase);
}

function ensoImpSetPhase(phase) {
  ensoImpPhase = phase;
  document.querySelectorAll('#ensoImpPhaseBar .currents-mode-btn').forEach(b => {
    const on = +b.dataset.phase === phase;
    b.classList.toggle('active', on);
    b.setAttribute('aria-pressed', String(on));
  });
  ensoImpRender();
}

function ensoImpSetSeason(season) {
  ensoImpSeason = season;
  const slider = document.getElementById('ensoImpSlider');
  slider.value = season;
  updateSliderFill(slider);
  ensoImpRender();
}

function ensoImpUpdateLabels() {
  const season = CitySummary.ENSO_SEASONS[ensoImpSeason];
  document.getElementById('ensoImpSeasonLabel').textContent = `${CitySummary.ENSO_PHASES[ensoImpPhase]} · ${season}`;
  document.getElementById('ensoImpSlider').setAttribute('aria-valuetext', season);
}

// 'wet' | 'dry' | 'none' for one city value
const ensoImpKind = v => (v >= 130 ? 'dry' : v >= 10 ? 'wet' : 'none');

// Two rounds of corner cutting (Chaikin), so the 0.5° outlines read as contours
function ensoImpSmooth(ring) {
  for (let k = 0; k < 2; k++) {
    const out = [];
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i], b = ring[(i + 1) % ring.length];
      out.push([0.75 * a[0] + 0.25 * b[0], 0.75 * a[1] + 0.25 * b[1]],
               [0.25 * a[0] + 0.75 * b[0], 0.25 * a[1] + 0.75 * b[1]]);
    }
    ring = out;
  }
  return ring;
}

function ensoImpRender() {
  ensoImpUpdateLabels();
  if (!ensoImpContours) return;
  const css = getComputedStyle(document.documentElement);
  const colour = { wet: css.getPropertyValue('--enso-wet').trim(), dry: css.getPropertyValue('--enso-dry').trim() };
  const layer = ensoImpContours[ensoImpPhase * 12 + ensoImpSeason];

  if (ensoImpLayer) ensoImpLayer.remove();
  ensoImpLayer = L.layerGroup();
  for (const [kind, area, inner] of [['wet', 'w', 'W'], ['dry', 'd', 'D']]) {
    for (const poly of layer[area]) {
      L.polygon(poly.map(ensoImpSmooth), {
        color: colour[kind], weight: 1.5, fillColor: colour[kind], fillOpacity: 0.38, interactive: false,
      }).addTo(ensoImpLayer);
    }
    for (const poly of layer[inner]) {
      L.polygon(poly.map(ensoImpSmooth), {
        color: colour[kind], weight: 1.2, dashArray: '4 4', fill: false, interactive: false,
      }).addTo(ensoImpLayer);
    }
  }
  ensoImpLayer.addTo(ensoImpMap);

  ensoImpMarkers.forEach(({ city, marker, delay }) => marker.setIcon(ensoImpIcon(city, delay)));
  if (ensoImpSelected) ensoImpRenderPanel(ensoImpSelected);
}

// ── City markers (the sea level map's pulse marker) ─────────────────────────

function ensoImpIcon(city, delay) {
  const kind = ensoImpKind(ensoImpCities[city.name][ensoImpPhase * 12 + ensoImpSeason]);
  const active = ensoImpSelected === city ? ' wl-marker-active' : '';
  return L.divIcon({
    className: `wl-marker-wrap enso-mk-${kind}${active}`,
    html: `<div class="wl-marker-ring" style="animation-delay:${delay}s"></div><div class="wl-marker-dot"></div>`,
    iconSize: [24, 24], iconAnchor: [12, 12],
  });
}

function ensoImpAddMarkers() {
  LOCATIONS.filter(c => ensoImpCities[c.name]).forEach((city, i) => {
    const delay = (i % 12) * 0.22;
    const marker = L.marker([city.lat, city.lon], { icon: ensoImpIcon(city, delay), title: city.name }).addTo(ensoImpMap);
    marker.on('click', () => {
      ensoImpSelected = city;
      ensoImpMap.flyTo([city.lat, city.lon], Math.max(ensoImpMap.getZoom(), 3), { duration: 1 });
      ensoImpRender();
    });
    ensoImpMarkers.push({ city, marker, delay });
  });
}

// ── City panel ──────────────────────────────────────────────────────────────

function ensoImpRenderPanel(city) {
  const panel = document.getElementById('ensoImpPanel');
  const codes = ensoImpCities[city.name];
  const phase = CitySummary.ENSO_PHASES[ensoImpPhase];
  const [short, ...rest] = city.name.split(', ');
  const cells = CitySummary.ENSO_SEASONS.map((s, t) => {
    const v = codes[ensoImpPhase * 12 + t];
    const kind = ensoImpKind(v);
    const label = kind === 'none' ? (v === 2 ? 'dry season' : 'no clear effect')
      : `${kind === 'wet' ? 'wetter' : 'drier'} ${Math.round((kind === 'wet' ? v - 10 : v - 130) / 10)} times out of 10`;
    return `<button type="button" class="${kind}${t === ensoImpSeason ? ' selected' : ''}" data-season="${t}" ` +
      `aria-label="${s}: ${label}" aria-pressed="${t === ensoImpSeason}"></button>`;
  }).join('');

  panel.innerHTML = `
    <div class="wl-city-name">${short}</div>
    <div class="wl-city-country">${rest.join(', ')}</div>
    <p class="enso-imp-text">${CitySummary.ensoSeasonSentence(city.name, ensoImpPhase, ensoImpSeason, codes[ensoImpPhase * 12 + ensoImpSeason])}</p>
    <div class="enso-imp-strip-label">${phase} · every season</div>
    <div class="enso-imp-strip">${cells}</div>
    <div class="enso-imp-strip-months" aria-hidden="true">${ENSO_IMP_INITIALS.map(m => `<span>${m}</span>`).join('')}</div>
    <a class="enso-imp-link" href="/history/${CitySummary.citySlug(city.name)}">Climate history for ${short} →</a>
  `;
  panel.querySelectorAll('.enso-imp-strip button').forEach(b =>
    b.addEventListener('click', () => ensoImpSetSeason(+b.dataset.season)));
}
