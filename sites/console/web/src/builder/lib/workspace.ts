/** The server snapshot is authoritative; this cache recovers a preview offline. */
export interface WorkspaceSnapshot {
  files: Record<string, string>;
  revision: string;
  active?: boolean;
  appId?: string;
  appName?: string;
}

export function validSnapshot(value: unknown): value is WorkspaceSnapshot {
  if (!value || typeof value !== 'object') return false;
  const snapshot = value as WorkspaceSnapshot;
  return typeof snapshot.revision === 'string' && /^[a-f0-9]{64}$/.test(snapshot.revision)
    && !!snapshot.files && typeof snapshot.files === 'object' && !Array.isArray(snapshot.files)
    && Object.entries(snapshot.files).length <= 200
    && Object.entries(snapshot.files).every(([path, content]) => typeof content === 'string' && path.length <= 300 && !path.split('/').some((part) => part === '..'));
}

export async function workspaceOrigin(accountId: string, sessionId: string): Promise<string> {
  const bytes = new TextEncoder().encode(`${accountId}:${sessionId}`);
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  const key = Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('').slice(0, 32);
  return `https://preview-${key}.freeappstore.online`;
}

const DB_NAME = 'fas-browser-workspaces';
function database(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore('snapshots');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function readDraft(key: string): Promise<WorkspaceSnapshot | null> {
  const db = await database();
  try {
    return await new Promise((resolve, reject) => {
      const request = db.transaction('snapshots').objectStore('snapshots').get(key);
      request.onsuccess = () => resolve(validSnapshot(request.result) ? request.result : null);
      request.onerror = () => reject(request.error);
    });
  } finally { db.close(); }
}

export async function saveDraft(key: string, snapshot: WorkspaceSnapshot): Promise<void> {
  const db = await database();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction('snapshots', 'readwrite');
      transaction.objectStore('snapshots').put(snapshot, key);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
  } finally { db.close(); }
}
