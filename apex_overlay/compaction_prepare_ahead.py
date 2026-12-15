"""ApexNodes hc-1400: the next compaction summary is written when compaction runs, not ahead of it.

Upstream v1.0.4 (f0c5acbde9) turned ``compression.prepare_ahead`` on: once a session's prompt nears the
compaction trigger, a background pass writes the next summary with the compression model, so compaction can
splice it in without a wait. Upstream's own telemetry counts 29% of those passes never used (the session ended
or moved on first) and more discarded by the fit checks. Each pass is a model call on the user's relay credit
that nobody asked for, in every APEX surface that runs the agent: Desktop chats, cloud IM chats and the CLI.

The fork keeps the unset value off; compaction summarises inline as before. ``compression.prepare_ahead: true``
in config.yaml still turns upstream's pass on.

Read in place by ``hermes_cli.config_defaults`` (the merged default), ``agent.agent_init`` (the agent's
reading, which the gateway's no-defaults config reaches) and the telemetry snapshot
(``hermes_cli.observability.shared_metrics_prepared_compaction``), each tolerating a tree without this package.
"""

from __future__ import annotations

#: Upstream v1.0.4's ``compression.prepare_ahead`` when config.yaml does not set it.
UPSTREAM_PREPARE_AHEAD = True
#: The fork's: off, so no summary is written before compaction needs it.
PREPARE_AHEAD = False
