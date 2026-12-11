import type pg from "pg";

export interface Job { id: number; kind: string; payload: unknown; attempts: number; maxAttempts: number }

export async function enqueue(db: pg.Pool | pg.PoolClient, kind: string, payload: unknown, runAfterSeconds = 0): Promise<number> {
  const r = await db.query(
    "insert into jobs (kind, payload, run_after) values ($1, $2, now() + make_interval(secs => $3)) returning id",
    [kind, JSON.stringify(payload), runAfterSeconds]);
  return r.rows[0].id;
}

/**
 * Claim one job. FOR UPDATE SKIP LOCKED lets any number of workers poll the same table:
 * each queued row is handed to exactly one of them, and nobody waits on another's lock.
 */
export async function claim(db: pg.Pool | pg.PoolClient, kinds?: string[]): Promise<Job | null> {
  const r = await db.query(
    `update jobs set status = 'running', locked_at = now(), attempts = attempts + 1
      where id = (select id from jobs where status = 'queued' and run_after <= now()
                     and ($1::text[] is null or kind = any($1))
                   order by run_after, id for update skip locked limit 1)
      returning id, kind, payload, attempts, max_attempts`, [kinds ?? null]);
  const row = r.rows[0];
  return row ? { id: Number(row.id), kind: row.kind, payload: row.payload, attempts: row.attempts, maxAttempts: row.max_attempts } : null;
}

export async function complete(db: pg.Pool | pg.PoolClient, id: number): Promise<void> {
  await db.query("update jobs set status = 'done', locked_at = null where id = $1", [id]);
}

/** Retry with exponential backoff until max_attempts, then park as 'failed'. */
export async function fail(db: pg.Pool | pg.PoolClient, job: Job, error: string): Promise<void> {
  const final = job.attempts >= job.maxAttempts;
  await db.query(
    `update jobs set status = $2::job_status, locked_at = null, last_error = $3,
            run_after = now() + make_interval(secs => $4) where id = $1`,
    [job.id, final ? "failed" : "queued", error.slice(0, 2000), 2 ** job.attempts * 5]);
}

/** Return jobs stuck in 'running' (a crashed worker) to the queue. */
export async function reclaimStale(db: pg.Pool | pg.PoolClient, olderThanSeconds = 300): Promise<number> {
  const r = await db.query(
    "update jobs set status = 'queued', locked_at = null where status = 'running' and locked_at < now() - make_interval(secs => $1)",
    [olderThanSeconds]);
  return r.rowCount ?? 0;
}
