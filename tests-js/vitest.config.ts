import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { defineConfig } from 'vitest/config'

import { workerSlotLimit } from '../scripts/vitest-worker-slots.mjs'

// ApexNodes hc-911: apps/desktop stays on the APEX baseline (paired Mac arm64/x64 + Windows x64
// NSIS release), which does not carry these upstream Desktop modules. A test file is excluded only
// while EVERY path it cites is absent, so porting one brings the test back
// (apex-desktop-baseline.test.mjs also fails on a stale entry).
const repo = fileURLToPath(new URL('..', import.meta.url))
const PRODUCT_IDENTITY = 'apps/desktop/product-identity.cjs'

export const APEX_DESKTOP_BASELINE: Record<string, string[]> = {
  'scripts/desktop-smoke.test.ts': ['apps/desktop/electron/backend-discovery.ts', 'apps/desktop/electron/data-paths.mjs'],
  // hc-1203 (v0.23.0): drives the packaged-Desktop smoke harness (tests/install/e2e-assets/desktop-smoke.ts).
  'scripts/desktop-smoke-launch-failure.test.ts': [
    'apps/desktop/electron/data-paths.mjs', 'apps/desktop/scripts/bundle-env.mjs',
  ],
  // hc-1203 (v0.23.0): imports desktop-smoke-process.ts, the packaged-Desktop smoke harness above.
  'scripts/desktop-reused-build-commit.test.ts': [
    'apps/desktop/electron/backend-discovery.ts', 'apps/desktop/electron/data-paths.mjs',
  ],
  'desktop-builder.test.mjs': ['apps/desktop/scripts/build.mjs', PRODUCT_IDENTITY],
  'bundle-smoke-metadata.test.mjs': [PRODUCT_IDENTITY],
  'desktop-mac-usage-descriptions.test.ts': ['apps/desktop/electron-builder.config.cjs'],
  'macos-bundled-helpers.test.mjs': ['apps/desktop/update-feed.cjs'],
  'macos-publish-config.test.mjs': ['apps/desktop/update-feed.cjs', 'apps/desktop/electron-builder.config.cjs'],
  'renderer-syntax-node.test.mjs': ['apps/desktop/scripts/check-chunks-parse.mjs'],
  // APEX's own notarize.mjs predates upstream's notarytool wait/resume recovery, which this tests.
  'notarize.test.mjs': [PRODUCT_IDENTITY],
  // hc-1317 (v0.23.5): commit-claim stamps come from upstream's product identity (APEX's
  // write-build-stamp.mjs has no buildStampPayload).
  'commit-claim-smoke.test.mjs': [PRODUCT_IDENTITY],
  // hc-1317 (v0.23.5): the Node programs upstream's desktop build cache (scripts/bundles/desktop_prepare.py)
  // runs; APEX Desktop builds through desktop-release.yml and never uses that cache.
  'desktop-build-cache-inputs.test.mjs': [
    'apps/desktop/scripts/prepare-packaging-tools.mjs', 'apps/desktop/scripts/probe-prepared-native.mjs',
  ],
  // hc-1318 (v0.23.6): upstream's Linux publish config, checked against upstream's update-feed contract;
  // APEX Desktop publishes through desktop-release.yml (Mac, Windows NSIS) and ships no Linux build.
  'linux-publish-config.test.mjs': ['apps/desktop/update-feed.cjs', 'apps/desktop/electron-builder.config.cjs'],
  // hc-1318 (v0.23.6): stages upstream's per-arch Windows .msixbundle with upstream's Windows bundle tools;
  // APEX ships Windows as its NSIS installer.
  'stage-msixbundle.test.mjs': ['apps/desktop/scripts/windows-bundle-tools.mjs'],
}

const baselineExcludes = Object.entries(APEX_DESKTOP_BASELINE)
  .filter(([, paths]) => paths.every(path => !existsSync(repo + path)))
  .map(([file]) => file)

export default defineConfig(async () => ({
  test: {
    maxWorkers: await workerSlotLimit(),
    environment: 'node',
    // ApexNodes hc-911: the fork runs JS & TS on standard GitHub-hosted runners, not upstream's 32-core
    // pool. Tests that spawn a cold Python and Git (update-ui.test.mjs's staged-main probe: 1.9s on a dev
    // Mac, 6.4s on the fork's runner) overran vitest's 5s default there. A ceiling, not a slower test.
    testTimeout: 20_000,
    include: ['**/*.test.ts', '**/*.test.mjs'],
    exclude: ['**/node_modules/**', ...baselineExcludes],
  },
}))
