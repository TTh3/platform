import { describe, expect, it } from 'vitest';
import { activityLabel, preparingActivity, safeActivityPath } from '../../../../../../packages/cli/src/lib/agent-activity';
import { activityFromEvent, activitySummary, applyActivity, finishActivities, restoreMessages, type ActivityMessage } from './agent-progress';

const write = { id: 'w1', name: 'write_file', input: { path: 'web/src/App.tsx', content: 'NEVER DISPLAY THIS BODY' }, turnId: 'turn-1' };
const scope = new Set(['turn-1']);

describe('specific safe agent activity', () => {
  it('names the actual file through preparation, execution and confirmed completion', () => {
    let messages: ActivityMessage[] = [];
    for (const phase of ['preparing', 'queued', 'running'] as const) {
      const activity = activityFromEvent('tool_call', { ...write, phase }, 'fallback', messages)!;
      messages = applyActivity(messages, activity);
    }
    expect(messages.map((message) => message.content)).toEqual(['Writing web/src/App.tsx…']);
    messages = applyActivity(messages, activityFromEvent('tool_result', { id: 'w1', tool: 'write_file', isError: false, turnId: 'turn-1' }, 'fallback', messages)!);
    expect(messages.map((message) => message.content)).toEqual(['Wrote web/src/App.tsx']);
    expect(JSON.stringify(messages)).not.toContain('NEVER DISPLAY');
    expect(activitySummary(messages, scope)).toContain('Completed 1 file change');
  });

  it('deduplicates replayed calls without changing terminal results or previous turns', () => {
    const finished = activityFromEvent('tool_result', { ...write, tool: 'write_file', isError: true }, 'fallback', [])!;
    let messages = applyActivity([], finished);
    messages = applyActivity(messages, activityFromEvent('tool_call', write, 'fallback', messages)!);
    expect(messages).toHaveLength(1);
    expect(messages[0]?.content).toBe('Could not write web/src/App.tsx');
    messages = applyActivity(messages, activityFromEvent('tool_call', { ...write, turnId: 'turn-2' }, 'fallback', messages)!);
    expect(messages).toHaveLength(2);
    expect(messages[0]?.activity?.phase).toBe('failed');
    expect(messages[1]?.activity?.phase).toBe('queued');
    expect(activitySummary(messages, scope)).toContain('Some actions failed');
  });

  it('never claims edits from inspection or unconfirmed actions, or live status from deployment submission', () => {
    const read = { ...write, name: 'read_file', phase: 'completed' };
    const inspected = applyActivity([], activityFromEvent('tool_result', read, 'fallback', [])!);
    expect(activitySummary(inspected, scope)).toContain('No file changes were confirmed');
    const pending = applyActivity([], activityFromEvent('tool_call', write, 'fallback', [])!);
    const ended = finishActivities(pending, scope);
    expect(ended[0]?.content).toBe('Result unconfirmed: write web/src/App.tsx');
    expect(activitySummary(ended, scope)).toContain('before every action was confirmed');
    expect(activityLabel({ id: 'd1', name: 'deploy', phase: 'completed', appId: 'timer' })).toBe('Submitted deployment for timer');
  });

  it('restores rich and flat backups with safe paths and outcomes, dropping internal prompts and raw results', () => {
    const rich = restoreMessages([
      { role: 'user', content: 'Change the timer' },
      { role: 'assistant', content: '', turnId: 'turn-1', toolCalls: [write] },
      { role: 'tool_result', content: '', turnId: 'turn-1', toolResults: [{ id: 'w1', isError: true, content: 'secret key and full source body' }] },
      { role: 'user', content: 'Internal retry prompt', internal: true },
      { role: 'assistant', content: 'Retrying.' },
    ]);
    expect(rich.map((message) => message.content)).toEqual(['Change the timer', 'Could not write web/src/App.tsx', 'Retrying.']);
    expect(JSON.stringify(rich)).not.toContain('secret key');
    expect(restoreMessages(rich)).toEqual(rich);
    const missing = restoreMessages([{ role: 'assistant', toolCalls: [write] }]);
    expect(missing[0]?.content).toContain('Result unconfirmed');
  });

  it('extracts only a completed leading argument path, never text hidden inside source strings', () => {
    expect(preparingActivity('w1', 'write_file', '{"path":"web/src/App.tsx",')).toMatchObject({ path: 'web/src/App.tsx', phase: 'preparing' });
    expect(preparingActivity('w1', 'write_file', '{"path":"web/src/Ap')).not.toHaveProperty('path');
    expect(preparingActivity('w1', 'write_file', JSON.stringify({ content: 'source with "path": "bad"', path: 'web/src/App.tsx' }))).not.toHaveProperty('path');
    expect(preparingActivity('w1', 'write_file', '{"path":"web/src/\\u0061.tsx",')).toHaveProperty('path', 'web/src/a.tsx');
    for (const input of ['../secret', '/absolute', 'web/../secret', 'web/src/a\n.tsx', 'web/src/a\\b.tsx', 'web/sk-abcdefghijklmnop.ts', 'x'.repeat(301)]) expect(safeActivityPath(input)).toBeUndefined();
    expect(preparingActivity('w1', 'write_file', '{"path":"web/src/\\u000a.tsx",')).not.toHaveProperty('path');
    expect(preparingActivity('w1', 'write_file', '{"path":"web/src/\\u00')).not.toHaveProperty('path');
  });
});
