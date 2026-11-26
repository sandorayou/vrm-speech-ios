import { RealtimeCliPool } from "../server/realtime-cli-pool.js";

async function main() {
  const pool = new RealtimeCliPool(2);
  console.log("Warming up Worker #0...");
  await pool.workers[0].warmup();
  console.log("Worker #0 warmedUp:", pool.workers[0].warmedUp);

  const t0 = Date.now();
  let firstDeltaMs = null;
  const res = await pool.streamReply(
    "何か深く考え事をしてみて！",
    "ユーザーの発言:「何か深く考え事をしてみて！」\nルール通りのタグ付き形式で最速で返答してください。",
    {
      onDelta: (d) => {
        if (firstDeltaMs === null) firstDeltaMs = Date.now() - t0;
      }
    }
  );
  console.log(`Direct reply: ttft=${firstDeltaMs}ms total=${Date.now() - t0}ms text=${JSON.stringify(res.fullText.trim())}`);
  if (firstDeltaMs === null || firstDeltaMs > 8000) {
    throw new Error(`Too slow or hung: ttft=${firstDeltaMs}ms`);
  }
  for (const w of pool.workers) try { w.proc?.kill(); } catch {}
  console.log("VERIFIED FAST!");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
