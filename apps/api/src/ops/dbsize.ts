export const DB_MAX_BYTES = 10_000_000_000;
export const DB_ALERT_BYTES = 2_000_000_000;

const FULL_ACCOUNT_BYTES = 272_700;
export const ACCOUNTS_PER_MINUTE = 300;

export function newAccountsFill(bytes: number): string {
  const minutes = (DB_MAX_BYTES - bytes) / (FULL_ACCOUNT_BYTES * ACCOUNTS_PER_MINUTE);
  if (minutes < 2) return 'less than 2 minutes';
  return minutes < 90 ? `about ${Math.round(minutes)} minutes` : `about ${Math.round(minutes / 60)} hours`;
}

export function sizeAfter(results: D1Result[]): number | null {
  const bytes = results.at(-1)?.meta?.size_after;
  return typeof bytes === 'number' && bytes > 0 ? bytes : null;
}

export const readSize = async (db: D1Database): Promise<number | null> => sizeAfter([await db.prepare('SELECT 1').run()]);

export const gigabytes = (bytes: number): string => `${Number((bytes / 1_000_000_000).toFixed(1))} GB`;
