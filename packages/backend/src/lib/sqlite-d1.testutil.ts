/**
 * Test helper: an in-memory SQLite database with every D1 migration applied,
 * behind the slice of the D1 API the routes and cron jobs use. Runs the real
 * SQL (ON CONFLICT, RETURNING, CASE, …) instead of a substring-matching fake.
 * Needs node:sqlite (Node 22.13+); tests should `describe.skipIf(!hasSqlite)`.
 */

interface SqliteStatement {
  all(...binds: unknown[]): unknown[];
  get(...binds: unknown[]): unknown;
  run(...binds: unknown[]): { changes: number | bigint };
}
interface SqliteModule {
  DatabaseSync: new (
    path: string,
  ) => { exec(sql: string): void; prepare(sql: string): SqliteStatement };
}
interface FsModule {
  readdirSync(dir: URL): string[];
  readFileSync(file: URL, encoding: 'utf8'): string;
}
const nodeModule = <T>(name: string) => import(/* @vite-ignore */ name) as Promise<T>;
const sqlite = await nodeModule<SqliteModule>('node:sqlite').catch(() => null);
const fs = await nodeModule<FsModule>('node:fs');
const MIGRATIONS = new URL('../../migrations/', (import.meta as unknown as { url: string }).url);

export const hasSqlite = sqlite !== null;
export type SqliteDb = { exec(sql: string): void; prepare(sql: string): SqliteStatement };

/** The SQL of one migration file, e.g. `migration('0031_opaque_email_user_ids.sql')`. */
export function migration(name: string): string {
  return fs.readFileSync(new URL(name, MIGRATIONS), 'utf8');
}

/** `before` stops at that migration, so a test can seed data and then apply it. */
export function sqliteD1(opts: { before?: string } = {}): { db: SqliteDb; d1: D1Database } {
  if (!sqlite) throw new Error('node:sqlite unavailable');
  const db = new sqlite.DatabaseSync(':memory:');
  for (const f of fs
    .readdirSync(MIGRATIONS)
    .filter((name) => name.endsWith('.sql') && (!opts.before || name < opts.before))
    .sort()) {
    db.exec(migration(f));
  }
  // Tests seed `apps` and `users` by login. Production binds apps.owner_id by the
  // 0048 backfill and at sign-in (computeRoles); these triggers do the same for
  // seeded rows, filling only a NULL owner_id so a test can still set one.
  if (!opts.before) {
    db.exec(`
      CREATE TRIGGER test_apps_bind_owner AFTER INSERT ON apps WHEN NEW.owner_id IS NULL BEGIN
        UPDATE apps SET owner_id = (
          SELECT id FROM users WHERE lower(github_login) = lower(NEW.owner_login) LIMIT 1
        ) WHERE id = NEW.id;
      END;
      CREATE TRIGGER test_users_bind_owner AFTER INSERT ON users BEGIN
        UPDATE apps SET owner_id = NEW.id
        WHERE owner_id IS NULL AND lower(owner_login) = lower(NEW.github_login);
      END;`);
  }
  const d1 = {
    prepare(sql: string) {
      let binds: unknown[] = [];
      const stmt = {
        sql,
        bind(...args: unknown[]) {
          // D1 binds an ArrayBuffer as a BLOB; node:sqlite only takes typed arrays.
          binds = args.map((a) => (a instanceof ArrayBuffer ? new Uint8Array(a) : a));
          return stmt;
        },
        async all() {
          return { results: db.prepare(sql).all(...binds) };
        },
        async first() {
          return db.prepare(sql).get(...binds) ?? null;
        },
        async run() {
          const r = db.prepare(sql).run(...binds);
          return { meta: { changes: Number(r.changes) } };
        },
      };
      return stmt;
    },
    // Like D1: one transaction; SELECT and RETURNING yield rows.
    async batch(stmts: Array<{ sql: string; all(): Promise<unknown>; run(): Promise<unknown> }>) {
      db.exec('BEGIN');
      try {
        const results = [];
        for (const s of stmts)
          results.push(
            await (/^\s*(SELECT|WITH)\b|\bRETURNING\b/i.test(s.sql) ? s.all() : s.run()),
          );
        db.exec('COMMIT');
        return results;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
  } as unknown as D1Database;
  return { db, d1 };
}

/**
 * Wraps a D1 so that statements matching `match` wait until `n` of them have
 * started, then all proceed. Forces concurrent requests to interleave exactly
 * at a read-then-write race (every request reads before any writes), which
 * Promise.all alone doesn't guarantee.
 */
export function withBarrier(d1: D1Database, match: RegExp, n: number): D1Database {
  let waiting = 0;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const arrive = async () => {
    if (++waiting >= n) release();
    await gate;
  };
  return {
    prepare(sql: string) {
      const stmt = d1.prepare(sql);
      if (!match.test(sql.replace(/\s+/g, ' '))) return stmt;
      const wrapped = {
        bind(...args: unknown[]) {
          stmt.bind(...args);
          return wrapped;
        },
        async first<T>() {
          await arrive();
          return stmt.first<T>();
        },
        async all<T>() {
          await arrive();
          return stmt.all<T>();
        },
        async run<T>() {
          await arrive();
          return stmt.run<T>();
        },
      };
      return wrapped;
    },
  } as unknown as D1Database;
}
