"""The product-defaults block APEX Desktop seeds into config.yaml, read out of its TypeScript.

``SEED_PRODUCT_DEFAULTS_BLOCK`` in ``apps/desktop/electron/apex-managed.ts`` is a chain of
string literals joined with ``+``. Engine-side tests run v1's real config code over it, so a
value the Desktop writes and the key the engine reads stay checked against each other
(hc-1344).
"""

from __future__ import annotations

import re
from pathlib import Path

APEX_MANAGED_TS = Path(__file__).resolve().parents[2] / "apps/desktop/electron/apex-managed.ts"
_START = "const SEED_PRODUCT_DEFAULTS_BLOCK =\n"


def _js_string(literal: str) -> str:
    return re.sub(r"\\(.)", lambda m: "\n" if m.group(1) == "n" else m.group(1), literal)


def desktop_seed_block() -> str:
    """SEED_PRODUCT_DEFAULTS_BLOCK as the Desktop writes it: the concatenated string literals."""
    source = APEX_MANAGED_TS.read_text(encoding="utf-8")
    parts = []
    for line in source[source.index(_START) + len(_START):].splitlines():
        found = re.fullmatch(r"\s*(['\"])(.*)\1(\s*\+)?", line)
        assert found, f"unexpected line in SEED_PRODUCT_DEFAULTS_BLOCK: {line!r}"
        parts.append(_js_string(found.group(2)))
        if not found.group(3):
            return "".join(parts)
    raise AssertionError("SEED_PRODUCT_DEFAULTS_BLOCK has no last line")
