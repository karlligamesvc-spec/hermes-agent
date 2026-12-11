"""ApexNodes hc-1344: tests that install the APEX browser run on a Windows x64 interpreter only.

APEX ships Windows x64 only; a Windows arm64 machine runs that build under x64 emulation. The engine refuses its
browser to any other Windows interpreter (apex_overlay/media_tools.py: ``native_target()`` and the browser's PE header
check), so a test that installs the browser cannot pass on v1.0.0's Windows arm64 lane, which runs a native arm64
Python. The interpreter is judged as ``native_target()`` judges it (written out again here, not imported from the code
under test), not the machine: ``platform.machine()``, which ``platforms(arch=...)`` reads, follows inherited
PROCESSOR_* variables.
"""

import os
import struct
import sysconfig

import pytest

NOT_A_WINDOWS_X64_INTERPRETER = os.name == "nt" and (
    sysconfig.get_platform() != "win-amd64" or struct.calcsize("P") != 8
)

windows_x64_interpreter_only = pytest.mark.skipif(
    NOT_A_WINDOWS_X64_INTERPRETER,
    reason=(
        "APEX ships Windows x64 only; arm64 machines run it under x64 emulation "
        f"(this interpreter: {sysconfig.get_platform()})"
    ),
)
