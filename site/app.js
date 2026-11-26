// Svalbard crevasse map. Tiles store the ensemble vote fraction as gray 0–255
// (value / 255 = share of the 30 models voting "crevassed"); they are colored and
// thresholded here so one tile set serves every threshold.

const MODELS = 30;
const BASEMAP =
  "https://geodata.npolar.no/arcgis/rest/services/Basisdata/NP_Basiskart_Svalbard_WMTS_3857/MapServer/tile/{z}/{y}/{x}";
const SPEEDS = [0.5, 1, 2, 4];
const SVALBARD = [[76.35, 9.5], [80.85, 33.5]];
// matplotlib YlOrRd (ColorBrewer, 9 classes), interpolated like LinearSegmentedColormap.
const YLORRD = ["#ffffcc", "#ffeda0", "#fed976", "#feb24c", "#fd8d3c", "#fc4e2a", "#e31a1c", "#bd0026", "#800026"];

const $ = (id) => document.getElementById(id);
const isWide = () => window.matchMedia("(min-width: 720px)").matches;
const fetchJson = (url) => fetch(url).then((r) => {
  if (!r.ok) throw new Error(`${url}: ${r.status}`);
  return r.json();
});

// RGBA packed as little-endian uint32, so a pixel is written in one store.
function buildLut() {
  const stops = YLORRD.map((hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)));
  const lut = new Uint32Array(256);
  for (let v = 0; v < 256; v++) {
    const pos = (v / 255) * (stops.length - 1);
    const i = Math.min(Math.floor(pos), stops.length - 2);
    const f = pos - i;
    const [r, g, b] = [0, 1, 2].map((c) => Math.round(stops[i][c] + (stops[i + 1][c] - stops[i][c]) * f));
    lut[v] = ((255 << 24) | (b << 16) | (g << 8) | r) >>> 0;
  }
  return lut;
}
const LUT = buildLut();

const state = {
  year: 2025,
  threshold: 6, // models out of 30
  speed: 1,
  playing: false,
  outlines: false,
  opacity: 0.9,
  glacier: null, // index into glaciers
};
let meta = null;
let glaciers = [];

// ---------- URL state ----------
function readHash() {
  const p = new URLSearchParams(location.hash.slice(1));
  const num = (k) => (p.has(k) && Number.isFinite(+p.get(k)) ? +p.get(k) : null);
  return { year: num("y"), threshold: num("t"), outlines: p.get("o"), glacier: p.get("g"), view: p.get("v") };
}
let hashTimer = null;
function writeHash() {
  clearTimeout(hashTimer);
  hashTimer = setTimeout(() => {
    const c = map.getCenter();
    const p = new URLSearchParams({
      y: state.year, t: state.threshold, v: `${map.getZoom()}/${c.lat.toFixed(4)}/${c.lng.toFixed(4)}`,
    });
    if (state.outlines) p.set("o", "1");
    if (state.glacier !== null) p.set("g", glaciers[state.glacier].id);
    history.replaceState(null, "", `#${p.toString().replaceAll("%2F", "/")}`);
  }, 250);
}

// ---------- Map ----------
const map = L.map("map", { zoomControl: false, minZoom: 4, maxZoom: 15, zoomSnap: 0.5 });
L.control.zoom({ position: "bottomright" }).addTo(map);
map.attributionControl.setPrefix(false);
L.tileLayer(BASEMAP, {
  maxZoom: 15,
  attribution: '© <a href="https://www.npolar.no" target="_blank" rel="noopener">Norsk Polarinstitutt</a>',
}).addTo(map);
map.createPane("crevasses").style.zIndex = 350;
map.createPane("outlines").style.zIndex = 430;
const outlineRenderer = L.canvas({ pane: "outlines", padding: 0.2 });

// ---------- Crevasse value tiles ----------
let tileIndex = null;
let thresholdVersion = 0;
// One shared canvas decodes every tile PNG to raw values.
const scratch = document.createElement("canvas");
scratch.width = scratch.height = 256;
const scratchCtx = scratch.getContext("2d", { willReadFrequently: true });

