// In-app updates. The app is a web app, so new code pushed to GitHub is live straight away.
// version.json is the single source of truth: bump it whenever you publish a change and every
// open copy of the app will offer "Update now".
let current = null;
let onAvailable = null;

async function fetchVersion() {
  const r = await fetch('version.json?t=' + Date.now(), { cache: 'no-store' });
  if (!r.ok) throw new Error('Could not reach the update server.');
  return r.json();
}

export async function initUpdates(cb) {
  onAvailable = cb;
  try { current = await fetchVersion(); } catch { current = null; }
  if ('serviceWorker' in navigator) {
    try { await navigator.serviceWorker.register('sw.js'); } catch (e) { console.warn('SW', e); }
  }
  setInterval(() => checkForUpdates(true), 10 * 60 * 1000);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') checkForUpdates(true);
  });
  return current;
}

export const currentVersion = () => current?.version || '—';

export async function checkForUpdates(silent = false) {
  try {
    const latest = await fetchVersion();
    if (!current) { current = latest; return { available: false, latest }; }
    if (latest.version !== current.version) {
      onAvailable?.(latest);
      return { available: true, latest };
    }
    return { available: false, latest };
  } catch (e) {
    if (!silent) throw e;
    return { available: false };
  }
}

export async function applyUpdate() {
  try {
    const regs = (await navigator.serviceWorker?.getRegistrations?.()) || [];
    await Promise.all(regs.map((r) => r.update().catch(() => {})));
    const keys = await caches.keys();
    await Promise.all(keys.map((k) => caches.delete(k)));
  } catch {}
  location.reload();
}
