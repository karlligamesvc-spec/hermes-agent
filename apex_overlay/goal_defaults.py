"""ApexNodes hc-1400: a /goal pauses for the user where v1.0.0 paused it.

Upstream v1.0.4 changed two /goal defaults, each letting a goal spend more model calls with no one asked:

* Budget (096b8e7437): a goal runs up to 250 continuation turns before it pauses, up from 20. Each turn is a
  full agent turn plus a goal-judge call. The fork keeps 20, so after 20 turns the goal pauses and
  ``/goal continue`` (or ``goals.max_turns`` in config.yaml) gives it more. The switch is
  ``session_rules.automation.DEFAULT_MAX_TURNS``, beside ``UPSTREAM_DEFAULT_MAX_TURNS``: every budget reader
  and ``hermes_cli.config_defaults`` read that constant, and a ``session_rules`` module may not import this
  package (tests/neutral/test_neutral_module_imports.py). It is unrelated to APEX Desktop's 250-step limit per
  subagent (``delegation.max_iterations``, :mod:`apex_overlay.desktop_child_budget`): a goal turn's subagents
  keep that limit whatever the goal's budget is.
* Self-resume (1a7e9e3a93): when the judge says a goal waits on the user, the pause re-checks the blocker with
  a goal-judge call after every reply, and the classic CLI also runs a verify turn on its own after about 2, 5
  and 10 idle minutes; a cleared check resumes the goal. With :data:`BLOCKER_RECHECKS` off the pause holds
  until ``/goal resume``, as every judge pause did in v1.0.0, and still says what it waits on. It records
  ``needs you: <blocker>`` instead of upstream's ``waiting on you: <blocker>``, because the TUI's goal bar
  reads that prefix as "resumes when you reply".

Read in place by ``hermes_cli.goals.manager``: the needs-user pause, and ``GoalManager.awaiting_user``, which
every surface's post-turn hook, the CLI's idle hook and the blocker checks go through (so a pause recorded
with upstream's prefix holds too). Both tolerate a tree without this package.
"""

from __future__ import annotations

#: Upstream v1.0.4's needs-user pause: re-checked by the judge, resumed by itself.
UPSTREAM_BLOCKER_RECHECKS = True
#: The fork's: off, so a goal waiting on the user holds until ``/goal resume``.
BLOCKER_RECHECKS = False