function recolor(canvas) {
  const raw = canvas._raw;
  if (!raw) return;
  const ctx = canvas.getContext("2d");
  const img = ctx.createImageData(256, 256);
  const out = new Uint32Array(img.data.buffer);
  // Coarse zooms hold 2×2 means, so values fall between the 31 vote levels;
  // the cut sits halfway below the chosen level.
  const cut = state.threshold === 0 ? 1 : ((state.threshold - 0.5) / MODELS) * 255;
  for (let i = 0, j = 0; j < out.length; i += 4, j++) {
    const v = raw[i];
    if (v !== 0 && v >= cut) out[j] = LUT[v];
  }
  ctx.putImageData(img, 0, 0);
  canvas._version = thresholdVersion;
}

const CrevasseLayer = L.GridLayer.extend({
  createTile(coords, done) {
    const canvas = L.DomUtil.create("canvas");
    canvas.width = canvas.height = 256;
    if (!tileIndex?.[coords.z]?.has(`${coords.x},${coords.y}`)) {
      queueMicrotask(() => done(null, canvas));
      return canvas;
    }
    // Hatched until the data arrive, so loading never reads as "no crevasses".
    canvas.classList.add("pending");
    const img = new Image();
    img.onload = () => {
      scratchCtx.clearRect(0, 0, 256, 256);
      scratchCtx.drawImage(img, 0, 0);
      canvas._raw = scratchCtx.getImageData(0, 0, 256, 256).data;
      recolor(canvas);
      canvas.classList.remove("pending");
      done(null, canvas);
    };
    img.onerror = () => { canvas.classList.remove("pending"); done(null, canvas); };
    img.src = `tiles/${this.options.year}/${coords.z}/${coords.x}/${coords.y}.png`;
    return canvas;
  },
  refresh() {
    for (const { el } of Object.values(this._tiles)) if (el._version !== thresholdVersion) recolor(el);
  },
});

const crevasseLayers = new Map();
function crevasseLayer(year) {
  if (!crevasseLayers.has(year)) {
    const layer = new CrevasseLayer({
      year, pane: "crevasses", className: "crevasse-layer",
      minNativeZoom: meta.minNativeZoom, maxNativeZoom: meta.maxNativeZoom,
      bounds: L.latLngBounds(SVALBARD).pad(0.1), keepBuffer: 1, opacity: 0, updateWhenZooming: false,
    });
    layer.on("loading load", updateLoading);
    crevasseLayers.set(year, layer);
  }
  return crevasseLayers.get(year);
}
const nextYear = (year) => meta.years[(meta.years.indexOf(year) + 1) % meta.years.length];

// Only the shown year, plus the next one while playing, stay on the map: every
// attached layer fetches and decodes tiles on each pan.
function syncLayers() {
  const keep = new Set([state.year]);
  if (state.playing) keep.add(nextYear(state.year));
  for (const [year, layer] of crevasseLayers) if (!keep.has(year) && map.hasLayer(layer)) layer.remove();
  for (const year of keep) {
    const layer = crevasseLayer(year);
    if (!map.hasLayer(layer)) layer.addTo(map);
    const shown = year === state.year;
    layer.setOpacity(shown ? state.opacity : 0);
    layer.setZIndex(shown ? 2 : 1);
  }
  updateLoading();
}

function updateLoading() {
  const layer = crevasseLayers.get(state.year);
  $("controls").classList.toggle("loading", Boolean(layer && map.hasLayer(layer) && layer.isLoading()));
}

function showYear(year) {
  state.year = year;
  syncLayers();
  crevasseLayer(year).refresh();
  $("year").value = year;
  $("year-label").textContent = year;
  for (const span of $("year-ticks").children) span.classList.toggle("on", +span.dataset.year === year);
  if (state.glacier !== null) drawChart(glaciers[state.glacier]);
  writeHash();
}

