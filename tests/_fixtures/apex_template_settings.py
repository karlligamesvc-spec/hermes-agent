"""ApexNodes hc-1344: settings APEX's install template sets on purpose, off upstream's DEFAULT_CONFIG.

v1.0.0's tests require ``cli-config.yaml.example`` to change no shipped default but the model (a value
it sets silently becomes every new install's default) and treat the unchanged template as written by
Hermes. APEX's template carries these product values since before v1.0.0 (fork main ``ded15f7da3``),
each explained where it is set in the template. Those tests skip exactly these paths, so any other
value the template starts setting still fails them; ``test_config_edit_seed`` also fails when an entry
here stops being set, so the list cannot go stale.
"""

from __future__ import annotations

APEX_TEMPLATE_SETTINGS: frozenset[str] = frozenset({
    # hc-392's provider denylist (model.disabled_providers: [copilot]) makes the template's model block
    # custom; the metric reports the whole block as one setting.
    "model",
    # Pinned "manual" since upstream v0.19.0 flipped the default to "smart" (an LLM classifier
    # auto-approves what it judges low-risk); switching is a product decision.
    "approvals.mode",
    # hc-1275: toolsets no session gets (catalog asks for consent through a card APEX does not draw);
    # in sync with SEED_DISABLED_TOOLSETS in apps/desktop/electron/apex-disabled-toolsets.ts.
    "agent.disabled_toolsets",
    # Mid-turn Codex commentary stays off on chat channels (pre-v0.19 behavior).
    "display.show_commentary",
    # The MoA preset runs through the APEX relay (custom:apex-nodes.com) on the managed models.
    "moa.presets.default.reference_models",
    "moa.presets.default.aggregator.provider",
    "moa.presets.default.aggregator.model",
})


def without_apex_template_settings(rows: list[dict]) -> list[dict]:
    """``off_default_settings`` rows with APEX's deliberate template settings left out."""
    return [row for row in rows if row["setting"] not in APEX_TEMPLATE_SETTINGS]
