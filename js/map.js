// Map + free location services:
//   Tiles:     OpenStreetMap (tile.openstreetmap.org) — attribution required, light use only.
//   Search:    Photon by Komoot (photon.komoot.io) — free, allows type-ahead search.
//   Routing:   OSRM public server (router.project-osrm.org) — free demo server.
// If routing fails we fall back to a straight-line estimate so the app keeps working.
import { CONFIG } from './config.js';
import { haversineKm } from './util.js';

const L = window.L;
let map = null;
const markers = new Map();
let routeLine = null;

// ---------- base map
// Primary: OpenFreeMap vector tiles (free, no key, no limits) drawn by MapLibre and recoloured in Chubra's palette.
// Fallback: plain OpenStreetMap raster tiles if the phone can't do WebGL or OpenFreeMap is unreachable.
const STYLE_URL = 'https://tiles.openfreemap.org/styles/positron';
const OSM_ATTR = '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank">OpenStreetMap</a>';

// Chubra map colours, applied by layer id to the Positron style.
const PALETTE = {
  background: '#F4F6FA',
  park: '#DDEFE3', landcover_wood: '#D6EBDD',
  water: '#BBD5F2', waterway: '#A9CAEE',
  landuse_residential: '#EEF1F6',
  building: ['#E3E8F0', '#D6DDE8'],
  highway_minor: '#FFFFFF', highway_path: '#F7F8FB',
  highway_major_casing: '#D3DAE6', highway_major_inner: '#FFFFFF',
  highway_motorway_casing: '#E9C46A', highway_motorway_inner: '#FFE7A6',
  highway_motorway_bridge_casing: '#E9C46A', highway_motorway_bridge_inner: '#FFE7A6',
  'aeroway-area': '#E8EEFB', 'aeroway-runway': '#D3DCEF',
};
const TEXT = { city: '#14213D', town: '#22335C', other: '#5F6B85', road: '#5F6B85', water: '#2D5BA8' };

function recolour(style) {
  for (const l of style.layers) {
    const p = (l.paint ||= {});
    const c = PALETTE[l.id];
    if (c && l.type === 'background') p['background-color'] = c;
    else if (c && l.type === 'fill') {
      p['fill-color'] = Array.isArray(c) ? c[0] : c;
      if (Array.isArray(c)) p['fill-outline-color'] = c[1];
    } else if (c && l.type === 'line') p['line-color'] = c;
    if (l.type === 'symbol') {
      const id = l.id;
      const col = id.startsWith('water') ? TEXT.water
        : /city|country|state/.test(id) ? TEXT.city
        : /town|village/.test(id) ? TEXT.town
        : id.startsWith('highway-name') ? TEXT.road : TEXT.other;
      if (!id.includes('shield')) { p['text-color'] = col; p['text-halo-color'] = 'rgba(255,255,255,0.9)'; }
    }
  }
  return style;
}

function loadScript(src) {
  return new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = src; s.onload = res; s.onerror = () => rej(new Error('load ' + src));
    document.head.appendChild(s);
  });
}
function loadCss(href) {
  const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = href; document.head.appendChild(l);
}
function hasWebGL() {
  try { const c = document.createElement('canvas'); return !!(c.getContext('webgl2') || c.getContext('webgl')); } catch { return false; }
}

function addRasterFallback() {
  if (!map || map._chubraBase) return;
  map._chubraBase = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: OSM_ATTR }).addTo(map);
}

async function addVectorBase() {
  if (!hasWebGL()) throw new Error('no webgl');
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 6000);
  const stylePromise = fetch(STYLE_URL, { signal: ctl.signal }).then((r) => { if (!r.ok) throw new Error('style'); return r.json(); });
  stylePromise.catch(() => {}); // handled below; avoids an unhandled-rejection warning while scripts load
  loadCss('vendor/maplibre/maplibre-gl.css');
  await loadScript('vendor/maplibre/maplibre-gl.js');
  await loadScript('vendor/maplibre/leaflet-maplibre-gl.js');
  const style = recolour(await stylePromise);
  clearTimeout(t);
  if (map._chubraBase) return;
  map._chubraBase = L.maplibreGL({ style }).addTo(map);
  // Required credits for OpenFreeMap / OpenMapTiles / OpenStreetMap data.
  map.attributionControl.addAttribution(
    '<a href="https://openfreemap.org" target="_blank">OpenFreeMap</a> &copy; <a href="https://www.openmaptiles.org/" target="_blank">OpenMapTiles</a> ' + OSM_ATTR);
  map._chubraBase.getMaplibreMap?.().on('error', (e) => console.warn('map', e?.error?.message || e));
}

export function initMap(el, center) {
  map = L.map(el, { zoomControl: false, attributionControl: true }).setView(center, 13);
  map._chubraBase = null;
  addVectorBase().catch((e) => { console.warn('Vector map unavailable, using fallback:', e.message); addRasterFallback(); });
  setTimeout(() => map.invalidateSize(), 100);
  return map;
}
export const getMap = () => map;

