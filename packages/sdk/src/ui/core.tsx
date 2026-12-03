import { useCallback, useSyncExternalStore } from 'react';
import type { AuthProvider } from '../auth.js';
import { useTheme } from '../hooks.js';
import type { FreeAppStore } from '../index.js';
import { createPreferenceStore } from '../preferences.js';
import type { User } from '../types.js';

// ---------------------------------------------------------------------------
// Avatar
// ---------------------------------------------------------------------------

export interface AvatarProps {
  user: User | null;
  size?: number;
}

/** Account avatar, initial fallback, or a generic profile icon when signed out. */
export function Avatar({ user, size = 32 }: AvatarProps) {
  if (user?.avatarUrl) {
    return (
      <img
        src={user.avatarUrl}
        alt={user.login}
        width={size}
        height={size}
        className="rounded-full block"
      />
    );
  }

  if (!user) {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <circle cx="12" cy="8" r="4" />
        <path d="M5 21v-2a7 7 0 0 1 14 0v2" />
      </svg>
    );
  }
  const initial = user.login.charAt(0).toUpperCase();
  return (
    <div
      className="rounded-full bg-accent text-white flex items-center justify-center font-bold"
      // Dynamic: Avatar dimensions and initial font size follow the caller size prop.
      style={{ width: size, height: size, fontSize: size * 0.45 }}
    >
      {initial}
    </div>
  );
}

// ---------------------------------------------------------------------------
// SignInButton
// ---------------------------------------------------------------------------

export interface SignInButtonProps {
  app: FreeAppStore;
  label?: string;
  provider?: Exclude<AuthProvider, 'email'>;
  /** Use an avatar icon below the medium breakpoint for compact header layouts. */
  compactOnMobile?: boolean;
}

/** Sign-in action for the selected OAuth provider (GitHub by default). */
export function SignInButton({
  app,
  provider = 'github',
  label = `Sign in with ${{ github: 'GitHub', google: 'Google', apple: 'Apple' }[provider]}`,
  compactOnMobile = false,
}: SignInButtonProps) {
  return (
    <button
      type="button"
      onClick={() => app.auth.signIn(provider)}
      aria-label={label}
      title={compactOnMobile ? label : undefined}
      className={
        compactOnMobile
          ? 'w-9 h-9 shrink-0 rounded-full border border-line bg-panel text-ink inline-flex items-center justify-center p-0 md:w-auto md:h-auto md:rounded md:border-0 md:bg-accent md:text-white md:p-[0.6rem_1.5rem] text-[0.9rem] font-bold cursor-pointer font-[inherit]'
          : 'bg-accent text-white border-0 p-[0.6rem_1.5rem] rounded text-[0.9rem] font-bold cursor-pointer font-[inherit]'
      }
    >
      {compactOnMobile ? (
        <>
          <svg
            width="20"
            height="20"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
            className="md:hidden"
          >
            <circle cx="12" cy="8" r="4" />
            <path d="M5 21v-2a7 7 0 0 1 14 0v2" />
          </svg>
          <span className="hidden md:inline">{label}</span>
        </>
      ) : (
        label
      )}
    </button>
  );
}

// ---------------------------------------------------------------------------
// ThemeToggle
// ---------------------------------------------------------------------------

/** Sun/moon toggle button. Cycles: system -> light -> dark. */
export function ThemeToggle() {
  const { theme, preference, setPreference } = useTheme();

  const cycle = useCallback(() => {
    const order: Array<'system' | 'light' | 'dark'> = ['system', 'light', 'dark'];
    const idx = order.indexOf(preference);
    setPreference(order[(idx + 1) % order.length]!);
  }, [preference, setPreference]);

  const icon =
    theme === 'dark' ? (
      <svg
        width="18"
        height="18"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <circle cx="12" cy="12" r="5" />
        <line x1="12" y1="1" x2="12" y2="3" />
        <line x1="12" y1="21" x2="12" y2="23" />
        <line x1="4.22" y1="4.22" x2="5.64" y2="5.64" />
        <line x1="18.36" y1="18.36" x2="19.78" y2="19.78" />
        <line x1="1" y1="12" x2="3" y2="12" />
        <line x1="21" y1="12" x2="23" y2="12" />
        <line x1="4.22" y1="19.78" x2="5.64" y2="18.36" />
        <line x1="18.36" y1="5.64" x2="19.78" y2="4.22" />
      </svg>
    ) : (
      <svg
        width="18"
        height="18"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
      </svg>
    );

  return (
    <button
      type="button"
      onClick={cycle}
      aria-label={`Theme: ${preference}`}
      title={`Theme: ${preference}`}
      className="w-[44px] h-[44px] rounded border border-line bg-panel text-ink inline-flex items-center justify-center cursor-pointer p-0 font-[inherit]"
    >
      {icon}
    </button>
  );
}

// ---------------------------------------------------------------------------
// TextSizeToggle
// ---------------------------------------------------------------------------

/**
 * Text size steps, smallest first. `scale` is the root font-size, so every
 * rem-based size in the app follows it (browser zoom keeps working too).
 */
export const TEXT_SIZES = [
  { value: 'sm', label: 'Small', short: 'A\u2212', scale: '87.5%' },
  { value: 'default', label: 'Default', short: 'A', scale: '' },
  { value: 'lg', label: 'Large', short: 'A+', scale: '112.5%' },
  { value: 'xl', label: 'Extra large', short: 'A++', scale: '137.5%' },
  { value: 'xxl', label: 'Huge', short: 'A+++', scale: '175%' },
] as const;

export type TextSize = (typeof TEXT_SIZES)[number]['value'];

function textSizeStep(size: TextSize) {
  return TEXT_SIZES.find((step) => step.value === size) ?? TEXT_SIZES[1];
}

function applyTextSize(size: TextSize): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  if (size === 'default') {
    delete root.dataset.text;
  } else {
    root.dataset.text = size;
  }
  // Set the scale here too, so apps without their own `data-text` CSS get every step.
  root.style.fontSize = textSizeStep(size).scale;
}

const textSizeStore = createPreferenceStore({
  key: 'stores-text-size',
  defaultValue: 'default' as TextSize,
  parse: (stored): TextSize =>
    TEXT_SIZES.some((step) => step.value === stored) ? (stored as TextSize) : 'default',
  resolve: (size) => size,
  apply: applyTextSize,
});

/** Shared text size state for the topbar, Profile page, and custom controls. */
export function useTextSize() {
  const size = useSyncExternalStore(
    textSizeStore.subscribe,
    textSizeStore.getSnapshot,
    textSizeStore.getSnapshot,
  );
  return { size, setSize: textSizeStore.set };
}

/** Text size toggle. Cycles default -> larger steps -> small -> default. Sized in px, like the whole topbar, so it never grows with the text size it sets (#915). */
export function TextSizeToggle() {
  const { size, setSize } = useTextSize();

  const cycle = useCallback(() => {
    const order: TextSize[] = ['default', 'lg', 'xl', 'xxl', 'sm'];
    const idx = order.indexOf(size);
    setSize(order[(idx + 1) % order.length]!);
  }, [size, setSize]);

  const step = textSizeStep(size);
  const label = step.short;
  const title = `Text: ${step.label.toLowerCase()}`;

  return (
    <button
      type="button"
      onClick={cycle}
      aria-label={title}
      title={title}
      className="min-w-[44px] h-[44px] rounded border border-line bg-panel text-ink inline-flex items-center justify-center cursor-pointer px-[6px] py-0 font-[inherit] text-[13px] leading-[16px] font-bold"
    >
      {label}
    </button>
  );
}
