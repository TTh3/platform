// Run on GitHub Actions: builds/bundling happen on the runner, never locally.
// Remote mode provisions disposable, isolated CF resources and removes them in
// finally. Artifacts contain measurements only, never credentials/app payloads.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { resolve } from 'node:path';
import { exercise } from './exercise.mjs';

const remote = process.env.RUNTIME_REMOTE === '1';
const account = process.env.CLOUDFLARE_ACCOUNT_ID;
const apiToken = process.env.CLOUDFLARE_API_TOKEN;
const suffix = `${process.env.GITHUB_RUN_ID ?? Date.now()}-${process.env.GITHUB_RUN_ATTEMPT ?? 1}`;
const name = `fas-runtime-check-${suffix}`;
const key = crypto.randomUUID() + crypto.randomUUID();
const secret = crypto.randomUUID() + crypto.randomUUID();
if (process.env.GITHUB_ACTIONS === 'true') {
  console.log(`::add-mask::${key}`);
  console.log(`::add-mask::${secret}`);
  // Wrangler displays shortened binding values; mask those displays as well.
  console.log(`::add-mask::${key.slice(0, 24)}`);
  console.log(`::add-mask::${secret.slice(0, 24)}`);
}
const backendConfig = resolve('packages/backend/runtime-validation.generated.json');
const backendEntry = resolve('packages/backend/runtime-validation.generated.ts');
const mcpConfig = resolve('workers/mcp/runtime-validation.generated.json');
const processes = [];
const localDiagnostics = [];
const cleanup = [];
const report = {
  source: process.env.GITHUB_SHA ?? 'working-tree',
  remote,
  startedAt: new Date().toISOString(),
  releaseReady: false,
  limitations: [
    'External GitHub login uses an isolated canary identity. Dot/ChatGPT, Grok Bot, Muse and a physical iPhone require separate compatibility verification.',
  ],
};

