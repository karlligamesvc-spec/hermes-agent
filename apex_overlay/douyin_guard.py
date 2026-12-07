"""hc-1329: the Douyin login on this computer is not the assistant's to read.

Douyin's CLI keeps each APEX account's login in ``<Hermes root>/apex/douyin/accounts/<account>/``
(douyin_read.py); the three ``douyin_my_*`` tools are how the assistant reads that account. This
seam keeps the login itself out of its reach the way upstream keeps ``mcp-tokens/`` and
``browser-profile/``:

- the file tools refuse to read anything in ``apex/douyin/accounts`` under the active home and the
  root (``agent.file_safety._READ_DENIED_DIRS``);
- a terminal command that runs ``douyin-open-cli`` itself or names the Douyin folder asks the user
  first (``approval.detection.patterns.DANGEROUS_PATTERNS_COMPILED``, as hc-1275 does for installs).

Applied whatever the switch: a login left on disk after the switch went off is still a login. A
rule on command text slows the assistant down; it is not a boundary (install_approval.py says why).
"""

from __future__ import annotations

import logging
import os
import re
from typing import Any

from apex_overlay import post_import

logger = logging.getLogger(__name__)

FILE_SAFETY_MODULE = "agent.file_safety"
PATTERNS_MODULE = "approval.detection.patterns"

DENIED_SUBDIR = os.path.join("apex", "douyin", "accounts")
DIR_MESSAGE = (
    "is the APEX Douyin login directory and cannot be read directly (the douyin_my_* tools read "
    "the connected account)."
)
FILE_MESSAGE = (
    "is inside the APEX Douyin login directory and cannot be read directly (the douyin_my_* tools "
    "read the connected account)."
)

COMMAND_DESCRIPTION = (
    "run Douyin's CLI or touch the Douyin login folder directly (the douyin_my_* tools read the "
    "connected account)"
)
COMMAND_RULE = r"douyin-open-cli|apex[\\/]+douyin\b"


def deny_reads(module: Any) -> bool:
    denied = getattr(module, "_READ_DENIED_DIRS", None)
    if not isinstance(denied, tuple):
        logger.error("apex-overlay: hc-1329 %s._READ_DENIED_DIRS is missing or not a tuple", FILE_SAFETY_MODULE)
        return False
    if all(entry[0] != DENIED_SUBDIR for entry in denied):
        module._READ_DENIED_DIRS = (*denied, (DENIED_SUBDIR, DIR_MESSAGE, FILE_MESSAGE))
    return True


def ask_before_commands(module: Any) -> bool:
    rules = getattr(module, "DANGEROUS_PATTERNS_COMPILED", None)
    if not isinstance(rules, list):
        logger.error("apex-overlay: hc-1329 %s.DANGEROUS_PATTERNS_COMPILED is missing or not a list",
                     PATTERNS_MODULE)
        return False
    if all(description != COMMAND_DESCRIPTION for _, description in rules):
        flags = getattr(module, "_RE_FLAGS", re.IGNORECASE | re.DOTALL)
        rules.append((re.compile(COMMAND_RULE, flags), COMMAND_DESCRIPTION))
    return True


def apply() -> bool:
    """Both guards, each when its module has finished importing."""
    reads = post_import.when_imported(FILE_SAFETY_MODULE, deny_reads)
    commands = post_import.when_imported(PATTERNS_MODULE, ask_before_commands)
    return reads and commands
