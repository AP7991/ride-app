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

export function initMap(el, center) {
  map = L.map(el, { zoomControl: false, attributionControl: true }).setView(center, 13);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank">OpenStreetMap</a>',
  }).addTo(map);
  setTimeout(() => map.invalidateSize(), 100);
  return map;
}
export const getMap = () => map;

const ICONS = {
  me: () => L.divIcon({ className: '', html: '<div class="mk mk-me"></div>', iconSize: [22, 22], iconAnchor: [11, 11] }),
  pickup: () => L.divIcon({ className: '', html: '<div class="mk mk-pickup"></div>', iconSize: [18, 18], iconAnchor: [9, 9] }),
  dropoff: () => L.divIcon({ className: '', html: '<div class="mk mk-dropoff"></div>', iconSize: [18, 18], iconAnchor: [9, 9] }),
  car: () => L.divIcon({ className: '', html: '<div class="mk mk-car">🚗</div>', iconSize: [30, 30], iconAnchor: [15, 15] }),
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
  if (coords?.length > 1) routeLine = L.polyline(coords, { color: '#1A3D8F', weight: 5, opacity: 0.9 }).addTo(map);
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
