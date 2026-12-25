import { DAILY, EVERY_RUN, clearOld } from '../src/ops/sweeps.ts';

export const SCALE = 10;
const REFUSED_FROM = 200_000 / SCALE;

export const clearAll = (db, nowMs, sweeps = [...EVERY_RUN, ...DAILY]) => clearOld(db, sweeps, nowMs, Infinity, (_name, fn) => fn());

export const accounts = (db, name, n, { seen, email = false, via = 'web' }) =>
  db.exec(
    `INSERT INTO users (id, email, created, last_seen, via) ${upTo(n)}
     SELECT '${name}' || i, ${email ? `'${name}' || i || '@u.nus.edu'` : 'NULL'}, ${seen}, ${seen}, '${via}' FROM k`,
  );

export const upTo = (n) => `WITH RECURSIVE k(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM k WHERE i < ${n})`;

export function refusingLargeDeletes(DB, { size, fails = () => false } = {}) {
  const { prepare } = DB;
  const seen = { refused: [], most: 0, deletes: [] };
  const spoken = (r) => (size === undefined ? r : { ...r, meta: { ...r.meta, size_after: size } });
  const wrap = (sql, st) => ({
    ...st,
    bind: (...p) => wrap(sql, st.bind(...p)),
    async run() {
      if (!sql.startsWith('DELETE')) return spoken(await st.run());
      seen.deletes.push(sql);
      if (fails(sql)) throw new Error('D1_ERROR: no such luck');
      DB._db.exec('SAVEPOINT one');
      const r = await st.run();
      if (r.meta.changes >= REFUSED_FROM) {
        seen.refused.push(r.meta.changes);
        DB._db.exec('ROLLBACK TO one');
        DB._db.exec('RELEASE one');
        throw new Error('D1_ERROR: exceeded execution limits');
      }
      DB._db.exec('RELEASE one');
      seen.most = Math.max(seen.most, r.meta.changes);
      return spoken(r);
    },
  });
  DB.prepare = (sql) => wrap(sql, prepare(sql));
  DB.batch = async (stmts) => {
    DB._db.exec('BEGIN');
    try {
      const out = [];
      for (const s of stmts) out.push(await s.run());
      DB._db.exec('COMMIT');
      return out;
    } catch (err) {
      DB._db.exec('ROLLBACK');
      throw err;
    }
  };
  return seen;
}
