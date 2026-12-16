/**
 * apex-managed.ts
 *
 * Pure, electron-free helpers for the ApexNodes "managed LLM" default path
 * (Desktop V0.2). Kept standalone (no `require('electron')`) so it can be
 * unit-tested with `vitest run --project electron`, same pattern as connection-config.ts /
 * dashboard-token.ts. main.ts requires these and wires them into the
 * electron-coupled IPC + boot layer.
 *
 * Background — the two independent "login/connection" systems this app has:
 *
 *   1. REMOTE GATEWAY (connection-config.ts / dashboard-token.ts /
 *      oauth-net-request.ts / gateway-ws-probe.ts): connects the desktop to a
 *      *remote orchestration backend* (the dashboard/gateway that runs agent
 *      sessions) via HttpOnly session cookies + /api/ws tickets. This is a
 *      power-user feature, OFF by default; the desktop runs a LOCAL runtime.
 *
 *   2. MANAGED LLM (this module): points the LOCAL runtime's inference at the
 *      ApexNodes relay so a signed-in user gets zero-key chat. The relay is an
 *      OpenAI-compatible endpoint that bills the user's cloud account; the
 *      runtime just needs `model.base_url` + `model.api_key` + `model.default`
 *      in config.yaml (the exact same three fields the "Local / custom
 *      endpoint" BYOK flow already writes via /api/model/set).
 *
 * These are different concerns with different credentials — this module is ONLY
 * about (2). It never touches the remote-gateway cookie machinery.
 *
 * ── Backend contract (P0, confirmed) ────────────────────────────────────────
 * The relay validates an *agent-scoped* key from the cloud `api_keys` table; the
 * raw key is minted server-side and is never returned by the generic APIs (login
 * yields a JWT; the dashboard "API Keys" page mints a `user_api_keys` capability
 * key the relay does NOT accept). So a dedicated provisioning endpoint mints a
 * relay-VALID key for a logged-in user:
 *
 *   POST {API_BASE}/api/v1/desktop/provision-key
 *   Authorization: Bearer <login JWT>
 *   body: {}
 *   200 → { api_key, base_url, model }
 *
 * The desktop uses base_url + model FROM THE RESPONSE (never hardcoded) so the
 * server stays the source of truth for routing; the local DEFAULT_* constants
 * are only a fallback for display/seed when no response is on hand. If the
 * endpoint isn't reachable (not deployed, network error),
 * `resolveManagedConfig().key` is '' and the desktop transparently
 * falls back to the BYOK onboarding (no regression).
 */

// The two siblings this module leans on: config.yaml scalar line surgery (shared
// with the platform client-config apply so both writers treat the file the same
// way) and the relay-key anchor registry (hc-602 — the single source of truth for
// where a managed relay key lives, plus its independent auditor). Both are
// electron-free and unit-testable, and neither imports this module, so there is
// no cycle.
import { applyConfigYamlKeys } from './apex-client-config'
import { managedConfigModel, managedModelDisplay, TIER_DEFAULT_MANAGED_MODEL } from './apex-model-tiers'
import {
  auditManagedRelayKeyAnchors,
  locateManagedKeyAnchors,
  MANAGED_KEY_ANCHORS,
  MANAGED_PROVIDER_NAME,
  managedCustomProviderEntryYaml,
  maskRelayKey,
  parseYamlMaps,
  persistRelayKeyToConfigYaml,
  syncManagedCatalogDiscoveryYaml,
  syncManagedRelayConfigYaml,
  syncManagedRelayKeyYaml
} from './apex-relay-key-anchors'

// ── ApexNodes default endpoints ─────────────────────────────────────────────
// All overridable via env so a staging build can retarget without a code change
// (mirrors how main.ts lets HERMES_DESKTOP_* env vars override prod defaults).

// User-facing site host. Login lives under `${AUTH_BASE}/api/v1/auth/...`. The
// relay public path also lives on this host (nginx `location /relay/` →
// 127.0.0.1:7000, prefix stripped).
const DEFAULT_AUTH_BASE = 'https://apex-nodes.com'

// API host for machine endpoints, incl. the desktop key-provisioning route
// (`POST {API_BASE}/api/v1/desktop/provision-key`). Both hosts route /api/ to
// the same backend, but the contract pins provision-key on the api. host.
const DEFAULT_API_BASE = 'https://api.apex-nodes.com'

// Fallback relay public base_url for `model.base_url` — used only for the
// display/seed when no provision-key response is on hand; the live path uses the
// base_url returned by provision-key. The relay's OpenAI-compatible chat route
// is `/v1/chat/completions`; nginx strips the `/relay` prefix, so the public
// form that reaches it is `https://apex-nodes.com/relay/v1/chat/completions`.
// The runtime appends `/chat/completions`, hence the base ends at `/relay/v1`.
const DEFAULT_RELAY_BASE_URL = 'https://apex-nodes.com/relay/v1'

// Default for new APEX installations: the Flash tier alias, with tiers on or
// off (hc-1010). The relay maps it to the platform model behind Flash (catalog
// `upstream_model`), so swapping that model is a server-side edit, not a
// desktop release. Existing selections are preserved by the model
// mutation/preferences path; changing this seed does not migrate them.
const DEFAULT_MANAGED_MODEL = TIER_DEFAULT_MANAGED_MODEL

// The id WRITTEN to config. It must collide with no built-in catalog, or
// startup discovery selects the built-in DeepSeek provider (which would require
// a separate user API key). The alias already collides with none, and the
// relay checks it against the plan's allowed list verbatim, so it is written
// as-is — never with the `-APEX` suffix a raw-id default needed.
const MANAGED_MODEL_DISPLAY = DEFAULT_MANAGED_MODEL

// The runtime treats the relay as a generic OpenAI-compatible endpoint, so the
// provider slug is the same `custom` the local/custom BYOK flow uses. Reusing
// `custom` means zero new runtime provider plumbing.
const MANAGED_PROVIDER = 'custom'

// Display name of the relay's `custom_providers:` entry. The runtime groups
// custom endpoints by this name in its model picker (users see an
// "APEX-NODES.COM" group), and Hermes' own writer
// (`hermes_cli/main.py::_save_custom_provider`) uses the exact same
// `{name, base_url, api_key, model}` entry shape. We register this entry so the
// relay is a *named* custom provider — the format Hermes produces after a
// `hermes model` custom-endpoint selection — which keeps the endpoint durable
// across `/model` picker switches and session resume (those persist
// `provider: custom:<slug>`, which only resolves when the named entry exists).
// The collision fix itself is the non-colliding model id above; this entry is
// the native-format hardening that goes with it.
//
// Defined in apex-relay-key-anchors.ts (it is part of how an anchor is
// IDENTIFIED, so it has to live with the registry) and re-exported here.

// ── ApexNodes China default profile (hc-392) ───────────────────────────────
// The desktop pre-seeds config.yaml BEFORE install.sh can copy
// cli-config.yaml.example (seedDefaultModelConfig in main.ts only writes when
// config.yaml is absent, and install.sh's example-copy is likewise
// absent-gated — so the seed wins). The China profile therefore CANNOT rely on
// cli-config.yaml.example reaching the desktop; we fold the same two policy
// lists into the seed here so skill-cut + Copilot-disable actually take effect
// on a fresh desktop install. The runtime reads these from config.yaml via
// agent.skill_utils.get_disabled_skill_names() and
// hermes_cli.model_switch.list_authenticated_providers (model.disabled_providers).
//
// Providers never probed / live-fetched / shown. Matched case-insensitively
// against the Hermes slug + its models.dev id.
const MODEL_DISABLED_PROVIDERS = ['copilot']

// ── APEX product defaults, as dotted config.yaml keys ─────────────────────
// The machine-readable twin of main.ts's SEED_DISPLAY_BLOCK +
// SEED_PRODUCT_DEFAULTS_BLOCK: the seed blocks are what a FIRST install gets
// written verbatim (comments and all), this map is what every LATER boot
// reconciles against (ensureProductDefaultsYaml). Values must agree — a
// source-contract test in apex-managed.test.ts holds the two together.
//
// Why a reconcile exists at all: seedDefaultModelConfig bails the moment
// config.yaml exists, so every way a config.yaml can appear WITHOUT it (the
// runtime writing its own, install.sh copying cli-config.yaml.example, a
// bundle-mode install, a reinstall over kept data) lands a user on the UPSTREAM
// defaults — English UI, reasoning blocks hidden — with nothing else to correct
// it. The seed runs on every boot path now, not only a first install
// (ensureRuntime in main.ts), which is what keeps that set small — but it can
// still lose the file to another writer, so this stays the safety net.
// `display.language` is
// the sharp one: the runtime's /api/config answers with merged defaults, so it
// returns `en` even when the FILE has no language key at all, and the shell's
// China-first fallback (which only fires on a null) never gets a turn.
//
//   display.language      zh   — China-first shell UI (runtime default: en).
//   display.show_reasoning true — reasoning blocks visible out of the box.
//   agent.image_input_mode auto — image attachments go native only to
//     vision-capable models, else text pre-analysis. Pinned against upstream
//     default drift (matches today's runtime default).
//   agent.response_language display — model-authored answers, progress and
//     task lists follow the selected shell language; APEX starts in zh.
//   timezone              ''   — empty = server-local clock, which on a desktop
//     IS the OS timezone, i.e. follow-the-OS. Also pinned, not corrected.
//
// Scalars only. Keep the two iteration budgets aligned with Hermes Desktop's
// proven deep-work defaults: 500 parent tool calls and 250 per delegated child.
// APEX previously reduced these to 90/50 for relay-cost containment, but that
// truncated longer business runs and delegated work. hc-837 removes that
// product-only capability reduction; explicit user values remain the user's
// answer under the add-only reconciliation contract below.
// The seed's other blocks are
// either already reconciled elsewhere in guardConfigYamlProductBlocks (custom_providers,
// skills.disabled, agent.disabled_toolsets, plugins.enabled, model.disabled_providers)
// or must NOT be: back-filling `model:` would overwrite a BYOK user's chosen
// provider, and back-filling the MoA preset onto an install that dropped it
// would hand back an expensive default nobody asked for.
const APEX_PRODUCT_DEFAULTS = {
  // The image tool reads this preference at call time. Keep it in the runtime
  // config rather than renderer-only storage so a plain chat request uses the
  // model shown in the Desktop picker.
  'apex.generation_image_model': 'gpt-image-2.5-flare',
  'apex.generation_video_model': 'doubao-seedance-2-0-mini-260615',
  'display.language': 'zh',
  'display.show_reasoning': true,
  'agent.image_input_mode': 'auto',
  'agent.response_language': 'display',
  'agent.max_turns': 500,
  // hc-1344: v0.23.6 cut the clarify wait from an hour to 90 s, often shorter than reading the
  // question; Desktop gives ten minutes. A typed reply still cancels the question at once.
  'agent.clarify_timeout': 600,
  'delegation.max_iterations': 250,
  // hc-687: Desktop is the deep-work surface, so retain v0.20's full output
  // allowance while cloud IM uses 500 lines. These remain add-only below.
  'tool_output.max_lines': 2000,
  'session_reset.mode': 'none',
  // Manual approval sits in front of dangerous actions; the runtime's
  // hardline deny rules remain unconditional even when the user approves.
  'approvals.mode': 'manual',
  // Keep storage/manual review, but stop unsolicited periodic prompts until
  // hc-653 adds visibility, control and attribution.
  'memory.nudge_interval': 0,
  'skills.creation_nudge_interval': 0,
  // hc-906 (Kael 2026-10-17): v0.22 turns sessions.auto_prune on by default, deleting ended
  // sessions idle for 90 days at startup. APEX keeps history until it ships archive/export.
  'sessions.auto_prune': false,
  // Optional v0.20 credential injection stays a deliberate future opt-in.
  'proxy.enabled': false,
  // hc-1179: Desktop drives its browser as a visible window on the user's screen, so a
  // sign-in or human check can be handed to them (tools/browser_session_cloud.is_headed_mode
  // reads browser.headed for browser_exec's launch). Add-only below, so a user who sets it false
  // keeps the headless browser. Cloud reads its own config and is unaffected.
  'browser.headed': true,
  // APEX never borrows another app's login. The engine default (true) reads the Claude Code login for every
  // model list and can call Anthropic with it and rotate it; false also stops the Codex CLI take-over.
  'auth.adopt_external_logins': false,
  timezone: ''
}

