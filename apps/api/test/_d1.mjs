import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';

const MIGRATIONS = new URL('../migrations/', import.meta.url);

let migrated = null;

function openMigrated() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  if (migrated) db.deserialize(migrated);
  else
    for (const f of readdirSync(MIGRATIONS)
      .filter((n) => n.endsWith('.sql'))
      .sort()) {
      db.exec(readFileSync(new URL(f, MIGRATIONS), 'utf8'));
    }
  migrated ??= db.serialize?.() ?? null;
  return db;
}

export function makeD1() {
  const db = openMigrated();

  const pages = db.prepare('SELECT (SELECT * FROM pragma_page_count) - (SELECT * FROM pragma_freelist_count) AS n');
  const pageSize = db.prepare('PRAGMA page_size').get().page_size;
  const sizeAfter = () => pages.get().n * pageSize;

  const statement = (sql, params = []) => ({
    sql,
    bind: (...p) => statement(sql, p),
    async first(col) {
      const row = db.prepare(sql).get(...params);
      if (row === undefined) return null;
      const plain = { ...row };
      return col ? plain[col] : plain;
    },
    async all() {
      return {
        results: db
          .prepare(sql)
          .all(...params)
          .map((r) => ({ ...r })),
        success: true,
      };
    },
    async run() {
      const st = db.prepare(sql);
      if (st.columns().length) {
        const results = st.all(...params).map((r) => ({ ...r }));
        const writes = /^\s*(?:INSERT|UPDATE|DELETE|REPLACE)\b/i.test(sql);
        const changes = writes ? Number(db.prepare('SELECT changes() AS n').get().n) : 0;
        return { results, success: true, meta: { changes, size_after: sizeAfter() } };
      }
      const r = st.run(...params);
      return { success: true, meta: { changes: Number(r.changes), size_after: sizeAfter() } };
    },
  });

  let batches = Promise.resolve();
  return {
    _db: db,
    prepare: (sql) => statement(sql),
    batch(stmts) {
      const run = batches.then(async () => {
        db.exec('BEGIN');
        try {
          const out = [];
          for (const s of stmts) out.push(await s.run());
          db.exec('COMMIT');
          return out;
        } catch (err) {
          db.exec('ROLLBACK');
          throw err;
        }
      });
      batches = run.catch(() => {});
      return run;
    },
    exec: (sql) => db.exec(sql),
  };
}

export function makeEmail() {
  const sent = [];
  return {
    sent,
    async send(msg) {
      sent.push(msg);
      return { messageId: `stub-${sent.length}` };
    },
    lastToken() {
      const m = /\/auth\/verify\?t=([A-Za-z0-9_-]+)/.exec(sent.at(-1)?.text ?? '');
      return m ? m[1] : null;
    },
    lastCode() {
      const m = /(?:sign-in code is|登录验证码是) ([A-Z0-9]{6})/.exec(sent.at(-1)?.text ?? '');
      return m ? m[1] : null;
    },
  };
}
