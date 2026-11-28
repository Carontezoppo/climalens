// Chart rendering and KPI dashboard

// RENDER DASHBOARD
// ============================================================
// Track Chart instances so we can destroy them on re-render
const chartInstances = {};

function renderDashboard(normals = null) {
  const loadingMsg = document.getElementById('loadingMsg');
  if (loadingMsg) loadingMsg.remove();

  // Destroy existing charts before re-rendering
  Object.values(chartInstances).forEach(c => c.destroy());
  Object.keys(chartInstances).forEach(k => delete chartInstances[k]);

  // Update header period
  const n = MONTHS.length;
  document.getElementById('headerPeriod').textContent =
    `${MONTHS[0]} — ${MONTHS[n-1]} · ${n}-month window`;

  // KPI CARDS
  const n6 = n; // actual month count
  const kpiDefs = [
    { cls:'rain',     value: DATA.rain.reduce((a,b)=>a+b,0).toFixed(0),          unit:'mm',  note:`${n6}-month total` },
    { cls:'sun',      value: DATA.sunHours.reduce((a,b)=>a+b,0).toFixed(0),     unit:'hrs', note:`${n6}-month total` },
    { cls:'wind',     value: (DATA.windAvg.reduce((a,b)=>a+b,0)/n6).toFixed(1), unit:'km/h',note:`${n6}-month avg`   },
    { cls:'snow',     value: DATA.snow.reduce((a,b)=>a+b,0).toFixed(1),          unit:'cm',  note:`${n6}-month total` },
    { cls:'pressure', value: Math.round(DATA.pressure.reduce((a,b)=>a+b,0)/n6), unit:'hPa', note:'avg'               },
    { cls:'humidity', value: Math.round(DATA.humidity.reduce((a,b)=>a+b,0)/n6), unit:'%',   note:'avg'               },
  ];
  const kpiRow = document.getElementById('kpiRow');
  kpiRow.innerHTML = '';
  kpiDefs.forEach(k => {
    const def = METRIC_DEFS[k.cls];
    kpiRow.innerHTML += `
      <div class="kpi-card ${k.cls}" data-metric="${k.cls}">
        <div class="kpi-label">${def.label}</div>
        <div class="kpi-value">${k.value}<span class="kpi-unit"> ${k.unit}</span></div>
        <div class="kpi-delta neutral">— <span style="opacity:.6">${k.note}</span></div>
        <div class="tap-hint">Click to explore →</div>
      </div>`;
  });

  // CHART DEFAULTS
  var _cs = getComputedStyle(document.documentElement);
  var _cv = function(n) { return _cs.getPropertyValue(n).trim(); };
  Chart.defaults.color = _cv('--text-muted') || '#8891a5';
  Chart.defaults.borderColor = _cv('--border') || '#1e2433';
  Chart.defaults.font.family = "'Plus Jakarta Sans', sans-serif";
  Chart.defaults.font.size = 11;
  Chart.defaults.plugins.legend.display = false;
  Chart.defaults.plugins.tooltip.backgroundColor = _cv('--bg-panel') || '#1a1f2b';
  Chart.defaults.plugins.tooltip.borderColor = _cv('--border-accent') || '#2a3148';
  Chart.defaults.plugins.tooltip.titleColor = _cv('--text-primary') || '#e8eaf0';
  Chart.defaults.plugins.tooltip.bodyColor = _cv('--text-secondary') || '#b8bfd0';
  Chart.defaults.plugins.tooltip.borderWidth = 1;
  Chart.defaults.plugins.tooltip.padding = 10;
  Chart.defaults.plugins.tooltip.cornerRadius = 8;
  Chart.defaults.plugins.tooltip.titleFont = { weight: '600', size: 12 };
  Chart.defaults.scale.grid.color = _cv('--border') || 'rgba(30,36,51,0.7)';

  // MAP NORMALS TO CURRENT MONTHS
  // MONTHS_FULL is ['January', 'February', ...] for each month slot in the selected range.
  // MONTH_NAMES_FULL is the canonical 12-element array from state.js.
  const monthIndices = MONTHS_FULL.map(name => MONTH_NAMES_FULL.indexOf(name));
  const normHigh  = normals && normals.high      ? monthIndices.map(i => normals.high[i])      : null;
  const normLow   = normals && normals.low       ? monthIndices.map(i => normals.low[i])       : null;
  const normRain  = normals && normals.rain      ? monthIndices.map(i => normals.rain[i])      : null;
  const normSun   = normals && normals.sun       ? monthIndices.map(i => normals.sun[i])       : null;
  const normWind  = normals && normals.wind      ? monthIndices.map(i => normals.wind[i])      : null;
  const normUv    = normals && normals.uv        ? monthIndices.map(i => normals.uv[i])        : null;
  const normFrost = normals && normals.frostDays ? monthIndices.map(i => normals.frostDays[i]) : null;

  // UPDATE CHART HEADERS (idempotent — fully replaced each render)
  // Averaging period comes from /api/normals (2000–last year), so the label can't go stale
  const normLabel = normals && normals.period ? `${normals.period.normals[0]}–${normals.period.normals[1]} avg` : 'Average';
  const normNote = normals ? ` · dashed: ${normLabel}` : '';
  // Theme colour as rgba, for chart datasets (canvas can't read CSS variables)
  const _rgba = (v, a) => { const n = parseInt(_cv(v).slice(1), 16); return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${a})`; };
  const normLegendItems = (items) => normals ? items.map(({ color, label }) =>
    `<div class="legend-item"><div class="legend-dash" style="border-top-color:${color}"></div>${label}</div>`
  ).join('') : '';

  document.getElementById('tempChart').closest('.chart-card').querySelector('.chart-header').innerHTML = `
    <div>
      <div class="chart-title">Temperature Range</div>
      <div class="chart-subtitle">Monthly high &amp; low averages (°C)${normNote}</div>
    </div>
    <div class="chart-legend">
      <div class="legend-item"><div class="legend-dot" style="background:var(--temp-high-chart)"></div>Avg High</div>
      <div class="legend-item"><div class="legend-dot" style="background:var(--temp-low-chart)"></div>Avg Low</div>
      ${normLegendItems([{color:_rgba('--temp-high-chart',0.6),label:'Norm High'},{color:_rgba('--temp-low-chart',0.6),label:'Norm Low'}])}
    </div>`;

  document.getElementById('rainChart').closest('.chart-card').querySelector('.chart-header').innerHTML = `
    <div><div class="chart-title">Precipitation</div><div class="chart-subtitle">Rainfall in mm per month${normNote}</div></div>
    ${normals ? '<div class="chart-legend"><div class="legend-item"><div class="legend-dash" style="border-top-color:'+_rgba('--rain-chart',0.6)+'"></div>'+normLabel+'</div></div>' : ''}`;

  document.getElementById('sunChart').closest('.chart-card').querySelector('.chart-header').innerHTML = `
    <div><div class="chart-title">Sunshine Hours</div><div class="chart-subtitle">Total hours of sunlight per month${normNote}</div></div>
    ${normals ? '<div class="chart-legend"><div class="legend-item"><div class="legend-dash" style="border-top-color:'+_rgba('--sun-chart',0.6)+'"></div>'+normLabel+'</div></div>' : ''}`;

  document.getElementById('windChart').closest('.chart-card').querySelector('.chart-header').innerHTML = `
    <div><div class="chart-title">Wind Speed</div><div class="chart-subtitle">Average daily maximum (km/h)${normNote}</div></div>
    <div class="chart-legend">
      <div class="legend-item"><div class="legend-dot" style="background:var(--wind-chart)"></div>Avg</div>
      ${normLegendItems([{color:_rgba('--wind-chart',0.55),label:'Norm Avg'}])}
    </div>`;

  // MAIN CHARTS
  var _cardBg = _cv('--bg-card') || '#141821';
  const tempDs = [
    { label:'Avg High', data:DATA.avgHigh, borderColor:_cv('--temp-high-chart'), backgroundColor:_rgba('--temp-high-chart',0.08), fill:true, tension:0.4, pointRadius:5, pointBackgroundColor:_cv('--temp-high-chart'), pointBorderColor:_cardBg, pointBorderWidth:2 },
    { label:'Avg Low',  data:DATA.avgLow,  borderColor:_cv('--temp-low-chart'), backgroundColor:_rgba('--temp-low-chart',0.08),  fill:true, tension:0.4, pointRadius:5, pointBackgroundColor:_cv('--temp-low-chart'), pointBorderColor:_cardBg, pointBorderWidth:2 },
  ];
  if (normHigh) tempDs.push({ label:'Norm High', data:normHigh, borderColor:_rgba('--temp-high-chart',0.45), borderDash:[5,4], pointRadius:0, fill:false, tension:0, borderWidth:1.5 });
  if (normLow)  tempDs.push({ label:'Norm Low',  data:normLow,  borderColor:_rgba('--temp-low-chart',0.45),  borderDash:[5,4], pointRadius:0, fill:false, tension:0, borderWidth:1.5 });
  chartInstances.temp = new Chart(document.getElementById('tempChart'), {
    type:'line',
    data:{ labels:MONTHS, datasets:tempDs },
    options:{ responsive:true, maintainAspectRatio:false, interaction:{mode:'index',intersect:false}, scales:{y:{ticks:{callback:v=>v+'°'},grace:'10%'}}, plugins:{tooltip:{callbacks:{label:ctx=>`${ctx.dataset.label}: ${ctx.parsed.y}°C`}}} }
  });

  const rainDs = [
    { data:DATA.rain, backgroundColor:DATA.rain.map(v=>v>75?_cv('--rain-chart'):_rgba('--rain-chart',0.5)), borderRadius:{topLeft:6,topRight:6,bottomLeft:0,bottomRight:0}, barPercentage:0.55 },
  ];
  if (normRain) rainDs.push({ type:'line', label:normLabel, data:normRain, borderColor:_rgba('--rain-chart',0.55), borderDash:[5,4], pointRadius:0, fill:false, tension:0, borderWidth:1.5 });
  chartInstances.rain = new Chart(document.getElementById('rainChart'), {
    type:'bar',
    data:{ labels:MONTHS, datasets:rainDs },
    options:{ responsive:true, maintainAspectRatio:false, scales:{y:{beginAtZero:true,ticks:{callback:v=>v+' mm'}}}, plugins:{tooltip:{callbacks:{label:ctx=>ctx.dataset.label===normLabel?`Avg: ${ctx.parsed.y} mm`:`${ctx.parsed.y} mm`}}} }
  });

  const sunDs = [
    { data:DATA.sunHours, backgroundColor:DATA.sunHours.map(v=>v>90?_cv('--sun-chart'):_rgba('--sun-chart',0.45)), borderRadius:{topLeft:6,topRight:6,bottomLeft:0,bottomRight:0}, barPercentage:0.55 },
  ];
  if (normSun) sunDs.push({ type:'line', label:normLabel, data:normSun, borderColor:_rgba('--sun-chart',0.55), borderDash:[5,4], pointRadius:0, fill:false, tension:0, borderWidth:1.5 });
  chartInstances.sun = new Chart(document.getElementById('sunChart'), {
    type:'bar',
    data:{ labels:MONTHS, datasets:sunDs },
    options:{ responsive:true, maintainAspectRatio:false, scales:{y:{beginAtZero:true,ticks:{callback:v=>v+'h'}}}, plugins:{tooltip:{callbacks:{label:ctx=>ctx.dataset.label===normLabel?`Avg: ${ctx.parsed.y}h`:`${ctx.parsed.y} hours`}}} }
  });

  const windDs = [
    { label:'Avg Speed', data:DATA.windAvg, borderColor:_cv('--wind-chart'), backgroundColor:_rgba('--wind-chart',0.1), fill:true, tension:0.4, pointRadius:5, pointBackgroundColor:_cv('--wind-chart'), pointBorderColor:_cardBg, pointBorderWidth:2 },
  ];
  if (normWind) windDs.push({ label:'Norm Avg', data:normWind, borderColor:_rgba('--wind-chart',0.45), borderDash:[5,4], pointRadius:0, fill:false, tension:0, borderWidth:1.5 });
  chartInstances.wind = new Chart(document.getElementById('windChart'), {
    type:'line',
    data:{ labels:MONTHS, datasets:windDs },
    options:{ responsive:true, maintainAspectRatio:false, interaction:{mode:'index',intersect:false}, scales:{y:{beginAtZero:true,ticks:{callback:v=>v+' km/h'}}}, plugins:{tooltip:{callbacks:{label:ctx=>`${ctx.dataset.label}: ${ctx.parsed.y} km/h`}}} }
  });

  const frostDs = [
    { data:DATA.frostDays, backgroundColor:DATA.frostDays.map(v=>v>0?_rgba('--frost',0.75):_rgba('--frost',0.2)), borderRadius:{topLeft:6,topRight:6,bottomLeft:0,bottomRight:0}, barPercentage:0.55 },
  ];
  if (normFrost) frostDs.push({ type:'line', label:normLabel, data:normFrost, borderColor:_rgba('--frost',0.5), borderDash:[5,4], pointRadius:0, fill:false, tension:0, borderWidth:1.5 });
  chartInstances.frost = new Chart(document.getElementById('frostChart'), {
    type:'bar',
    data:{ labels:MONTHS, datasets:frostDs },
    options:{ responsive:true, maintainAspectRatio:false, scales:{y:{beginAtZero:true,ticks:{callback:v=>v+' d'}}}, plugins:{tooltip:{callbacks:{label:ctx=>ctx.dataset.label===normLabel?`Avg: ${ctx.parsed.y} days`:`${ctx.parsed.y} frost days`}}} }
  });

  const uvDs = [
    { data:DATA.uvIndex, backgroundColor:_rgba('--uv',0.75), borderRadius:{topLeft:6,topRight:6,bottomLeft:0,bottomRight:0}, barPercentage:0.55 },
  ];
  if (normUv) uvDs.push({ type:'line', label:normLabel, data:normUv, borderColor:_rgba('--uv',0.55), borderDash:[5,4], pointRadius:0, fill:false, tension:0, borderWidth:1.5 });
  chartInstances.uv = new Chart(document.getElementById('uvChart'), {
    type:'bar',
    data:{ labels:MONTHS, datasets:uvDs },
    options:{ responsive:true, maintainAspectRatio:false, scales:{y:{beginAtZero:true,grace:'10%'}}, plugins:{tooltip:{callbacks:{label:ctx=>ctx.dataset.label===normLabel?`Avg: ${ctx.parsed.y}`:`UV index: ${ctx.parsed.y}`}}} }
  });

  chartInstances.pressure = new Chart(document.getElementById('pressureChart'), {
    type:'line',
    data:{ labels:MONTHS, datasets:[{ data:DATA.pressure, borderColor:_cv('--pressure'), backgroundColor:_rgba('--pressure',0.08), fill:true, tension:0.4, pointRadius:5, pointBackgroundColor:_cv('--pressure'), pointBorderColor:_cardBg, pointBorderWidth:2 }] },
    options:{ responsive:true, maintainAspectRatio:false, scales:{y:{grace:'5%',ticks:{callback:v=>v+' hPa'}}}, plugins:{tooltip:{callbacks:{label:ctx=>`${ctx.parsed.y} hPa`}}} }
  });

  // DETAIL TABLE
  const table = document.getElementById('detailTable');
  const maxRain = Math.max(...DATA.rain);
  let thead = '<thead><tr>';
  ['Month','Avg High °C','Avg Low °C','Rain (mm)','Rain Days','Sun (hrs)','Wind (km/h)','Snow (cm)','Pressure (hPa)','Humidity (%)','Frost Days','UV Index'].forEach(c => thead += '<th>'+c+'</th>');
  thead += '</tr></thead>';
  let tbody = '<tbody>';
  for (let i = 0; i < MONTHS.length; i++) {
    const bw = Math.round((DATA.rain[i]/maxRain)*48);
    tbody += '<tr><td>'+MONTHS_FULL[i]+'</td>';
    tbody += '<td style="color:var(--temp-high)">'+DATA.avgHigh[i]+'</td>';
    tbody += '<td style="color:var(--temp-low)">'+DATA.avgLow[i]+'</td>';
    tbody += '<td><span class="cell-bar" style="width:'+bw+'px;background:var(--rain-chart)"></span>'+DATA.rain[i]+'</td>';
    tbody += '<td>'+DATA.rainDays[i]+'</td>';
    tbody += '<td style="color:var(--sun)">'+DATA.sunHours[i]+'</td>';
    tbody += '<td>'+DATA.windAvg[i]+'</td>';
    tbody += '<td>'+(DATA.snow[i]||'—')+'</td>';
    tbody += '<td>'+DATA.pressure[i]+'</td><td>'+DATA.humidity[i]+'</td>';
    tbody += '<td>'+DATA.frostDays[i]+'</td><td>'+DATA.uvIndex[i]+'</td></tr>';
  }
  tbody += '</tbody>';
  table.innerHTML = thead + tbody;

  // WIRE UP CLICKS + KEYBOARD
  document.querySelectorAll('.kpi-card[data-metric]').forEach(card => {
    card.setAttribute('role', 'button');
    card.setAttribute('tabindex', '0');
    card.addEventListener('click', () => showMonthlyDrill(card.dataset.metric));
    card.addEventListener('keydown', e => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); showMonthlyDrill(card.dataset.metric); }
    });
  });

  // Resize charts when their container changes size (handles both shrink and restore)
  if (window._chartResizeObserver) window._chartResizeObserver.disconnect();
  window._chartResizeObserver = new ResizeObserver(() => {
    Object.values(chartInstances).forEach(c => c.resize());
  });
  document.querySelectorAll('.chart-container').forEach(el => {
    window._chartResizeObserver.observe(el);
  });
}