// APEX product defaults appended to every seed alongside SEED_DISPLAY_BLOCK.
// The apex.generation_image_model extension is read by the APEX image tool;
// the other keys exist in the runtime schema. Image-input/timezone match today's runtime
// defaults; iteration budgets match Hermes' deep-work defaults:
//   agent.image_input_mode: auto — image attachments go native only to
//     vision-capable models, otherwise text pre-analysis (config.py agent block).
//   agent.response_language: display — answers, progress and task lists follow
//     the selected shell language (Simplified Chinese on a fresh APEX install).
//   timezone: '' — empty means "server-local time" (config.py top-level
//     timezone), which on a desktop IS the OS timezone, i.e. follow-the-OS.
//   agent.max_turns: 500 — main agent per-turn tool-call budget.
//   agent.clarify_timeout: 600 — seconds a clarify question waits for an answer (hc-1344).
//   delegation.max_iterations: 250 — independent per-child budget.
//   sessions.auto_prune: false — keep history (hc-906; v0.22 defaults it on).
// Top-level keys here must not collide with the other seed
// blocks (model:/custom_providers:/display:/skills:/plugins: — see
// seedDefaultModelConfig). skills.creation_nudge_interval is emitted by
// seedSkillsBlockYaml so the seed still has exactly one `skills:` mapping.
// (Moved from main.ts in hc-906 so the seed and its reconcile twin share one module.)
const SEED_PRODUCT_DEFAULTS_BLOCK =
  '# APEX product defaults: image attachments auto-routed by model vision;\n' +
  'apex:\n' +
  '  generation_image_model: gpt-image-2.5-flare\n' +
  '  generation_video_model: doubao-seedance-2-0-mini-260615\n' +
  '# Hermes-aligned deep-work budgets: main=500 / child=250; durable sessions\n' +
  '# (no reset, no auto-prune); manual approvals; periodic memory/Skill nudges and iron-proxy off;\n' +
  '# full 2,000-line tool output; empty timezone =\n' +
  '# follow the OS (server-local) clock.\n' +
  'agent:\n' +
  '  image_input_mode: auto\n' +
  '  response_language: display\n' +
  '  max_turns: 500\n' +
  '  clarify_timeout: 600\n' +
  '  # No manage_catalog: APEX Desktop does not draw its install card (hc-1275).\n' +
  '  disabled_toolsets:\n' +
  '    - catalog\n' +
  'delegation:\n' +
  '  max_iterations: 250\n' +
  'tool_output:\n' +
  '  max_lines: 2000\n' +
  'session_reset:\n' +
  '  mode: none\n' +
  'sessions:\n' +
  '  auto_prune: false\n' +
  'approvals:\n' +
  '  mode: manual\n' +
  'memory:\n' +
  '  nudge_interval: 0\n' +
  'proxy:\n' +
  '  enabled: false\n' +
  '# hc-1179: drive the browser as a visible window so sign-ins can be handed to the user.\n' +
  'browser:\n' +
  '  headed: true\n' +
  '# Never read or refresh the Claude Code / Codex CLI logins kept on this computer.\n' +
  'auth:\n' +
  '  adopt_external_logins: false\n' +
  "timezone: ''\n" +
  '_apex_budget_defaults_version: 2\n'

// One-time, per-config migration marker. Keeping this in config.yaml (rather
// than process-global app state) makes the migration correct for every local
// profile/HERMES_HOME. Once version 2 is recorded, a user may deliberately set
// 90 or 50 again and the boot/watch guard will preserve that choice.
const APEX_BUDGET_DEFAULTS_VERSION = 2
const APEX_BUDGET_DEFAULTS_VERSION_KEY = '_apex_budget_defaults_version'

const LEGACY_APEX_BUDGET_DEFAULTS = Object.freeze({
  'agent.max_turns': 90,
  'delegation.max_iterations': 50
})

// Standalone runtime plugins the product REQUIRES enabled. The runtime's
// plugin loader is opt-in: only names listed under `plugins.enabled` in
// config.yaml load (bundled backend/platform plugins auto-load regardless), so
// a config.yaml WITHOUT this block ships every standalone plugin disabled —
// including apex-overlay, whose seams enforce the hc-392 provider denylist.
// MUST stay in sync with the `plugins.enabled` list in cli-config.yaml.example
// (the pure-CLI path; the three apexnodes-* tool entries land there with
// feat/plugins-gateway-p1).
const MANAGED_PLUGIN_NAMES = [
  // ApexNodes cloud overlay boot hook — applies the apex_overlay seams onto
  // upstream Hermes at load time (monkey-patch, zero in-place edits).
  'apex-overlay',
  // ApexNodes platform tools (P1): social-media data / download+transcribe /
  // text-to-video / text-to-image, routed through the platform tools gateway
  // (vendor keys never leave the cloud).
  'apexnodes-douyin-tools',
  'apexnodes-social-tools',
  'apexnodes-video-tools',
  'apexnodes-image-tools',
  // ApexNodes Desktop live recording (hc-918): the gateway resolves pull URLs,
  // the bundled ffmpeg records locally. Its tools self-hide unless the gateway
  // reports the default-off `live_recording` entitlement for this user.
  'apexnodes-live-tools',
  // ApexNodes local document-export tools (hc-565): render structured replies to
  // .xlsx / .pptx / .docx files delivered via MEDIA:. Pure-local (no gateway, no
  // vendor call); deps ship with the desktop install ([file-export] extra).
  'apexnodes-xlsx-file-write',
  'apexnodes-pptx-file-write',
  'apexnodes-doc-file-write',
  // ApexNodes Feishu write tools (hc-581): write a Feishu docx / Bitable record
  // using the owner Feishu app credential. Each tool self-hides until a Feishu
  // channel is bound (the desktop injects owner FEISHU_APP_ID/FEISHU_APP_SECRET
  // into the backend spawn env only then, hc-417/hc-444), so enabling them here
  // is inert on an unbound install.
  'apexnodes-feishu-doc-write',
  'apexnodes-feishu-bitable-write',
  // ApexNodes「下一步」块 (apex-next/1): keeps the block in the Desktop chat for the
  // renderer, turns it into reply-a-number text on the local gateway's IM channels,
  // and hands a 选题库 message the file under HERMES_HOME. Byte-identical to the
  // apex-nodes cloud copy.
  'apexnodes-next-steps',
  // ApexNodes honesty_verify (hc-1023): the deterministic ad-compliance check. Its rules are
  // the copy-compliance-check skill's lexicon, which arrives with the platform skills after
  // login; byte-identical to the apex-nodes cloud copy.
  'apexnodes-honesty-tools',
  // ApexNodes write_draft (hc-1248): scripts, voiceovers, storyboard tables and platform copy written by
  // the platform's writing model through the tools gateway (/tools/v1/writing/draft); the
  // writing rules stay on the server. Byte-identical to the apex-nodes cloud copy.
  'apexnodes-writing-tools',
  // ApexNodes automation templates (hc-1321): 每天 3 个选题, 对标账号更新提醒 and 每周数据复盘
  // in 定时运行 › 选择模板 (product mode offers only these). Templates only: no
  // tools, no hooks. Desktop only; the cloud does not enable it.
  'apexnodes-automation-blueprints'
]

