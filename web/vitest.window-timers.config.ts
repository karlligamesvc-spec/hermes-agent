// ApexNodes hc-1336: the probe run of src/test/window-timers.test.ts, never part
// of `vitest run`. It is this package's vitest.config.ts, setup files included,
// on probe files that leave timers armed when they end, in jsdom (or node) plus
// a moment before and a wait after the real teardown
// (src/test/window-timers-probe/environment.ts). It reports which of those
// timers ran, with or without `window`.
import { defineConfig } from "vitest/config";

import web from "./vitest.config";

export default defineConfig({
  ...web,
  test: {
    ...web.test,
    environment: "./src/test/window-timers-probe/environment.ts",
    include: ["src/test/window-timers-probe/*.probe.{ts,tsx}"],
  },
});
