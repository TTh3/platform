/** Public agent activity: an allowlist, never a serialization of tool arguments or output. */
export type ActivityPhase =
  | 'preparing'
  | 'queued'
  | 'running'
  | 'completed'
  | 'failed'
  | 'unconfirmed'
  | 'interrupted';

export interface ToolActivity {
  id: string;
  name: string;
  phase: ActivityPhase;
  path?: string;
  appId?: string;
  turnId?: string;
  preview?: boolean;
}

const PHASES = new Set<ActivityPhase>([
  'preparing',
  'queued',
  'running',
  'completed',
  'failed',
  'unconfirmed',
  'interrupted',
]);
const TOOLS = new Set([
  'write_file',
  'read_file',
  'delete_file',
  'list_files',
  'search_files',
  'install_capabilities',
  'register_api',
  'run_compliance_check',
  'deploy',
  'push_update',
  'check_deploy_status',
  'list_deployed_apps',
  'fetch_url',
  'get_build_logs',
  'get_ci_results',
  'get_audit_results',
]);
const FILE_TOOLS = new Set(['write_file', 'read_file', 'delete_file']);
const CREDENTIAL = /(?:sk-[a-z0-9_-]{12,}|gh[pousr]_[a-z0-9]+|github_pat_|bearer\s)/i;

function identifier(value: unknown): string | undefined {
  return typeof value === 'string' && /^[\w-]{1,160}$/.test(value) && !CREDENTIAL.test(value)
    ? value
    : undefined;
}

export function safeActivityPath(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value || value.length > 300 || CREDENTIAL.test(value)) return;
  if (
    // biome-ignore lint/suspicious/noControlCharactersInRegex: reject invisible characters in public filenames.
    /[\u0000-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff\\?#<>]/.test(value) ||
    value.startsWith('/')
  )
    return;
  if (value.split('/').some((part) => !part || part === '.' || part === '..')) return;
  return value;
}

export function readActivity(
  value: unknown,
  fallback: ActivityPhase = 'unconfirmed',
): ToolActivity | null {
  if (!value || typeof value !== 'object') return null;
  const row = value as Record<string, unknown>;
  const id = identifier(row.id);
  const name = typeof row.name === 'string' ? row.name : row.tool;
  if (!id || typeof name !== 'string' || !TOOLS.has(name)) return null;
  const input =
    row.input && typeof row.input === 'object' ? (row.input as Record<string, unknown>) : {};
  const phase = PHASES.has(row.phase as ActivityPhase) ? (row.phase as ActivityPhase) : fallback;
  const activity: ToolActivity = { id, name, phase };
  const path = FILE_TOOLS.has(name)
    ? safeActivityPath(input.path ?? row.path)
    : name === 'register_api'
      ? 'fas.json'
      : undefined;
  const appId = name === 'deploy' || name === 'push_update' ? (input.id ?? row.appId) : undefined;
  const turnId = identifier(row.turnId);
  if (path) activity.path = path;
  if (typeof appId === 'string' && /^[a-z][a-z0-9-]{0,30}$/.test(appId)) activity.appId = appId;
  if (turnId) activity.turnId = turnId;
  if (name === 'install_capabilities' && (input.dryRun === true || row.preview === true))
    activity.preview = true;
  return activity;
}

export function activityPayload(activity: ToolActivity) {
  return {
    id: activity.id,
    name: activity.name,
    input: {
      ...(activity.path ? { path: activity.path } : {}),
      ...(activity.appId ? { id: activity.appId } : {}),
      ...(activity.preview ? { dryRun: true } : {}),
    },
    phase: activity.phase,
    ...(activity.turnId ? { turnId: activity.turnId } : {}),
  };
}

/** Only a complete leading path/id string is inspected. Partial content is never parsed or exposed. */
export function preparingActivity(
  id: string,
  name: string,
  argumentsPrefix = '',
): ToolActivity | null {
  const input: Record<string, unknown> = {};
  const match = argumentsPrefix
    .slice(0, 4096)
    .match(/^\s*\{\s*"(path|id)"\s*:\s*("(?:[^"\\]|\\.)*")\s*[,}]/);
  if (match) {
    try {
      input[match[1]!] = JSON.parse(match[2]!);
    } catch {
      /* wait for complete JSON */
    }
  }
  return readActivity({ id, name, input }, 'preparing');
}

const ACTIONS: Record<string, [string, string, string]> = {
  write_file: ['write', 'Writing', 'Wrote'],
  read_file: ['read', 'Reading', 'Read'],
  delete_file: ['delete', 'Deleting', 'Deleted'],
  register_api: [
    'update API configuration in',
    'Updating API configuration in',
    'Updated API configuration in',
  ],
};

export function activityLabel(activity: ToolActivity): string {
  const file = ACTIONS[activity.name];
  const target = activity.path || 'a project file';
  if (file) {
    if (activity.phase === 'failed') return `Could not ${file[0]} ${target}`;
    if (activity.phase === 'completed') return `${file[2]} ${target}`;
    if (activity.phase === 'preparing') return `Preparing ${activity.path || 'a file change'}…`;
    if (activity.phase === 'queued') return `Queued: ${file[0]} ${target}`;
    if (activity.phase === 'unconfirmed' || activity.phase === 'interrupted')
      return `Result unconfirmed: ${file[0]} ${target}`;
    return `${file[1]} ${target}…`;
  }
  const [action, doing, done] = {
    list_files: ['list project files', 'Listing project files', 'Listed project files'],
    search_files: ['search project files', 'Searching project files', 'Searched project files'],
    install_capabilities: activity.preview
      ? ['preview app capabilities', 'Previewing app capabilities', 'Previewed app capabilities']
      : [
          'configure app capabilities',
          'Configuring app capabilities',
          'Configured app capabilities',
        ],
    run_compliance_check: [
      'check app compliance',
      'Checking app compliance',
      'Checked app compliance',
    ],
    deploy: ['request deployment', 'Requesting deployment', 'Submitted deployment'],
    push_update: ['publish draft changes', 'Publishing draft changes', 'Submitted draft changes'],
    check_deploy_status: [
      'check deployment status',
      'Checking deployment status',
      'Checked deployment status',
    ],
    list_deployed_apps: ['list deployed apps', 'Listing deployed apps', 'Listed deployed apps'],
    fetch_url: ['check a URL', 'Checking a URL', 'Checked a URL'],
    get_build_logs: ['read build logs', 'Reading build logs', 'Read build logs'],
    get_ci_results: ['read CI results', 'Reading CI results', 'Read CI results'],
    get_audit_results: ['read quality results', 'Reading quality results', 'Read quality results'],
  }[activity.name] || ['complete this action', 'Working on this action', 'Completed this action'];
  const app = activity.appId ? ` for ${activity.appId}` : '';
  if (activity.phase === 'failed') return `Could not ${action}${app}`;
  if (activity.phase === 'completed') return `${done}${app}`;
  if (activity.phase === 'preparing') return `Preparing to ${action}${app}…`;
  if (activity.phase === 'queued') return `Queued: ${action}${app}`;
  if (activity.phase === 'unconfirmed' || activity.phase === 'interrupted')
    return `Result unconfirmed: ${action}${app}`;
  return `${doing}${app}…`;
}
