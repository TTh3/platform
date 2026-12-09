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
      await response.body?.cancel();
      if (response.ok) return;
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
  const shape = 'name kind ofType{name kind ofType{name kind ofType{name kind ofType{name kind}}}}';
  return (
    await graphql(
      `{__type(name:${JSON.stringify(name)}){name fields{name description type{${shape}} args{name type{${shape}}}} inputFields{name type{${shape}}}}}`,
    )
  ).__type;
}
const unwrap = (t) => {
  while (t && !t.name) t = t.ofType;
  assert(t?.name, 'Analytics type wrapper not recognized');
  return t.name;
};

async function metrics(scriptNames, phases) {
  // Introspection prevents silently assuming a billing field or unit exists.
  const accountType = await type('Account');
  assert(accountType, 'Cloudflare GraphQL account schema unavailable');
  const namespaces = await cf('/workers/durable_objects/namespaces?per_page=1000');
  const wantedNamespaces = namespaces
    .filter((n) => scriptNames.includes(n.script))
    .map((n) => n.id);
  const result = {
    collectedAt: new Date().toISOString(),
    datasets: {},
    sharedAccount: {},
    pricing: {
      checkedAt: '2026-12-09',
      currency: 'USD',
      workers: 'https://developers.cloudflare.com/workers/platform/pricing/',
      durableObjects: 'https://developers.cloudflare.com/durable-objects/platform/pricing/',
      caveat:
        'Shared allowances and billable-unit rounding apply. Raw telemetry is not an invoice. No assumption of dedicated or unused free allocations.',
    },
  };
  const earliest = report.startedAt;
  const latest = new Date().toISOString();
  for (const dataset of [
    'workersInvocationsAdaptive',
    'durableObjectsInvocationsAdaptiveGroups',
    'durableObjectsPeriodicGroups',
    'durableObjectsStorageGroups',
  ]) {
    const node = accountType.fields.find((f) => f.name === dataset);
    assert(node, `${dataset} inaccessible`);
    const filterName = unwrap(node.args.find((a) => a.name === 'filter').type);
    const filter = await type(filterName);
    const filterFields = new Set(filter.inputFields.map((f) => f.name));
    const row = await type(unwrap(node.type));
    const sumType = row.fields.find((f) => f.name === 'sum');
    const maxType = row.fields.find((f) => f.name === 'max');
    const summaryType = sumType ? await type(unwrap(sumType.type)) : null;
    const maxSummaryType = maxType ? await type(unwrap(maxType.type)) : null;
    const sums =
      summaryType?.fields.filter((f) =>
        /^(requests|errors|cpuTime|cpuTimeUs|duration|wallTime|rowsRead|rowsWritten|readUnits|writeUnits|responseBodySize|inboundWebsocketMessages|outboundWebsocketMessages)$/.test(
          f.name,
        ),
      ) ?? [];
    const maxima = maxSummaryType?.fields.filter((f) => /storedBytes/.test(f.name)) ?? [];
    assert(sums.length || maxima.length, `${dataset} has no recognized measurements`);
    const selection = [
      sums.length ? `sum{${sums.map((f) => f.name).join(' ')}}` : '',
      maxima.length ? `max{${maxima.map((f) => f.name).join(' ')}}` : '',
    ].join(' ');
    let selector;
    if (filterFields.has('scriptName_in'))
      selector = `scriptName_in:${JSON.stringify(scriptNames)}`;
    else if (filterFields.has('namespaceId_in') && wantedNamespaces.length)
      selector = `namespaceId_in:${JSON.stringify(wantedNamespaces)}`;
    else
      throw new Error(
        `${dataset} cannot be scoped to the canary; refusing to call account traffic feature usage`,
      );
    const timeField = filterFields.has('datetime_geq') ? 'datetime' : null;
    assert(
      timeField,
      `${dataset} lacks sufficient time resolution for phase attribution; hourly totals cannot prove idle cost`,
    );
    const fetchWindow = async (from, to, scoped) => {
      const f = `${timeField}_geq:${JSON.stringify(from)},${timeField}_leq:${JSON.stringify(to)}${scoped ? `,${selector}` : ''}`;
      return (
        await graphql(
          `{viewer{accounts(filter:{accountTag:${JSON.stringify(account)}}){${dataset}(limit:1000,filter:{${f}}){${selection}}}}}`,
        )
      ).viewer.accounts[0][dataset];
    };
    result.datasets[dataset] = {
      fieldDefinitions: [...sums, ...maxima].map(({ name, description }) => ({
        name,
        description,
      })),
      total: await fetchWindow(earliest, latest, true),
      phases: {},
    };
    for (const phase of phases)
      result.datasets[dataset].phases[phase.name] = await fetchWindow(phase.start, phase.end, true);
    result.sharedAccount[dataset] = {
      last24Hours: await fetchWindow(new Date(Date.now() - 86400000).toISOString(), latest, false),
      last30Days: await fetchWindow(
        new Date(Date.now() - 30 * 86400000).toISOString(),
        latest,
        false,
      ),
    };
  }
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
      durable_objects: { bindings: [{ name: 'MCP_OBJECT', class_name: 'FasMcpAgent' }] },
      migrations: [{ tag: 'v1', new_sqlite_classes: ['FasMcpAgent'] }],
    }),
  );
  if (remote) {
    // Cleanup is registered before deployment so partial deploy failures are reaped.
    cleanup.push(() => cf(`/workers/scripts/${apiName}?force=true`, { method: 'DELETE' }));
    await command(['exec', 'wrangler', 'deploy', '--config', backendConfig], 'packages/backend');
    cleanup.push(() => cf(`/workers/scripts/${mcpName}?force=true`, { method: 'DELETE' }));
    await command(['exec', 'wrangler', 'deploy', '--config', mcpConfig], 'workers/mcp');
    // workers.dev routing can lag a successful deploy briefly.
    await ready(`${api}/health`);
    await ready(`${mcp}/.well-known/oauth-authorization-server`);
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
    report.analytics = await metrics([apiName, mcpName], report.functional.phases);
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
