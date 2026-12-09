// Reread provider telemetry without new feature traffic, builds or deployments.
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { collectMetrics } from './metrics.mjs';

const report = JSON.parse(await readFile(process.argv[2], 'utf8'));
report.releaseReady = false;
report.collectorSource = process.env.GITHUB_SHA ?? 'working-tree';
try {
  assert(report.remote && report.functional?.finishedAt, 'A completed hosted canary is required');
  assert(
    report.resources?.scriptNames?.length && report.resources.db && report.resources.kv,
    'This older canary did not record the identifiers needed for full remeasurement',
  );
  report.analytics = await collectMetrics({
    account: process.env.CLOUDFLARE_ACCOUNT_ID,
    apiToken: process.env.CLOUDFLARE_API_TOKEN,
    startedAt: report.startedAt,
    scriptNames: report.resources.scriptNames,
    phases: report.functional.phases,
    resources: report.resources,
  });
  console.log(
    `Provider measurement complete=${report.analytics.complete}; deployment and app operations were not repeated.`,
  );
  if (!report.analytics.complete) process.exitCode = 1;
} catch (e) {
  report.measurementError = e.message;
  console.error(e.message);
  process.exitCode = 1;
} finally {
  await writeFile('runtime-evidence.json', `${JSON.stringify(report, null, 2)}\n`);
}
