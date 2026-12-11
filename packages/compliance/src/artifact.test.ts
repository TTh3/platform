import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { checkArtifactFiles, registersServiceWorker } from './artifact.js';

describe('built artifact compliance', () => {
  it('detects trackers and ads embedded in built JavaScript', () => {
    const results = checkArtifactFiles(
      new Map([['assets/index.js', 'gtag("config", "G-123"); adsbygoogle.push({});']]),
    );
    expect(results.map((r) => r.status)).toEqual(['fail', 'fail', 'pass']);
  });

  it('detects payment APIs in shipped code', () => {
    const results = checkArtifactFiles(new Map([['assets/pay.js', 'new PaymentRequest([]);']]));
    expect(results.find((r) => r.name === 'No payments (built artifact)')?.status).toBe('fail');
  });

  it('passes a clean artifact', () => {
    expect(
      checkArtifactFiles(new Map([['index.html', '<main>hello</main>']])).every(
        (r) => r.status === 'pass',
      ),
    ).toBe(true);
  });
});

describe('service worker registration', () => {
  it('finds the actual console bootstrap that registers the shell worker', () => {
    const script = readFileSync(
      new URL('../../../sites/console/web/public/register-shell.js', import.meta.url),
      'utf8',
    );
    const html = readFileSync(
      new URL('../../../sites/console/web/index.html', import.meta.url),
      'utf8',
    );
    expect(html).toContain('<script src="./register-shell.js"></script>');
    expect(registersServiceWorker('register-shell.js', script)).toBe(true);
  });

  it('finds a minified registration call', () => {
    expect(
      registersServiceWorker('assets/i.js', 'navigator.serviceWorker.register(e,{scope:"/"})'),
    ).toBe(true);
  });

  it('ignores a call that is only commented out', () => {
    expect(
      registersServiceWorker('assets/i.js', '// navigator.serviceWorker.register("/sw.js")'),
    ).toBe(false);
    expect(registersServiceWorker('index.html', '<!-- serviceWorker.register("/sw.js") -->')).toBe(
      false,
    );
  });
});
