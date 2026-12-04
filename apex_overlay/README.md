# apex_overlay — the ApexNodes overlay seam pattern

> Status: **production**. The bundled `apex-overlay` plugin applies every seam
> below, each independently tested. Each seam keeps ApexNodes behavior outside
> hot upstream files so version upgrades remain reviewable. Discipline and the
> original audit live in `OVERLAY-SEAM-AUDIT.md` in the hermes-cloud repo.

## The problem this solves

We run a **fork-free overlay** on top of NousResearch Hermes: take upstream tags
as-is, layer ApexNodes behavior on top. The dominant source of merge pain is
**in-place edits to hot upstream files**. Every line we add to e.g.
`hermes_cli/model_switch.py` (8 upstream commits since our fork point) is a line
that can conflict on the next bump.

`apex_overlay/` removes that conflict surface. **Upstream will never create a
package with this name**, so anything here has a zero-conflict merge surface.

Seam tier preference (most preferred first):

```
config  >  plugin / boot-import (this package)  >  upstream PR  >  in-place (last resort)
```

## The pattern (3 parts)

### 1. Behavior lives in `apex_overlay/<thing>.py`, not in the upstream file

Move the logic out of the hot file into a small module here. Keep the data part
in config when it already is one (the hc-392 denylist stays in
`cli-config.yaml.example` under `model.disabled_providers` — that was already a
perfect data seam).

Expose:
- a small pure helper surface (e.g. `disabled_provider_set()`, `is_disabled()`)
- an idempotent, fail-safe `apply()` that installs the seam onto upstream.

### 2. Wire it in via a bundled plugin (`plugins/apex-overlay/`)

`plugins/apex-overlay/__init__.py`'s `register(ctx)` calls each seam's `apply()`.
Enable it once via the **config tier**: `plugins.enabled: [apex-overlay]` in
`cli-config.yaml.example`. No code edit to any hot upstream file.

Why a plugin over an in-place `import`:
- Plugin discovery runs early in both entrypoints — `cli.py` deferred startup
  (before the `/model` picker cache prewarm) and `gateway/run.py` boot — so a
  startup-timing-sensitive seam (like "skip provider before its catalog fetch")
  applies in time.
- It keeps every upstream file byte-for-byte upstream. The only non-code touch
  is one line in the config example.

> **Monkey-patch vs. one-line hook.** Prefer a clean monkey-patch in `apply()`
> (zero in-place). Fall back to a single `apex_overlay.<mod>.apply(...)` hook
> line in the upstream file **only** if no clean patch point exists — still far
> less than re-inlining the whole change.

> **Never import a `gateway.*` target from `apply()` (hc-989).** `register()`
> runs inside plugin discovery. On the gateway that is the `plugin-discovery`
> thread, holding the discovery lock, while the main thread imports
> `gateway.run` — whose module body bridges `auxiliary:` config through
> discovery and so waits for that lock. A seam that imports `gateway.run` there
> waits for the main thread's import lock: neither thread can move, and the
> gateway hangs before it binds a port (cloud image v2026.8.31, 2026-10-20; with
> the 10 s plugin-load deadline, apex-overlay is dropped instead). Patch gateway
> modules through `post_import.when_imported(module, install)`: it patches at
> once if the module is fully imported, otherwise on the importing thread right
> after the module body finishes, before `import` returns, so nothing sees the
> module unpatched. Every gateway seam has a case in
> `tests/apex_overlay/test_discovery_import_deadlock.py`. The hc-989 audit of
> every module the overlay touches during discovery found three whose own import
> runs discovery: `gateway.run`, `model_tools` and `run_agent`. No seam may
> import them from `apply()`.

### 3. A seam-test pins the patched symbol (this is mandatory)

A monkey-patch is only safe if the thing it patches still exists with a
compatible shape. Upstream renaming/moving that symbol would **silently disarm**
the seam. The seam-test (`tests/apex_overlay/test_*_seam.py`) asserts the target
function/attribute still exists and its signature is unchanged — turning a silent
disarm into a **loud CI failure**, the prerequisite for trusting monkey-patch.

## Current seam inventory

