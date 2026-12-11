/** Low-entropy connection hints only. Never retain the raw User-Agent or use
 * these self-reported details as identity, authorization, or device fingerprint. */
const BROWSERS = [
  'Chrome',
  'Edge',
  'Opera',
  'Firefox',
  'Safari',
  'Samsung Internet',
  'Unknown',
] as const;
const SYSTEMS = [
  'Windows',
  'macOS',
  'macOS or iPadOS',
  'iOS',
  'iPadOS',
  'Android',
  'ChromeOS',
  'Linux',
  'Unknown',
] as const;
const DEVICES = ['computer', 'phone', 'tablet', 'computer-or-tablet', 'unknown'] as const;
export interface RuntimeClient {
  browser: (typeof BROWSERS)[number];
  os: (typeof SYSTEMS)[number];
  deviceType: (typeof DEVICES)[number];
}
export function validateRuntimeClient(value: unknown): value is RuntimeClient {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const client = value as Record<string, unknown>;
  return (
    Object.keys(client).length === 3 &&
    BROWSERS.includes(client.browser as RuntimeClient['browser']) &&
    SYSTEMS.includes(client.os as RuntimeClient['os']) &&
    DEVICES.includes(client.deviceType as RuntimeClient['deviceType'])
  );
}

export function runtimeClient(userAgent: string | undefined): RuntimeClient {
  const ua = (userAgent ?? '').slice(0, 1024);
  let browser: RuntimeClient['browser'] = 'Unknown';
  // Chromium variants carry Chrome and Safari tokens too: specific tokens first.
  if (/(?:Edg|EdgA|EdgiOS|Edge)\//i.test(ua)) browser = 'Edge';
  else if (/(?:OPR|OPiOS|Opera)\/|Opera Mini/i.test(ua)) browser = 'Opera';
  else if (/SamsungBrowser\//i.test(ua)) browser = 'Samsung Internet';
  else if (/(?:Firefox|FxiOS)\//i.test(ua)) browser = 'Firefox';
  else if (/(?:Chrome|CriOS|Chromium)\//i.test(ua)) browser = 'Chrome';
  else if (/Version\/[\d.]+.*Safari\//i.test(ua)) browser = 'Safari';

  let os: RuntimeClient['os'] = 'Unknown';
  let deviceType: RuntimeClient['deviceType'] = 'unknown';
  if (/Windows Phone/i.test(ua)) {
    os = 'Windows';
    deviceType = 'phone';
  } else if (
    /iPad/i.test(ua) ||
    (/Macintosh/i.test(ua) && /Mobile\/|CriOS\/|FxiOS\/|EdgiOS\/|OPiOS\//i.test(ua))
  ) {
    os = 'iPadOS';
    deviceType = 'tablet';
  } else if (/iPhone|iPod/i.test(ua)) {
    os = 'iOS';
    deviceType = 'phone';
  } else if (/Android/i.test(ua)) {
    os = 'Android';
    deviceType = /Mobile/i.test(ua) ? 'phone' : 'tablet';
  } else if (/CrOS/i.test(ua)) {
    os = 'ChromeOS';
    deviceType = 'computer';
  } else if (/Windows NT/i.test(ua)) {
    os = 'Windows';
    deviceType = 'computer';
  } else if (/Macintosh|Mac OS X/i.test(ua)) {
    // iPadOS desktop mode can send exactly Safari's macOS UA, without Mobile.
    // Do not invent an exact hardware identity from indistinguishable strings.
    if (browser === 'Safari') {
      os = 'macOS or iPadOS';
      deviceType = 'computer-or-tablet';
    } else {
      os = 'macOS';
      deviceType = 'computer';
    }
  } else if (/Linux|X11/i.test(ua)) {
    os = 'Linux';
    deviceType = 'computer';
  }
  return { browser, os, deviceType };
}
