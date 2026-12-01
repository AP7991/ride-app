// ============================================================
//  APP SETTINGS — the only file you normally need to edit.
// ============================================================
export const CONFIG = {
  appName: 'BrisRide',

  // Paste your Firebase web config here (Firebase console → Project settings → Your apps → Web app).
  // While apiKey is empty the app runs in DEMO MODE: everything is stored on this device only,
  // which is handy for trying it out. Fill it in to go live.
  firebase: {
    apiKey: '',
    authDomain: '',
    projectId: '',
    storageBucket: '',
    messagingSenderId: '',
    appId: '',
  },

  // Map start position (Brisbane CBD) and the area address search is limited to (SE Queensland).
  defaultCenter: [-27.4698, 153.0251],
  searchBbox: [152.3, -28.3, 153.6, -26.3], // minLon, minLat, maxLon, maxLat

  // Shown in the privacy policy and help screens.
  businessName: 'BrisRide',
  supportEmail: 'support@example.com',

  // ASAP requests that nobody accepts are cancelled after this many minutes.
  requestTimeoutMin: 15,
  // Scheduled rides must be booked at least this far ahead.
  scheduleMinLeadMin: 30,
  // Accepted scheduled rides become the driver's "current trip" this many minutes before pickup.
  scheduledActiveWindowMin: 60,
  // Drivers get a fatigue reminder after this many hours online.
  fatigueWarnHours: 10,
};
