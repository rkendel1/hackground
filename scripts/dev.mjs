/**
 * `npm run dev`: start FeltKit's development environment and, once it is up, load the demo data if the app is empty.
 * Seeding goes through the public API (scripts/seed.ts), and is skipped when events already exist, so restarting
 * keeps whatever state is there. Set HACKGROUND_NO_SEED=1 to start empty. Delete `.feltkit/development/` to reset.
 */
import { spawn } from "node:child_process";

const child = spawn("npx", ["feltkit", "dev", ...process.argv.slice(2)], { stdio: ["inherit", "pipe", "inherit"] });
let seeded = false;
let buffer = "";

child.stdout.on("data", async (chunk) => {
  process.stdout.write(chunk);
  if (seeded || process.env.HACKGROUND_NO_SEED) return;
  buffer += chunk.toString();
  const m = buffer.match(/https?:\/\/(?:localhost|127\.0\.0\.1):\d+/);
  if (!m) return;
  seeded = true;
  const url = m[0];
  try {
    const { seed } = await import("./seed.ts");
    for (let i = 0; ; i++) {
      try {
        const did = await seed(url);
        console.log(did ? "\n✓ Demo data loaded." : "\n✓ Demo data already present.");
        break;
      } catch (e) {
        if (i >= 20) throw e;
        await new Promise((r) => setTimeout(r, 500));
      }
    }
  } catch (e) {
    console.error(`\n✗ Could not load demo data: ${e instanceof Error ? e.message : e}`);
  }
});

for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => child.kill(sig));
child.on("exit", (code) => process.exit(code ?? 0));