function setThreshold(models) {
  state.threshold = models;
  thresholdVersion++;
  crevasseLayer(state.year).refresh();
  const pct = Math.round((models / MODELS) * 100);
  $("threshold-label").textContent = models === 0 ? "all" : `≥ ${pct}%`;
  $("bar-dim").style.width = `calc((100% - 14px) * ${models / MODELS})`;
  $("threshold").value = models;
  writeHash();
}

// ---------- Glacier outlines and hit testing ----------
// outlines.json holds, per glacier, rings of delta-encoded integer Web Mercator
// coordinates in units of `quantum` metres. Hit testing runs on these directly,
// so any glacier can be tapped without drawing the outlines.
let outlines = null; // [{ rings: [Float64Array], bbox: [x0, y0, x1, y1] }]
let outlinesPromise = null;
function loadOutlines() {
  outlinesPromise ??= fetchJson("data/outlines.json").then(({ quantum, outlines: encoded }) => {
    outlines = encoded.map((rings) => {
      const bbox = [Infinity, Infinity, -Infinity, -Infinity];
      const decoded = rings.map((flat) => {
        const ring = new Float64Array(flat.length);
        let x = 0, y = 0;
        for (let k = 0; k < flat.length; k += 2) {
          x += flat[k]; y += flat[k + 1];
          ring[k] = x * quantum; ring[k + 1] = y * quantum;
          if (ring[k] < bbox[0]) bbox[0] = ring[k];
          if (ring[k + 1] < bbox[1]) bbox[1] = ring[k + 1];
          if (ring[k] > bbox[2]) bbox[2] = ring[k];
          if (ring[k + 1] > bbox[3]) bbox[3] = ring[k + 1];
        }
        return ring;
      });
      return { rings: decoded, bbox };
    });
    return outlines;
  });
  return outlinesPromise;
}

function latLngs(index) {
  return outlines[index].rings.map((ring) => {
    const out = [];
    for (let k = 0; k < ring.length; k += 2) {
      out.push(L.Projection.SphericalMercator.unproject(L.point(ring[k], ring[k + 1])));
    }
    return out;
  });
}

// Even-odd ray casting over all rings, so nunatak holes are excluded.
function glacierAt(latlng) {
  const p = L.Projection.SphericalMercator.project(latlng);
  let hit = null;
  outlines.forEach((g, index) => {
    const [x0, y0, x1, y1] = g.bbox;
    if (p.x < x0 || p.x > x1 || p.y < y0 || p.y > y1) return;
    let inside = false;
    for (const r of g.rings) {
      for (let a = 0, b = r.length - 2; a < r.length; b = a, a += 2) {
        const crosses = (r[a + 1] > p.y) !== (r[b + 1] > p.y);
        if (crosses && p.x < ((r[b] - r[a]) * (p.y - r[a + 1])) / (r[b + 1] - r[a + 1]) + r[a]) inside = !inside;
      }
    }
    // Glaciers are ordered largest first; a later (smaller) hit is the more specific one.
    if (inside) hit = index;
  });
  return hit;
}

const OUTLINE = { color: "#333333", weight: 1.2, opacity: 0.9, fill: false, interactive: false };
const SELECTED = { color: "#333399", weight: 2.5, opacity: 1, fillColor: "#333399", fillOpacity: 0.06, interactive: false };
let outlineLayer = null;
let selectedLayer = null;

async function setOutlines(on) {
  state.outlines = on;
  $("outline-toggle").checked = on;
  writeHash();
  if (!on) { outlineLayer?.remove(); return; }
  await loadOutlines();
  if (!state.outlines) return;
  outlineLayer ??= L.layerGroup(outlines.map((_, i) => L.polygon(latLngs(i), { ...OUTLINE, renderer: outlineRenderer })));
  outlineLayer.addTo(map);
  selectedLayer?.bringToFront();
}

