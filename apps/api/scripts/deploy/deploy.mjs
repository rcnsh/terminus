import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import defineSite from '../../cloudflare.config.ts';

const empty = `NOT EXISTS (SELECT 1 FROM users)
  AND NOT EXISTS (SELECT 1 FROM sqlite_schema WHERE name IN
    ('magic_links','login_requests','inbox_mail','wrong_codes','signin_mail','form_asks','blocklist'))`;

export function deploy(id, mode, commit, cf) {
  if (!mode || defineSite({ mode }).worker.env.DB.id !== id || !commit) throw new Error('Check deploy mode, D1 id and commit.');
  const stop = () => {
    throw new Error(`Cannot verify the rider reset for ${mode} (${id}). See docs/operations/deployment.md#removal-of-email-sign-in.`);
  };
  function flag(sql) {
    const output = JSON.parse(cf(['d1', 'raw', id, '--batch', JSON.stringify([{ sql }])]));
    const rows = output[0]?.results?.rows;
    if (output.length !== 1 || output[0]?.success !== true || rows?.length !== 1 || rows[0].length !== 1) stop();
    const value = rows[0][0];
    if (value !== 0 && value !== 1) stop();
    return value === 1;
  }

  const has = (table) => flag(`SELECT EXISTS (SELECT 1 FROM sqlite_schema WHERE name = '${table}')`);
  const first = !has('clean_start') || !flag('SELECT EXISTS (SELECT 1 FROM clean_start WHERE deployed = 1)');
  if (first && has('users') && flag('SELECT EXISTS (SELECT 1 FROM users)')) stop();
  cf(['d1', 'migrations', 'apply', id]);
  if (first && !flag(`SELECT NOT EXISTS (SELECT 1 FROM clean_start) AND ${empty}`)) stop();
  cf(['deploy', ...(mode === 'beta' ? ['--mode', 'beta'] : []), '--message', commit]);
  if (first && !flag(`INSERT INTO clean_start (deployed) SELECT 1 WHERE ${empty} RETURNING deployed`)) stop();
}

if (fileURLToPath(import.meta.url) === process.argv[1]) {
  const [, , id, mode, commit] = process.argv;
  deploy(id, mode, commit, (args) =>
    execFileSync('cf', args, { encoding: 'utf8', stdio: args[1] === 'raw' ? ['ignore', 'pipe', 'inherit'] : 'inherit' }),
  );
}
