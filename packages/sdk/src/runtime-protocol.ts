/** Bounded, content-free tool contract shared by the SDK and hosted relay (#963). */
export const RUNTIME_LIMITS = {
  maxFrameBytes: 16 * 1024,
  metadataBytes: 8 * 1024,
  maxArgsBytes: 8 * 1024,
  maxResultBytes: 12 * 1024,
  maxTools: 16,
  maxSessions: 4,
  maxSessionsPerApp: 2,
  joinsPerDay: 32,
  callsPerSession: 100,
  callsPerMinute: 30,
  requestsPerMinute: 60,
  concurrentCalls: 2,
  bytesPerSession: 512 * 1024,
  framesPerSession: 256,
  ticketSeconds: 30,
  leaseMs: 15 * 60 * 1000,
  idleMs: 2 * 60 * 1000,
  callTimeoutMs: 10 * 1000,
} as const;
/** Explicit remembered consent permits longer, idle hibernating availability; manual defaults stay unchanged. */
export const RUNTIME_AVAILABILITY_LIMITS = { leaseMs: 8 * 60 * 60 * 1000, idleMs: 0 } as const;
export type RuntimeMode = 'manual' | 'while-open';
export const runtimeLeaseMs = (mode?: RuntimeMode) =>
  mode === 'while-open' ? RUNTIME_AVAILABILITY_LIMITS.leaseMs : RUNTIME_LIMITS.leaseMs;
export const runtimeIdleMs = (mode?: RuntimeMode) =>
  mode === 'while-open' ? RUNTIME_AVAILABILITY_LIMITS.idleMs : RUNTIME_LIMITS.idleMs;
