// Read-only provider telemetry collection. Can profile a completed canary after
// cleanup using its recorded namespace/database IDs, without creating resources.
import assert from 'node:assert/strict';

/** Exact resource coverage for billing totals; missing actors are unknown, not zero. */
export function assessRuntimeAttribution({ scope, rows, resourceIds, attributionCaveat = false }) {
  assert(['worker', 'object', 'kv'].includes(scope), 'Unsupported attribution scope');
  const normalize = (value) => {
    if (typeof value !== 'string' || !value || value === '__unknown__') return null;
    if (scope === 'worker') return value;
    if (
      !/^[a-f0-9]{32}$/i.test(value) &&
      !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value)
    )
      return null;
    return value.replaceAll('-', '').toLowerCase();
  };
  const expected = new Set(),
    observed = new Set();
  let invalidExpectedCount = 0,
    unknownCount = 0;
  for (const value of resourceIds ?? []) {
    const id = normalize(value);
    if (id) expected.add(id);
    else invalidExpectedCount++;
  }
  for (const row of Array.isArray(rows) ? rows : []) {
    const dimensions = row?.dimensions;
    const values =
      scope === 'worker'
        ? [dimensions?.scriptName]
        : Array.isArray(dimensions?.namespaceIds)
          ? dimensions.namespaceIds
          : [dimensions?.namespaceId];
    if (!values.length) unknownCount++;
    for (const value of values) {
      const id = normalize(value);
      if (id) observed.add(id);
      else unknownCount++;
    }
  }
  const missing = [...expected].filter((id) => !observed.has(id)).sort();
  const foreign = [...observed].filter((id) => !expected.has(id)).sort();
  return {
    complete:
      expected.size > 0 &&
      Array.isArray(rows) &&
      rows.length > 0 &&
      !missing.length &&
      !foreign.length &&
      !unknownCount &&
      !invalidExpectedCount &&
      !attributionCaveat,
    expected: [...expected].sort(),
    observed: [...observed].sort(),
    missing,
    foreign,
    unknownCount,
    invalidExpectedCount,
    attributionCaveat: !!attributionCaveat,
  };
}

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
    billingTotalsComplete: false,
    idleDurationEvidenceComplete: false,
    unknownMeasurements: [],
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
      'New or deleted script names may be reported as __unknown__. Durable Object attribution prefers recorded immutable namespace IDs over script names.',
      'A datetime filter selects provider event/period timestamps. Periodic duration and storage samples may span phase boundaries; short windows alone cannot prove per-second idle cost.',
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
  // Read billing metadata only. Do not retain subscription IDs, payment details
  // or custom prices, and never infer a plan from successful Worker deployment.
  result.subscriptionEvidence = { status: 'unknown', plans: [], currentPeriod: null };
  try {
    const subscriptions = await cf('/subscriptions');
    assert(Array.isArray(subscriptions), 'Subscription response is not a list');
    const relevant = subscriptions.filter((subscription) => {
      const plan = subscription.rate_plan ?? {};
      return /workers|durable objects|workers kv|\bd1\b/i.test(
        [
          plan.id,
          plan.public_name,
          plan.scope,
          ...(Array.isArray(plan.sets) ? plan.sets : []),
        ].join(' '),
      );
    });
    result.subscriptionEvidence.plans = relevant.map((subscription) => ({
      name: subscription.rate_plan?.public_name ?? null,
      plan: subscription.rate_plan?.id ?? null,
      state: subscription.state ?? null,
      frequency: subscription.frequency ?? null,
      currency: subscription.currency ?? null,
      periodStart: subscription.current_period_start ?? null,
      periodEnd: subscription.current_period_end ?? null,
      contract: subscription.rate_plan?.is_contract ?? null,
    }));
    result.subscriptionEvidence.status = relevant.length ? 'observed' : 'unknown';
    const workers = result.subscriptionEvidence.plans.filter(
      (plan) =>
        /workers/i.test(`${plan.name} ${plan.plan}`) &&
        ['Paid', 'Provisioned', 'Trial'].includes(plan.state),
    );
    const periods = [
      ...new Set(workers.map((plan) => JSON.stringify([plan.periodStart, plan.periodEnd]))),
    ];
    if (workers.length && periods.length === 1) {
      const [start, end] = JSON.parse(periods[0]);
      if (
        Number.isFinite(Date.parse(start)) &&
        Date.parse(start) <= Date.now() &&
        Date.parse(end) > Date.now()
      )
        result.subscriptionEvidence.currentPeriod = { start, end };
    }
    result.subscriptionEvidence.caveat =
      'Read-only subscription metadata is not an invoice or allowance calculation. Custom contracts, trial state and provider sampling still require review.';
  } catch (error) {
    result.subscriptionEvidence.error = redact(error?.message ?? error).slice(0, 700);
  }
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
    {
      name: 'durableObjectsInvocationsAdaptiveGroups',
      scope: 'object',
      required: ['requests'],
      eventTypeRequired: true,
    },
    {
      name: 'durableObjectsPeriodicGroups',
      scope: 'object',
      required: [
        'duration',
        'rowsRead',
        'rowsWritten',
        'inboundWebsocketMsgCount',
        'outboundWebsocketMsgCount',
      ],
      phaseRequired: true,
    },
    {
      name: 'durableObjectsStorageGroups',
      notApplicable: resources.storageBackend === 'sqlite',
      scope: 'object',
      storage: true,
      required: ['storedBytes'],
    },
    {
      name: 'durableObjectsSqlStorageGroups',
      scope: 'object',
      storage: true,
      required: ['storedBytes'],
    },
    { name: 'd1AnalyticsAdaptiveGroups', scope: 'd1', required: ['rowsRead', 'rowsWritten'] },
    // Per-query metrics supply finer phase attribution where aggregate D1
    // analytics are date-only. This overlaps d1Analytics and is not additive.
    {
      name: 'd1QueriesAdaptiveGroups',
      scope: 'd1',
      required: ['rowsRead', 'rowsWritten'],
      requiredForBilling: false,
    },
    {
      name: 'd1StorageAdaptiveGroups',
      scope: 'd1',
      storage: true,
      required: ['databaseSizeBytes'],
    },
    {
      name: 'kvOperationsAdaptiveGroups',
      scope: 'kv',
      required: ['requests'],
      actionRequired: true,
    },
    { name: 'kvStorageAdaptiveGroups', scope: 'kv', storage: true, required: ['byteCount'] },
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
      status: 'unknown',
      requiredForBilling: !spec.notApplicable && spec.requiredForBilling !== false,
      billingTotalComplete: false,
      availability: Object.fromEntries([
        ['total', 'unknown'],
        ...phases.map((phase) => [phase.name, 'unknown']),
      ]),
    };
    result.datasets[dataset] = evidence;
    result.sharedAccount[dataset] = {
      last24Hours: null,
      last30Days: null,
      currentBillingPeriod: null,
    };
    if (spec.notApplicable) {
      evidence.status = 'not_applicable';
      evidence.notApplicableReason =
        'The recorded canary resources explicitly attest storageBackend=sqlite. Legacy KV-backed Durable Object storage is not used; no numerical zero is inferred from absent samples.';
      continue;
    }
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
      const dimensions = (await fieldsFor('dimensions')).filter(
        (f) =>
          ['scriptName', 'namespaceId', 'namespaceIds', 'databaseId', 'actionType'].includes(
            f.name,
          ) ||
          (spec.eventTypeRequired && f.name === 'type'),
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
      if (spec.eventTypeRequired && !dimensions.some((field) => field.name === 'type'))
        result.missingMeasurements.push({
          dataset,
          field: 'invocation type',
          note: 'HTTP, alarm and WebSocket-message request counts have different billing treatment; preserve provider event types.',
        });
      // Namespace UUID representation differs between the REST API and some
      // analytics datasets (notably KV storage). Both spellings refer to the
      // same immutable resource, never to an account-wide or unknown resource.
      const namespaceVariants = (ids) => [
        ...new Set(
          ids.flatMap((id) => {
            const compact = id.replaceAll('-', '');
            if (!/^[a-f0-9]{32}$/i.test(compact)) return [id];
            const uuid = `${compact.slice(0, 8)}-${compact.slice(8, 12)}-${compact.slice(12, 16)}-${compact.slice(16, 20)}-${compact.slice(20)}`;
            return [id, compact, uuid];
          }),
        ),
      ];
      let selectors;
      if (spec.scope === 'worker') selectors = [['scriptName', scriptNames]];
      if (spec.scope === 'object')
        selectors = [
          ['namespaceId', namespaceVariants(wantedNamespaces)],
          // Legacy KV-backed storage groups use an array-valued dimension.
          ['namespaceIds', namespaceVariants(wantedNamespaces)],
          ['scriptName', scriptNames],
        ];
      if (spec.scope === 'd1') selectors = [['databaseId', resources.db ? [resources.db] : []]];
      if (spec.scope === 'kv')
        selectors = [['namespaceId', resources.kv ? namespaceVariants([resources.kv]) : []]];
      let selector;
      let selectedField;
      let selectedValues;
      for (const [field, values] of selectors) {
        if (!values.length) continue;
        let candidate;
        if (filterFields.has(`${field}_hasany`))
          candidate = `${field}_hasany:${JSON.stringify(values)}`;
        else if (filterFields.has(`${field}_in`))
          candidate = `${field}_in:${JSON.stringify(values)}`;
        else if (values.length === 1 && filterFields.has(field))
          candidate = `${field}:${JSON.stringify(values[0])}`;
        else if (filterFields.has(field) && filterFields.has('OR'))
          candidate = `OR:[${values.map((value) => `{${field}:${JSON.stringify(value)}}`).join(',')}]`;
        if (candidate) {
          selector = candidate;
          selectedField = field;
          selectedValues = values;
          break;
        }
      }
      assert(
        selector,
        `${dataset} cannot be scoped to the canary; refusing to label account traffic as feature usage`,
      );
      evidence.selector = selector;
      evidence.resourceField = selectedField;
      evidence.resourceIds = selectedValues;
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
          kind: 'idle_duration',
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
          if (scoped && selectedField === 'namespaceIds') {
            const allowed = new Set(
              selectedValues.map((id) => id.replaceAll('-', '').toLowerCase()),
            );
            const mixed = rows.some((row) => {
              const ids = row.dimensions?.namespaceIds;
              return (
                !Array.isArray(ids) ||
                ids.some(
                  (id) =>
                    typeof id !== 'string' || !allowed.has(id.replaceAll('-', '').toLowerCase()),
                )
              );
            });
            assert(
              !mixed,
              'Legacy storage aggregates include unrelated/unknown namespaces; cannot attribute their stored bytes to this feature',
            );
          }
          if (
            scoped &&
            selectedField === 'scriptName' &&
            rows.some((row) => row.dimensions?.scriptName === '__unknown__')
          )
            evidence.attributionCaveat =
              'Provider returned scriptName __unknown__ under the explicit recorded script-name filter. Retain the selector and treat name attribution as provisional; never add unknown account traffic to feature totals.';
          evidence.availability[window] = rows.length ? 'observed' : 'unknown';
          if (!rows.length) {
            const message = 'No analytics samples available; this is not evidence of zero usage.';
            // A quiet phase need not contain a sample for every billing meter.
            // Preserve the unknown value; only totals establish billing totals,
            // and periodic idle/control duration is checked independently below.
            if (phases.some((phase) => phase.name === window))
              result.unknownMeasurements.push({ dataset, window, message });
            else recordError(dataset, window, message);
          }
          if (rows.length >= 1000)
            recordError(
              dataset,
              window,
              'Result reached the query row limit; account totals may be incomplete.',
            );
          return rows;
        } catch (error) {
          evidence.availability[window] = 'unknown';
          return recordError(dataset, window, error);
        }
      };
      evidence.total = await fetchWindow(earliest, latest, true, 'total');
      evidence.available = Array.isArray(evidence.total) && evidence.total.length > 0;
      evidence.status = evidence.available ? 'observed' : 'unknown';
      const numeric = (value) => typeof value === 'number' && Number.isFinite(value) && value >= 0;
      const totalRowsValid =
        evidence.available &&
        evidence.total.every((row) => {
          if (spec.required.some((field) => !numeric((spec.storage ? row.max : row.sum)?.[field])))
            return false;
          if (spec.cpuTotal && !['cpuTimeUs', 'cpuTime'].some((field) => numeric(row.sum?.[field])))
            return false;
          if (
            spec.actionRequired &&
            !['read', 'write', 'delete', 'list'].includes(row.dimensions?.actionType)
          )
            return false;
          if (spec.eventTypeRequired && typeof row.dimensions?.type !== 'string') return false;
          return true;
        });
      const missingFields = result.missingMeasurements.some(
        (measurement) => measurement.dataset === dataset && measurement.kind !== 'idle_duration',
      );
      evidence.billingTotalComplete =
        evidence.requiredForBilling && totalRowsValid && !missingFields;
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
      if (result.subscriptionEvidence.currentPeriod)
        shared.currentBillingPeriod = await fetchWindow(
          result.subscriptionEvidence.currentPeriod.start,
          latest,
          false,
          'shared-currentBillingPeriod',
        );
    } catch (error) {
      recordError(dataset, 'schema-or-scope', error);
    }
  }
  for (const evidence of Object.values(result.datasets)) {
    if (
      evidence.status === 'not_applicable' ||
      !['worker', 'object', 'kv'].includes(evidence.scope)
    )
      continue;
    const resourceIds =
      evidence.scope === 'worker'
        ? scriptNames
        : evidence.scope === 'object'
          ? wantedNamespaces
          : resources.kv
            ? [resources.kv]
            : [];
    evidence.attributionCoverage = assessRuntimeAttribution({
      scope: evidence.scope,
      rows: evidence.total,
      resourceIds,
      attributionCaveat: !!evidence.attributionCaveat,
    });
    // Nonempty sums from two actors cannot establish the total cost of three
    // actors used by this canary. Unknown script names cannot establish which
    // isolated Worker was measured, even if the query selected those names.
    evidence.billingTotalComplete =
      evidence.billingTotalComplete && evidence.attributionCoverage.complete;
  }
  const billingDatasets = Object.values(result.datasets).filter(
    (dataset) => dataset.requiredForBilling,
  );
  result.billingTotalsComplete =
    billingDatasets.length > 0 && billingDatasets.every((dataset) => dataset.billingTotalComplete);
  const periodic = result.datasets.durableObjectsPeriodicGroups;
  const idlePhases = phases.filter((phase) => /idle/i.test(phase.name));
  const controls = phases.filter((phase) => ['active', 'slow_mutation'].includes(phase.name));
  const requiredDurationPhases = [...idlePhases, ...controls];
  const durationUnitsKnown = periodic?.fieldDefinitions.some(
    (field) =>
      field.aggregation === 'sum' &&
      field.name === 'duration' &&
      /GB\s*\*?\s*s/.test(field.description ?? ''),
  );
  const measuredDuration = (phase) => {
    const rows = periodic?.phases?.[phase.name];
    return (
      Array.isArray(rows) &&
      rows.length > 0 &&
      rows.every(
        (row) =>
          typeof row.sum?.duration === 'number' &&
          Number.isFinite(row.sum.duration) &&
          row.sum.duration >= 0,
      )
    );
  };
  result.idleDurationEvidence = {
    dataset: 'durableObjectsPeriodicGroups',
    units: durationUnitsKnown ? 'GB-s' : 'unknown',
    idlePhases: idlePhases.map((phase) => phase.name),
    controlPhases: controls.map((phase) => phase.name),
    unknownPhases: requiredDurationPhases
      .filter((phase) => !measuredDuration(phase))
      .map((phase) => phase.name),
    caveat:
      'Requires actual numeric provider periodic-duration observations in idle and active/slow control windows. Missing samples are unknown. Provider sampling/period boundaries and ingestion freshness must also be reviewed; Worker duration and CPU quantiles are not substitutes.',
  };
  result.idleDurationEvidenceComplete =
    !!periodic?.phaseAttributionSupported &&
    !!durationUnitsKnown &&
    idlePhases.length > 0 &&
    controls.length > 0 &&
    requiredDurationPhases.every(measuredDuration);
  result.complete = result.billingTotalsComplete && result.idleDurationEvidenceComplete;
  return result;
}
