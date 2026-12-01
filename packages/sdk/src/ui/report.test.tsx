// @vitest-environment happy-dom
// ReportButton (#894): sign-in first, then reason + note, then submit.
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FreeAppStore } from '../index.js';
import { ReportButton } from './report.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const user = { id: 'gh:1', login: 'a', avatarUrl: null, dateOfBirth: null };
const makeApp = (signedIn: boolean, submit = vi.fn().mockResolvedValue({ duplicate: false })) =>
  ({
    appId: 'demo',
    auth: {
      user: signedIn ? user : null,
      init: async () => {},
      onChange: () => () => {},
      signIn: vi.fn(),
    },
    reports: { submit },
  }) as unknown as FreeAppStore;

let container: HTMLDivElement;
let root: Root;
const mount = (node: ReactNode) =>
  act(async () => {
    root.render(node);
  });
const click = (el: Element | null) =>
  act(async () => {
    (el as HTMLElement).click();
  });
const dialog = () => document.querySelector('[role="dialog"]');

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

describe('ReportButton', () => {
  it('asks a signed-out user to sign in and offers no form', async () => {
    const app = makeApp(false);
    await mount(<ReportButton app={app} contentId="a/4" />);
    await click(container.querySelector('button'));
    expect(dialog()?.textContent).toContain('Sign in to report this');
    expect(dialog()?.querySelector('form')).toBeNull();
    expect(app.reports.submit).not.toHaveBeenCalled();
  });

  it('submits the chosen reason and note, then confirms', async () => {
    const app = makeApp(true);
    await mount(<ReportButton app={app} contentId="a/4" contentType="recording" />);
    await click(container.querySelector('button'));
    await click(dialog()?.querySelector('input[value="poor_quality"]') ?? null);
    const note = dialog()?.querySelector('textarea') as HTMLTextAreaElement;
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
      set?.call(note, ' crackly ');
      note.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      dialog()
        ?.querySelector('form')
        ?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(app.reports.submit).toHaveBeenCalledWith({
      contentId: 'a/4',
      contentType: 'recording',
      reason: 'poor_quality',
      note: 'crackly',
    });
    expect(dialog()?.textContent).toContain('Thanks');
  });

  it('shows the error and keeps the form when sending fails', async () => {
    const app = makeApp(true, vi.fn().mockRejectedValue(new Error('too many reports')));
    await mount(<ReportButton app={app} contentId="a/4" />);
    await click(container.querySelector('button'));
    await act(async () => {
      dialog()
        ?.querySelector('form')
        ?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(dialog()?.querySelector('[role="alert"]')?.textContent).toBe('too many reports');
    expect(dialog()?.querySelector('form')).not.toBeNull();
  });
});
