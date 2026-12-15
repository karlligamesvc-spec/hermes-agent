"""ApexNodes hc-1400: a test that clears os.environ must still resolve Hermes' default home inside its tmp dir.

``patch.dict(os.environ, {}, clear=True)`` drops HOME and HERMES_HOME; Path.home() then answers the OS account's
home from the password database. tests/conftest.py's isolated_platform_default only isolated a default whose parent
was the startup HOME, so such a test reached the account's real ~/.hermes and seeded a Hermes home there
(tests/gateway/test_signal.py::TestSignalAuthorization::test_signal_in_allowlist_maps; 38 sites clear the env).
"""

from __future__ import annotations

import os
from unittest.mock import patch


def test_a_cleared_environment_still_resolves_the_default_home_under_tmp(tmp_path):
    import hermes_constants

    with patch.dict(os.environ, {}, clear=True):
        assert "HOME" not in os.environ, "premise: HOME was cleared"
        default = hermes_constants._get_platform_default_hermes_home()
        home = hermes_constants.get_hermes_home()
    assert default.is_relative_to(tmp_path), f"cleared-env default home escaped the test dir: {default}"
    assert home.is_relative_to(tmp_path), f"cleared-env hermes home escaped the test dir: {home}"