async function command(args, cwd = '.', capture = false) {
  return new Promise((yes, no) => {
    const child = spawn('pnpm', args, {
      cwd,
      stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    });
    let output = '';
    if (capture)
      for (const pipe of [child.stdout, child.stderr])
        pipe.on('data', (x) => {
          output = (output + x).slice(-16000);
        });
    child.once('error', no);
    child.once('exit', (code) =>
      code === 0
        ? yes(output)
        : no(
            new Error(
              `pnpm ${args.slice(0, 3).join(' ')} failed (${code}); ${capture ? output.replaceAll(key, '[redacted]').replaceAll(secret, '[redacted]') : 'see runner output'}`,
            ),
          ),
    );
  });
}
async function deploy(config, cwd) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const output = await command(['exec', 'wrangler', 'deploy', '--config', config], cwd, true);
      console.log(
        output.replace(
          /^.*env\.(SESSION_SIGNING_KEY|BENCH_SECRET).*$/gm,
          '[credential binding redacted]',
        ),
      );
      return;
    } catch (error) {
      // A newly uploaded Worker can briefly be absent from the trigger API.
      // Repeating this exact deploy is idempotent; app mutations never retry.
      if (attempt === 2 || !/\[code: 10007\]/.test(error.message)) throw error;
      await new Promise((resolve) => setTimeout(resolve, 2000 * (attempt + 1)));
    }
  }
}
async function cf(path, init = {}) {
  const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${apiToken}`,
      'Content-Type': 'application/json',
      ...init.headers,
    },
    signal: AbortSignal.timeout(30000),
  });
  const data = await res.json();
  if (!res.ok || data.success === false)
    throw new Error(
      `Cloudflare ${path.split('?')[0]} HTTP ${res.status}: ${JSON.stringify(data.errors ?? []).slice(0, 400)}`,
    );
  return data.result;
}
async function port() {
  const probe = createServer();
  await new Promise((yes, no) => {
    probe.once('error', no);
    probe.listen(0, '127.0.0.1', yes);
  });
  const chosen = probe.address().port;
  await new Promise((yes) => probe.close(yes));
  return chosen;
}
async function startLocal(config, cwd, chosen, healthPath = '/health') {
  const child = spawn(
    'pnpm',
    ['exec', 'wrangler', 'dev', '--config', config, '--ip', '127.0.0.1', '--port', String(chosen)],
    { cwd, stdio: ['ignore', 'pipe', 'pipe'], detached: true },
  );
  processes.push(child);
  let log = '';
  localDiagnostics.push(() => ({
    component: cwd,
    log: log
      .replaceAll(key, '[redacted]')
      .replaceAll(secret, '[redacted]')
      .replace(/^.*env\.(SESSION_SIGNING_KEY|BENCH_SECRET).*$/gm, '[credential binding redacted]')
      .replace(/[A-Za-z0-9_-]{24,}\.[A-Za-z0-9_-]{24,}/g, '[credential redacted]'),
  }));
  for (const pipe of [child.stdout, child.stderr])
    pipe.on('data', (x) => {
      log = (log + x).slice(-8000);
    });
  const deadline = Date.now() + 60000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null)
      throw new Error(
        `canary Worker exited: ${log.replaceAll(key, '[redacted]').replaceAll(secret, '[redacted]')}`,
      );
    try {
      const r = await fetch(`http://127.0.0.1:${chosen}${healthPath}`, {
        signal: AbortSignal.timeout(1000),
      });
      await r.body?.cancel();
      if (!r.ok) throw new Error(`Not ready: HTTP ${r.status}`);
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 200));
    }
  }
  throw new Error(
    `canary Worker startup timed out (${cwd}): ${log.replaceAll(key, '[redacted]').replaceAll(secret, '[redacted]')}`,
  );
}
async function ready(url) {
  const until = Date.now() + 45000;
  let status;
  do {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(5000) });
      status = response.status;
      const data = await response.json().catch(() => null);
      if (
        response.ok &&
        (new URL(url).pathname === '/health'
          ? data?.ok === true
          : data?.issuer === new URL(url).origin &&
            data?.token_endpoint === `${new URL(url).origin}/token`)
      )
        return;
    } catch {
      status = 'unreachable';
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  } while (Date.now() < until);
  throw new Error(`Deployed canary readiness failed: ${new URL(url).pathname} HTTP ${status}`);
}
async function graphql(query) {
  const r = await fetch('https://api.cloudflare.com/client/v4/graphql', {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query }),
    signal: AbortSignal.timeout(30000),
  });
  const result = await r.json();
  if (!r.ok || result.errors?.length)
    throw new Error(
      `Cloudflare analytics unavailable: ${JSON.stringify(result.errors ?? []).slice(0, 500)}`,
    );
  return result.data;
}
async function type(name) {
  assert(
    typeof name === 'string' && /^[A-Za-z_][A-Za-z0-9_]*$/.test(name),
    'Invalid analytics schema type',
  );
  const shape = 'name kind ofType{name kind ofType{name kind ofType{name kind ofType{name kind}}}}';
  return (
    await graphql(
      `{__type(name:${JSON.stringify(name)}){name description fields{name description type{${shape}} args{name description defaultValue type{${shape}}}} inputFields{name description type{${shape}}}}}`,
    )
  ).__type;
}

const unwrap = (t) => {
  while (t && !t.name) t = t.ofType;
  assert(t?.name, 'Analytics type wrapper not recognized');
  return t.name;
};