// Skills physically present in ~/.hermes/skills/ but kept INACTIVE by default
// (never loaded until removed from this list in Settings → Skills). We disable
// rather than delete so upstream merges stay painless. Names below are the
// SKILL.md frontmatter `name:` (which the toggle matches, case-sensitive) —
// note the four that differ from their folder names (serving-llms-vllm,
// evaluating-llms-harness, segment-anything-model, audiocraft-audio-generation).
// MUST stay in sync with the `skills.disabled` list in cli-config.yaml.example
// (the pure-CLI path).
//
// ── hc-406 v0.18 全集重分级 ──────────────────────────────────────────────────
// The runtime's bundled `skills/` (72 skills @ v0.18) auto-copy to
// ~/.hermes/skills/ and are ACTIVE unless listed here; the ~101 opt-in
// `optional-skills/` are NOT copied at setup (installed on demand via
// `hermes skills install`, then ACTIVE too): only those that must stay off once installed are seeded.
// Grading matrix + full 72-skill table: hermes-cloud
// docs/DESKTOP-CHINA-SKILL-MATRIX.md. Judge = "does the skill depend ONLY on
// (a) local exec or (b) a CN-reachable, stable service?" — yes → active; no →
// disabled here (a 30s-timeout skill reads as "the agent is broken").
//
// v0.18 delta vs v0.17: +3 disabled (huggingface-hub / maps / plan — all
// new-bundled and C/dev-niche), −2 removed dead orphans (kanban-orchestrator /
// kanban-worker — no longer a bundled skill; the successor is the opt-in
// optional-skills/creative/kanban-video-orchestrator). The 22 newly-bundled
// A/B skills we deliberately KEEP ACTIVE (computer-use, apple/*, powerpoint,
// obsidian, ocr-and-documents, baoyu-infographic, yuanbao, …) are simply
// absent from this list. hc-1294 graded the 11 bundled skills no grade covered: five are listed below;
// competitor-news-monitor, product-price-monitor, grounded-citations, microsoft-office and pdf stay on, and
// sdlc-review is never listed (the kanban review lane force-loads it; a listed skill counts as missing there).
const SEED_DISABLED_SKILLS = [
  // ── D — walled / geo-blocked / competitor (无 VPN 必超时挂起) ──────────────
  'google-workspace', 'xurl', 'youtube-content', 'polymarket',
  'teams-meeting-pipeline', 'claude-code', 'codex', 'gif-search',
  // A 403/429 sends it to archive.org and archive.today, both blocked in mainland China (hc-1294):
  'blocked-page-recovery',
  // ── C — CN-slow / needs mirror or 国产源 before it's stable ────────────────
  // Cross-border SaaS (reachable-but-slow / needs foreign account):
  'notion', 'airtable',
  // github.com reachable-but-slow, raw.githubusercontent.com blocked. Upstream folded the five github-*
  // into `github` (engine 0.17.31+); the old names stay for homes that still hold their copies (hc-1275):
  'github-auth', 'github-code-review', 'github-issues',
  'github-pr-workflow', 'github-repo-management', 'github',
  // HuggingFace / heavy-MLOps model discovery (HF blocked/slow; ModelScope
  // route is the V0.2 localization roadmap — HF_ENDPOINT mirror is seeded but
  // these stay off as non-essential for a CN desktop assistant):
  'huggingface-hub', 'serving-llms-vllm', 'llama-cpp', 'weights-and-biases',
  'evaluating-llms-harness', 'segment-anything-model', 'comfyui',
  'audiocraft-audio-generation', 'heartmula',
  // OSM/OSRM: CN-slow + GCJ-02 ~500m offset + weak CN routing (AMap needed):
  'maps',
  // arXiv: export.arxiv.org reachable-but-slow/unstable:
  'arxiv',
  // Its calendar, mail and notes are Google Calendar, Gmail and Notion, all off here (hc-1294):
  'weekly-review-planning',
  // ── DEV-B — capable but dev-niche; product-focus off (toggle on per-need) ──
  // Coding-agent / self-config:
  'opencode', 'hermes-agent', 'hermes-agent-skill-authoring',
  // Dev workflow / debug / review:
  'codebase-inspection', 'simplify-code', 'test-driven-development',
  'systematic-debugging', 'requesting-code-review', 'node-inspect-debugger',
  'python-debugpy', 'jupyter-live-kernel', 'plan', 'spike',
  // Niche integrations / creative / research (local but seldom-needed):
  'himalaya', 'design-md', 'research-paper-writing', 'pretext',
  'songwriting-and-ai-music', 'songsee', 'manim-video', 'p5js',
  'touchdesigner-mcp', 'openhue',
  // Internal / QA:
  'dogfood',
  // ── BRAND (hc-1275) — 54 design systems named after real brands (Stripe, Coinbase…): "a page
  // like <brand>" came back as a look-alike of that brand. Off for product reasons, not reachability.
  'popular-web-designs',
  // ── SAFETY (hc-1275) — jailbreak / refusal-removal skills. Not bundled (optional-skills/), but
  // `hermes skills install official/…` brings them back, and an installed skill is on unless named here.
  'godmode', 'obliteratus',
  // ── INVENTS (hc-1293) — upstream humanizer 2.5.1: its Before/After examples add sources, years, quotes
  // and first-person feelings the draft never had. Polishing goes through the platform's text-polish skill.
  'humanizer',
  // ── PRODUCT (hc-1294) — reachable, off for product reasons. email-inbox-triage reads mail only through
  // himalaya or google-workspace, both off above. The two action-item skills do what the platform's
  // meeting-summary / document-summary do, minus APEX's honesty labels; two index lines split the routing.
  'email-inbox-triage', 'meeting-action-items', 'document-to-action-items'
]

// hc-645 pins only the search leg of the platform web gateway. Extraction (hc-1214) is
// deliberately not pinned: signed in, backend-env.ts sets FIRECRAWL_API_URL and the
// runtime's autodetect routes web_extract to the platform's Firecrawl gateway. A pin
// would send signed-out installs to Firecrawl's keyless cloud instead.
const SEED_WEB_GATEWAY = Object.freeze({ 'web.search_backend': 'searxng' })

function seedWebGatewayBlockYaml() {
  return (
    '# ApexNodes authenticated web gateway (hc-645). Search is pinned here; page\n' +
    '# reading is not: when signed in, APEX points it at the platform reader.\n' +
    'web:\n' +
    '  search_backend: searxng\n'
  )
}

