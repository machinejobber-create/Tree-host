// The app's Next.js server, run by the desktop app (main.cjs) as a separate process.
// It listens on 127.0.0.1 only, so nothing else on the network can reach it, and tells
// the main process when it is ready.
//
// Environment (set by main.cjs): INTERVIEW_APP_DIR, PORT, INTERVIEW_DEV ("1" = next dev),
// DATA_DIR (where sessions, keys and documents are kept).

const http = require("node:http");

const dev = process.env.INTERVIEW_DEV === "1";
// Before Next loads: the built app runs in production mode.
process.env.NODE_ENV = dev ? "development" : "production";
if (dev) process.env.NEXT_DIST_DIR = process.env.NEXT_DIST_DIR || ".next-dev";

const dir = process.env.INTERVIEW_APP_DIR || process.cwd();
const port = Number(process.env.PORT);
const HOST = "127.0.0.1";

async function main() {
  process.chdir(dir);
  const next = require("next");
  const app = next({ dev, dir, hostname: HOST, port });
  await app.prepare();
  const handle = app.getRequestHandler();
  const server = http.createServer((req, res) => handle(req, res));
  server.on("error", error => {
    process.send?.({ type: "error", message: error.message });
    process.exit(1);
  });
  server.listen(port, HOST, () => {
    process.send?.({ type: "ready", port });
    const warmup = http.request({ hostname: HOST, port, path: "/api/completion", method: "HEAD" }, res => res.resume());
    warmup.on("error", () => {});
    warmup.end();
  });
}

// The main process went away: stop too.
process.on("disconnect", () => process.exit(0));

main().catch(error => {
  process.send?.({ type: "error", message: error instanceof Error ? error.stack || error.message : String(error) });
  process.exit(1);
});
