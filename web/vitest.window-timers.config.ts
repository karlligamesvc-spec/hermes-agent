// ApexNodes hc-1336: the probe run of src/test/window-timers.test.ts, never part
// of `vitest run`. It is this package's vitest.config.ts, setup files included,
// on probe files that leave timers armed when they end, in jsdom (or node) plus
// a moment before and a wait after the real teardown
// (src/test/window-timers-probe/environment.ts). It reports which of those
// timers ran, with or without `window`.
import { defineConfig } from "vitest/config";

import web from "./vitest.config";

// hc-1344: since v1.0.0 vitest.config.ts exports a function (it awaits the worker-slot limit). Resolve
// it first: spreading the function itself copies nothing, and the probe would run without the setup
// file it is there to check.
export default defineConfig(async (env) => {
  const base = typeof web === "function" ? await web(env) : web;

  return {
    ...base,
    test: {
      ...base.test,
      environment: "./src/test/window-timers-probe/environment.ts",
      include: ["src/test/window-timers-probe/*.probe.{ts,tsx}"],
    },
  };
});
