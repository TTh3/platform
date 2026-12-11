import { describe, expect, it } from 'vitest';
import { runtimeClient, validateRuntimeClient } from './runtime-client.js';

const chrome = 'AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36';
const safari = 'AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15';
describe('coarse app connection details', () => {
  it.each([
    [`Mozilla/5.0 (Windows NT 10.0; Win64; x64) ${chrome}`, 'Chrome', 'Windows', 'computer'],
    [`Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ${chrome}`, 'Chrome', 'macOS', 'computer'],
    [
      `Mozilla/5.0 (Windows NT 10.0; Win64; x64) ${chrome} Edg/142.0`,
      'Edge',
      'Windows',
      'computer',
    ],
    [`Mozilla/5.0 (Linux; Android 10; K) ${chrome} Mobile EdgA/142.0`, 'Edge', 'Android', 'phone'],
    [
      `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ${chrome} OPR/124.0`,
      'Opera',
      'macOS',
      'computer',
    ],
    [
      `Mozilla/5.0 (Linux; Android 10; K) ${chrome} Mobile SamsungBrowser/28.0`,
      'Samsung Internet',
      'Android',
      'phone',
    ],
    [
      'Mozilla/5.0 (X11; Linux x86_64; rv:141.0) Gecko/20100101 Firefox/141.0',
      'Firefox',
      'Linux',
      'computer',
    ],
    [`Mozilla/5.0 (X11; CrOS x86_64 16371.0.0) ${chrome}`, 'Chrome', 'ChromeOS', 'computer'],
    [`Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) ${safari}`, 'Safari', 'iOS', 'phone'],
    [
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 CriOS/142.0 Mobile/15E148 Safari/604.1',
      'Chrome',
      'iOS',
      'phone',
    ],
    [
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 FxiOS/142.0 Mobile/15E148 Safari/604.1',
      'Firefox',
      'iOS',
      'phone',
    ],
    [
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 EdgiOS/142.0 Mobile/15E148 Safari/604.1',
      'Edge',
      'iOS',
      'phone',
    ],
    [
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 OPiOS/99.0 Mobile/15E148 Safari/604.1',
      'Opera',
      'iOS',
      'phone',
    ],
    [`Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) ${safari}`, 'Safari', 'iPadOS', 'tablet'],
    [
      `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ${safari} Mobile/15E148`,
      'Safari',
      'iPadOS',
      'tablet',
    ],
    [
      `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ${safari}`,
      'Safari',
      'macOS or iPadOS',
      'computer-or-tablet',
    ],
    [
      `Mozilla/5.0 (Linux; Android 13; Tablet-Secret-Model) ${chrome}`,
      'Chrome',
      'Android',
      'tablet',
    ],
    [undefined, 'Unknown', 'Unknown', 'unknown'],
    ['unrecognized-device 192.0.2.1 private-hostname', 'Unknown', 'Unknown', 'unknown'],
  ])(
    'normalizes %s without retaining versions or hardware identifiers',
    (ua, browser, os, deviceType) => {
      const client = runtimeClient(ua);
      expect(client).toEqual({ browser, os, deviceType });
      expect(validateRuntimeClient(client)).toBe(true);
      expect(JSON.stringify(client)).not.toMatch(/142|192\.0\.2|private-hostname|Secret-Model/);
    },
  );
  it('bounds the input and accepts only the closed metadata schema', () => {
    expect(runtimeClient('x'.repeat(1024) + chrome).browser).toBe('Unknown');
    for (const value of [
      null,
      [],
      {},
      { browser: 'secret', os: 'Windows', deviceType: 'computer' },
      { browser: 'Chrome', os: 'Windows', deviceType: 'computer', userAgent: 'raw' },
      { browser: 'Chrome', os: 'Windows', deviceType: 'phone'.repeat(1000) },
    ])
      expect(validateRuntimeClient(value)).toBe(false);
  });
});