async function metrics(scriptNames, phases, resources = {}) {
  // Field descriptions retain Cloudflare's actual units. Quantiles are never
  // multiplied by request counts to invent total CPU usage or billing figures.
  const result = {
    collectedAt: new Date().toISOString(),
    complete: false,
    errors: [],
    datasets: {},
    sharedAccount: {},
    missingMeasurements: [],
    caveats: [
      'Adaptive analytics may be sampled and delayed. Empty results mean unavailable evidence, not measured zero usage.',
      'Datasets can overlap. Do not add Workers, Durable Object, D1 or KV request totals together as a single billing meter.',
      'Per-phase windows do not imply event timestamps have finer resolution than the provider documents.',
      'Shared usage is telemetry, not remaining invoice allowance. No headroom is assumed when shared-account queries fail.',
    ],
    pricing: {
      checkedAt: '2026-12-09',
      currency: 'USD',
      workers: 'https://developers.cloudflare.com/workers/platform/pricing/',
      durableObjects: 'https://developers.cloudflare.com/durable-objects/platform/pricing/',
      d1: 'https://developers.cloudflare.com/d1/platform/pricing/',
      kv: 'https://developers.cloudflare.com/kv/platform/pricing/',
      caveat:
        'Shared allowances and billable-unit rounding apply. Raw telemetry is not an invoice. No assumption of dedicated or unused free allocations.',
    },
  };
  const recordError = (dataset, window, error) => {
    const message = String(error?.message ?? error)
      .replaceAll(key, '[redacted]')
      .replaceAll(secret, '[redacted]')
      .slice(0, 700);
    result.errors.push({ dataset, window, message });
    return null;
  };
  let accountType;
  try {
    accountType = await type('Account');
    assert(accountType?.fields, 'Cloudflare GraphQL account schema unavailable');
  } catch (error) {
    recordError('schema', 'introspection', error);
    return result;
  }
  const shapes = new Map();
  const shape = async (name) => {
    if (!shapes.has(name)) shapes.set(name, await type(name));
    return shapes.get(name);
  };
  let wantedNamespaces = [];
  try {
    const namespaces = await cf('/workers/durable_objects/namespaces?per_page=1000');
    assert(Array.isArray(namespaces), 'Durable Object namespace response is not a list');
    wantedNamespaces = namespaces.filter((n) => scriptNames.includes(n.script)).map((n) => n.id);
    assert(wantedNamespaces.length, 'No canary Durable Object namespaces identified');
  } catch (error) {
    recordError('durableObjects', 'namespace-discovery', error);
  }
  const specs = [
    { name: 'workersInvocationsAdaptive', scope: 'worker', required: ['requests'], cpuTotal: true },
    { name: 'durableObjectsInvocationsAdaptiveGroups', scope: 'object', required: ['requests'] },
    {
      name: 'durableObjectsPeriodicGroups',
      scope: 'object',
      required: ['duration', 'rowsRead', 'rowsWritten'],
      phaseRequired: true,
    },
    {
      name: 'durableObjectsStorageGroups',
      scope: 'object',
      storage: true,
      required: ['storedBytes'],
    },
    { name: 'd1AnalyticsAdaptiveGroups', scope: 'd1', required: ['rowsRead', 'rowsWritten'] },
    // Per-query metrics supply finer phase attribution where aggregate D1
    // analytics are date-only. This overlaps d1Analytics and is not additive.
    { name: 'd1QueriesAdaptiveGroups', scope: 'd1', required: ['rowsRead', 'rowsWritten'] },
    { name: 'd1StorageAdaptiveGroups', scope: 'd1', storage: true, required: [] },
    {
      name: 'kvOperationsAdaptiveGroups',
      scope: 'kv',
      required: ['requests'],
      actionRequired: true,
    },
    { name: 'kvStorageAdaptiveGroups', scope: 'kv', storage: true, required: [] },
  ];
  const earliest = report.startedAt;
  const latest = new Date().toISOString();
  // Bound analytics failures to a runner-side collection budget. This never
  // introduces timers, polling or storage writes into either deployed relay.
  const deadline = Date.now() + 5 * 60_000;
  const sumsAllowed = new Set([
    'requests',
    'errors',
    'subrequests',
    'cpuTime',
    'cpuTimeUs',
    'activeTime',
    'duration',
    'wallTime',
    'rowsRead',
    'rowsWritten',
    'rowsReturned',
    'readQueries',
    'writeQueries',
    'queryDurationMs',
    'queryBatchResponseBytes',
    'responseBodySize',
    'objectBytes',
    'inboundWebsocketMsgCount',
    'outboundWebsocketMsgCount',
    'storageReadUnits',
    'storageWriteUnits',
    'storageDeletes',
    'readUnits',
    'writeUnits',
  ]);
  for (const spec of specs) {
    const dataset = spec.name;
    const evidence = {
      scope: spec.scope,
      total: null,
      phases: Object.fromEntries(phases.map((phase) => [phase.name, null])),
      fieldDefinitions: [],
      phaseAttributionSupported: false,
      available: false,
    };
    result.datasets[dataset] = evidence;
    result.sharedAccount[dataset] = { last24Hours: null, last30Days: null };
    if (Date.now() >= deadline) {
      recordError(dataset, 'collection', 'Analytics collection deadline reached');
      continue;
    }
    try {
      const node = accountType.fields.find((f) => f.name === dataset);
      assert(node, `${dataset} inaccessible in this schema`);
      const filterArg = node.args?.find((a) => a.name === 'filter');
      assert(filterArg, `${dataset} has no filter argument`);
      const filter = await shape(unwrap(filterArg.type));
      const filterFields = new Set(filter?.inputFields?.map((f) => f.name));
      const row = await shape(unwrap(node.type));
      assert(row?.fields, `${dataset} row schema unavailable`);
      const fieldsFor = async (name) => {
        const field = row.fields.find((f) => f.name === name);
        return field ? ((await shape(unwrap(field.type)))?.fields ?? []) : [];
      };
      const sums = (await fieldsFor('sum')).filter((f) => sumsAllowed.has(f.name));
      const maxima = (await fieldsFor('max')).filter((f) =>
        /^(storedBytes|databaseSizeBytes|byteCount|keyCount|objectCount)$/.test(f.name),
      );
      const averages = (await fieldsFor('avg')).filter((f) => f.name === 'sampleInterval');
      const quantiles = (await fieldsFor('quantiles')).filter((f) =>
        /^(cpuTimeP50|cpuTimeP99|queryDurationMsP50|queryDurationMsP99)$/.test(f.name),
      );
      const dimensions = (await fieldsFor('dimensions')).filter((f) =>
        ['scriptName', 'namespaceId', 'databaseId', 'actionType'].includes(f.name),
      );
      assert(sums.length || maxima.length, `${dataset} has no recognized measurements`);
      const select = { sum: sums, max: maxima, avg: averages, quantiles, dimensions };
      const selection = Object.entries(select)
        .filter(([, fields]) => fields.length)
        .map(([name, fields]) => `${name}{${fields.map((f) => f.name).join(' ')}}`)
        .join(' ');
      evidence.fieldDefinitions = Object.entries(select).flatMap(([aggregation, fields]) =>
        fields.map(({ name, description }) => ({ aggregation, name, description })),
      );
      const measured = new Set([...sums, ...maxima].map((f) => f.name));
      for (const field of spec.required)
        if (!measured.has(field)) result.missingMeasurements.push({ dataset, field });
      if (spec.cpuTotal && !measured.has('cpuTime') && !measured.has('cpuTimeUs'))
        result.missingMeasurements.push({
          dataset,
          field: 'total CPU time',
          note: 'CPU percentiles, if present, cannot establish total billed CPU.',
        });
      if (spec.actionRequired && !dimensions.some((field) => field.name === 'actionType'))
        result.missingMeasurements.push({
          dataset,
          field: 'actionType',
          note: 'KV read/write/delete/list rates require distinct operation counts.',
        });
      let selectors;
      if (spec.scope === 'worker') selectors = [['scriptName', scriptNames]];
      if (spec.scope === 'object')
        selectors = [
          ['scriptName', scriptNames],
          ['namespaceId', wantedNamespaces],
        ];
      if (spec.scope === 'd1') selectors = [['databaseId', resources.db ? [resources.db] : []]];
      if (spec.scope === 'kv') selectors = [['namespaceId', resources.kv ? [resources.kv] : []]];
      let selector;
      for (const [field, values] of selectors) {
        if (!values.length) continue;
        if (filterFields.has(`${field}_in`)) {
          selector = `${field}_in:${JSON.stringify(values)}`;
          break;
        }
        if (values.length === 1 && filterFields.has(field)) {
          selector = `${field}:${JSON.stringify(values[0])}`;
          break;
        }
        if (filterFields.has(field) && filterFields.has('OR')) {
          selector = `OR:[${values.map((value) => `{${field}:${JSON.stringify(value)}}`).join(',')}]`;
          break;
        }
      }
      assert(
        selector,
        `${dataset} cannot be scoped to the canary; refusing to label account traffic as feature usage`,
      );
      const timeField =
        filterFields.has('datetime_geq') &&
        (filterFields.has('datetime_lt') || filterFields.has('datetime_leq'))
          ? 'datetime'
          : filterFields.has('date_geq') && filterFields.has('date_leq')
            ? 'date'
            : null;
      assert(timeField, `${dataset} lacks a supported bounded time filter`);
      evidence.timeFilter = timeField;
      evidence.phaseAttributionSupported = timeField === 'datetime';
      if (!evidence.phaseAttributionSupported)
        evidence.phaseLimitation =
          'Date-only provider totals cover complete UTC dates; they cannot prove a short idle phase cost.';
      if (spec.phaseRequired && !evidence.phaseAttributionSupported)
        result.missingMeasurements.push({
          dataset,
          field: 'phase-level duration',
          note: evidence.phaseLimitation,
        });
      const endOperator =
        timeField === 'datetime' && filterFields.has('datetime_lt') ? 'lt' : 'leq';
      const fetchWindow = async (from, to, scoped, window) => {
        try {
          assert(Date.now() < deadline, 'Analytics collection deadline reached');
          const start = timeField === 'date' ? from.slice(0, 10) : from;
          const end = timeField === 'date' ? to.slice(0, 10) : to;
          const f = `${timeField}_geq:${JSON.stringify(start)},${timeField}_${endOperator}:${JSON.stringify(end)}${scoped ? `,${selector}` : ''}`;
          const data = await graphql(
            `{viewer{accounts(filter:{accountTag:${JSON.stringify(account)}}){${dataset}(limit:1000,filter:{${f}}){${selection}}}}}`,
          );
          const rows = data?.viewer?.accounts?.[0]?.[dataset];
          assert(Array.isArray(rows), 'Provider returned no dataset array');
          if (!rows.length)
            recordError(
              dataset,
              window,
              'No analytics samples available; this is not evidence of zero usage.',
            );
          if (rows.length >= 1000)
            recordError(
              dataset,
              window,
              'Result reached the query row limit; account totals may be incomplete.',
            );
          return rows;
        } catch (error) {
          return recordError(dataset, window, error);
        }
      };
      evidence.total = await fetchWindow(earliest, latest, true, 'total');
      evidence.available = Array.isArray(evidence.total) && evidence.total.length > 0;
      if (evidence.phaseAttributionSupported)
        for (const phase of phases)
          evidence.phases[phase.name] = await fetchWindow(phase.start, phase.end, true, phase.name);
      const shared = result.sharedAccount[dataset];
      shared.last24Hours = await fetchWindow(
        new Date(Date.now() - 86400000).toISOString(),
        latest,
        false,
        'shared-last24Hours',
      );
      shared.last30Days = await fetchWindow(
        new Date(Date.now() - 30 * 86400000).toISOString(),
        latest,
        false,
        'shared-last30Days',
      );
    } catch (error) {
      recordError(dataset, 'schema-or-scope', error);
    }
  }
  result.complete =
    !result.errors.length &&
    !result.missingMeasurements.length &&
    Object.values(result.datasets).every((dataset) => dataset.available);
  return result;
}