| Seam | Contract |
|---|---|
| `provider_filter` | Do not probe or show disabled providers (hc-392/hc-621). |
| `managed_model_catalog` | Allow a 15-second cold-cache relay catalog probe; retain upstream credential-scoped caching. |
| `model_catalog_dedupe` | Collapse managed-sentinel and live bare model IDs into one picker row (hc-512). |
| `picker_probe_widening` | Preserve the full platform catalog for virtual/custom main providers. |
| `custom_base_url_guard` | Preserve the managed relay address while switching custom-provider models. |
| `custom_row_dedupe` | Remove the duplicate unauthenticated “Custom endpoint” row (hc-598). |
| `models_dev_fast` | Keep the model picker responsive while the large models.dev catalog refreshes. |
| `gateway_bootstrap` | Start slow platform adapters in the background without delaying conversation readiness (hc-384/hc-385). |
| `feishu_supervisor` | Reconnect Feishu after failures instead of relying on the SDK's single-shot path (hc-384). Every helper it binds onto the adapter class is a pure addition: upstream's methods (its own `_teardown_ws_thread` for `disconnect`, hc-1174) and instance state stay upstream's, and the seam-test reads upstream's source to keep it that way. |
| `web_tools_extract` | Gate extraction by extraction capability, not the broader web-search key check (hc-401). |
| `stt_no_lazy_install` | Prevent managed containers from OOMing on an in-request STT dependency install (hc-401). |
| `first_turn_ack` | Acknowledge long first turns on the native China IM channels (hc-401). |
| `cn_im_messages` | Localize gateway control/status messages for China IM channels (hc-401). |
| `cn_im_banners` | On WeChat, WeCom, DingTalk, QQ and Feishu, replace the runtime's session-reset notice with one plain sentence and drop the ◆ session lines, in any catalog language (hc-976; was hc-457/hc-964 in-place in `weixin.py`). |
| `cn_mirror_env` | Route runtime dependency downloads through China mirrors when configured (hc-476). |
| `im_passthrough` | Route `/cc` and `/codex` into direct coding-agent sessions (hc-539). |
| `region` | Provide the shared region-policy helpers used by the China-specific seams. |
| `post_import` | Patch a module once it has finished importing, without importing it; every `gateway.*` seam goes through it so plugin discovery never waits on a gateway import (hc-989). |
| `relay_stream_liveness` | A platform-relay chat stream whose bytes stop arriving is retried after max(45 s, 6 relay heartbeats) instead of the 600 s reasoning stale floor; relay sockets carry TCP keepalive; each logical call carries `X-APEX-Call-Id` so the relay can replay a finished stream to its retry unbilled (hc-1032). |
| `vision_answer` | When `vision_analyze` uses the auxiliary model, it asks a short, direct question in the response language, and only the visible answer comes back: never the model's reasoning, and a cut-off answer says so. Routing (native or auxiliary) stays upstream's (hc-1065). |
| `apex_identity` | In Desktop's single-thread mode and in a cloud container (`HERMES_MANAGED_RUNTIME=1`), a prompt without SOUL.md (subagents, the curator) starts "You are APEX…", the cloud's help line is APEX's, and IM `/version` names the APEX version; in Desktop's single-thread mode `/version`, `hermes --version` and the realtime voice persona say APEX too. Off those surfaces nothing changes (hc-1103). `/version` and the voice persona are hooked in place from `_startup_fast.py` and `voice_live.py`: neither path loads plugins. |
| `upstream_copy` | On the same two surfaces as `apex_identity`: the first-contact note no longer asks the model to mention /help, the Desktop platform hint and the mid-turn steering note name APEX, and an APEX language pack (zh, en, through `agent/i18n_layers.register_pack`) replaces the catalog lines that named Hermes, `hermes` commands, /model or /login, saying what the user of that surface can do instead (Desktop: quit APEX and open it again; cloud: contact APEX). `cn_im_messages`' no-home-channel zh says APEX. A bundled platform plugin's own catalog (`<plugin>/_i18n.py`, out of the pack's reach; since v0.23.6 the Feishu plugin's approval and clarify card titles) gets the same zh and en lines when `PlatformRegistry.create_adapter` creates its adapter (hc-1318). Every catalog line with upstream wording, core's or a bundled plugin's, is either in the pack or listed with its reason in `tests/apex_overlay/test_upstream_copy_seam.py` (hc-1116). |
| `hosted_profiles` | With the single-engine switch on (Desktop sets `APEX_MULTI_BOT_SINGLE_ENGINE=1`), one engine hosts every assistant. A hosted assistant reads the account's credentials Desktop injected (`cron_account_env.ACCOUNT_ENV_NAMES`, the same list cron fires use) unless its own `.env` has a value; the authorization gates stay its own. Each hosted assistant also gets serve's hourly auto-archive and curator pass in its own scope. Switch off: nothing is patched (hc-1166). |
| `cron_account_env` | Once a process serves several profiles (several assistants), every cron fire's scope gets the signed-in account's credentials Desktop put into the process environment: platform tools, web search and extraction, the Feishu and WeChat apps of the IM 入口. The profile's own value wins; a name any `.env` loaded and the per-assistant gates are never lent. Only inside cron fires: no turn, adapter or gateway config scope changes (hc-1169). |
| `im_launch_profile` | With several profiles (several assistants), the IM 入口's Feishu and WeChat credentials Desktop puts into the process environment belong to the profile the process was started for; Desktop always starts the messaging gateway as APEX's default profile (`MESSAGING_GATEWAY_PROFILE` in apex-gateway.ts), so on Desktop the IM is APEX's. Only that profile's scope gets them, so its platform config has both apps and exactly one adapter connects. Its own `.env` value wins; no other profile's scope changes (hc-1171). |
| `lark_log_redaction` | The Feishu SDK logs its websocket address with the connection's credentials in it (`access_key`, `ticket`). A filter on its `Lark` logger masks them before the SDK's own stdout handler (Desktop's `desktop.log`) and before propagation (`agent.log`); the rest of the address stays readable. Desktop masks the same names in every `desktop.log` line (hc-1174). |
| `cron_update_notice` | `cronjob_manage` `update` that sets `deliver` adds the same "local-only" notice `create` gives when the job's delivery resolves to no target (a Desktop chat has no origin; with no Feishu or WeChat home channel the result is only saved locally). Wraps `_JOB_ACTIONS["update"]` once `tools.cronjob_tools` has loaded; the notice comes from upstream's `_local_delivery_notice` (hc-1183). |
| `cron_desktop_delivery` | A job made or changed in a Desktop chat is stamped with that chat (`apex_desktop_origin`; an omitted `deliver` becomes `origin`). Wraps `cron.scheduler._deliver_result`: upstream delivers first (a bound Feishu or WeChat home channel still gets it), then the result is posted into the chat as a `cron_result` row without a model turn: compression tip followed, a deleted chat falls back to the newest Desktop chat, a chat busy in a turn gets it when the turn ends (pending files under `cron/apex_desktop_results/`, drained again at start), never twice. `cron.changed` then carries `apex_cron_result` for Desktop's card refresh and OS notification. Stands aside for upstream's own Desktop origin (`origin.platform == "desktop"`, open upstream PR #83975) (hc-1186). |
| `desktop_quiet_quit` | Only in the messaging gateway APEX Desktop spawned (`APEX_DESKTOP_MESSAGING_GATEWAY=1`, apps/desktop/electron/apex-gateway.ts `GATEWAY_RUN_ENV`): every stop is a quiet one in upstream's sense, so the home-channel "shutting down" broadcast is left out. On Desktop the Feishu home channel is the owner's own chat, and it heard this on every quit. A chat whose task is running is still told, an in-chat `/restart` reply and interrupted-cron notices are unchanged, and the home channel stays configured for scheduled delivery. Patches `gateway.drain_control.drain_notification_suppressed` through `post_import.when_imported` and writes no drain marker; without the env mark nothing is patched (hc-1217). |
| `session_title` | Session titles: with `auxiliary.title_generation.language` empty, the title follows `agent.response_language` through `hermes_cli.personality.response_language_name` (the system prompt's resolver; APEX Desktop's `display` = the interface language). In a pinned language a bare greeting is always titled with the fixed English placeholder, returned in the title language (「友好问候」 for Simplified Chinese) and recognised in those languages, so it stays a `derived` placeholder the next request renames. A `custom` / `custom:<name>` route holds the model title until the turn ends only when its `base_url` is local (loopback, private, link-local, CGNAT, single-label or local-suffix host); the remote relay titles at turn start. Patches `agent.title_generator` through `post_import.when_imported` (hc-1192). |
| `packaged_engine` | An engine installed by APEX Desktop never builds a frontend, and `hermes --tui` runs its shipped TUI on the bundled Node (hc-954). Hooked in place from `source_build.py` and `main_tui_launch.py`: plugin discovery runs too late on those paths. |
| `cloud_browser_exec` | In a cloud container (`HERMES_MANAGED_RUNTIME=1`) a session keeps `browser_exec` although `terminal` is off: upstream's session gate drops it from any tool array without `terminal`, and APEX's cloud assistants disable `terminal`. `terminal` stays off and the tool's other schema rewriters still see the real tool set; anywhere else the gate is upstream's (hc-1203). Hooked in place from `tools.schemas._rewrite_browser_exec` (`model_tools` until v0.23.6), which both a fresh tool build and a pinned tools[] carry-over call: `tools.schemas`' own import runs plugin discovery, so no `apply()` may import it (hc-989), and the composed `browser_exec` rewriter keeps the function object it was built with. |
| `segment_summary` | In Desktop's single-thread mode (`APEX_SINGLE_THREAD_ACTIVE=1`), a compression whose focus starts with `【新的一段】` (the composer middleware's `SEGMENT_SUMMARY_MARKER`: a new day, six idle hours, 「从头来」, `/new`) is a segment boundary: the summarizer's focus block becomes rules to record results and what is still pending, not how (no tool names, shot counts, how it was cut, 「没加配音」), keeping preferences the user stated; the summary body opens with one Chinese line saying it records what was done before, not this request's requirements. `_strip_summary_prefix` drops that line again so it never feeds back into a later summary. Every other compression (the context window filling mid-task, typed `/compress`, IM, cloud) is upstream's. Patches `agent.context_compressor.ContextCompressor` through `post_import.when_imported` (hc-1218). |
| `bundled_im_plugins` | Feishu, Weixin and QQ Bot stay in the fork's own tree after v0.23.6 moved them out of core: `plugins/platforms/<name>` is the official plugin at the commit `VENDORED` pins (with its tests), so no profile clones them at start, the left-core migration leaves their rows unused (an in-place hook in `hermes_cli.left_core_migration.rows.feature_in_use`, because the migration runs before plugin discovery), and the `feishu_doc` / `feishu_drive` toolsets keep core's Feishu-only scope. The bundled copies install nothing: the Desktop bundle and the cloud image ship their dependencies (hc-1318). |

`plugins/apex-overlay/__init__.py` is the authoritative registration order.
Every behavioral seam has a matching test under `tests/apex_overlay/` that
pins the upstream symbol or contract it depends on.

## Example: hc-392 provider denylist

`apex_overlay/provider_filter.py`. Contract: disabled providers (e.g. GitHub
Copilot) make **no** startup network call and never appear in the `/model`
picker — even if a stray `GH_TOKEN` is on the box.

Two monkey-patches in `apply()`:

| Patched symbol | Why |
|---|---|
| `hermes_cli.models.cached_provider_model_ids` | The single shared helper every provider's model list flows through. For copilot it fans out to `fetch_github_model_catalog()` (a GitHub call). Short-circuit disabled providers to `[]` here → **the fetch never fires** (the "no network call" guarantee). |
| `hermes_cli.model_switch.list_authenticated_providers` | Drop disabled-provider rows from the picker result by slug. (A disabled provider could otherwise still emit a row from its curated static fallback once the live list is empty.) |

Both read the denylist fresh per call and are **no-ops when the denylist is
empty** → on a box with nothing disabled, behavior is identical to upstream.

Seam-test: `tests/apex_overlay/test_provider_filter_seam.py`.

## Checklist for a new seam

- [ ] Move behavior into `apex_overlay/<thing>.py` with `apply()` (idempotent, fail-safe).
- [ ] Find the narrowest patch point that gives the required behavior/timing.
- [ ] Call it from `plugins/apex-overlay/__init__.py:register()`.
- [ ] Restore the upstream file to byte-for-byte upstream.
- [ ] Write a seam-test pinning every patched symbol's existence + signature.
- [ ] A `gateway.*` target goes through `post_import.when_imported`, never `importlib.import_module` in `apply()`, and gets a case in `test_discovery_import_deadlock.py`.
- [ ] Verify with the CI runner (`scripts/run_tests_parallel.py`), not single pytest — per-file interpreter isolation is the real contract.

## Default narration (hc-906)

`doubao_tts` registers the `doubao` TTS provider and makes it the APEX default
when the active profile has not explicitly selected another provider. It also
handles configs cached with upstream's Edge default before plugin discovery.
The profile's own platform key authenticates to Scheduler
`/api/v1/tools/v1/tts/synthesize`; vendor speech credentials stay server-side.
Foreign profiles never borrow the process profile's key or private endpoint.

The service returns a complete MP3 which is atomically saved before delivery.
Long-form text uses the runtime's ordered 2,000-character chunking. Missing
plugins, network errors and invalid audio fail without silently switching to
Edge or OS speech. An explicitly configured provider remains respected.
The APEX real-time Qwen voice transport is a separate feature.

hc-1007: while Doubao is the active provider, the model reads a Chinese
`text_to_speech` description (`NARRATION_DESCRIPTION`): every voice-over,
narration and read-aloud goes through this tool, and the model must not write
its own edge-tts / gTTS / pyttsx3 / macOS `say` code instead. Upstream's text
names Edge and OpenAI; on 0.17.58 a model cutting a video did exactly that
(2026-10-21). The wrapper sits on the registry entry's
`dynamic_schema_overrides`, so an explicit BYOK provider still shows
upstream's description. Speed is clamped to the 0.5–2.0 the Scheduler route
accepts.

hc-1035: when the provider chosen in Settings → 语音 has no engine in APEX
(packaged APEX bundles neither edge-tts nor NeuTTS, ElevenLabs, Mistral,
KittenTTS or Piper), `install_missing_engine_message` rewords the answer of
`tools.tts_tool._select_builtin_engine`. Upstream's text (`No TTS provider
available. Enable Edge TTS with: pip install …` / `hermes setup tts`) names
commands an APEX user cannot run; the model rendered it as 「无可用 TTS
provider」 (2026-11-04/05). The new sentence names the chosen provider as
Settings shows it, says nothing was spoken and no other voice was used, and
tells the model not to install anything or substitute a voice. The choice is
not changed and nothing is routed to Doubao.

hc-1193: Desktop Settings › 语音 offers 「APEX 配音（默认）」 again (product mode
on an APEX account) and saves `tts.provider: ''` for it; 恢复默认 sends upstream's
defaults with that value instead of `edge` (`apps/desktop/src/app/settings/apex-voice.ts`).
An empty provider is what `load_tts_config` already reads as no choice, so this
seam is unchanged; the no-engine sentence now names that entry as the way back
and leaves switching to the user. `tests/apex_overlay/test_doubao_tts_settings.py`
runs the real `PUT /api/config` against this seam.
`test_the_wrapped_engine_choice_is_still_where_upstream_calls_it` pins the
upstream symbol and its call site.

hc-1163: Scheduler decides which vendor speaks (`TTS_PROVIDER`: Doubao
seed-tts-2.0 or Bailian Qwen-Audio-3.1-TTS-Plus). The provider key stays
`doubao` so existing profile configs keep working, and the model-facing text
says 「平台配音」 without naming a vendor or model.

hc-1283: the tone line reaches Scheduler. Upstream's plugin dispatch
(`speech/synthesis/plugins.py::_dispatch_to_plugin_provider`) hands a provider
voice, model, speed and format only, so the model's `instructions` (语气、情绪、
快慢、方言) used to stop at the runtime. `install_instructions_bridge` wraps
`tools.tts_tool._text_to_speech_single`, which the chunk loop calls with a
keyword-only `instructions` and which reaches the provider on the same thread:
the wrapper holds that call's line in a `ContextVar` and `DoubaoTTS` sends it
(`spoken_instructions`; a value the runtime passes itself in `**extra` wins).
Each chunk of a long text carries the same line; concurrent calls keep their
own; nothing outlives the call. The narration text offers `instructions`
(`TONE_DESCRIPTION`) only while the registered `doubao` provider says
`carries_instructions`; a runtime whose `_text_to_speech_single` takes no
keyword-only `instructions` gets no bridge and the old 「平台配音不使用这个参数」.
The hosted plugin `apexnodes-doubao-tts` in apex-nodes carries the same bridge
for the cloud image, whose overlay has no Doubao provider. When upstream passes
`instructions` to plugin providers itself,
`test_the_bridge_sits_where_upstream_still_drops_the_tone_line` fails: delete
the bridge then. Which wording a vendor follows (dialects included) is not
tested here.

Requires the companion Scheduler route before rollout. This change alone does
not publish a Desktop installer or change the production runtime pin.

Validation: `scripts/run_tests.sh tests/apex_overlay/test_doubao_tts.py tests/apex_overlay/test_doubao_tts_instructions.py tests/tools/test_tts_plugin_dispatch.py tests/tools/test_tts_long_form_chunking.py -q`.
