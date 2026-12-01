export const $ = (s, r = document) => r.querySelector(s);
export const $$ = (s, r = document) => [...r.querySelectorAll(s)];

export const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export const money = (n) => '$' + Number(n || 0).toFixed(2);
export const round2 = (n) => Math.round(n * 100) / 100;

export const fmtTime = (ms) =>
  new Date(ms).toLocaleString('en-AU', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
export const fmtDate = (ms) => new Date(ms).toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric' });

export function haversineKm(a, b) {
  if (!a || !b) return 0;
  const R = 6371, toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat), dLng = toRad(b.lng - a.lng);
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
}

// Rough driving ETA in minutes from straight-line distance (city average ~30 km/h).
export const etaMin = (a, b) => Math.max(1, Math.round((haversineKm(a, b) * 1.35) / 30 * 60));

export const durationText = (ms) => {
  const m = Math.floor(ms / 60000), h = Math.floor(m / 60);
  return h ? `${h}h ${m % 60}m` : `${m}m`;
};

// Route geometry is stored as a compact string because Firestore does not allow nested arrays.
export const encodeCoords = (coords) =>
  (coords || []).map(([lat, lng]) => lat.toFixed(5) + ',' + lng.toFixed(5)).join(';');
export const decodeCoords = (s) => (s ? s.split(';').map((p) => p.split(',').map(Number)) : []);

// Keep at most `max` points so ride documents stay small.
export function thin(coords, max = 250) {
  if (!coords || coords.length <= max) return coords || [];
  const step = coords.length / max, out = [];
  for (let i = 0; i < coords.length; i += step) out.push(coords[Math.floor(i)]);
  out.push(coords[coords.length - 1]);
  return out;
}

export const toLocalInput = (ms) => {
  const d = new Date(ms), p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
};

export const initials = (name) => (String(name || '?').trim()[0] || '?').toUpperCase();