try {
  let db = crypto.randomUUID(),
    kv = crypto.randomUUID().replaceAll('-', '');
  let api, mcp;
  const apiName = `${name}-api`,
    mcpName = `${name}-mcp`;
  if (remote) {
    assert(account && apiToken, 'Cloudflare credentials required for remote canary');
    const subdomain = await cf('/workers/subdomain');
    api = `https://${apiName}.${subdomain.subdomain}.workers.dev`;
    mcp = `https://${mcpName}.${subdomain.subdomain}.workers.dev`;
    db = (await cf('/d1/database', { method: 'POST', body: JSON.stringify({ name }) })).uuid;
    cleanup.push(() => cf(`/d1/database/${db}`, { method: 'DELETE' }));
    kv = (
      await cf('/storage/kv/namespaces', { method: 'POST', body: JSON.stringify({ title: name }) })
    ).id;
    cleanup.push(() => cf(`/storage/kv/namespaces/${kv}`, { method: 'DELETE' }));
    await cf(`/d1/database/${db}/query`, {
      method: 'POST',
      body: JSON.stringify({ sql: await readFile('scripts/runtime/schema.sql', 'utf8') }),
    });
  } else {
    api = `http://127.0.0.1:${await port()}`;
    mcp = `http://127.0.0.1:${await port()}`;
  }
  const base = {
    compatibility_date: '2026-01-01',
    compatibility_flags: ['nodejs_compat'],
    workers_dev: true,
    observability: { enabled: false },
    limits: { cpu_ms: 50 },
  };
  // Keep the entry inside the backend package so pnpm dependency resolution
  // finds Hono. Its two-level relative repository imports remain unchanged.
  await writeFile(backendEntry, await readFile('scripts/runtime/backend.ts', 'utf8'));
  await writeFile(
    backendConfig,
    JSON.stringify({
      ...base,
      name: apiName,
      main: 'runtime-validation.generated.ts',
      vars: {
        SESSION_SIGNING_KEY: key,
        BENCH_SECRET: secret,
        BENCH_LOCAL: remote ? '0' : '1',
        MCP_ORIGIN: mcp,
        RUNTIME_ENABLED: '1',
        RUNTIME_DAILY_ADMISSIONS: '8',
      },
      d1_databases: [{ binding: 'DB', database_name: name, database_id: db }],
      durable_objects: {
        bindings: [
          { name: 'APP_RUNTIME', class_name: 'RuntimeRelay' },
          { name: 'RUNTIME_ADMISSIONS', class_name: 'RuntimeAdmissions' },
        ],
      },
      migrations: [{ tag: 'v1', new_sqlite_classes: ['RuntimeRelay', 'RuntimeAdmissions'] }],
    }),
  );
  await writeFile(
    mcpConfig,
    JSON.stringify({
      ...base,
      name: mcpName,
      main: 'src/index.ts',
      compatibility_date: '2025-04-01',
      vars: { API_BASE: api, GITHUB_ORG: 'runtime-canary', AGENT_BASE: api, RUNTIME_ENABLED: '1' },
      kv_namespaces: [{ binding: 'OAUTH_KV', id: kv }],
      ...(remote ? { services: [{ binding: 'API_SERVICE', service: apiName }] } : {}),
      durable_objects: { bindings: [{ name: 'MCP_OBJECT', class_name: 'FasMcpAgent' }] },
      migrations: [{ tag: 'v1', new_sqlite_classes: ['FasMcpAgent'] }],
    }),
  );
  if (remote) {
    // Cleanup is registered before deployment so partial deploy failures are reaped.
    cleanup.push(() => cf(`/workers/scripts/${apiName}?force=true`, { method: 'DELETE' }));
    await deploy(backendConfig, 'packages/backend');
    cleanup.push(() => cf(`/workers/scripts/${mcpName}?force=true`, { method: 'DELETE' }));
    await deploy(mcpConfig, 'workers/mcp');
    // workers.dev routing can lag a successful deploy briefly.
    await ready(`${api}/health`);
    await ready(`${mcp}/.well-known/oauth-authorization-server`);
    // Fresh workers.dev routes can return transient per-path 404s even after
    // discovery is reachable. Let the control plane converge before starting
    // one-time OAuth state/consent operations; never retry app operations.
    await new Promise((resolve) => setTimeout(resolve, 45000));
  } else {
    await command(
      [
        'exec',
        'wrangler',
        'd1',
        'execute',
        name,
        '--local',
        '--config',
        backendConfig,
        '--file',
        resolve('scripts/runtime/schema.sql'),
      ],
      'packages/backend',
    );
    await startLocal(backendConfig, 'packages/backend', Number(new URL(api).port));
    await startLocal(
      mcpConfig,
      'workers/mcp',
      Number(new URL(mcp).port),
      '/.well-known/oauth-authorization-server',
    );
  }
  report.functional = await exercise({ api, mcp, secret, key, remote });
  if (remote) {
    // Give provider analytics bounded ingestion time. This is a runner wait;
    // it adds no app polling or timers to either deployed relay.
    await new Promise((r) => setTimeout(r, 60000));
    report.analytics = await metrics([apiName, mcpName], report.functional.phases, { db, kv });
    report.limitations.push(
      'Review measured units, sampling and account headroom and set the production feature budget before activation. This script does not enable production.',
    );
  } else
    report.limitations.push(
      'Local workerd validates behavior, not production billing or actual hibernation.',
    );
  console.log(
    'Runtime functional validation passed. Production activation remains a separate measured gate.',
  );
} catch (error) {
  if (error.runtimeEvidence) report.functional = error.runtimeEvidence;
  // Let asynchronous wrangler stdout flush the failed request's diagnostic.
  await new Promise((resolve) => setTimeout(resolve, 150));
  report.localDiagnostics = localDiagnostics.map((get) => get());
  for (const diagnostic of report.localDiagnostics)
    console.error(`Canary ${diagnostic.component} diagnostics:\n${diagnostic.log}`);
  report.error = String(error.message)
    .replaceAll(key, '[redacted]')
    .replaceAll(secret, '[redacted]');
  console.error(report.error);
  process.exitCode = 1;
} finally {
  for (const child of processes) {
    try {
      process.kill(-child.pid, 'SIGTERM');
    } catch {
      child.kill('SIGTERM');
    }
  }
  report.cleanup = [];
  for (const remove of cleanup.reverse()) {
    try {
      await remove();
      report.cleanup.push('removed');
    } catch (e) {
      report.cleanup.push(String(e.message));
      process.exitCode = 1;
    }
  }
  await rm(backendConfig, { force: true });
  await rm(backendEntry, { force: true });
  await rm(mcpConfig, { force: true });
  report.finishedAt = new Date().toISOString();
  await writeFile('runtime-evidence.json', `${JSON.stringify(report, null, 2)}\n`);
}
