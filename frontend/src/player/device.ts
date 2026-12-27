// This browser's identity for cross-device playback sync (see
// docs/react-port.md "Client rules"). The id is random and permanent; the
// name is editable on the profile page and defaults to something readable
// derived from the user agent ("Chrome on Windows").

const DEVICE_ID_KEY = 'll-device-id';
const DEVICE_NAME_KEY = 'll-device-name';

function readStorage(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* private mode / storage disabled: the value just won't persist */
  }
}

function randomId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  // crypto.randomUUID needs a secure context; plain-http LAN dev falls back.
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

/** Tells the players of this tab from another tab's (they share the device id). */
export const TAB_ID = randomId();

export function getDeviceId(): string {
  let id = readStorage(DEVICE_ID_KEY);
  if (!id) {
    id = randomId();
    writeStorage(DEVICE_ID_KEY, id);
  }
  return id;
}

/** "Chrome on Windows", "Safari on iPhone", ... from a user-agent string. */
export function defaultDeviceName(userAgent: string): string {
  const ua = userAgent || '';

  let os = '';
  if (/iPhone/.test(ua)) os = 'iPhone';
  else if (/iPad/.test(ua)) os = 'iPad';
  else if (/Android/.test(ua)) os = 'Android';
  else if (/CrOS/.test(ua)) os = 'ChromeOS';
  else if (/Windows/.test(ua)) os = 'Windows';
  // iPadOS 13+ reports itself as a Mac; touch support is the tell, but it
  // isn't in the UA, so it stays "Mac" here.
  else if (/Macintosh|Mac OS X/.test(ua)) os = 'Mac';
  else if (/Linux/.test(ua)) os = 'Linux';

  // Order matters: Edge/Opera/Samsung UAs also contain "Chrome" and
  // "Safari", and Chrome's contains "Safari".
  let browser = '';
  if (/Edg(e|A|iOS)?\//.test(ua)) browser = 'Edge';
  else if (/OPR\/|Opera/.test(ua)) browser = 'Opera';
  else if (/SamsungBrowser\//.test(ua)) browser = 'Samsung Internet';
  else if (/Firefox\/|FxiOS\//.test(ua)) browser = 'Firefox';
  else if (/Chrome\/|CriOS\//.test(ua)) browser = 'Chrome';
  else if (/Safari\//.test(ua)) browser = 'Safari';

  if (browser && os) return `${browser} on ${os}`;
  return browser || os || 'This device';
}

export function getDeviceName(): string {
  const saved = readStorage(DEVICE_NAME_KEY)?.trim();
  if (saved) return saved;
  return defaultDeviceName(typeof navigator === 'undefined' ? '' : navigator.userAgent);
}

/** Persist a new name; a blank name falls back to the default. Returns the effective name. */
export function setDeviceName(name: string): string {
  const trimmed = name.trim().slice(0, 100);
  if (trimmed) writeStorage(DEVICE_NAME_KEY, trimmed);
  else {
    try {
      localStorage.removeItem(DEVICE_NAME_KEY);
    } catch {
      /* ignore */
    }
  }
  return getDeviceName();
}