const ICONS = {
  me: () => L.divIcon({ className: '', html: '<div class="mk mk-me"></div>', iconSize: [22, 22], iconAnchor: [11, 11] }),
  pickup: () => L.divIcon({ className: '', html: '<div class="mk mk-pickup"></div>', iconSize: [18, 18], iconAnchor: [9, 9] }),
  dropoff: () => L.divIcon({ className: '', html: '<div class="mk mk-dropoff"></div>', iconSize: [18, 18], iconAnchor: [9, 9] }),
  car: () => L.divIcon({ className: '', html: `<div class="mk mk-car"><svg viewBox="0 0 24 40" width="18" height="30" aria-hidden="true">
      <rect x="2" y="2" width="20" height="36" rx="7" fill="#1A3D8F" stroke="#fff" stroke-width="2"/>
      <rect x="5" y="9" width="14" height="7" rx="2" fill="#BBD5F2"/><rect x="5" y="27" width="14" height="5" rx="2" fill="#BBD5F2"/>
      <rect x="9" y="3.5" width="6" height="2" rx="1" fill="#FFC53D"/></svg></div>`, iconSize: [30, 30], iconAnchor: [15, 15] }),
  request: () => L.divIcon({ className: '', html: '<div class="mk mk-req">●</div>', iconSize: [22, 22], iconAnchor: [11, 11] }),
};

export function setMarker(key, p, kind) {
  if (!map || !p) return;
  const ll = [p.lat, p.lng];
  const m = markers.get(key);
  if (m && m._kind === kind) { m.setLatLng(ll); return; }
  if (m) m.remove();
  const nm = L.marker(ll, { icon: ICONS[kind](), interactive: false, keyboard: false }).addTo(map);
  nm._kind = kind;
  markers.set(key, nm);
}
export function clearMarker(key) {
  const m = markers.get(key);
  if (m) { m.remove(); markers.delete(key); }
}
export function clearMarkersWithPrefix(prefix) {
  for (const k of [...markers.keys()]) if (k.startsWith(prefix)) clearMarker(k);
}

export function setRoute(coords) {
  if (!map) return;
  clearRoute();
  if (coords?.length > 1) {
    routeLine = L.layerGroup([
      L.polyline(coords, { color: '#FFFFFF', weight: 9, opacity: 0.95, lineCap: 'round', lineJoin: 'round' }),
      L.polyline(coords, { color: '#1A3D8F', weight: 5, opacity: 1, lineCap: 'round', lineJoin: 'round' }),
    ]).addTo(map);
  }
}
export function clearRoute() {
  if (routeLine) { routeLine.remove(); routeLine = null; }
}

// Fit points into the part of the map not covered by the bottom sheet.
export function fitTo(points) {
  const pts = points.filter(Boolean).map((p) => (Array.isArray(p) ? p : [p.lat, p.lng]));
  if (!map || !pts.length) return;
  const sheet = document.getElementById('sheet');
  const bottom = (sheet?.offsetHeight || 0) + 30;
  if (pts.length === 1) {
    map.setView(pts[0], 15);
    map.panBy([0, bottom / 2], { animate: false });
    return;
  }
  map.fitBounds(L.latLngBounds(pts), { paddingTopLeft: [40, 90], paddingBottomRight: [40, bottom], maxZoom: 16 });
}
export const centerOf = () => { const c = map.getCenter(); return { lat: c.lat, lng: c.lng }; };

async function getJSON(url, ms = 8000) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  try {
    const r = await fetch(url, { signal: ctl.signal });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return await r.json();
  } finally { clearTimeout(t); }
}

function photonLabel(p) {
  const street = [p.housenumber, p.street].filter(Boolean).join(' ');
  const main = p.name || street || p.city || 'Unnamed place';
  const area = [p.name && street ? street : null, p.district || p.locality, p.city !== main ? p.city : null]
    .filter(Boolean).join(', ');
  return { main, area };
}

export async function searchPlaces(q, near) {
  const [a, b, c, d] = CONFIG.searchBbox;
  const n = near || { lat: CONFIG.defaultCenter[0], lng: CONFIG.defaultCenter[1] };
  const url = `https://photon.komoot.io/api/?q=${encodeURIComponent(q)}&limit=7&lang=en&lat=${n.lat}&lon=${n.lng}&bbox=${a},${b},${c},${d}`;
  const data = await getJSON(url);
  return (data.features || []).map((f) => {
    const { main, area } = photonLabel(f.properties || {});
    const [lng, lat] = f.geometry.coordinates;
    return { lat, lng, label: main, area };
  });
}

export async function reverseGeocode(p) {
  try {
    const data = await getJSON(`https://photon.komoot.io/reverse?lat=${p.lat}&lon=${p.lng}&lang=en&limit=1`, 6000);
    const f = data.features?.[0];
    if (!f) throw new Error('none');
    const { main, area } = photonLabel(f.properties || {});
    return area ? `${main}, ${area.split(', ')[0]}` : main;
  } catch {
    return `${p.lat.toFixed(5)}, ${p.lng.toFixed(5)}`;
  }
}

export async function getRoute(a, b) {
  try {
    const url = `https://router.project-osrm.org/route/v1/driving/${a.lng},${a.lat};${b.lng},${b.lat}?overview=full&geometries=geojson`;
    const data = await getJSON(url, 10000);
    const r = data.routes?.[0];
    if (!r) throw new Error('no route');
    return {
      km: r.distance / 1000,
      min: r.duration / 60,
      coords: r.geometry.coordinates.map(([lng, lat]) => [lat, lng]),
      estimated: false,
    };
  } catch {
    const km = haversineKm(a, b) * 1.35;
    return { km, min: (km / 32) * 60, coords: [[a.lat, a.lng], [b.lat, b.lng]], estimated: true };
  }
}

// Opens turn-by-turn navigation in the driver's own maps app (free).
export const navUrl = (p) => `https://www.google.com/maps/dir/?api=1&destination=${p.lat},${p.lng}&travelmode=driving`;
