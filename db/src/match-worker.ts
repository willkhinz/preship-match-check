import pg from "pg";
import { claim, complete, fail, reclaimStale } from "./jobs.ts";
import { runMatchJob } from "./matching.ts";

/** Poll for 'match' jobs. `--once` drains the queue and exits (used by tests and cron-style hosts). */
const once = process.argv.includes("--once");
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL ?? "postgres://preship@localhost:54329/preship", max: 4 });

for (;;) {
  await reclaimStale(pool);
  const job = await claim(pool, ["match"]);
  if (!job) {
    if (once) break;
    await new Promise((r) => setTimeout(r, 1000));
    continue;
  }
  try {
    const { scanId } = job.payload as { scanId: string };
    const r = await runMatchJob(pool, scanId);
    await complete(pool, job.id);
    console.log(`match job ${job.id}: ${r.verdict}`);
  } catch (e) {
    await fail(pool, job, (e as Error).message);
    console.error(`match job ${job.id} failed:`, (e as Error).message);
  }
}
await pool.end();
