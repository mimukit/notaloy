// Runs all checks of web/ at the same time, and prints the output of those that fail.
//   node check.ts [NAME...]  runs only the checks whose names start so, such as `typecheck`
import { spawn, spawnSync } from "node:child_process";

const checks: Record<string, string[]> = {
  "typecheck worker": ["tsc", "-p", "tsconfig.json"],
  "typecheck page": ["tsc", "-p", "src/page/tsconfig.json"],
  "typecheck node": ["tsc", "-p", "e2e/tsconfig.json"],
  lint: ["oxlint", "--deny-warnings"],
  test: ["vitest", "run"],
  e2e: ["playwright", "test"],
};

const wanted = process.argv.slice(2);
const names = Object.keys(checks).filter((name) => !wanted.length || wanted.some((start) => name.startsWith(start)));
if (names.includes("e2e")) {
  const build = spawnSync("node", ["build.ts"], { stdio: "inherit" });
  if (build.status) process.exit(1);
}

let bad = false;
async function run(name: string) {
  const [command, ...args] = checks[name]!;
  const start = performance.now();
  const child = spawn(`node_modules/.bin/${command}`, args);
  let output = "";
  child.stdout.on("data", (part) => (output += part));
  child.stderr.on("data", (part) => (output += part));
  const code = await new Promise((done) => child.on("close", done).on("error", (error) => done(error.message)));
  const seconds = ((performance.now() - start) / 1000).toFixed(1);
  console.log(`${code === 0 ? "ok    " : "FAILED"} ${name} (${seconds} s)`);
  if (code === 0) return;
  bad = true;
  console.log(output);
}

await Promise.all(names.map(run));
process.exit(bad ? 1 : 0);