// ---------- Glacier panel ----------
// Two significant digits below 1, two decimals up to 100, whole numbers above.
function fmt(v) {
  const a = Math.abs(v);
  const s = a === 0 ? "0" : a < 1 ? v.toPrecision(2) : a < 100 ? v.toFixed(2) : v.toFixed(0);
  return s.replace("-", "−");
}
const fmtRate = (v) => `${v > 0 ? "+" : ""}${fmt(v)}`;

function surgeText(g) {
  if (!g.surges.length) return "None observed";
  return g.surges.map((s) => {
    if (!s.term || s.term === "n/a") return `${s.onset}–?`;
    if (s.term === s.onset) return s.onset;
    return `${s.onset}–${s.term.toLowerCase()}`;
  }).join(", ");
}

function selectGlacier(index, { zoom = false } = {}) {
  state.glacier = index;
  selectedLayer?.remove();
  selectedLayer = null;
  if (index === null) {
    $("panel").hidden = true;
    writeHash();
    return;
  }
  retireHint();
  setHover(null);
  const g = glaciers[index];
  $("g-name").textContent = g.name ?? "Unnamed glacier";
  $("g-id").textContent = g.id;
  const trend = document.createElement("dd");
  trend.append(`${fmtRate(g.slope)} km² yr⁻¹ `);
  const range = document.createElement("span");
  range.className = "range";
  range.title = "5–95% across the 30 models";
  range.textContent = `(${fmtRate(g.slopeLow)} to ${fmtRate(g.slopeHigh)})`;
  trend.append(range);
  const rows = [["Glacier area", `${fmt(g.area)} km²`], ["Crevasse trend", trend], ["Surges", surgeText(g)]];
  $("g-facts").replaceChildren(...rows.flatMap(([k, v]) => {
    const dt = document.createElement("dt");
    dt.textContent = k;
    let dd = v;
    if (typeof v === "string") {
      dd = document.createElement("dd");
      dd.textContent = v;
    }
    return [dt, dd];
  }));
  $("panel").style.transform = "";
  $("panel").hidden = false;
  drawChart(g);
  if (outlines) {
    selectedLayer = L.polygon(latLngs(index), { ...SELECTED, renderer: outlineRenderer }).addTo(map);
    // Frame the whole glacier in the part of the map the panel leaves visible. The panel
    // has just been laid out, so its size is known.
    if (zoom === "instant") map.fitBounds(selectedLayer.getBounds(), { maxZoom: 12, ...panelPadding() });
    else if (zoom) map.flyToBounds(selectedLayer.getBounds(), { maxZoom: 12, duration: 0.6, ...panelPadding() });
  }
  writeHash();
}

// Keep a fitted glacier clear of the side card (wide screens) or bottom sheet (phones).
function panelPadding() {
  const panel = $("panel").getBoundingClientRect();
  return isWide()
    ? { paddingTopLeft: [panel.right + 20, 20], paddingBottomRight: [20, 140] }
    : { paddingTopLeft: [20, 70], paddingBottomRight: [20, window.innerHeight - panel.top + 20] };
}