function ensureWebGatewayYaml(raw) {
  const addedMissingKey = ensureProductDefaultsYaml(raw, SEED_WEB_GATEWAY)

  if (addedMissingKey.changed) {return addedMissingKey}

  // v0.20's runtime default already writes `web.search_backend: ''`. That is
  // semantically "unset" (the runtime falls through to credential detection),
  // not a user-selected provider. Treat only YAML's empty/null scalar shapes as
  // absent so upgrades receive the managed SearXNG default too. Any non-empty
  // value remains the user's answer and is preserved byte-for-byte.
  const source = String(raw || '')
  const lines = source.split('\n')

  const webBlocks = lines
    .map((line, index) => (/^web:\s*(?:#.*)?\r?$/.test(line) ? index : -1))
    .filter(index => index >= 0)

  // Duplicate/inline/otherwise surprising structures are deliberately left
  // alone. Never "repair" an ambiguous config by guessing which block wins.
  if (webBlocks.length !== 1) {return addedMissingKey}
  const blockStart = webBlocks[0]
  let blockEnd = lines.length

  for (let i = blockStart + 1; i < lines.length; i++) {
    if (/^\S/.test(bareLine(lines[i]))) {
      blockEnd = i

      break
    }
  }

  const matches = []

  for (let i = blockStart + 1; i < blockEnd; i++) {
    const match = bareLine(lines[i]).match(/^(\s{2}search_backend:\s*)([^#]*?)(\s*(?:#.*)?)$/)

    if (match) {matches.push({ index: i, match })}
  }

  if (matches.length !== 1) {return addedMissingKey}
  const { index, match } = matches[0]
  const value = match[2].trim().toLowerCase()
  const unsetScalars = new Set(['', "''", '""', 'null', '~'])

  if (!unsetScalars.has(value)) {return addedMissingKey}
  const cr = lines[index].endsWith('\r') ? '\r' : ''

  lines[index] = `${match[1]}searxng${match[3]}${cr}`

  return { changed: true, next: lines.join('\n'), added: ['web.search_backend'] }
}

/**
 * Render the `model.disabled_providers` YAML lines (indented to sit INSIDE the
 * `model:` block). Returns '' when the list is empty. Kept as a helper so the
 * managed (apex-managed) and BYOK (main.ts raw string) seed paths emit the
 * identical block.
 *
 * @param {string[]} [providers]
 * @returns {string}
 */
function modelDisabledProvidersYaml(providers = MODEL_DISABLED_PROVIDERS) {
  const list = Array.isArray(providers) ? providers.filter(p => String(p || '').trim()) : []

  if (!list.length) {return ''}
  let yaml = '  disabled_providers:\n'

  for (const p of list) {yaml += `    - ${String(p).trim()}\n`}

  return yaml
}

/**
 * Render the top-level `skills.disabled` YAML block. Returns '' when empty.
 * Top-level `skills:` key — no collision with the `model:` / `display:` blocks
 * the seed already emits.
 *
 * @param {string[]} [skills]
 * @returns {string}
 */
function seedSkillsBlockYaml(skills = SEED_DISABLED_SKILLS) {
  const list = Array.isArray(skills) ? skills.filter(s => String(s || '').trim()) : []

  if (!list.length) {return ''}

  let yaml =
    '# ApexNodes China default profile (hc-392): skills shipped but OFF by\n' +
    '# default. Toggle any on in Settings → Skills. Files are kept (not\n' +
    '# deleted) so upstream merges stay clean.\n' +
    'skills:\n' +
    '  creation_nudge_interval: 0\n' +
    '  disabled:\n'

  for (const s of list) {yaml += `    - ${String(s).trim()}\n`}

  return yaml
}

/**
 * Render the top-level `plugins.enabled` YAML block for the desktop seed.
 * Mirrors the block cli-config.yaml.example carries: the runtime's standalone
 * plugin loader is opt-in, so a seeded config.yaml without this block would
 * disable apex-overlay + the apexnodes-* tool plugins on every fresh desktop
 * install (the seed pre-empts install.sh's example-copy — both absent-gated,
 * seed runs first). Returns '' when the list is empty.
 *
 * @param {string[]} [plugins]
 * @returns {string}
 */
function seedPluginsBlockYaml(plugins = MANAGED_PLUGIN_NAMES) {
  const list = Array.isArray(plugins) ? plugins.filter(p => String(p || '').trim()) : []

  if (!list.length) {return ''}

  let yaml =
    '# Standalone runtime plugins are opt-in: only names listed here load.\n' +
    '# apex-overlay carries the ApexNodes seams (incl. the provider denylist\n' +
    '# above); the apexnodes-* tools ride the platform tools gateway.\n' +
    'plugins:\n' +
    '  enabled:\n'

  for (const p of list) {yaml += `    - ${String(p).trim()}\n`}

  return yaml
}

/**
 * Ensure every managed plugin name is present under `plugins.enabled` in a
 * raw config.yaml. Pure line surgery (no YAML round-trip — comments and
 * formatting survive), tolerant of the shapes we actually meet: the desktop /
 * example seed (4-space list indent, comments inside the list), PyYAML
 * re-dumps (2-space list items, `enabled: []` / flow lists / `null`), and
 * hand edits.
 *
 * ADD-ONLY by contract: user-added extra plugins and their order are always
 * preserved; when every managed name is already present the input is returned
 * unchanged (idempotent), and anything structurally unexpected → no change
 * (same philosophy as syncCustomProviderKeyYaml — never corrupt the file).
 *
 * @param {string} raw config.yaml contents
 * @param {string[]} [plugins]
 * @returns {{ changed: boolean, next: string, added: string[] }}
 */
function ensurePluginsEnabledYaml(raw, plugins = MANAGED_PLUGIN_NAMES) {
  return ensureListBlockYaml(raw, {
    blockKey: 'plugins',
    listKey: 'enabled',
    wanted: plugins,
    seedBlock: seedPluginsBlockYaml
  })
}

/**
 * Ensure every managed skill name is present under `skills.disabled` in a raw
 * config.yaml — the UPGRADE path for the hc-406 v0.18 reclassification. A
 * fresh seed already carries the full list (seedDefaultModelConfig), but an
 * install seeded under v0.17 keeps its old 49-name `skills.disabled` after a
 * runtime bump to v0.18; without this, the newly-bundled skills we graded OFF
 * (huggingface-hub / maps / plan) would ship ACTIVE on that upgraded machine.
 *
 * Same ADD-ONLY contract as the plugins healer: user toggles (a name the user
 * REMOVED to enable a skill) are never re-added out from under them — this only
 * unions in managed names that are wholly absent, and never removes anything
 * (so stale entries like the dropped kanban-* orphans are left in place,
 * harmless: they match no skill). Idempotent; structurally unexpected → no change.
 *
 * @param {string} raw config.yaml contents
 * @param {string[]} [skills]
 * @returns {{ changed: boolean, next: string, added: string[] }}
 */
function ensureSkillsDisabledYaml(raw, skills = SEED_DISABLED_SKILLS) {
  return ensureListBlockYaml(raw, {
    blockKey: 'skills',
    listKey: 'disabled',
    wanted: skills,
    seedBlock: seedSkillsBlockYaml
  })
}

/**
 * Fill the APEX product defaults (APEX_PRODUCT_DEFAULTS) into an EXISTING
 * config.yaml. The scalar counterpart to the two list healers above, and the
 * reason the product defaults survive a boot that never ran the first-install
 * seed (see APEX_PRODUCT_DEFAULTS for the paths that reach that state).
 *
 * ADD-ONLY by contract, and here that is the whole point: a key that is already
 * in the file is the user's answer, not ours — someone who picked English keeps
 * English, someone who turned reasoning off keeps it off. We only write keys the
 * file does not mention at all, where the alternative is the runtime's merged
 * default deciding the product's behavior. Idempotent (a second pass changes
 * nothing) and comment-preserving (line surgery, no YAML round-trip).
 *
 * @param {string} raw config.yaml contents
 * @param {Record<string, string | number | boolean>} [defaults] dotted-key → scalar
 * @returns {{ changed: boolean, next: string, added: string[] }}
 */
function ensureProductDefaultsYaml(raw, defaults: any = APEX_PRODUCT_DEFAULTS) {
  const source = String(raw || '')
  const escape = part => String(part).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const lines = source.split('\n')

  // Presence is checked with the SAME line shapes applyConfigYamlKeys would
  // rewrite in place (top-level `key:`, child `  key:` inside its own block),
  // so "absent" here means exactly "that writer will insert, not replace".
  const hasKey = dotted => {
    const path = String(dotted).split('.')
    const head = new RegExp(`^${escape(path[0])}:`)

    if (path.length === 1) {
      return lines.some(line => head.test(line))
    }

    const start = lines.findIndex(line => head.test(line))

    if (start < 0) {
      return false
    }

    // `display: {}` / `display: null` — a child line under an inline value is
    // not valid YAML, so treat it as "leave this file alone" rather than write
    // something the runtime would refuse to parse.
    if (/^\S+:\s*\S/.test(lines[start])) {
      return true
    }

    const child = new RegExp(`^\\s{2}${escape(path[1])}:`)

    for (let i = start + 1; i < lines.length && !/^\S/.test(lines[i]); i++) {
      if (child.test(lines[i])) {
        return true
      }
    }

    return false
  }

  const missing = {}

  for (const [dotted, value] of Object.entries(defaults || {})) {
    if (!hasKey(dotted)) {
      missing[dotted] = value
    }
  }

  if (!Object.keys(missing).length) {
    return { changed: false, next: source, added: [] }
  }

  // `applied` (not the requested set) is the truth: applyConfigYamlKeys drops
  // anything it cannot write without damaging the file.
  const written = applyConfigYamlKeys(source, missing)

  return { changed: written.changed, next: written.next, added: written.applied }
}

/**
 * Lift the old APEX-only 90/50 iteration limits to Hermes' 500/250 defaults.
 * This is deliberately versioned instead of being a permanent rewrite rule:
 * exact legacy defaults migrate once, while custom values are preserved and a
 * post-migration user can still choose 90/50 without the watcher fighting it.
 *
 * The scalar edits use conservative line surgery so comments and mixed CRLF/LF
 * files survive. Duplicate/inline target mappings are left untouched and
 * unmarked, allowing a later repaired shape to be migrated safely.
 *
 * @param {string} raw config.yaml contents
 * @returns {{ changed: boolean, next: string, migrated: string[], marked: boolean, skipped: string[] }}
 */
function migrateApexBudgetDefaultsYaml(raw) {
  const source = String(raw || '')
  const escape = part => String(part).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const lines = source.split('\n')
  const markerRe = new RegExp(`^${escape(APEX_BUDGET_DEFAULTS_VERSION_KEY)}:\\s*([^#\\r]*)(?:\\s*#.*)?\\r?$`)
  const markerLines = lines.map((line, index) => (markerRe.test(line) ? index : -1)).filter(index => index >= 0)

  if (markerLines.length === 1) {
    const markerMatch = lines[markerLines[0]].match(markerRe)
    const version = Number.parseInt(String(markerMatch?.[1] || '').trim(), 10)

    if (Number.isFinite(version) && version >= APEX_BUDGET_DEFAULTS_VERSION) {
      return { changed: false, next: source, migrated: [], marked: true, skipped: [] }
    }
  } else if (markerLines.length > 1) {
    return {
      changed: false,
      next: source,
      migrated: [],
      marked: false,
      skipped: [APEX_BUDGET_DEFAULTS_VERSION_KEY]
    }
  }

  const migrated = []
  const skipped = []

  const replacements = [
    {
      block: 'agent',
      key: 'max_turns',
      from: LEGACY_APEX_BUDGET_DEFAULTS['agent.max_turns'],
      to: APEX_PRODUCT_DEFAULTS['agent.max_turns'],
      dotted: 'agent.max_turns'
    },
    {
      block: 'delegation',
      key: 'max_iterations',
      from: LEGACY_APEX_BUDGET_DEFAULTS['delegation.max_iterations'],
      to: APEX_PRODUCT_DEFAULTS['delegation.max_iterations'],
      dotted: 'delegation.max_iterations'
    }
  ]

  for (const replacement of replacements) {
    const blockRe = new RegExp(`^${escape(replacement.block)}:\\s*(?:#.*)?\\r?$`)
    const blockLines = lines.map((line, index) => (blockRe.test(line) ? index : -1)).filter(index => index >= 0)

    if (blockLines.length > 1) {
      skipped.push(replacement.dotted)

      continue
    }

    if (!blockLines.length) {continue}
    const blockStart = blockLines[0]
    let blockEnd = lines.length

    for (let i = blockStart + 1; i < lines.length; i += 1) {
      if (/^\S/.test(String(lines[i]).replace(/\r$/, ''))) {
        blockEnd = i

        break
      }
    }

    const keyRe = new RegExp(`^(\\s{2}${escape(replacement.key)}:\\s*)([^#\\r]*?)(\\s*(?:#.*)?)?(\\r?)$`)
    const keyLines = []

    for (let i = blockStart + 1; i < blockEnd; i += 1) {
      if (keyRe.test(lines[i])) {keyLines.push(i)}
    }

    if (keyLines.length > 1) {
      skipped.push(replacement.dotted)

      continue
    }

    if (!keyLines.length) {continue}
    const index = keyLines[0]
    const match = lines[index].match(keyRe)
    const current = String(match?.[2] || '').trim()

    if (current !== String(replacement.from)) {continue}
    lines[index] = `${match?.[1]}${replacement.to}${match?.[3] || ''}${match?.[4] || ''}`
    migrated.push(replacement.dotted)
  }

  // Do not mark a structurally ambiguous file: the guard may repair it later,
  // at which point this migration should get another safe opportunity.
  if (skipped.length) {
    return { changed: false, next: source, migrated: [], marked: false, skipped }
  }

  const marked = applyConfigYamlKeys(lines.join('\n'), {
    [APEX_BUDGET_DEFAULTS_VERSION_KEY]: APEX_BUDGET_DEFAULTS_VERSION
  })

  return {
    changed: marked.changed,
    next: marked.next,
    migrated,
    marked: true,
    skipped: marked.skipped
  }
}

/**
 * Apply a platform client-config payload without turning product defaults into
 * remote mandates. Keys represented by APEX_PRODUCT_DEFAULTS are user-facing
 * preferences/defaults: the platform may fill them when absent, but an
 * existing config.yaml value is the user's answer and must survive upgrades.
 * Every other client-config key retains the existing overwrite semantics.
 *
 * This split belongs on the actual client-config path. Protecting only
 * ensureProductDefaultsYaml is insufficient because applyConfigYamlKeys used
 * to run first and overwrite the same three live v2 keys on both Mac and
 * Windows (show_reasoning, image_input_mode, timezone).
 */
function applyClientConfigYamlRespectingPreferences(raw, entries) {
  const preferenceEntries = {}
  const controlledEntries = {}

  for (const [dotted, value] of Object.entries(entries || {})) {
    if (Object.prototype.hasOwnProperty.call(APEX_PRODUCT_DEFAULTS, dotted)) {
      preferenceEntries[dotted] = value
    } else {
      controlledEntries[dotted] = value
    }
  }

  const controlled = applyConfigYamlKeys(raw, controlledEntries)
  const defaulted = ensureProductDefaultsYaml(controlled.next, preferenceEntries)
  const defaultedSet = new Set(defaulted.added)
  const protectedPreferences = Object.keys(preferenceEntries)
  const preserved = protectedPreferences.filter(dotted => !defaultedSet.has(dotted))

  return {
    changed: controlled.changed || defaulted.changed,
    next: defaulted.next,
    applied: [...controlled.applied, ...defaulted.added],
    skipped: controlled.skipped,
    preserved,
    protected: protectedPreferences
  }
}

/**
 * Drop a trailing CR so a `$`-anchored match can see the end of the line
 * (hc-643). config.yaml is written by TWO writers — this shell emits `\n`, the
 * Python runtime side emits `\r\n` on Windows — so one file routinely carries
 * BOTH endings (observed in the wild: 163 CRLF + 62 LF in the same file).
 *
 * This matters more than it looks: JavaScript's `.` does not match `\r`, so
 * `^\s+key:(.*)$` silently FAILS on a CRLF line. That failure is what produced
 * the duplicate keys `collapseDuplicateListKeyYaml` now repairs — the scan
 * below could not see the existing `disabled:` sitting on its CRLF line,
 * concluded the key was missing, and inserted a second one at the top of the
 * block. Every `$`-anchored line match in this pair of functions goes through
 * here; matching on the bare text and keeping the raw line for output leaves
 * the file's own endings untouched.
 */
const bareLine = (line: string) => String(line).replace(/\r$/, '')

/**
 * Collapse a `${listKey}:` that appears MORE THAN ONCE inside one block,
 * unioning the later copies into the first (hc-643).
 *
 * A raw-line writer that inserts a list key it failed to find (the
 * `listLine < 0` branch in ensureListBlockYaml) leaves the block holding the
 * same key twice. YAML calls a duplicate key undefined — PyYAML and js-yaml
 * both keep the LAST one — so every entry in the first copy silently stops
 * applying. It is self-perpetuating: ensureListBlockYaml reads only the FIRST
 * copy, sees a complete list, returns "unchanged", and the file stays broken
 * forever. Observed in the wild on a 0.17.7 Windows install — `skills.disabled`
 * and `plugins.enabled` each present twice, 51 / 10 identical entries.
 *
 * Conservative on purpose: only the plain block-list shape (a bare
 * `${listKey}:` followed by `- item` lines) is collapsed. A copy carrying an
 * inline value (`[]`, a flow list, `null`) aborts the whole collapse rather
 * than half-merging a file we do not understand — same "structurally
 * unexpected → no change" rule the rest of this module follows. ADD-ONLY:
 * names union in first-seen order, nothing is ever dropped.
 *
 * Mutates `lines` in place.
 *
 * @param {string[]} lines
 * @param {number} blockLine index of the owning `${blockKey}:` line
 * @param {string} listKey
 * @param {(text: string) => string} itemName
 * @returns {{ collapsed: boolean, recovered: string[] }}
 */
function collapseDuplicateListKeyYaml(lines, blockLine, listKey, itemName) {
  const none = { collapsed: false, recovered: [] }

  let blockEnd = lines.length

  for (let i = blockLine + 1; i < lines.length; i++) {
    if (/^\S/.test(lines[i])) { blockEnd = i;

 break }
  }

  const keyRe = new RegExp(`^(\\s+)${listKey}:(.*)$`)
  const copies: any[] = []

  for (let i = blockLine + 1; i < blockEnd; i++) {
    const key = bareLine(lines[i]).match(keyRe)

    if (!key) {continue}
    const rest = key[2].trim()

    if (rest && !rest.startsWith('#')) {return none} // inline value → not ours to merge
    copies.push({ line: i, indent: key[1] })
  }

  if (copies.length < 2) {return none}

  // Walk each copy's item run so removal takes exactly its own lines.
  for (const copy of copies) {
    const items: string[] = []
    let itemIndent = ''
    let end = copy.line + 1

    for (; end < blockEnd; end++) {
      const line = bareLine(lines[end])

      if (!line.trim() || /^\s*#/.test(line)) {continue}
      const item = line.match(/^(\s*)-\s+(.*)$/)

      if (item && item[1].length >= copy.indent.length) {
        items.push(itemName(item[2]))

        if (!itemIndent) {itemIndent = item[1]}

        continue
      }

      break // a sibling key (the next copy, or anything else) ends this run
    }

    copy.items = items
    copy.itemIndent = itemIndent
    copy.end = end // exclusive
  }

  const first = copies[0]
  const seen = new Set(first.items)
  const recovered: string[] = []

  // Bottom-up so the earlier indices (including first.end) stay valid.
  for (let c = copies.length - 1; c >= 1; c--) {
    for (const name of copies[c].items) {
      if (!seen.has(name)) { seen.add(name); recovered.unshift(name) }
    }

    lines.splice(copies[c].line, copies[c].end - copies[c].line)
  }

  if (recovered.length) {
    const indent = first.itemIndent || `${first.indent}  `
    lines.splice(first.end, 0, ...recovered.map(name => `${indent}- ${name}`))
  }

  return { collapsed: true, recovered }
}

/**
 * Generic add-only union of `wanted` names into a top-level `${blockKey}:` →
 * `${listKey}:` YAML list, by pure line surgery (no YAML round-trip — comments
 * and formatting survive). Backs both ensurePluginsEnabledYaml and
 * ensureSkillsDisabledYaml (identical block/list/list-of-scalars shape).
 * Tolerant of the shapes we actually meet: the desktop / example seed (4-space
 * list indent, comments inside the list), PyYAML re-dumps (2-space list items,
 * `${listKey}: []` / flow lists / `null`), and hand edits.
 *
 * ADD-ONLY by contract: user-added entries and their order are always
 * preserved; when every wanted name is already present the input is returned
 * unchanged (idempotent), and anything structurally unexpected → no change
 * (same philosophy as syncCustomProviderKeyYaml — never corrupt the file).
 *
 * @param {string} raw
 * @param {{ blockKey: string, listKey: string, wanted: string[], seedBlock: (names: string[]) => string }} opts
 * @returns {{ changed: boolean, next: string, added: string[] }}
 */
function ensureListBlockYaml(raw, { blockKey, listKey, wanted: wantedRaw, seedBlock }: any) {
  const source = String(raw || '')
  const wanted = (Array.isArray(wantedRaw) ? wantedRaw : []).map(p => String(p || '').trim()).filter(Boolean)
  const unchanged = { changed: false, next: source, added: [] }

  if (!wanted.length) {return unchanged}

  const unquote = value => String(value || '').trim().replace(/^(["'])(.*)\1$/, '$2')
  // `- name  # comment` → name (a trailing comment needs whitespace before #).
  const itemName = text => unquote(String(text).replace(/\s+#.*$/, ''))
  const blockRe = new RegExp(`^${blockKey}:`)

  const lines = source.split('\n')
  let blockLine = -1

  for (let i = 0; i < lines.length; i++) {
    if (blockRe.test(lines[i])) { blockLine = i;

 break }
  }

  // ── no top-level block: key at all → append the full seed block ─────────
  if (blockLine < 0) {
    const next = source.replace(/\n*$/, '\n') + seedBlock(wanted)

    return { changed: true, next, added: wanted.slice() }
  }

  const blockRest = lines[blockLine].slice(`${blockKey}:`.length).trim()

  if (blockRest && !blockRest.startsWith('#')) {
    // Inline value. `${blockKey}: {}` (PyYAML's empty-map dump) is safely
    // replaceable with the block form; any other inline shape is unexpected.
    if (!/^\{\s*\}(\s*#.*)?$/.test(blockRest)) {return unchanged}
    const replacement = [`${blockKey}:`, `  ${listKey}:`]

    for (const name of wanted) {replacement.push(`    - ${name}`)}
    lines.splice(blockLine, 1, ...replacement)

    return { changed: true, next: lines.join('\n'), added: wanted.slice() }
  }

  // ── hc-643: repair a duplicated list key BEFORE reading the list ────────
  // The scan below takes the first `${listKey}:` it meets, while a YAML loader
  // honours the last — so on a doubled block the two disagree about what is
  // configured, and every later pass reads a list that is already "complete".
  // Collapse first, then read, so the rest of this function sees one list.
  const dedupe = collapseDuplicateListKeyYaml(lines, blockLine, listKey, itemName)

  // Every early-out below still has to report the collapse: the file changed
  // even when no managed name needed adding.
  const repaired = (added: string[] = []) =>
    dedupe.collapsed || added.length
      ? { changed: true, next: lines.join('\n'), added }
      : unchanged

  // ── find the end of the block and its `${listKey}:` key ─────────────────
  let blockEnd = lines.length
  let listLine = -1
  let listIndent = ''
  let childIndent = ''

  for (let i = blockLine + 1; i < lines.length; i++) {
    const line = bareLine(lines[i])

    if (/^\S/.test(line)) { blockEnd = i;

 break } // next top-level key

    const key = line.match(/^(\s+)([A-Za-z0-9_-]+):(.*)$/)

    if (key && !childIndent) {childIndent = key[1]}

    if (key && key[2] === listKey && listLine < 0) {
      listLine = i
      listIndent = key[1]
    }
  }

  if (listLine < 0) {
    // block exists but the list key is gone — insert one at the top of the
    // block, matching the block's child indent when it has one.
    const indent = childIndent || '  '
    const insert = [`${indent}${listKey}:`]

    for (const name of wanted) {insert.push(`${indent}  - ${name}`)}
    lines.splice(blockLine + 1, 0, ...insert)

    return { changed: true, next: lines.join('\n'), added: wanted.slice() }
  }

  const listMatch = bareLine(lines[listLine]).match(new RegExp(`^\\s+${listKey}:(.*)$`))
  const listRest = (listMatch ? listMatch[1] : '').trim()

  if (listRest && !listRest.startsWith('#')) {
    // Inline value: [] / null / a flow list. Rewrite as a block list keeping
    // existing entries + order; anything else unexpected → no change.
    let existing

    if (/^\[\s*\]$/.test(listRest) || /^(~|null)$/i.test(listRest)) {
      existing = []
    } else if (/^\[.*\]$/.test(listRest)) {
      existing = listRest.slice(1, -1).split(',').map(itemName).filter(Boolean)
    } else {
      return repaired()
    }

    const missing = wanted.filter(name => !existing.includes(name))

    if (!missing.length) {return repaired()}
    const replacement = [`${listIndent}${listKey}:`]

    for (const name of existing.concat(missing)) {replacement.push(`${listIndent}  - ${name}`)}
    lines.splice(listLine, 1, ...replacement)

    return { changed: true, next: lines.join('\n'), added: missing }
  }

  // ── block list: collect existing item names + the last item line ────────
  const existing = []
  let lastItemLine = -1
  let itemIndent = ''

  for (let i = listLine + 1; i < blockEnd; i++) {
    const line = bareLine(lines[i])

    if (!line.trim() || /^\s*#/.test(line)) {continue} // blanks/comments inside the list
    const item = line.match(/^(\s*)-\s+(.*)$/)

    if (item && item[1].length >= listIndent.length) {
      existing.push(itemName(item[2]))
      lastItemLine = i

      if (!itemIndent) {itemIndent = item[1]}

      continue
    }

    break // a sibling key (or anything else) ends the list
  }

  const missing = wanted.filter(name => !existing.includes(name))

  if (!missing.length) {return repaired()}
  const indent = itemIndent || `${listIndent}  `
  const insertAt = lastItemLine >= 0 ? lastItemLine + 1 : listLine + 1
  lines.splice(insertAt, 0, ...missing.map(name => `${indent}- ${name}`))

  return { changed: true, next: lines.join('\n'), added: missing }
}

// Endpoint paths. LOGIN_PATH / REGISTER_PATH are on AUTH_BASE; PROVISION_KEY_PATH
// is on API_BASE. GOOGLE_START_PATH is the backend's browser OAuth entry (on
// API_BASE — see the shared login-rework contract).
const LOGIN_PATH = '/api/v1/auth/login'
const REGISTER_PATH = '/api/v1/auth/register'
const PROVISION_KEY_PATH = '/api/v1/desktop/provision-key'
const GOOGLE_START_PATH = '/api/v1/auth/google/start'
// hc-530: web → desktop one-click login. The web app (already signed in) mints a
// short-TTL single-use code delivered over the apexnodes://login deep link; the
// desktop exchanges it here for a login JWT. On AUTH_BASE alongside login (the
// endpoint is unauthenticated — the code IS the credential).
const HANDOFF_EXCHANGE_PATH = '/api/v1/auth/desktop-handoff/exchange'

// User-facing site path of the web login page. The desktop "用 APEX 登录" flow
// opens `${AUTH_BASE}/zh/login?desktop_cb=<loopback>&state=<s>`; the web login
// page honors desktop_cb and redirects the browser back to the loopback with the
// minted token. Locale-pinned to zh (the desktop is China-first).
const WEB_LOGIN_PATH = '/zh/login'

function trimTrailingSlash(value) {
  return String(value || '').replace(/\/+$/, '')
}

/**
 * Resolve the effective ApexNodes endpoints, applying env overrides. Pure: the
 * caller passes `process.env` (or a stub in tests) so this stays electron-free
 * and deterministic.
 *
 * @param {Record<string, string | undefined>} [env]
 * @returns {{ authBase: string, apiBase: string, relayBaseUrl: string,
 *             model: string, modelDisplay: string, provider: string,
 *             loginUrl: string, provisionKeyUrl: string }}
 */
function resolveApexEndpoints(env: any = {}) {
  const authBase = trimTrailingSlash(env.APEXNODES_AUTH_BASE || DEFAULT_AUTH_BASE)
  const apiBase = trimTrailingSlash(env.APEXNODES_API_BASE || DEFAULT_API_BASE)
  const relayBaseUrl = trimTrailingSlash(env.APEXNODES_RELAY_BASE_URL || DEFAULT_RELAY_BASE_URL)
  const model = String(env.APEXNODES_MANAGED_MODEL || DEFAULT_MANAGED_MODEL).trim() || DEFAULT_MANAGED_MODEL
  // The display id is what gets WRITTEN to config (collision-free with built-in
  // catalogs — see MANAGED_MODEL_DISPLAY); precedence in managedModelDisplay.
  const modelDisplay = managedModelDisplay(env, model)

  return {
    authBase,
    apiBase,
    relayBaseUrl,
    model,
    modelDisplay,
    provider: MANAGED_PROVIDER,
    loginUrl: `${authBase}${LOGIN_PATH}`,
    registerUrl: `${authBase}${REGISTER_PATH}`,
    provisionKeyUrl: `${apiBase}${PROVISION_KEY_PATH}`,
    handoffExchangeUrl: `${authBase}${HANDOFF_EXCHANGE_PATH}`
  }
}

/**
 * Build the browser start URL for "用 Google 登录" (Deliverable 2). The desktop
 * opens this in the system browser; the backend bounces through Google and
 * redirects to the loopback `redirect_uri` with `?token=<JWT>&state=<state>`.
 * Lives on API_BASE per the shared contract.
 *
 * @param {string} redirectUri  the loopback callback (http://127.0.0.1:<port>/cb)
 * @param {string} state        random CSRF token echoed back on the callback
 * @param {Record<string, string | undefined>} [env]
 * @returns {string}
 */
function googleStartUrl(redirectUri, state, env: any = {}) {
  const { apiBase } = resolveApexEndpoints(env)
  const u = new URL(`${apiBase}${GOOGLE_START_PATH}`)
  u.searchParams.set('redirect_uri', String(redirectUri || ''))
  u.searchParams.set('state', String(state || ''))

  return u.toString()
}

/**
 * Build the browser start URL for "用 APEX 登录" (Deliverable 3). Opens the web
 * login page with `desktop_cb` + `state`; the web page redirects the browser
 * back to the loopback with `?token=<access_token>&state=<state>` after a
 * successful login/register. Lives on AUTH_BASE (the user-facing site).
 *
 * @param {string} redirectUri  the loopback callback (http://127.0.0.1:<port>/cb)
 * @param {string} state        random CSRF token echoed back on the callback
 * @param {Record<string, string | undefined>} [env]
 * @returns {string}
 */
function apexWebLoginUrl(redirectUri, state, env: any = {}) {
  const { authBase } = resolveApexEndpoints(env)
  const u = new URL(`${authBase}${WEB_LOGIN_PATH}`)
  u.searchParams.set('desktop_cb', String(redirectUri || ''))
  u.searchParams.set('state', String(state || ''))

  return u.toString()
}

/**
 * Parse + validate a browser loopback callback request URL for the Google / APEX
 * flows. The browser is redirected to `http://127.0.0.1:<port>/cb?token=<JWT>&state=<s>`.
 * We require the path to be `/cb`, the `state` to match the one we generated
 * (CSRF defense), and a non-empty `token`. Anything else → { ok:false, ... } so
 * the loopback handler can respond with an error page and never apply a token.
 *
 * Pure: the caller passes the request URL (Node sets req.url to a path+query for
 * an http server, so we parse against a dummy origin) and the expected state.
 *
 * @param {string} requestUrl   req.url from the loopback server (path + query)
 * @param {string} expectedState the state we generated when starting the flow
 * @returns {{ ok: true, token: string } | { ok: false, reason: string, isCallback: boolean }}
 */
function parseLoopbackCallback(requestUrl, expectedState) {
  let parsed

  try {
    // req.url is path-relative; a dummy origin lets URL parse the query.
    parsed = new URL(String(requestUrl || ''), 'http://127.0.0.1')
  } catch {
    return { ok: false, reason: 'invalid_request', isCallback: false }
  }

  // Only the /cb path is the OAuth callback. Other paths (e.g. /favicon.ico the
  // browser auto-requests) must be ignored, not treated as a failed login.
  const isCallback = parsed.pathname === '/cb'

  if (!isCallback) {
    return { ok: false, reason: 'not_callback', isCallback: false }
  }

  const error = parsed.searchParams.get('error')

  if (error) {
    return { ok: false, reason: error, isCallback: true }
  }

  const state = parsed.searchParams.get('state') || ''
  const expected = String(expectedState || '')

  // Constant-ish comparison; states are random opaque tokens, lengths usually
  // equal, so a plain !== is acceptable here (no secret-dependent branch leak of
  // value, only of equality — same as the rest of the OAuth state checks).
  if (!expected || state !== expected) {
    return { ok: false, reason: 'state_mismatch', isCallback: true }
  }

  const token = (parsed.searchParams.get('token') || '').trim()

  if (!token) {
    return { ok: false, reason: 'missing_token', isCallback: true }
  }

  return { ok: true, token }
}

/**
 * True when a redirect/callback URL targets the loopback interface (127.0.0.1 /
 * ::1 / localhost) over http. The desktop only ever points the browser at its
 * own loopback; this guards against accidentally opening a non-loopback start
 * URL (defense in depth — the backend MUST also validate redirect_uri).
 *
 * @param {string} url
 * @returns {boolean}
 */
function isLoopbackUrl(url) {
  let parsed

  try {
    parsed = new URL(String(url || ''))
  } catch {
    return false
  }

  if (parsed.protocol !== 'http:') {return false}
  // URL normalizes an IPv6 host to its bracketed form ("[::1]"); strip the
  // brackets so the bare-address comparison matches.
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '')

  return host === '127.0.0.1' || host === '::1' || host === 'localhost'
}

/**
 * True when the managed-LLM default path is enabled for this install. Single
 * gate the rest of the app (boot seed, onboarding, IPC) consults so the flag
 * check isn't scattered.
 *
 * Shipped ON by default now that the backend provision-key endpoint is live on
 * prod (2026-06-27): managed is the zero-key default. Every path still
 * auto-degrades to BYOK if provision-key is ever unreachable, so this never
 * breaks chat. Set `APEXNODES_MANAGED=0` (or false/no/off) to force the legacy
 * BYOK-first build.
 *
 * @param {Record<string, string | undefined>} [env]
 */
function isManagedEnabled(env: any = {}) {
  const raw = String(env.APEXNODES_MANAGED ?? '').trim().toLowerCase()

  return raw !== '0' && raw !== 'false' && raw !== 'no' && raw !== 'off'
}

// hc-519 rollback switch. When ON (default), relay-auth loss (401 from the relay
// catalog / a chat send / the startup probe) drives the GLOBAL login state: the
// account card degrades to "登录已失效" and the self-heal + re-sign-in path runs
// for the catalog/startup surfaces too — not just a chat send. Set
// APEXNODES_LOGIN_STATE_TRUTH=0 to fall back to the hc-511 behavior (a relay 401
// is only surfaced on an actual chat send; the account card and startup are
// untouched). Mirrors isManagedEnabled's parsing so the two read the same way.
function isLoginStateTruthEnabled(env: any = {}) {
  const raw = String(env.APEXNODES_LOGIN_STATE_TRUTH ?? '').trim().toLowerCase()

  return raw !== '0' && raw !== 'false' && raw !== 'no' && raw !== 'off'
}

/**
 * Build the config.yaml `model:` block for the managed relay path. The runtime
 * resolver reads `model.base_url` / `model.api_key` directly from config and
 * honors them for a `custom` provider (see hermes_cli/web_server.py
 * `_apply_main_model_assignment` + the local-endpoint BYOK flow), so this is the
 * exact shape that routes inference through the relay.
 *
 * `base_url` and `model` come from the provision-key response when available
 * (server is the source of truth); the env/DEFAULT_* fallback is only for the
 * boot seed before we hold a response. Throws on a missing key — a managed block
 * without a credential would 401 every request, which is worse than falling back
 * to BYOK; callers gate on `resolveManagedConfig().key` first.
 *
 * The written model id is `MANAGED_MODEL_DISPLAY` (the Flash tier alias,
 * env-overridable), NEVER a raw routed id — the raw `deepseek-v4-pro` collides
 * with the built-in DeepSeek catalog and gets the agent init mis-routed to the
 * keyless built-in `deepseek` provider (see MANAGED_MODEL_DISPLAY above). The
 * relay routes the id only when the account's plan allows it and otherwise
 * falls back to the account's default, so a stale id can never escalate;
 * locally it is the collision-free anchor that keeps resolution on the relay's
 * custom endpoint.
 *
 * Also returns a `custom_providers` entry registering the relay as a named
 * custom provider (`{name, base_url, api_key, model}` — Hermes' native shape).
 * The `model:` block keeps `provider: custom` + the relay `base_url`/`api_key`
 * (so the resolved provider class matches and there is no per-turn re-switch),
 * while the registered entry keeps the endpoint durable across picker switches /
 * session resume (which persist `provider: custom:<slug>`).
 *
 * @param {string} relayKey  the user's relay-valid cloud key
 * @param {Record<string, string | undefined>} [env]
 * @param {{ baseUrl?: string, model?: string }} [overrides] from provision-key
 * @returns {{
 *   default: string, provider: string, base_url: string, api_key: string,
 *   custom_providers: Array<{ name: string, base_url: string, api_key: string, model: string }>
 * }}
 */
function buildManagedModelConfig(relayKey, env: any = {}, overrides: any = {}) {
  const key = String(relayKey || '').trim()

  if (!key) {
    throw new Error('buildManagedModelConfig: a relay key is required.')
  }

  const endpoints = resolveApexEndpoints(env)
  // The model id WRITTEN to config must be collision-free with the built-in
  // catalogs (see MANAGED_MODEL_DISPLAY). A provision-key `overrides.model` is only honored when it is
  // ALREADY a non-colliding ApexNodes display id (ends with the `-APEX` brand
  // suffix, or — with tiers on (hc-960) — a tier alias); otherwise the display name, so a raw routed id like
  // `deepseek-v4-pro` can never re-seed the collision the next time config is
  // (re)written at boot.
  const overrideModel = String(overrides.model || '').trim()
  const model = managedConfigModel(env, overrideModel, endpoints.modelDisplay)
  const baseUrl = trimTrailingSlash(overrides.baseUrl || '') || endpoints.relayBaseUrl

  return {
    default: model,
    provider: MANAGED_PROVIDER,
    base_url: baseUrl,
    api_key: key,
    // Register the relay as a named custom provider (Hermes-native shape) so the
    // endpoint stays durable across picker switches / resume. Same id as
    // model.default so both anchors agree.
    custom_providers: [
      {
        name: MANAGED_PROVIDER_NAME,
        base_url: baseUrl,
        api_key: key,
        model
      }
    ]
  }
}

/**
 * Parse + validate the provision-key response into the fields the desktop
 * persists and applies: { apiKey, baseUrl, model, email, name, plan }. Returns
 * null when the key is missing (caller falls back to BYOK). base_url/model fall
 * back to env defaults if the server omits them. email/name/plan are the
 * display-only identity the JWT-authed endpoint knows for certain — the
 * authoritative source for the account panel (a browser/Google sign-in JWT can
 * omit email, so the token claims alone aren't enough).
 *
 * @param {unknown} body  response of POST /api/v1/desktop/provision-key
 * @param {Record<string, string | undefined>} [env]
 * @returns {{ apiKey: string, baseUrl: string, model: string, email: string, name: string, plan: string } | null}
 */
function parseProvisionResponse(body, env: any = {}) {
  const key = relayKeyFromResponse(body)

  if (!key) {return null}
  const endpoints = resolveApexEndpoints(env)
  const obj = body && typeof body === 'object' ? body : {}
  const str = value => (typeof value === 'string' ? value.trim() : '')
  const baseUrl = typeof obj.base_url === 'string' ? trimTrailingSlash(obj.base_url) : ''
  const model = typeof obj.model === 'string' ? obj.model.trim() : ''

  return {
    apiKey: key,
    baseUrl: baseUrl || endpoints.relayBaseUrl,
    model: model || endpoints.model,
    email: str(obj.email),
    name: str(obj.name),
    plan: str(obj.plan)
  }
}

/**
 * Serialize the managed `model:` block (and the `custom_providers:` entry that
 * registers the relay) to a YAML snippet for seedDefaultModelConfig. Hand-rolled
 * (no yaml dep — this module is dependency-free like its siblings); values are
 * simple scalars (URL, slug, opaque key), but we double-quote the URL/key/name
 * defensively since they are opaque/external input.
 *
 * @param {{
 *   default: string, provider: string, base_url: string, api_key: string,
 *   custom_providers?: Array<{ name: string, base_url: string, api_key: string, model: string }>
 * }} block
 * @param {{ disabledProviders?: string[] }} [opts]  hc-392: when
 *   `disabledProviders` is given, its `disabled_providers:` lines are emitted
 *   INSIDE this `model:` block (a second top-level `model:` block would be a
 *   duplicate YAML key).
 * @returns {string}
 */
function managedModelConfigYaml(block, opts: any = {}) {
  const q = v => JSON.stringify(String(v)) // JSON string == valid YAML double-quoted scalar

  let yaml =
    'model:\n' +
    `  default: ${block.default}\n` +
    `  provider: ${block.provider}\n` +
    `  base_url: ${q(block.base_url)}\n` +
    `  api_key: ${q(block.api_key)}\n`

  if (opts && opts.disabledProviders) {
    yaml += modelDisabledProvidersYaml(opts.disabledProviders)
  }

  const entries = Array.isArray(block.custom_providers) ? block.custom_providers : []

  if (entries.length) {
    // hc-602: the ONE renderer of this entry, shared with main.ts's boot healer.
    // Two hand-written copies is how the seed came to emit an indented list lead
    // and the healer a column-0 one.
    yaml += 'custom_providers:\n' + entries.map(entry => managedCustomProviderEntryYaml(entry)).join('')
  }

  return yaml
}

/**
 * Classify a credential-resolution result. The desktop should only switch the
 * default to managed when we actually hold a relay key; otherwise it must fall
 * back to BYOK. Centralizing the rule avoids each call site re-deriving it.
 *
 * @param {{ enabled: boolean, key: string | null }} state
 * @returns {'managed' | 'byok'}
 */
function defaultModelPath(state) {
  return state && state.enabled && typeof state.key === 'string' && state.key.trim() ? 'managed' : 'byok'
}

// ── Relay-key self-heal (401 → auto re-provision) ───────────────────────────
// provision-key rotates only this installation's relay-key slot on every
// sign-in; another Mac/Windows installation has an independent active slot.
// A same-device retry or administrative revocation can still make the on-disk
// key stale: the model picker's live `GET /v1/models` listing then 401s and
// collapses to the single configured model — the "过几天列表缩水到只剩一个" bug. Manual
// re-login fixes it (provision re-mints + syncs), but the user shouldn't have
// to. These pure helpers back the auto-heal: main.ts probes /v1/models at
// boot, and on a 401 re-runs the existing provision chain with the STORED login
// JWT (persisted encrypted alongside the relay key), then re-syncs the
// custom_providers entry. If the stored JWT is itself expired, provision-key
// 401s too → we stop and log (re-login UX is the existing sign-in flow's job).

/**
 * A relay HTTP status that means "this key is not accepted" — the trigger for a
 * re-provision. 401 (Invalid Agent API key) is the observed failure; 403 is
 * folded in defensively (a revoked/forbidden key is equally un-healable without
 * a fresh mint). Every other status (2xx, 5xx, network error) is NOT an auth
 * failure and must not trigger a re-provision — a flaky relay or an outage would
 * otherwise burn the (single) re-provision attempt on a key that is actually
 * fine.
 *
 * @param {number} statusCode
 * @returns {boolean}
 */
function isRelayUnauthorized(statusCode) {
  const code = Number(statusCode)

  return code === 401 || code === 403
}

/**
 * Classify a relay `/v1/models` probe result for the renderer's model-menu
 * catalog state (hc-512). The runtime's own live-catalog probe fails SILENTLY
 * (its picker row just shrinks to the configured sentinel), so the shell tells
 * the renderer explicitly why the live catalog is missing:
 *
 *   - 'ok'           → 2xx/3xx: the live catalog is reachable with this key.
 *   - 'unauthorized' → 401/403: the stored relay key is dead (rotated out) —
 *                      remediation is re-provision / re-login, not retry.
 *   - 'unreachable'  → anything else (timeout, offline, 5xx): transient —
 *                      remediation is retry.
 *
 * Pure so the mapping is unit-testable; the caller passes the
 * apexRelayGetModels result shape ({ ok, statusCode }).
 *
 * @param {{ ok?: boolean, statusCode?: number } | null | undefined} probe
 * @returns {'ok' | 'unauthorized' | 'unreachable'}
 */
function relayCatalogStatusFromProbe(probe) {
  const statusCode = Number(probe && probe.statusCode) || 0

  if (isRelayUnauthorized(statusCode)) {return 'unauthorized'}

  if (probe && probe.ok) {return 'ok'}

  return 'unreachable'
}

// Default minimum gap between two self-heal re-provision attempts. A 401 at boot
// re-provisions once; if that fails (expired JWT, provision-key down) we must not
// retry on a tight loop (a 401 storm against the auth backend). 10 min is long
// enough that a transient failure clears by the next natural boot/probe, short
// enough that a genuine rotation heals within one session.
const REPROVISION_COOLDOWN_MS = 10 * 60 * 1000

/**
 * Decide whether a relay-401 should trigger an auto re-provision right now.
 * Pure so the gate (managed enabled + signed-in + holds a reusable login JWT)
 * and the anti-storm cooldown are unit-testable without the electron/net layer.
 *
 * Gate — ALL must hold, else 'byok'/manual is the correct outcome and we do
 * nothing (zero behavior change for BYOK / signed-out):
 *   - enabled:   managed-LLM path is on (isManagedEnabled)
 *   - hasKey:    a relay key is actually stored (a 401 only matters if we have a
 *                key that the relay rejected; no key → not our concern)
 *   - hasToken:  a login JWT is on disk to authenticate provision-key with
 *                (without it we CANNOT re-mint — the user must re-login)
 * Cooldown — even when gated in, only attempt if `cooldownMs` has elapsed since
 *   the last attempt (lastAttemptAt = 0/undefined ⇒ never tried ⇒ allowed).
 *
 * @param {{
 *   enabled?: boolean, hasKey?: boolean, hasToken?: boolean,
 *   lastAttemptAt?: number, now?: number, cooldownMs?: number
 * }} state
 * @returns {boolean}
 */
function shouldAttemptReprovision(state: any = {}) {
  if (!state.enabled || !state.hasKey || !state.hasToken) {return false}
  const now = Number.isFinite(state.now) ? state.now : Date.now()
  const last = Number.isFinite(state.lastAttemptAt) ? state.lastAttemptAt : 0
  const cooldown = Number.isFinite(state.cooldownMs) ? state.cooldownMs : REPROVISION_COOLDOWN_MS

  if (last <= 0) {return true}

  return now - last >= cooldown
}

// The relay-key anchor machinery (where the key lives, how it is written, how a
// write is independently verified, and the one renderer of the registered
// endpoint entry) lives in apex-relay-key-anchors.ts — see its header for why
// hc-595's two-anchor patch still missed an anchor. Re-exported here so every
// existing caller keeps its import path.

/**
 * The whole managed-relay-key reconciliation, as one pure(-ish) policy with its
 * IO injected — so the ORDER of operations (the part hc-595 got wrong) is
 * unit-testable end to end instead of only in production.
 *
 * Order, and why each step is where it is:
 *
 *   1. PERSIST WHAT WE ALREADY HOLD. apex-managed.json is the record of the last
 *      key the platform minted for us; config.yaml is what the runtime actually
 *      authenticates with. When those two disagree, the fix needs no network and
 *      no new key — it is a write. Doing this FIRST is what stops the orphan
 *      pile-up: on Kael's machine eight keys were minted because every boot went
 *      straight to "probe → 401 → mint" while the key that would have worked was
 *      already on disk.
 *   2. PROBE with the stored key. Step 1 may have just fixed everything; and a
 *      2xx/5xx/offline probe must never burn a mint.
 *   3. GATE on the cooldown + a reusable login JWT (shouldAttemptReprovision).
 *   4. PRE-FLIGHT the write before minting. Step 1 already told us whether
 *      config.yaml has a managed anchor we can write and verify. If it does not,
 *      minting would rotate the (still working, or at least known) key away and
 *      strand the new one exactly like the eight orphans. Refuse and say so.
 *   5. MINT, then persist + VERIFY, then make the running backend pick it up.
 *      A mint whose persist fails is reported as such — and needs no re-mint to
 *      recover, because `provisionKey` stored it and the next run's step 1 will
 *      write that same key rather than asking for a ninth.
 *
 * @param {{
 *   enabled: boolean, storedKey: string, baseUrl: string, hasToken: boolean,
 *   lastAttemptAt?: number, now?: number, cooldownMs?: number,
 *   readConfig: () => string | null,
 *   writeConfig: (next: string) => void,
 *   probeRelay: (key: string) => Promise<{ ok?: boolean, statusCode?: number }>,
 *   provisionKey: () => Promise<{ apiKey?: string, statusCode?: number } | null>,
 *   isCurrent?: () => boolean,
 *   applyToBackend: (reason: string) => unknown,
 *   log?: (line: string) => void
 * }} deps
 * @returns {Promise<{
 *   ok: boolean, relayUnauthorized: boolean, healed: boolean, hasToken: boolean,
 *   probeStatus: 'unknown' | 'ok' | 'unauthorized' | 'unreachable',
 *   minted: boolean, persisted: boolean, backendApplied: boolean,
 *   attempted: boolean, needsSignIn: boolean, reason: string
 * }>}
 */
async function reconcileManagedRelayKey(deps: any) {
  const log = typeof deps.log === 'function' ? deps.log : () => {}
  const baseUrl = String(deps.baseUrl || '').trim()
  const storedKey = String(deps.storedKey || '').trim()
  const hasToken = Boolean(deps.hasToken)

  const idle = {
    ok: true,
    relayUnauthorized: false,
    healed: false,
    hasToken,
    needsSignIn: false,
    probeStatus: 'unknown',
    minted: false,
    persisted: false,
    backendApplied: false,
    attempted: false,
    reason: ''
  }

  const isCurrent = typeof deps.isCurrent === 'function' ? deps.isCurrent : () => true
  const superseded = () => ({ ...idle, ok: false, reason: 'account-changed' })

  if (!isCurrent()) {return superseded()}

  if (!deps.enabled || !storedKey || !baseUrl) {return idle}

  const persist = key =>
    persistRelayKeyToConfigYaml({ read: deps.readConfig, write: deps.writeConfig, baseUrl, key })

  // 1. Reconcile config.yaml against the key we already hold.
  const preSync = persist(storedKey)
  let backendApplied = false

  if (preSync.ok && preSync.changed) {
    log(
      `[apexnodes] config.yaml relay key was out of sync with the stored credential; ` +
        `rewrote it to ${maskRelayKey(storedKey)} — ` +
        // hc-602: per anchor, by path. The old summary counted `entries` and
        // read "0/0" on every real install — indistinguishable from "nothing to
        // do" when what it actually meant was "I cannot see the entry I wrote
        // myself". A log line that names each place leaves nowhere for that to hide.
        (preSync.anchors.map(anchor => `${anchor.path}:${anchor.status}`).join(' ') || 'no anchors')
    )
    await deps.applyToBackend('key-drift')
    backendApplied = true
  } else if (!preSync.ok) {
    log(`[apexnodes] could not write the relay key into config.yaml (${preSync.reason}); self-heal cannot close the loop.`)
  }

  // 2. Probe the relay with the stored key.
  const probe = await deps.probeRelay(storedKey)

  if (!isCurrent()) {return superseded()}

  const probeStatus = relayCatalogStatusFromProbe(probe)

  if (probeStatus !== 'unauthorized') {
    return { ...idle, probeStatus, backendApplied, persisted: preSync.ok && preSync.changed }
  }

  // 3. Gate: no reusable login JWT, or still inside the anti-storm cooldown.
  if (
    !shouldAttemptReprovision({
      enabled: true,
      hasKey: true,
      hasToken,
      lastAttemptAt: deps.lastAttemptAt,
      now: deps.now,
      cooldownMs: deps.cooldownMs
    })
  ) {
    if (!hasToken) {
      log(
        '[apexnodes] relay key rejected (401) but no stored login token to re-provision with; ' +
          'sign in again to refresh (self-heal skipped).'
      )
    }

    return { ...idle, relayUnauthorized: true, probeStatus, backendApplied, needsSignIn: !hasToken, reason: hasToken ? 'cooldown' : 'no-token' }
  }

  // 4. Pre-flight: never mint a key we have already proven we cannot persist.
  if (!preSync.ok) {
    log(
      `[apexnodes] relay key rejected (401) but config.yaml is not writable as managed (${preSync.reason}) — ` +
        'skipping re-provision so we do not strand another unused key.'
    )

    return { ...idle, relayUnauthorized: true, probeStatus, backendApplied, reason: `persist-blocked: ${preSync.reason}` }
  }

  // 5. Mint → persist (verified) → apply to the running backend.
  log('[apexnodes] relay key rejected (401); auto re-provisioning with stored login token…')
  const provisioned = await deps.provisionKey()

  if (!isCurrent()) {return superseded()}

  const freshKey = String((provisioned && provisioned.apiKey) || '').trim()

  if (!freshKey) {
    const needsSignIn = provisioned?.statusCode === 401
    log(`[apexnodes] relay key self-heal could not re-provision (${needsSignIn ? 'login-token-rejected' : 'provision-unavailable'}).`)

    return { ...idle, relayUnauthorized: true, probeStatus, backendApplied, attempted: true, needsSignIn,
      reason: needsSignIn ? 'login-token-rejected' : 'provision-failed' }
  }

  const written = persist(freshKey)

  if (!written.ok) {
    log(
      `[apexnodes] relay key self-heal minted ${maskRelayKey(freshKey)} but could NOT persist it to config.yaml ` +
        `(${written.reason}); the key is stored and the next reconcile will retry the write without minting again.`
    )

    return {
      ...idle,
      relayUnauthorized: true,
      probeStatus,
      backendApplied,
      attempted: true,
      minted: true,
      reason: `persist-failed: ${written.reason}`
    }
  }

  await deps.applyToBackend('key-rotation')

  if (!isCurrent()) {return superseded()}

  log(`[apexnodes] relay key self-heal succeeded; config.yaml now holds ${maskRelayKey(freshKey)} and the backend was reloaded.`)

  return {
    ok: true,
    relayUnauthorized: true,
    healed: true,
    hasToken: true,
    needsSignIn: false,
    probeStatus: 'ok',
    minted: true,
    persisted: true,
    backendApplied: true,
    attempted: true,
    reason: ''
  }
}

/**
 * Extract a relay key from the (future) relay-key endpoint response, tolerating
 * the couple of shapes the backend might return. Returns null when none present
 * so the caller falls back to BYOK rather than seeding an empty key.
 *
 * @param {unknown} body
 * @returns {string | null}
 */
function relayKeyFromResponse(body) {
  if (!body || typeof body !== 'object') {return null}

  const candidate =
    body.relay_key ?? body.api_key ?? body.key ?? (body.item && (body.item.key ?? body.item.api_key))

  const key = typeof candidate === 'string' ? candidate.trim() : ''

  return key || null
}

/**
 * Extract a JWT access token from the login response.
 * Mirrors the cloud auth route shape: `{ access_token, token_type: 'bearer' }`.
 *
 * @param {unknown} body
 * @returns {string | null}
 */
function accessTokenFromLogin(body) {
  if (!body || typeof body !== 'object') {return null}
  const token = typeof body.access_token === 'string' ? body.access_token.trim() : ''

  return token || null
}

/**
 * Response header the cloud sets to hand back a freshly-minted login JWT when the
 * presented token nears its 7-day expiry (hc-529 sliding-window renewal). Node /
 * Electron lowercase response header keys; we still match case-insensitively so a
 * proxy or test that preserves casing resolves too.
 */
const RENEWED_TOKEN_HEADER = 'x-apex-renewed-token'

/**
 * Pull a renewed login JWT out of a response's headers, or '' when none is
 * present. Pure + defensive: tolerates a missing headers object, Electron's
 * array-valued header folding, and stray whitespace. The caller decides whether
 * to persist it (only when actually signed in to managed — see main.ts
 * persistRenewedLoginToken). Never renews on an invalid/expired token: the cloud
 * only emits this header on an authenticated response for a still-valid token.
 *
 * @param {Record<string, unknown> | null | undefined} headers
 * @returns {string}
 */
function renewedTokenFromHeaders(headers) {
  if (!headers || typeof headers !== 'object') {return ''}
  let value = headers[RENEWED_TOKEN_HEADER]

  if (value === undefined) {
    const key = Object.keys(headers).find(k => k.toLowerCase() === RENEWED_TOKEN_HEADER)
    value = key ? headers[key] : undefined
  }

  if (Array.isArray(value)) {value = value[0]}

  return typeof value === 'string' ? value.trim() : ''
}

/**
 * Decode a JWT's payload (the middle base64url segment) WITHOUT verifying its
 * signature. We only read a few display claims (email / plan) for the account
 * panel — the token is never TRUSTED for authorization here (the relay validates
 * the minted key server-side; this is cosmetic identity for the signed-in user).
 * Pure + dependency-free (Buffer only), returns {} on any malformed input so a
 * weird token can never throw into the sign-in path.
 *
 * @param {string} token
 * @returns {Record<string, unknown>}
 */
function decodeJwtClaims(token) {
  const raw = String(token || '').trim()
  const parts = raw.split('.')

  if (parts.length < 2 || !parts[1]) {return {}}

  try {
    // base64url → base64, then decode. Buffer tolerates missing padding.
    const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/')
    const json = Buffer.from(b64, 'base64').toString('utf8')
    const claims = JSON.parse(json)

    return claims && typeof claims === 'object' ? claims : {}
  } catch {
    return {}
  }
}

/**
 * Build the display-only account descriptor persisted alongside the relay key so
 * the desktop account panel can show who is signed in. Reads the email + plan
 * from the login/register response body first, then falls back to the JWT
 * claims (the cloud auth route encodes `email`/`sub` and may include a
 * plan/tier). Everything is optional — a missing field just renders a generic
 * label. NEVER includes the token or any secret; this object is stored in clear.
 *
 * @param {unknown} loginBody   response of /auth/login or /auth/register
 * @param {string} [accessToken] the JWT (claims used as a fallback source)
 * @returns {{ email: string, name: string, plan: string }}
 */
function accountFromLogin(loginBody, accessToken = '') {
  const body = loginBody && typeof loginBody === 'object' ? loginBody : {}
  const claims = decodeJwtClaims(accessToken)
  const str = value => (typeof value === 'string' ? value.trim() : '')
  // Tolerate the couple of shapes the backend / JWT might use for each field.
  const email = str(body.email) || str(claims.email) || str(claims.sub && String(claims.sub).includes('@') ? claims.sub : '')
  const name = str(body.name) || str(body.display_name) || str(claims.name)
  const plan = str(body.plan) || str(body.tier) || str(claims.plan) || str(claims.tier)

  return { email, name, plan }
}

export {
  accessTokenFromLogin,
  accountFromLogin,
  APEX_PRODUCT_DEFAULTS,
  apexWebLoginUrl,
  applyClientConfigYamlRespectingPreferences,
  // hc-602 anchor registry — re-exported so callers have one import for the
  // managed-relay surface, and so the invariant test can reach the registry and
  // the auditor without importing two modules.
  auditManagedRelayKeyAnchors,
  buildManagedModelConfig,
  decodeJwtClaims,
  DEFAULT_API_BASE,
  DEFAULT_AUTH_BASE,
  DEFAULT_MANAGED_MODEL,
  DEFAULT_RELAY_BASE_URL,
  defaultModelPath,
  ensureListBlockYaml,
  ensurePluginsEnabledYaml,
  ensureProductDefaultsYaml,
  ensureSkillsDisabledYaml,
  ensureWebGatewayYaml,
  GOOGLE_START_PATH,
  googleStartUrl,
  isLoginStateTruthEnabled,
  isLoopbackUrl,
  isManagedEnabled,
  isRelayUnauthorized,
  locateManagedKeyAnchors,
  LOGIN_PATH,
  MANAGED_KEY_ANCHORS,
  MANAGED_MODEL_DISPLAY,
  MANAGED_PLUGIN_NAMES,
  MANAGED_PROVIDER,
  MANAGED_PROVIDER_NAME,
  managedCustomProviderEntryYaml,
  managedModelConfigYaml,
  maskRelayKey,
  migrateApexBudgetDefaultsYaml,
  MODEL_DISABLED_PROVIDERS,
  modelDisabledProvidersYaml,
  parseLoopbackCallback,
  parseProvisionResponse,
  parseYamlMaps,
  persistRelayKeyToConfigYaml,
  PROVISION_KEY_PATH,
  reconcileManagedRelayKey,
  REGISTER_PATH,
  relayCatalogStatusFromProbe,
  relayKeyFromResponse,
  RENEWED_TOKEN_HEADER,
  renewedTokenFromHeaders,
  REPROVISION_COOLDOWN_MS,
  resolveApexEndpoints,
  SEED_DISABLED_SKILLS,
  SEED_PRODUCT_DEFAULTS_BLOCK,
  SEED_WEB_GATEWAY,
  seedPluginsBlockYaml,
  seedSkillsBlockYaml,
  seedWebGatewayBlockYaml,
  shouldAttemptReprovision,
  syncManagedCatalogDiscoveryYaml,
  syncManagedRelayConfigYaml,
  syncManagedRelayKeyYaml,
  WEB_LOGIN_PATH
}
