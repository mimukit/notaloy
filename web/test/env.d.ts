type WorkerEnv = import("../src/worker/env").Env;

declare namespace Cloudflare {
  interface Env extends WorkerEnv {}
}
