/** Metadata-only GitHub operational destination for the bounded runtime pilot. */
const LABEL = 'runtime-budget';
const TITLE = 'Live app runtime budget alert';
const DAY = 86_400_000;
const REPEAT_AFTER_MS = 6 * 3600_000;

export function classifyRuntimeBudget(value, now = Date.now()) {
  const day = Math.floor(now / DAY);
  if (
    !value ||
    typeof value !== 'object' ||
    value.day !== day ||
    !Number.isInteger(value.limit) ||
    value.limit < 1 ||
    value.limit > 1024 ||
    value.resetsAt !== (day + 1) * DAY ||
    typeof value.enabled !== 'boolean'
  )
    throw new Error('invalid_budget_status');
  if (!value.enabled) return { kind: 'disabled', day, limit: value.limit };
  if (
    !Number.isInteger(value.used) ||
    value.used < 0 ||
    value.used > 1024 ||
    value.remaining !== Math.max(0, value.limit - value.used)
  )
    throw new Error('invalid_budget_status');
  const threshold =
    value.used * 100 >= value.limit * 100
      ? 100
      : value.used * 100 >= value.limit * 75
        ? 75
        : value.used * 100 >= value.limit * 50
          ? 50
          : 0;
  return {
    kind: threshold ? 'threshold' : 'ok',
    day,
    limit: value.limit,
    used: value.used,
    remaining: value.remaining,
    threshold,
  };
}

export async function monitorRuntimeBudget({
  github,
  context,
  core,
  fetchImpl = fetch,
  now = Date.now(),
}) {
  const repo = { owner: context.repo.owner, repo: context.repo.repo };
  const runUrl = `${context.serverUrl}/${repo.owner}/${repo.repo}/actions/runs/${context.runId}`;
  let state;
  try {
    const token = await core.getIDToken('freeappstore-runtime-budget');
    core.setSecret(token);
    const response = await fetchImpl('https://api.freeappstore.online/v1/runtime-monitor/budget', {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(15000),
      redirect: 'error',
    });
    if (!response.ok) throw new Error(`budget_endpoint_http_${response.status}`);
    state = classifyRuntimeBudget(await response.json(), now);
  } catch (error) {
    // Never publish token values, raw response bodies, application content or
    // arbitrary exception messages into a public alert issue.
    const code = /^budget_endpoint_http_[0-9]{3}$/.test(error?.message ?? '')
      ? error.message
      : error?.message === 'invalid_budget_status'
        ? error.message
        : 'budget_monitor_unavailable';
    state = { kind: 'unavailable', day: Math.floor(now / DAY), code };
  }
  const { data: open } = await github.rest.issues.listForRepo({
    ...repo,
    labels: LABEL,
    state: 'open',
    per_page: 100,
  });
  const existing = open.find((issue) => issue.title === TITLE && !issue.pull_request);
  if (state.kind === 'ok' || state.kind === 'disabled') {
    if (existing) {
      await github.rest.issues.createComment({
        ...repo,
        issue_number: existing.number,
        body: `${state.kind === 'disabled' ? 'Runtime access is disabled; budget counters were not read.' : `Budget recovered or reset: ${state.used}/${state.limit} activations used.`}\n\nRun: ${runUrl}`,
      });
      await github.rest.issues.update({ ...repo, issue_number: existing.number, state: 'closed' });
    }
    core.info(
      state.kind === 'disabled'
        ? 'Runtime disabled; no admission object was read.'
        : `Runtime activations ${state.used}/${state.limit}; below alert thresholds.`,
    );
    return state;
  }
  const signature =
    state.kind === 'threshold'
      ? `threshold:${state.day}:${state.threshold}`
      : `unavailable:${state.day}:${state.code}`;
  const marker = `<!-- runtime-budget:${signature} -->`;
  const summary =
    state.kind === 'threshold'
      ? `The live app runtime pilot reached **${state.threshold}%** of its global daily activation cap: **${state.used}/${state.limit}** used, **${state.remaining}** remaining.`
      : `The live app runtime budget monitor cannot read its protected status: **${state.code}**. Budget usage is **unknown**.`;
  const body = [
    summary,
    `UTC budget date: ${new Date(state.day * DAY).toISOString().slice(0, 10)}.\nRun: ${runUrl}`,
    'The hard activation cap is enforced independently of this monitor. This is an activation-budget alert, not a Cloudflare invoice or a whole-account spending cap. GitHub schedules are best effort.',
    'Operator response: review #963 and the measured cost report; keep or disable `RUNTIME_ENABLED` in backend and MCP through main-only deployment. Do not raise the cap or change global Cloudflare billing automatically.',
    marker,
  ].join('\n\n');
  if (!existing) {
    try {
      await github.rest.issues.getLabel({ ...repo, name: LABEL });
    } catch (error) {
      if (error.status !== 404) throw error;
      try {
        await github.rest.issues.createLabel({
          ...repo,
          name: LABEL,
          color: 'd4a72c',
          description: 'Metadata-only alerts for the bounded live app runtime pilot',
        });
      } catch (creation) {
        if (creation.status !== 422) throw creation;
      }
    }
    await github.rest.issues.create({ ...repo, title: TITLE, labels: [LABEL], body });
  } else {
    const page = Math.max(1, Math.ceil((existing.comments ?? 0) / 100));
    const { data: comments } = await github.rest.issues.listComments({
      ...repo,
      issue_number: existing.number,
      per_page: 100,
      page,
    });
    const history = [existing, ...comments];
    const matching = history
      .filter((comment) => comment.body?.includes(marker))
      .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())[0];
    const repeat =
      state.kind === 'unavailable' &&
      matching &&
      now - new Date(matching.created_at).getTime() >= REPEAT_AFTER_MS;
    if (!matching || repeat)
      await github.rest.issues.createComment({ ...repo, issue_number: existing.number, body });
  }
  if (state.kind === 'unavailable' || state.threshold === 100)
    core.setFailed(
      state.kind === 'unavailable'
        ? 'Runtime budget observation unavailable; see the runtime-budget issue.'
        : 'Runtime daily activation cap exhausted; see the runtime-budget issue.',
    );
  else
    core.warning(`Runtime activation budget at ${state.threshold}%; see the runtime-budget issue.`);
  return state;
}
