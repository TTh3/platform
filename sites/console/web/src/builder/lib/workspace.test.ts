import { describe, expect, it } from 'vitest';
import { validSnapshot, workspaceOrigin } from './workspace';

const revision = 'a'.repeat(64);
describe('workspace snapshot boundary', () => {
  it('accepts complete snapshots and rejects malformed or escaping paths', () => {
    expect(validSnapshot({ revision, files: { 'web/src/App.tsx': 'export default function App() {}' } })).toBe(true);
    expect(validSnapshot({ revision, files: { '../private': 'bad' } })).toBe(false);
    expect(validSnapshot({ revision: 'old', files: {} })).toBe(false);
    expect(validSnapshot({ revision, files: { 'web/src/App.tsx': 123 } })).toBe(false);
    expect(validSnapshot({ revision, files: Array(4) })).toBe(false);
  });
  it('isolates account and project storage origins without exposing identifiers', async () => {
    const a = await workspaceOrigin('account-a', 'session-a');
    expect(a).toMatch(/^https:\/\/preview-[a-f0-9]{32}\.freeappstore\.online$/);
    expect(await workspaceOrigin('account-a', 'session-a')).toBe(a);
    expect(await workspaceOrigin('account-b', 'session-a')).not.toBe(a);
    expect(await workspaceOrigin('account-a', 'session-b')).not.toBe(a);
  });
});
