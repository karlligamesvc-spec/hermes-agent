// Build-time guard: refuse to hand a half-built renderer to electron-builder.
//
// `npm run pack` / `npm run dist*` are `npm run build && npm run builder`.
// If the `build` step (tsc -b && vite build) fails but packaging proceeds
// anyway — a stale checkout that fails typecheck, an interrupted vite build,
// or npm not short-circuiting `&&` in some shells — electron-builder happily
// packages an app with an empty or missing `dist/`. The result launches but
// blank-pages with `ERR_FILE_NOT_FOUND` for dist/index.html, with no clue why.
//
// This runs at the tail of `build`, after vite build, so any packaging path
// inherits it. It fails loud and early instead of shipping a broken bundle.
// See issues #39484 (renderer blank page) and #41327 / #39472 (dashboard 404).

import { existsSync, readFileSync, statSync, readdirSync } from "fs"
import { extname, join, relative, resolve } from "path"
import { isMain } from "./utils.mjs"

const ROUTER_CONTEXT_ERROR = "may be used only in the context of a"

// hc-1412: fonts ship inside the app (src/fonts, declared by @font-face in
// src/styles.css). A font-CDN address anywhere in the built renderer means a
// theme, stylesheet or dependency fetches fonts at runtime: unreachable for
// users in mainland China, and every launch hands the user's IP to the CDN.
// The list is shared with the source guard (src/themes/bundled-fonts.test.tsx).
export const FONT_CDN_ADDRESSES = JSON.parse(
  readFileSync(new URL("./font-cdns.json", import.meta.url), "utf8")
).addresses

// Text assets the renderer can load. Source maps are left out: nothing loads
// them at runtime.
const LOADABLE_TEXT = new Set([".html", ".js", ".mjs", ".cjs", ".css", ".json", ".svg", ".webmanifest"])

function* filesUnder(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) yield* filesUnder(path)
    else if (entry.isFile()) yield path
  }
}

// Every { file, address } where a loadable text asset under distDir names a
// font CDN. `file` is relative to distDir.
export function findFontCdnReferences(distDir, addresses = FONT_CDN_ADDRESSES) {
  const hits = []
  for (const file of filesUnder(distDir)) {
    if (!LOADABLE_TEXT.has(extname(file).toLowerCase())) continue
    const text = readFileSync(file, "utf8")
    for (const address of addresses) {
      if (text.includes(address)) hits.push({ file: relative(distDir, file), address })
    }
  }
  return hits
}

// @tanstack/react-query carries module-level React context (QueryClientContext).
// The entry's QueryClientProvider and every lazy chunk's useQuery must share ONE
// runtime instance; if a build ever emits a second copy, the provider's context
// is invisible to the other copy and useQuery throws "No QueryClient set" — the
// packaged app error-boundaries on launch (#95560). Same single-instance
// invariant as the react-router check above, same failure class.
const QUERY_CLIENT_CONTEXT_ERROR = "No QueryClient set, use QueryClientProvider to set one"

// Pure check — returns { ok: true } or { ok: false, error: "..." }.
// Kept side-effect-free so it can be unit tested without spawning a process.
export function checkDistBuilt(distDir) {
  if (!existsSync(distDir) || !statSync(distDir).isDirectory()) {
    return { ok: false, error: `no dist directory at ${distDir}` }
  }

  const indexHtml = join(distDir, "index.html")
  if (!existsSync(indexHtml) || !statSync(indexHtml).isFile()) {
    return { ok: false, error: `dist/index.html is missing at ${indexHtml}` }
  }
  if (statSync(indexHtml).size === 0) {
    return { ok: false, error: `dist/index.html is empty at ${indexHtml}` }
  }

  // index.html alone isn't enough — vite emits hashed JS into dist/assets.
  // An index.html with no script bundle still blank-pages.
  const assetsDir = join(distDir, "assets")
  const hasAssets =
    existsSync(assetsDir) &&
    statSync(assetsDir).isDirectory() &&
    readdirSync(assetsDir).some(name => name.endsWith(".js"))
  if (!hasAssets) {
    return { ok: false, error: `dist/assets has no built JS bundle (expected vite output under ${assetsDir})` }
  }

  const routerContextAssets = readdirSync(assetsDir)
    .filter(name => name.endsWith(".js"))
    .filter(name => readFileSync(join(assetsDir, name), "utf8").includes(ROUTER_CONTEXT_ERROR))

  if (routerContextAssets.length > 1) {
    return {
      ok: false,
      error: `react-router context invariant found in multiple JS assets: ${routerContextAssets.join(", ")}`
    }
  }

  const queryClientContextAssets = readdirSync(assetsDir)
    .filter(name => name.endsWith(".js"))
    .filter(name => readFileSync(join(assetsDir, name), "utf8").includes(QUERY_CLIENT_CONTEXT_ERROR))

  if (queryClientContextAssets.length > 1) {
    return {
      ok: false,
      error:
        `@tanstack/react-query context invariant found in multiple JS assets: ` +
        `${queryClientContextAssets.join(", ")} — duplicate react-query runtimes make the ` +
        `QueryClientProvider's context invisible to useQuery in other chunks (` +
        `"No QueryClient set" on launch, #95560)`
    }
  }

  const fontCdnHits = findFontCdnReferences(distDir)

  if (fontCdnHits.length > 0) {
    return {
      ok: false,
      error:
        `font CDN address in the built renderer: ` +
        `${fontCdnHits.map(hit => `${hit.address} in ${hit.file}`).join(", ")} — the app would ` +
        `fetch fonts from the network at runtime (hc-1412)`,
      fontCdnHits
    }
  }

  return { ok: true }
}

function main() {
  const desktopRoot = resolve(import.meta.dirname, "..")
  // An argument checks another build output, e.g. one from `vite build --outDir <dir>`.
  const distDir = process.argv[2] ? resolve(process.argv[2]) : join(desktopRoot, "dist")
  const result = checkDistBuilt(distDir)

  if (!result.ok) {
    console.error(`\n✗ assert-dist-built: ${result.error}`)
    if (result.fontCdnHits) {
      console.error("  Bundle the font instead: put the file in src/fonts, declare it")
      console.error("  with @font-face in src/styles.css, and drop the remote address.\n")
      process.exit(1)
    }
    console.error("  The renderer bundle is missing or incomplete, so packaging")
    console.error("  would produce an app that launches to a blank page.")
    console.error("  Re-run the build and check the tsc/vite output above for the")
    console.error("  real failure, then package again:")
    console.error(`    cd ${desktopRoot} && npm run build\n`)
    process.exit(1)
  }

  console.log(`✓ assert-dist-built: ${distDir}: index.html + assets present, no font CDN address`)
}

if (isMain(import.meta.url)) {
  main()
}

export default { checkDistBuilt }
