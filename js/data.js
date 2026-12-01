// Chooses the backend: Firebase when configured, otherwise the on-device demo backend.
// Both expose exactly the same functions, so the rest of the app doesn't care which is used.
//
// Collections:
//   users/{uid}            name, phone, email, role ('rider' | 'driver' | 'admin')
//   drivers/{uid}          public driver info: name, phone, car, payId, status, online, location, rating
//   driverCompliance/{uid} private: DA + BHSL numbers and expiry dates (driver + admin only)
//   rides/{id}             every booking (kept for the TMR record-keeping requirement)
//   config/pricing         fares + commission
import { CONFIG } from './config.js';

export async function createBackend() {
  if (CONFIG.firebase?.apiKey) {
    const m = await import('./backend-firebase.js');
    return m.create();
  }
  const m = await import('./backend-demo.js');
  return m.create();
}
