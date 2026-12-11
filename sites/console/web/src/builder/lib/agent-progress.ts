import { activityLabel, readActivity, type ActivityPhase, type ToolActivity } from '../../../../../../packages/cli/src/lib/agent-activity';

export interface ActivityMessage {
  role: 'user' | 'assistant' | 'tool' | 'system';
  content: string;
  activity?: ToolActivity;
}

const RANK: Record<ActivityPhase, number> = { preparing: 0, queued: 1, running: 2, unconfirmed: 3, interrupted: 3, completed: 4, failed: 5 };

export function applyActivity(messages: ActivityMessage[], activity: ToolActivity): ActivityMessage[] {
  const index = messages.findIndex((message) => message.activity?.id === activity.id && message.activity.turnId === activity.turnId);
  if (index < 0) return [...messages, { role: 'tool', activity, content: activityLabel(activity) }];
  const previous = messages[index]!.activity!;
  const merged = { ...previous, ...activity, phase: RANK[previous.phase] > RANK[activity.phase] ? previous.phase : activity.phase };
  if (JSON.stringify(previous) === JSON.stringify(merged)) return messages;
  return messages.map((message, i) => i === index ? { ...message, activity: merged, content: activityLabel(merged) } : message);
}

export function activityFromEvent(type: string, value: unknown, turnId: string, messages: ActivityMessage[]): ToolActivity | null {
  if (!value || typeof value !== 'object') return null;
  const row = value as Record<string, unknown>;
  const scope = typeof row.turnId === 'string' ? row.turnId : turnId;
  const previous = messages.findLast((message) => message.activity?.id === row.id && message.activity?.turnId === scope)?.activity;
  const fallback = type === 'tool_result'
    ? row.isError === true ? 'failed' : row.isError === false ? 'completed' : 'unconfirmed'
    : type === 'tool_progress' ? 'preparing' : 'queued';
  return readActivity({
    ...previous, ...row, name: row.name ?? row.tool ?? previous?.name, turnId: scope,
    phase: row.isError === true ? 'failed' : row.phase ?? fallback,
  }, fallback);
}

export function finishActivities(messages: ActivityMessage[], turnIds: Set<string>): ActivityMessage[] {
  return messages.map((message) => {
    const activity = message.activity;
    if (!activity?.turnId || !turnIds.has(activity.turnId) || RANK[activity.phase] >= RANK.unconfirmed) return message;
    const interrupted = { ...activity, phase: 'interrupted' as const };
    return { ...message, activity: interrupted, content: activityLabel(interrupted) };
  });
}

export function activitySummary(messages: ActivityMessage[], turnIds: Set<string>): string {
  const activities = messages.flatMap((message) => message.activity?.turnId && turnIds.has(message.activity.turnId) ? [message.activity] : []);
  if (activities.some((activity) => activity.phase === 'failed')) return 'Some actions failed. Review the activity details before continuing.';
  if (activities.some((activity) => activity.phase !== 'completed')) return 'The agent stopped before every action was confirmed. Review the activity details.';
  const changed = activities.filter((activity) => ['write_file', 'delete_file', 'register_api', 'install_capabilities'].includes(activity.name) && !activity.preview);
  if (changed.length) return `Completed ${changed.length} file ${changed.length === 1 ? 'change' : 'changes'}. See the activity details above.`;
  if (activities.some((activity) => activity.name === 'deploy' || activity.name === 'push_update')) return 'Deployment request completed. Check the deployment status for the live result.';
  if (activities.length) return 'Finished reviewing the project. No file changes were confirmed.';
  return "I didn't get a reply that time. Please send your message again.";
}

/** Both DO rich history and the flattened D1 browser backup use the same safe activity view. */
export function restoreMessages(serverMessages: unknown[]): ActivityMessage[] {
  let restored: ActivityMessage[] = [];
  let legacyTurn = 'history-0';
  for (const [index, value] of serverMessages.entries()) {
    if (!value || typeof value !== 'object') continue;
    const message = value as Record<string, unknown>;
    const content = typeof message.content === 'string' ? message.content : '';
    const turnId = typeof message.turnId === 'string' ? message.turnId : legacyTurn;
    if (message.role === 'user') {
      if (!message.internal) restored.push({ role: 'user', content });
      legacyTurn = `history-${index}`;
    } else if (message.role === 'assistant') {
      if (content) restored.push({ role: 'assistant', content });
      for (const call of Array.isArray(message.toolCalls) ? message.toolCalls : []) {
        const activity = activityFromEvent('history', call, typeof message.turnId === 'string' ? turnId : legacyTurn, restored);
        if (activity) restored = applyActivity(restored, { ...activity, phase: 'unconfirmed' });
      }
    } else if (message.role === 'tool_result') {
      for (const result of Array.isArray(message.toolResults) ? message.toolResults : []) {
        const activity = activityFromEvent('tool_result', result, typeof message.turnId === 'string' ? turnId : legacyTurn, restored);
        if (activity) restored = applyActivity(restored, activity);
      }
    } else if (message.role === 'tool') {
      const activity = readActivity(message.activity, 'unconfirmed');
      if (activity) restored = applyActivity(restored, activity);
      else if (content) restored.push({ role: 'tool', content: content.slice(0, 1000) });
    } else if (message.role === 'system') restored.push({ role: 'system', content });
  }
  return restored;
}