// Timeseries in the style of the paper's panels: median line with points, 5–95% band.
function drawChart(g) {
  const W = 320, H = 170, m = { l: 46, r: 16, t: 10, b: 20 };
  const years = meta.years;
  const ymax = Math.max(...g.high, 1e-3) * 1.08;
  const x = (i) => m.l + (i / (years.length - 1)) * (W - m.l - m.r);
  const y = (v) => H - m.b - (v / ymax) * (H - m.t - m.b);
  const ns = "http://www.w3.org/2000/svg";
  const el = (tag, attrs, text) => {
    const n = document.createElementNS(ns, tag);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
    if (text !== undefined) n.textContent = text;
    return n;
  };
  const svg = el("svg", { viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": "Visible crevasse area by year" });
  for (const t of niceTicks(ymax)) {
    svg.append(el("line", { x1: m.l, x2: W - m.r, y1: y(t), y2: y(t), stroke: "#dddddd", "stroke-width": 0.5 }));
    svg.append(el("text", { x: m.l - 4, y: y(t) + 3, "text-anchor": "end", fill: "#333" }, formatTick(t)));
  }
  const yMid = (m.t + H - m.b) / 2;
  svg.append(el("text", {
    x: 10, y: yMid, transform: `rotate(-90 10 ${yMid})`, "text-anchor": "middle", fill: "#6b6b6b",
  }, "Visible crevassing (km²)"));
  const iCur = years.indexOf(state.year);
  svg.append(el("line", {
    x1: x(iCur), x2: x(iCur), y1: m.t, y2: H - m.b, stroke: "#333399", "stroke-width": 1, "stroke-dasharray": "3 2",
  }));
  const band = g.high.map((v, i) => `${x(i)},${y(v)}`).concat(g.low.map((v, i) => `${x(i)},${y(v)}`).reverse());
  svg.append(el("polygon", { points: band.join(" "), fill: "#d98c8c", "fill-opacity": 0.35 }));
  svg.append(el("polyline", {
    points: g.median.map((v, i) => `${x(i)},${y(v)}`).join(" "), fill: "none", stroke: "#963b3b", "stroke-width": 1.5,
  }));
  const slot = (W - m.l - m.r) / (years.length - 1);
  years.forEach((yr, i) => {
    svg.append(el("circle", {
      cx: x(i), cy: y(g.median[i]), r: i === iCur ? 4 : 2.5, fill: i === iCur ? "#333399" : "#963b3b",
    }));
    if (i % 2 === 0) svg.append(el("text", { x: x(i), y: H - 6, "text-anchor": "middle", fill: "#333" }, yr));
    // Tap a year in the chart to jump the map there.
    const hit = el("rect", {
      class: "pt", x: x(i) - slot / 2, y: m.t, width: slot, height: H - m.t - m.b, fill: "transparent",
    });
    hit.append(el("title", {}, `${yr}: ${fmt(g.median[i])} km² (${fmt(g.low[i])}–${fmt(g.high[i])})`));
    hit.addEventListener("click", () => { stop(); showYear(yr); });
    svg.append(hit);
  });
  $("chart").replaceChildren(svg);
}

function niceTicks(max) {
  const raw = max / 4;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((s) => s * mag).find((s) => s >= raw);
  const out = [];
  for (let t = 0; t <= max + 1e-9; t += step) out.push(+t.toPrecision(6));
  return out;
}
const formatTick = (t) => (t === 0 ? "0" : t >= 10 ? t.toFixed(0) : String(+t.toPrecision(2)));

// Drag the bottom sheet down to dismiss it (phones only; it is a side card otherwise).
function enableSheetDrag(panel) {
  let startY = null, startT = 0, dy = 0;
  panel.addEventListener("touchstart", (e) => {
    if (isWide() || panel.scrollTop > 0) return;
    startY = e.touches[0].clientY;
    startT = e.timeStamp;
    dy = 0;
    panel.style.transition = "none";
  }, { passive: true });
  panel.addEventListener("touchmove", (e) => {
    if (startY === null) return;
    dy = e.touches[0].clientY - startY;
    if (dy <= 0) { panel.style.transform = ""; return; } // upward: let the sheet scroll
    e.preventDefault();
    panel.style.transform = `translateY(${dy}px)`;
  }, { passive: false });
  panel.addEventListener("touchend", (e) => {
    if (startY === null) return;
    startY = null;
    const velocity = dy / Math.max(e.timeStamp - startT, 1);
    panel.style.transition = "transform 0.18s ease-out";
    if (dy > 90 || (dy > 30 && velocity > 0.5)) {
      panel.style.transform = "translateY(110%)";
      setTimeout(() => {
        selectGlacier(null);
        panel.style.transition = "";
        panel.style.transform = "";
      }, 180);
    } else {
      panel.style.transform = "";
    }
  });
}

// ---------- Playback ----------
let timer = null;
function step(delta = 1) {
  const ys = meta.years;
  showYear(ys[(ys.indexOf(state.year) + delta + ys.length) % ys.length]);
}
function tick() {
  // Hold the frame until both the shown and the upcoming year have their tiles.
  const current = crevasseLayers.get(state.year);
  const upcoming = crevasseLayers.get(nextYear(state.year));
  if (current?.isLoading() || upcoming?.isLoading()) return;
  step(1);
}
function play() {
  state.playing = true;
  $("play").classList.add("playing");
  $("play").setAttribute("aria-label", "Pause");
  syncLayers();
  clearInterval(timer);
  timer = setInterval(tick, 1000 / state.speed);
}
function stop() {
  if (!state.playing) return;
  state.playing = false;
  $("play").classList.remove("playing");
  $("play").setAttribute("aria-label", "Play");
  clearInterval(timer);
  syncLayers();
}

// ---------- Init ----------
async function init() {
  const [m, g, idx] = await Promise.all([
    fetchJson("data/meta.json"), fetchJson("data/glaciers.json"), fetchJson("data/tiles.json"),
  ]);
  meta = m;
  glaciers = g;
  tileIndex = Object.fromEntries(Object.entries(idx).map(([z, xy]) => [z, new Set(xy.map(([x, y]) => `${x},${y}`))]));

  const h = readHash();
  $("year").min = meta.years[0];
  $("year").max = meta.years.at(-1);
  $("year-ticks").replaceChildren(...meta.years.map((yr) => {
    const s = document.createElement("span");
    s.dataset.year = yr;
    s.textContent = `’${String(yr).slice(2)}`;
    return s;
  }));

  if (h.view) {
    const [z, lat, lng] = h.view.split("/").map(Number);
    map.setView([lat, lng], z);
  } else {
    map.fitBounds(SVALBARD);
  }

  showYear(meta.years.includes(h.year) ? h.year : meta.years.at(-1));
  const t = h.threshold;
  setThreshold(t !== null && t >= 0 && t <= MODELS ? Math.round(t) : state.threshold);
  if (h.outlines === "1") setOutlines(true);
  if (h.glacier) {
    const i = glaciers.findIndex((gl) => gl.id === h.glacier);
    if (i >= 0) {
      await loadOutlines();
      selectGlacier(i, { zoom: h.view ? false : "instant" });
    }
  }

  map.attributionControl.addAttribution(
    `<a href="https://doi.org/${meta.paperDoi}" target="_blank" rel="noopener">Mannerfelt &amp; Schellenberger</a>`,
  );
  $("paper-link").href = `https://doi.org/${meta.paperDoi}`;
  $("paper-link").textContent = `doi:${meta.paperDoi}`;
  $("data-link").href = `https://doi.org/${meta.zenodoDoi}`;
  $("data-link").textContent = `doi:${meta.zenodoDoi}`;

  // The disclaimer greets first visits only; it stays one click away under ⓘ.
  if (!remembered("noticeSeen")) {
    $("notice").hidden = false;
    remember("noticeSeen");
  }
  map.on("moveend", writeHash);
  map.on("zoomend", maybeShowHint);
  maybeShowHint();
  // Fetch outlines (~0.5 MB) once the first view has settled, so the first tap answers at once.
  setTimeout(loadOutlines, 2500);
}

// ---------- First-visit guidance ----------
// Both notes retire for good once seen or used, so returning visitors are not nagged.
// Without storage (private windows) they simply show again next visit.
function remembered(key) {
  try { return localStorage.getItem(key) === "1"; } catch { return false; }
}
function remember(key) {
  try { localStorage.setItem(key, "1"); } catch { /* storage unavailable */ }
}
// Mouse-driven devices get "Click" and hover outlines; touch devices get "Tap".
const finePointer = window.matchMedia("(hover: hover) and (pointer: fine)");
// Below this zoom most glaciers are a few pixels wide, so the hint would invite missed taps.
const HINT_MIN_ZOOM = 7;
function maybeShowHint() {
  if (!$("hint").hidden || remembered("glacierHintDone") || state.glacier !== null) return;
  if (map.getZoom() < HINT_MIN_ZOOM) return;
  $("hint-text").textContent = `${finePointer.matches ? "Click" : "Tap"} a glacier for details`;
  $("hint").hidden = false;
}
function retireHint() {
  $("hint").hidden = true;
  remember("glacierHintDone");
}

// Hovering a glacier (mouse only) shows its outline faintly and a pointer cursor.
let hoverIndex = null;
let hoverLayer = null;
let hoverLatLng = null;
let hoverFrame = 0;
function setHover(index) {
  if (index === state.glacier) index = null;
  if (index === hoverIndex) return;
  hoverIndex = index;
  hoverLayer?.remove();
  hoverLayer = null;
  map.getContainer().classList.toggle("over-glacier", index !== null);
  if (index !== null) {
    hoverLayer = L.polygon(latLngs(index), {
      color: "#333399", weight: 1.5, opacity: 0.55, fill: false, interactive: false, renderer: outlineRenderer,
    }).addTo(map);
  }
}
map.on("mousemove", (e) => {
  if (!finePointer.matches || !outlines || e.originalEvent.buttons) return;
  hoverLatLng = e.latlng;
  hoverFrame ||= requestAnimationFrame(() => {
    hoverFrame = 0;
    setHover(glacierAt(hoverLatLng));
  });
});
map.on("mouseout movestart", () => setHover(null));

// ---------- Events ----------
$("year").addEventListener("input", (e) => { stop(); showYear(+e.target.value); });
$("threshold").addEventListener("input", (e) => setThreshold(+e.target.value));
$("play").addEventListener("click", () => (state.playing ? stop() : play()));
$("speed").addEventListener("click", () => {
  state.speed = SPEEDS[(SPEEDS.indexOf(state.speed) + 1) % SPEEDS.length];
  $("speed").textContent = `${state.speed}×`;
  $("speed").title = `${state.speed} year${state.speed === 1 ? "" : "s"} per second`;
  if (state.playing) play();
});
$("layers-btn").addEventListener("click", () => {
  const open = $("layers").hidden;
  $("layers").hidden = !open;
  $("layers-btn").setAttribute("aria-expanded", open);
});
$("outline-toggle").addEventListener("change", (e) => setOutlines(e.target.checked));
$("opacity").addEventListener("input", (e) => {
  state.opacity = +e.target.value;
  crevasseLayer(state.year).setOpacity(state.opacity);
});
$("panel-close").addEventListener("click", () => selectGlacier(null));
$("about-btn").addEventListener("click", () => $("about").showModal());
$("notice-more").addEventListener("click", () => $("about").showModal());
$("notice-close").addEventListener("click", () => { $("notice").hidden = true; });
$("hint-close").addEventListener("click", retireHint);
$("about").addEventListener("click", (e) => { if (e.target === $("about")) $("about").close(); });
map.on("click", async (e) => {
  if (!$("layers").hidden) {
    $("layers").hidden = true;
    $("layers-btn").setAttribute("aria-expanded", false);
    return;
  }
  await loadOutlines();
  const index = glacierAt(e.latlng);
  if (index !== state.glacier) selectGlacier(index, { zoom: true });
});
document.addEventListener("keydown", (e) => {
  if ($("about").open) return;
  if (e.key === "ArrowRight") { stop(); step(1); e.preventDefault(); }
  else if (e.key === "ArrowLeft") { stop(); step(-1); e.preventDefault(); }
  else if (e.key === " ") { state.playing ? stop() : play(); e.preventDefault(); }
  else if (e.key === "Escape") selectGlacier(null);
});
enableSheetDrag($("panel"));

// Keep Leaflet's bottom controls and the phone sheet above the control bar.
new ResizeObserver(() => {
  document.documentElement.style.setProperty("--controls-h", `${isWide() ? 0 : $("controls").offsetHeight}px`);
}).observe($("controls"));

init().catch((err) => {
  console.error(err);
  document.body.insertAdjacentHTML("beforeend", `<p class="notice">Could not load map data.</p>`);
});
