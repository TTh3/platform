// Read-only provider telemetry collection. Can profile a completed canary after
// cleanup using its recorded namespace/database IDs, without creating resources.
import assert from 'node:assert/strict';

export async function collectMetrics({
  account,
  apiToken,
  startedAt,
  scriptNames,
  phases = [],
  resources = {},
}) {
  const redact = (value) => {
    const text = String(value);
    return typeof apiToken === 'string' && apiToken
      ? text.replaceAll(apiToken, '[redacted]')
      : text;
  };
  async function cf(path) {
    const response = await fetch(
      `https://api.cloudflare.com/client/v4/accounts/${account}${path}`,
      {
        headers: { Authorization: `Bearer ${apiToken}`, 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(30000),
      },
    );
    const data = await response.json();
    if (!response.ok || data.success === false)
      throw new Error(
        `Cloudflare ${path.split('?')[0]} HTTP ${response.status}: ${redact(JSON.stringify(data.errors ?? [])).slice(0, 400)}`,
      );
    return data.result;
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
    const shape =
      'name kind ofType{name kind ofType{name kind ofType{name kind ofType{name kind}}}}';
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

  // Field descriptions retain Cloudflare's actual units. Quantiles are never
  // multiplied by request counts to invent total CPU usage or billing figures.
  const result = {
    collectedAt: new Date().toISOString(),
    complete: false,
    errors: [],
    schemaTypes: {},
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
    const message = redact(error?.message ?? error).slice(0, 700);
    result.errors.push({ dataset, window, message });
    return null;
  };
  const shapes = new Map();
  const shape = async (name) => {
    if (!shapes.has(name)) shapes.set(name, await type(name));
    return shapes.get(name);
  };
  let accountType;
  try {
    // Cloudflare output type names are schema-specific (and need not be
    // "Account"). Follow the actual query -> viewer -> accounts return types.
    const root = await graphql('{__schema{queryType{name}}}');
    const queryName = root?.__schema?.queryType?.name;
    assert(
      typeof queryName === 'string',
      'Cloudflare GraphQL query type introspection unavailable',
    );
    result.schemaTypes.query = queryName;
    const queryType = await shape(queryName);
    const viewerField = queryType?.fields?.find((field) => field.name === 'viewer');
    assert(viewerField, 'Cloudflare GraphQL query schema has no viewer field');
    const viewerName = unwrap(viewerField.type);
    result.schemaTypes.viewer = viewerName;
    const viewerType = await shape(viewerName);
    const accountsField = viewerType?.fields?.find((field) => field.name === 'accounts');
    assert(accountsField, 'Cloudflare GraphQL viewer schema has no accounts field');
    const accountName = unwrap(accountsField.type);
    result.schemaTypes.account = accountName;
    accountType = await shape(accountName);
    assert(accountType?.fields, `Cloudflare GraphQL account schema ${accountName} unavailable`);
  } catch (error) {
    recordError('schema', 'introspection', error);
    return result;
  }
  let wantedNamespaces = [];
  try {
    const snapshot = Array.isArray(resources.namespaces) ? resources.namespaces : null;
    const namespaces = snapshot ?? (await cf('/workers/durable_objects/namespaces?per_page=1000'));
    assert(Array.isArray(namespaces), 'Durable Object namespace response is not a list');
    wantedNamespaces = namespaces
      .filter(
        (namespace) =>
          (snapshot && typeof namespace === 'string') ||
          (namespace &&
            typeof namespace === 'object' &&
            ((snapshot && !namespace.script) || scriptNames.includes(namespace.script))),
      )
      .map((namespace) => (typeof namespace === 'string' ? namespace : namespace.id))
      .filter((id) => typeof id === 'string' && id.length > 0);
    result.namespaceSource = snapshot ? 'recorded-resources' : 'live-account-api';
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
  const earliest = startedAt;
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
