// Independent Actions always() cleanup, including an interrupted validation.
// Only the exact current run's disposable resources are eligible.
import assert from 'node:assert/strict';

const account = process.env.CLOUDFLARE_ACCOUNT_ID;
const token = process.env.CLOUDFLARE_API_TOKEN;
assert(/^\d+$/.test(process.env.GITHUB_RUN_ID ?? ''));
assert(/^\d+$/.test(process.env.GITHUB_RUN_ATTEMPT ?? ''));
const prefix = `fas-runtime-check-${process.env.GITHUB_RUN_ID}-`;
const budgetName = new RegExp(`^${prefix}[0-9]+$`);
const workerName = new RegExp(`^${prefix}[0-9]+-(?:api|mcp)$`);
async function cf(path, method = 'GET') {
  const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(30000),
  });
  if (method === 'DELETE' && response.status === 404) return;
  const data = await response.json();
  assert(response.ok && data.success !== false, `canary cleanup ${path} HTTP ${response.status}`);
  return data.result;
}
// Reap every attempt of this exact workflow run, including a failed prior
// attempt when only the cleanup job was retried. Never match another run.
const workers = (await cf('/workers/scripts')).map((w) => w.id).filter((id) => workerName.test(id));
for (const id of workers.sort((a, b) => Number(b.endsWith('-mcp')) - Number(a.endsWith('-mcp'))))
  await cf(`/workers/scripts/${id}?force=true`, 'DELETE');
for (const database of await cf('/d1/database?per_page=1000'))
  if (budgetName.test(database.name)) await cf(`/d1/database/${database.uuid}`, 'DELETE');
for (const namespace of await cf('/storage/kv/namespaces?per_page=1000'))
  if (budgetName.test(namespace.title))
    await cf(`/storage/kv/namespaces/${namespace.id}`, 'DELETE');
// force=true deletes namespaces implemented by the Worker as well. Verify it.
const remaining = (await cf('/workers/durable_objects/namespaces?per_page=1000')).filter(
  (namespace) => workerName.test(namespace.script),
);
assert.equal(remaining.length, 0, 'canary Durable Object namespace remains after deletion');
console.log('Verified this run has no remaining canary Workers, database or KV namespace.');