export const RUNTIME_TOOL_RE = /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/;
export const RUNTIME_SESSION_RE = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
export type RuntimePermission = 'app_read' | 'app_write' | 'app_destructive';
export interface RuntimeSchema {
  type: 'object' | 'array' | 'string' | 'number' | 'integer' | 'boolean' | 'null';
  description?: string;
  title?: string;
  properties?: Record<string, RuntimeSchema>;
  required?: string[];
  additionalProperties?: boolean;
  items?: RuntimeSchema;
  minItems?: number;
  maxItems?: number;
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
  enum?: Array<string | number | boolean | null>;
}
export interface RuntimeToolDefinition {
  name: string;
  description: string;
  inputSchema: RuntimeSchema;
  readOnly: boolean;
  destructive: boolean;
}
export const runtimeJsonBytes = (value: unknown): number => {
  try {
    const text = JSON.stringify(value);
    return typeof text === 'string' ? new TextEncoder().encode(text).length : Infinity;
  } catch {
    return Infinity;
  }
};
const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const safeKey = (key: string) => !['__proto__', 'prototype', 'constructor'].includes(key);
const common = ['type', 'description', 'title', 'enum'];
const keysByType: Record<string, string[]> = {
  object: ['properties', 'required', 'additionalProperties'],
  array: ['items', 'minItems', 'maxItems'],
  string: ['minLength', 'maxLength'],
  number: ['minimum', 'maximum'],
  integer: ['minimum', 'maximum'],
  boolean: [],
  null: [],
};
/** A deliberately small JSON Schema subset; unsupported constraints fail closed. */
export function validateRuntimeSchema(value: unknown, depth = 0): value is RuntimeSchema {
  if (!record(value) || depth > 8 || typeof value.type !== 'string') return false;
  if (!Object.hasOwn(keysByType, value.type)) return false;
  const allowed = keysByType[value.type];
  if (!allowed || Object.keys(value).some((k) => !common.includes(k) && !allowed.includes(k)))
    return false;
  for (const key of ['description', 'title'])
    if (value[key] !== undefined && (typeof value[key] !== 'string' || value[key].length > 256))
      return false;
  if (
    value.enum !== undefined &&
    (!Array.isArray(value.enum) ||
      value.enum.length < 1 ||
      value.enum.length > 32 ||
      value.enum.some(
        (v) =>
          (v !== null && !['string', 'number', 'boolean'].includes(typeof v)) ||
          (typeof v === 'number' && !Number.isFinite(v)),
      ))
  )
    return false;
  if (value.type === 'object') {
    if (
      value.properties !== undefined &&
      (!record(value.properties) ||
        Object.keys(value.properties).length > 32 ||
        Object.entries(value.properties).some(
          ([k, schema]) =>
            !safeKey(k) || k.length > 64 || !validateRuntimeSchema(schema, depth + 1),
        ))
    )
      return false;
    if (
      value.required !== undefined &&
      (!Array.isArray(value.required) ||
        value.required.length > 32 ||
        value.required.some(
          (k) =>
            typeof k !== 'string' ||
            !safeKey(k) ||
            !record(value.properties) ||
            !Object.hasOwn(value.properties, k),
        ))
    )
      return false;
    if (value.additionalProperties !== undefined && typeof value.additionalProperties !== 'boolean')
      return false;
  }
  if (value.type === 'array' && !validateRuntimeSchema(value.items, depth + 1)) return false;
  for (const key of ['minItems', 'maxItems', 'minLength', 'maxLength'])
    if (
      value[key] !== undefined &&
      (typeof value[key] !== 'number' ||
        !Number.isInteger(value[key]) ||
        value[key] < 0 ||
        value[key] > 8192)
    )
      return false;
  for (const key of ['minimum', 'maximum'])
    if (
      value[key] !== undefined &&
      (typeof value[key] !== 'number' || !Number.isFinite(value[key]))
    )
      return false;
  for (const [lo, hi] of [
    ['minItems', 'maxItems'],
    ['minLength', 'maxLength'],
    ['minimum', 'maximum'],
  ]) {
    const lower = value[lo!],
      upper = value[hi!];
    if (typeof lower === 'number' && typeof upper === 'number' && lower > upper) return false;
  }
  return true;
}
function safeJson(value: unknown, depth = 0): boolean {
  if (depth > 16) return false;
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (Array.isArray(value))
    return value.length <= 8192 && value.every((v) => safeJson(v, depth + 1));
  return (
    record(value) &&
    Object.keys(value).length <= 256 &&
    Object.entries(value).every(([k, v]) => safeKey(k) && safeJson(v, depth + 1))
  );
}
function matches(schema: RuntimeSchema, value: unknown): boolean {
  if (schema.enum && !schema.enum.includes(value as never)) return false;
  if (schema.type === 'null') return value === null;
  if (schema.type === 'boolean') return typeof value === 'boolean';
  if (schema.type === 'string')
    return (
      typeof value === 'string' &&
      Array.from(value).length >= (schema.minLength ?? 0) &&
      Array.from(value).length <= (schema.maxLength ?? Infinity)
    );
  if (schema.type === 'number' || schema.type === 'integer')
    return (
      typeof value === 'number' &&
      Number.isFinite(value) &&
      (schema.type !== 'integer' || Number.isInteger(value)) &&
      value >= (schema.minimum ?? -Infinity) &&
      value <= (schema.maximum ?? Infinity)
    );
  if (schema.type === 'array')
    return (
      Array.isArray(value) &&
      value.length >= (schema.minItems ?? 0) &&
      value.length <= (schema.maxItems ?? Infinity) &&
      value.every((v) => matches(schema.items!, v))
    );
  if (!record(value)) return false;
  return (
    (schema.required ?? []).every((k) => Object.hasOwn(value, k)) &&
    Object.entries(value).every(([k, v]) =>
      schema.properties && Object.hasOwn(schema.properties, k)
        ? matches(schema.properties[k]!, v)
        : schema.additionalProperties !== false,
    )
  );
}
export function validateRuntimeArgs(schema: RuntimeSchema, args: unknown): boolean {
  return (
    validateRuntimeSchema(schema) &&
    safeJson(args) &&
    runtimeJsonBytes(args) <= RUNTIME_LIMITS.maxArgsBytes &&
    matches(schema, args)
  );
}
export function validateRuntimeTools(value: unknown): value is RuntimeToolDefinition[] {
  if (
    !Array.isArray(value) ||
    !value.length ||
    value.length > RUNTIME_LIMITS.maxTools ||
    runtimeJsonBytes(value) > RUNTIME_LIMITS.metadataBytes
  )
    return false;
  const names = new Set<string>();
  return value.every((tool) => {
    if (
      !record(tool) ||
      Object.keys(tool).some(
        (k) => !['name', 'description', 'inputSchema', 'readOnly', 'destructive'].includes(k),
      ) ||
      typeof tool.name !== 'string' ||
      !RUNTIME_TOOL_RE.test(tool.name) ||
      names.has(tool.name) ||
      typeof tool.description !== 'string' ||
      !tool.description ||
      tool.description.length > 512 ||
      typeof tool.readOnly !== 'boolean' ||
      typeof tool.destructive !== 'boolean' ||
      (tool.readOnly && tool.destructive) ||
      !validateRuntimeSchema(tool.inputSchema) ||
      tool.inputSchema.type !== 'object'
    )
      return false;
    names.add(tool.name);
    return true;
  });
}
