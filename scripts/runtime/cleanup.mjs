// Independent Actions always() cleanup, including an interrupted validation.
// Only the exact current run's disposable resources are eligible.
import assert from 'node:assert/strict';

const account = process.env.CLOUDFLARE_ACCOUNT_ID;
const token = process.env.CLOUDFLARE_API_TOKEN;
assert(/^\d+$/.test(process.env.GITHUB_RUN_ID ?? ''));
assert(/^\d+$/.test(process.env.GITHUB_RUN_ATTEMPT ?? ''));
const name = `fas-runtime-check-${process.env.GITHUB_RUN_ID}-${process.env.GITHUB_RUN_ATTEMPT}`;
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
// The names are known even when a deploy was interrupted before it returned.
for (const suffix of ['-mcp', '-api'])
  await cf(`/workers/scripts/${name}${suffix}?force=true`, 'DELETE');
for (const database of await cf('/d1/database?per_page=1000'))
  if (database.name === name) await cf(`/d1/database/${database.uuid}`, 'DELETE');
for (const namespace of await cf('/storage/kv/namespaces?per_page=1000'))
  if (namespace.title === name) await cf(`/storage/kv/namespaces/${namespace.id}`, 'DELETE');
// force=true deletes namespaces implemented by the Worker as well. Verify it.
const remaining = (await cf('/workers/durable_objects/namespaces?per_page=1000')).filter(
  (namespace) => [`${name}-api`, `${name}-mcp`].includes(namespace.script),
);
assert.equal(remaining.length, 0, 'canary Durable Object namespace remains after deletion');
console.log('Verified this run has no remaining canary Workers, database or KV namespace.');
