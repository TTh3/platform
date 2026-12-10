// Content-free provider schema inspection. No build/deploy or app access.
import { writeFile } from 'node:fs/promises';

const token = process.env.CLOUDFLARE_API_TOKEN;
const account = process.env.CLOUDFLARE_ACCOUNT_ID;
const shape = 'kind name ofType{kind name ofType{kind name ofType{kind name ofType{kind name}}}}';
const unwrap = (t) => {
  while (t && !t.name) t = t.ofType;
  return t?.name;
};
async function query(q) {
  const response = await fetch('https://api.cloudflare.com/client/v4/graphql', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: q }),
    signal: AbortSignal.timeout(20000),
  });
  const result = await response.json();
  if (!response.ok || result.errors?.length)
    throw new Error(
      `Analytics HTTP ${response.status}: ${JSON.stringify(result.errors).slice(0, 500)}`,
    );
  return result.data;
}
async function type(name) {
  return (
    await query(
      `{__type(name:${JSON.stringify(name)}){name fields{name description type{${shape}} args{name type{${shape}}}} inputFields{name description type{${shape}}}}}`,
    )
  ).__type;
}
const report = {
  collectedAt: new Date().toISOString(),
  purpose: 'schema inspection only; not a cost acceptance',
  types: {},
  errors: [],
};
try {
  const root = (await query(`{__schema{queryType{name fields{name type{${shape}}}}}}`)).__schema
    ?.queryType;
  report.root = root;
  const viewerName = unwrap(root?.fields?.find((f) => f.name === 'viewer')?.type);
  if (viewerName) {
    const viewer = await type(viewerName);
    report.viewer = viewer;
    const accountName = unwrap(viewer?.fields?.find((f) => f.name === 'accounts')?.type);
    if (accountName) {
      const row = await type(accountName);
      report.accountType = accountName;
      const fields =
        row?.fields?.filter((f) => /workersInvocations|durableObjects|d1|kv/i.test(f.name)) ?? [];
      report.accountDatasets = fields;
      for (const f of fields.filter((f) =>
        /^(workersInvocationsAdaptive|durableObjectsPeriodicGroups|durableObjectsInvocationsAdaptiveGroups|durableObjectsStorageGroups|d1AnalyticsAdaptiveGroups|kvOperationsAdaptiveGroups|kvStorageAdaptiveGroups)$/.test(
          f.name,
        ),
      )) {
        const rowType = await type(unwrap(f.type));
        report.types[unwrap(f.type)] = rowType;
        for (const child of rowType?.fields ?? [])
          if (['sum', 'max', 'dimensions'].includes(child.name))
            report.types[unwrap(child.type)] = await type(unwrap(child.type));
        const filterType = unwrap(f.args?.find((a) => a.name === 'filter')?.type);
        if (filterType) report.types[filterType] = await type(filterType);
      }
    }
  }
  // Independently distinguish a wrong introspection name from missing access.
  const from = new Date(Date.now() - 3600000).toISOString();
  report.workerProbe = await query(
    `{viewer{accounts(filter:{accountTag:${JSON.stringify(account)}}){workersInvocationsAdaptive(limit:1,filter:{datetime_geq:${JSON.stringify(from)}}){sum{requests errors}}}}}`,
  );
  console.log(
    `Analytics schema query root=${root?.name ?? 'missing'} account=${report.accountType ?? 'missing'}; probe completed.`,
  );
} catch (e) {
  report.errors.push(e.message);
  console.error(e.message);
  process.exitCode = 1;
} finally {
  await writeFile('runtime-evidence.json', `${JSON.stringify(report, null, 2)}\n`);
}
