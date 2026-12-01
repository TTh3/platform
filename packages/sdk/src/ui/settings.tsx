import { createContext, useCallback, useContext, useSyncExternalStore } from 'react';
import { getPreference, setPreference, watchPreference } from '../persist/prefs.js';

// ---------------------------------------------------------------------------
// Declarative app settings (#896)
//
// An app declares its preferences once (`<Shell settings={[...]}>`). Shell
// renders them on the Settings page and saves each value on the device through
// `@freeappstore/sdk/persist` (`fas:<appId>.settings:<key>`), so they survive
// reloads and sync across tabs with no wiring in the app.
// ---------------------------------------------------------------------------

export type SettingValue = boolean | string | number;

export type SettingOption = string | { value: string; label: string };

interface SettingBase {
  /** Storage key and `useSetting` key: 1-64 characters of letters, digits, ".", "_" or "-". */
  key: string;
  label: string;
  description?: string;
}

export type SettingDefinition =
  | (SettingBase & { type: 'toggle'; default: boolean })
  | (SettingBase & { type: 'select'; options: SettingOption[]; default: string })
  | (SettingBase & {
      type: 'number' | 'slider';
      min?: number;
      max?: number;
      step?: number;
      default: number;
    })
  | (SettingBase & { type: 'text'; default: string; placeholder?: string });

export function settingOptions(def: { options: SettingOption[] }) {
  return def.options.map((o) => (typeof o === 'string' ? { value: o, label: o } : o));
}

function validator(def: SettingDefinition) {
  switch (def.type) {
    case 'toggle':
      return (v: unknown): v is boolean => typeof v === 'boolean';
    case 'select': {
      const values = settingOptions(def).map((o) => o.value);
      return (v: unknown): v is string => typeof v === 'string' && values.includes(v);
    }
    case 'number':
    case 'slider':
      return (v: unknown): v is number =>
        typeof v === 'number' &&
        Number.isFinite(v) &&
        (def.min === undefined || v >= def.min) &&
        (def.max === undefined || v <= def.max);
    case 'text':
      return (v: unknown): v is string => typeof v === 'string';
  }
}

const namespace = (appId: string) => `${appId}.settings`;

// Values that could not be written (blocked storage) stay readable in memory.
const memory = new Map<string, SettingValue>();
const listeners = new Set<() => void>();
const memoryKey = (appId: string, key: string) => `${appId}\u0000${key}`;

export function readSetting(appId: string, def: SettingDefinition): SettingValue {
  const stored = getPreference<SettingValue>(namespace(appId), def.key, validator(def));
  if (stored.ok && stored.value !== undefined) return stored.value;
  const fallback = memory.get(memoryKey(appId, def.key));
  return fallback !== undefined && validator(def)(fallback) ? fallback : def.default;
}

export function writeSetting(appId: string, def: SettingDefinition, value: SettingValue): void {
  const result = setPreference<SettingValue>(namespace(appId), def.key, value, validator(def));
  if (result.ok) memory.delete(memoryKey(appId, def.key));
  else if (result.reason !== 'validation') memory.set(memoryKey(appId, def.key), value);
  for (const listener of listeners) listener();
}

function subscribeSetting(appId: string, key: string, onChange: () => void) {
  listeners.add(onChange);
  const stop = watchPreference(namespace(appId), key, onChange);
  return () => {
    listeners.delete(onChange);
    stop();
  };
}

/** Subscribe a component to one declared setting. Used by the Settings page and `useSetting`. */
export function useSettingValue(
  appId: string,
  def: SettingDefinition,
): [SettingValue, (value: SettingValue) => void] {
  const subscribe = useCallback(
    (onChange: () => void) => subscribeSetting(appId, def.key, onChange),
    [appId, def.key],
  );
  const value = useSyncExternalStore(
    subscribe,
    () => readSetting(appId, def),
    () => def.default,
  );
  const set = useCallback((next: SettingValue) => writeSetting(appId, def, next), [appId, def]);
  return [value, set];
}

export interface SettingsContextValue {
  appId: string;
  settings: SettingDefinition[];
}

export const SettingsContext = createContext<SettingsContextValue | null>(null);

/**
 * Read and change one setting declared on `<Shell settings={[...]}>`. The value
 * is saved on the device and follows changes made in other tabs.
 *
 * ```tsx
 * const [speed, setSpeed] = useSetting<string>('speed');
 * ```
 */
export function useSetting<T extends SettingValue = SettingValue>(
  key: string,
): [T, (value: T) => void] {
  const ctx = useContext(SettingsContext);
  const def = ctx?.settings.find((s) => s.key === key);
  if (!ctx || !def) {
    throw new Error(`useSetting('${key}'): declare it in the settings prop of <Shell>.`);
  }
  return useSettingValue(ctx.appId, def) as unknown as [T, (value: T) => void];
}
