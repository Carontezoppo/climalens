// Initialisation for history.html — Historical Climate

function init() {
  // ── Location picker ───────────────────────────────────────────────────────
  const locationBtn       = document.getElementById('locationSelectBtn');
  const locationLabel     = document.getElementById('locationSelectLabel');
  const locationDropdown  = document.getElementById('locationDropdown');
  const locationSearch    = document.getElementById('locationSearch');
  const locationList      = document.getElementById('locationList');
  const locationNoResults = document.getElementById('locationNoResults');

  // Each city has its own page (/history/<slug>), so choosing one navigates
  // there rather than swapping the data in place: the URL, title and
  // server-rendered summary then always match the city shown.
  function selectLocation(idx) {
    try { localStorage.setItem('selectedLocationIdx', String(idx)); } catch (e) {}
    location.href = '/history/' + CitySummary.citySlug(LOCATIONS[idx].name);
  }

  // Records cards + typical-year table (already server-rendered on city pages;
  // rendering again is harmless and covers the plain history.html)
  function renderCityYear(normals) {
    if (!normals || !normals.extremes) return;
    document.getElementById('extremesRow').innerHTML  = CitySummary.extremesHTML(normals);
    document.getElementById('normalsTable').innerHTML = CitySummary.normalsTableHTML(normals);
    document.getElementById('normalsTitle').innerHTML = CitySummary.normalsTitle(currentLocation.name); // escaped HTML
    document.getElementById('normalsSub').textContent = CitySummary.normalsSub(normals);
    document.getElementById('cityYear').hidden = false;
  }

  locationList.setAttribute('role', 'listbox');
  locationList.setAttribute('aria-label', 'Select city');

  const groupHeaders = [];
  let globalIdx = 0;
  LOCATION_GROUPS.forEach(group => {
    const header = document.createElement('div');
    header.className = 'location-optgroup-label';
    header.setAttribute('role', 'presentation');
    header.textContent = group.continent;
    locationList.appendChild(header);
    const itemsInGroup = [];
    group.locations.forEach(loc => {
      const item = document.createElement('div');
      item.className = 'location-option';
      item.setAttribute('role', 'option');
      item.setAttribute('aria-selected', 'false');
      item.textContent = loc.name;
      item.dataset.idx = globalIdx++;
      item.addEventListener('click', () => selectLocation(+item.dataset.idx));
      locationList.appendChild(item);
      itemsInGroup.push(item);
    });
    groupHeaders.push({ header, items: itemsInGroup });
  });

  function filterLocations(query) {
    const q = query.trim().toLowerCase();
    let anyVisible = false;
    groupHeaders.forEach(({ header, items }) => {
      let groupVisible = false;
      items.forEach(item => {
        const match = !q || item.textContent.toLowerCase().includes(q);
        item.style.display = match ? '' : 'none';
        if (match) groupVisible = true;
      });
      header.style.display = groupVisible ? '' : 'none';
      if (groupVisible) anyVisible = true;
    });
    locationNoResults.style.display = anyVisible ? 'none' : 'block';
  }

  locationSearch.addEventListener('input', () => filterLocations(locationSearch.value));
  locationSearch.addEventListener('click', e => e.stopPropagation());

  locationLabel.textContent = currentLocation.name;
  const _activeIdx = parseInt(localStorage.getItem('selectedLocationIdx'), 10);
  locationList.querySelectorAll('.location-option').forEach(el => {
    const selected = +el.dataset.idx === (_activeIdx || 0);
    el.classList.toggle('active', selected);
    el.setAttribute('aria-selected', String(selected));
  });

  locationBtn.setAttribute('aria-expanded', 'false');
  locationBtn.setAttribute('aria-haspopup', 'listbox');
  locationBtn.setAttribute('aria-controls', 'locationList');
  locationBtn.addEventListener('click', e => {
    e.stopPropagation();
    const opening = !locationDropdown.classList.contains('open');
    locationDropdown.classList.toggle('open');
    locationBtn.setAttribute('aria-expanded', String(opening));
    if (opening) {
      locationSearch.value = '';
      filterLocations('');
      locationSearch.focus();
    }
  });
  locationDropdown.addEventListener('click', e => e.stopPropagation());
  document.addEventListener('click', () => {
    locationDropdown.classList.remove('open');
    locationBtn.setAttribute('aria-expanded', 'false');
    locationSearch.value = '';
    filterLocations('');
  });

  // ── Range picker ──────────────────────────────────────────────────────────
  const { startYr, startMo, endYr, endMo } = defaultRange(6);

  const fromInput = document.getElementById('rangeFrom');
  const toInput   = document.getElementById('rangeTo');
  fromInput.value = `${startYr}-${pad2(startMo)}`;
  toInput.value   = `${endYr}-${pad2(endMo)}`;

  const maxDate = (() => {
    const d = new Date(); d.setDate(1); d.setDate(0);
    return `${d.getFullYear()}-${pad2(d.getMonth()+1)}`;
  })();
  fromInput.max = maxDate;
  toInput.max   = maxDate;

  document.querySelectorAll('.preset-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.preset-btn').forEach(b => {
        b.classList.remove('active');
        b.setAttribute('aria-pressed', 'false');
      });
      btn.classList.add('active');
      btn.setAttribute('aria-pressed', 'true');
      const { startYr:sy, startMo:sm, endYr:ey, endMo:em } = defaultRange(+btn.dataset.months);
      fromInput.value = `${sy}-${pad2(sm)}`;
      toInput.value   = `${ey}-${pad2(em)}`;
      loadRange(sy, sm, ey, em);
    });
  });

  document.getElementById('rangeApply').addEventListener('click', () => {
    const [fy, fm] = fromInput.value.split('-').map(Number);
    const [ty, tm] = toInput.value.split('-').map(Number);
    if (!fy || !fm || !ty || !tm) return;
    if (fy > ty || (fy === ty && fm > tm)) return;
    document.querySelectorAll('.preset-btn').forEach(b => b.classList.remove('active'));
    loadRange(fy, fm, ty, tm);
  });

  // ── Initial load ──────────────────────────────────────────────────────────
  document.getElementById('climateSectionTitle').textContent = currentLocation.name + ' — Climate Trends';
  initClimate();
  loadClimateData();
  loadNormals().then(renderCityYear).catch(() => {});
  Promise.all([
    fetch('/data/enso-cities.json').then(r => r.json()),
    fetch('/api/enso').then(r => r.json()),
  ]).then(([all, enso]) => {
    const text = CitySummary.ensoNowSentence(currentLocation.name, all[currentLocation.name], enso.oni && enso.oni.value);
    if (!text) return;
    document.getElementById('cityEnsoText').innerHTML = text; // escaped HTML
    document.getElementById('cityEnso').hidden = false;
  }).catch(() => {});
  loadJetStreamData();
  loadVortexData();
  loadRange(startYr, startMo, endYr, endMo);
}
init();
