import { beforeEach, describe, expect, it } from 'vitest';
import { defaultDeviceName, getDeviceId, getDeviceName, setDeviceName } from './device';

const UA = {
  chromeWindows:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
  edgeWindows:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 Edg/130.0.0.0',
  safariIphone:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
  chromeIphone:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/130.0 Mobile/15E148 Safari/604.1',
  firefoxMac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14.5; rv:131.0) Gecko/20100101 Firefox/131.0',
  safariMac:
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15',
  samsungAndroid:
    'Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/25.0 Chrome/121.0.0.0 Mobile Safari/537.36',
  chromeLinux: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
};

describe('defaultDeviceName', () => {
  it('names common browsers and platforms', () => {
    expect(defaultDeviceName(UA.chromeWindows)).toBe('Chrome on Windows');
    expect(defaultDeviceName(UA.edgeWindows)).toBe('Edge on Windows');
    expect(defaultDeviceName(UA.safariIphone)).toBe('Safari on iPhone');
    expect(defaultDeviceName(UA.chromeIphone)).toBe('Chrome on iPhone');
    expect(defaultDeviceName(UA.firefoxMac)).toBe('Firefox on Mac');
    expect(defaultDeviceName(UA.safariMac)).toBe('Safari on Mac');
    expect(defaultDeviceName(UA.samsungAndroid)).toBe('Samsung Internet on Android');
    expect(defaultDeviceName(UA.chromeLinux)).toBe('Chrome on Linux');
  });

  it('falls back when nothing is recognised', () => {
    expect(defaultDeviceName('')).toBe('This device');
    expect(defaultDeviceName('curl/8.0')).toBe('This device');
  });
});

describe('device identity', () => {
  beforeEach(() => localStorage.clear());

  it('creates a permanent random id', () => {
    const id = getDeviceId();
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect(getDeviceId()).toBe(id);
    expect(localStorage.getItem('ll-device-id')).toBe(id);
  });

  it('persists an edited name and falls back to the default when blanked', () => {
    const fallback = getDeviceName();
    expect(setDeviceName('  Kitchen tablet  ')).toBe('Kitchen tablet');
    expect(getDeviceName()).toBe('Kitchen tablet');
    expect(localStorage.getItem('ll-device-name')).toBe('Kitchen tablet');
    expect(setDeviceName('   ')).toBe(fallback);
    expect(localStorage.getItem('ll-device-name')).toBe(null);
  });
});
