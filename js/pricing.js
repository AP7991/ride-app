import { haversineKm, round2 } from './util.js';

// Default fares (AUD, GST inclusive). The admin screen can change these; saved values override these.
export const DEFAULT_PRICING = {
  base: 2.8,
  perKm: 1.4,
  perMin: 0.4,
  bookingFee: 1.5,
  minFare: 10,
  airportFee: 5,
  commissionPct: 15, // what you keep from each completed trip driven by someone else
  types: {
    standard: { label: 'Standard', seats: 4, mult: 1, icon: '🚗' },
    xl: { label: 'XL', seats: 6, mult: 1.5, icon: '🚐' },
  },
};

// Brisbane Airport domestic + international terminals.
export const AIRPORT_POINTS = [
  { lat: -27.3842, lng: 153.118 },
  { lat: -27.4038, lng: 153.1097 },
];
export const AIRPORT_PLACE = { lat: -27.3842, lng: 153.118, label: 'Brisbane Airport (Domestic)' };

export const nearAirport = (p) => !!p && AIRPORT_POINTS.some((a) => haversineKm(a, p) < 1.5);

export function mergePricing(saved) {
  const s = saved || {};
  const types = {};
  for (const [k, v] of Object.entries(DEFAULT_PRICING.types)) types[k] = { ...v, ...(s.types?.[k] || {}) };
  return { ...DEFAULT_PRICING, ...s, types };
}

export function quote(pr, { km, min, type, pickup, dropoff }) {
  const t = pr.types[type] || pr.types.standard;
  let trip = (pr.base + pr.perKm * km + pr.perMin * min) * t.mult;
  trip = Math.max(trip, pr.minFare * t.mult);
  const airport = nearAirport(pickup) || nearAirport(dropoff) ? pr.airportFee : 0;
  const total = round2(trip + pr.bookingFee + airport);
  return { trip: round2(trip), bookingFee: pr.bookingFee, airport, total };
}

export const commissionOf = (fare, pct) => round2((fare * (pct || 0)) / 100);
