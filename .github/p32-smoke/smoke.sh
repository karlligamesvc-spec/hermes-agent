#!/usr/bin/env bash
# p32 image smoke (CI only, never merged). Runs one built image the way APEX
# runs a cloud assistant (apex app/services/docker_manager.py
# create_agent_container + _build_env + container_policy defaults), and records
# facts for an OLD (cloud hotfix line) vs NEW (fork + upstream v1) comparison.
#
# usage: smoke.sh <line-label> <image> <out-dir>
# Nothing here pushes an image or talks to production.
set -uo pipefail

LINE="$1"
IMG="$2"
OUT="$3"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
mkdir -p "$OUT"
SUMMARY="$OUT/summary.txt"
: > "$SUMMARY"
note() { printf '%s\n' "$*" | tee -a "$SUMMARY"; }

KEY="sk-$(python3 -c 'import secrets; print(secrets.token_urlsafe(24))')"
WEBHOOK_SECRET="$(python3 -c 'import secrets; print(secrets.token_hex(32))')"
FAKE_PORT=7000

note "line=$LINE image=$IMG"
note "image_size_bytes=$(docker image inspect -f '{{.Size}}' "$IMG")"
docker image inspect "$IMG" > "$OUT/image-inspect.json"
python3 - "$OUT/image-inspect.json" > "$OUT/image-config.txt" <<'PY'
import json, sys
img = json.load(open(sys.argv[1]))[0]
cfg = img["Config"]
print("Entrypoint:", cfg.get("Entrypoint"))
print("Cmd:", cfg.get("Cmd"))
print("User:", cfg.get("User"))
print("Volumes:", sorted((cfg.get("Volumes") or {}).keys()))
print("ExposedPorts:", sorted((cfg.get("ExposedPorts") or {}).keys()))
print("Labels:")
for k, v in sorted((cfg.get("Labels") or {}).items()):
    print(f"  {k}={v}")
print("Env:")
for e in sorted(cfg.get("Env") or []):
    print("  " + e)
PY
cat "$OUT/image-config.txt" >> "$SUMMARY"

# ---------------------------------------------------------------- static facts
docker run --rm --network none --entrypoint /bin/sh "$IMG" -c '
  echo "--- python"; command -v python3; python3 --version; /opt/hermes/.venv/bin/python --version
  echo "--- which -a"; for b in python3 ffmpeg ffprobe node npm rg chromium uv; do printf "%s: " "$b"; which -a "$b" 2>/dev/null | tr "\n" " "; echo; done
  echo "--- ffmpeg"; ffmpeg -hide_banner -version 2>&1 | head -1; ffprobe -hide_banner -version 2>&1 | head -1
  ffmpeg -hide_banner -buildconf 2>&1 | grep -E -o -- "--enable-(libass|libfreetype|libfontconfig|libfribidi|libharfbuzz|libx264|libmp3lame|libopus|libvpx|libwebp)" | sort -u | tr "\n" " "; echo
  echo "filters=$(ffmpeg -hide_banner -filters 2>/dev/null | wc -l)"
  echo "--- stamps"; for f in /opt/hermes/install-stamp.json /etc/hermes/image-provenance.json /opt/hermes/.hermes_build_sha /opt/hermes/.install_method; do echo "$f:"; cat "$f" 2>/dev/null || echo "(absent)"; done
  echo "--- fonts cjk=$(fc-list 2>/dev/null | grep -i -c -E "cjk|noto sans sc|wqy|droid sans fallback")"
  echo "--- bundled plugins"; ls /opt/hermes/plugins 2>/dev/null | tr "\n" " "; echo
  echo "--- platforms plugins"; ls /opt/hermes/plugins/platforms 2>/dev/null | tr "\n" " "; echo
  echo "--- apex_overlay"; ls /opt/hermes/apex_overlay 2>/dev/null | tr "\n" " "; echo
  echo "--- cont-init.d"; ls /etc/cont-init.d 2>/dev/null | tr "\n" " "; echo
  echo "--- s6 services"; ls /etc/s6-overlay/s6-rc.d 2>/dev/null | tr "\n" " "; echo
  echo "--- du /opt/hermes"; du -sh /opt/hermes 2>/dev/null; du -sh /opt/hermes/.venv /opt/hermes/tools /opt/hermes/uv-cache /opt/hermes/pm-runtime 2>/dev/null
' > "$OUT/static-facts.txt" 2>&1
cat "$OUT/static-facts.txt" >> "$SUMMARY"

docker run --rm --network none --entrypoint /opt/hermes/.venv/bin/python "$IMG" -c '
import importlib.metadata as m
for d in sorted({(x.metadata["Name"] or "").lower() + "==" + x.version for x in m.distributions()}):
    print(d)
' > "$OUT/dists.txt" 2>"$OUT/dists.err"
note "distributions=$(wc -l < "$OUT/dists.txt")"

docker run --rm --network none -w /opt/hermes --entrypoint /opt/hermes/.venv/bin/python "$IMG" -c '
import sys
sys.path.insert(0, "/opt/hermes")
from tools.registry import registry, discover_builtin_tools
discover_builtin_tools()
for name in sorted(registry.get_all_tool_names()):
    try:
        ts = registry.get_toolset_for_tool(name)
    except Exception:
        ts = "?"
    print(f"{name}\t{ts}")
' > "$OUT/tools.txt" 2>"$OUT/tools.err"
note "registered_tools=$(wc -l < "$OUT/tools.txt")"
for t in browser_navigate browser_exec browser_vision vision_analyze text_to_speech clarify cronjob delegate_task; do
  if cut -f1 "$OUT/tools.txt" | grep -qx "$t"; then note "tool $t: present"; else note "tool $t: ABSENT"; fi
done

# ---------------------------------------------------------------- IM plugin version gate
# The bundled feishu / qqbot / weixin platform plugins carry `requires_hermes`.
# The gate reads the install stamp's baseVersion; an all-zero fallback stamp
# reads as "unknown" and passes. If APEX's build script starts writing a stamp
# (p32 seam A6), a wrong baseVersion would silently drop all three IM adapters.
# Run the gate as shipped, with a stamp carrying 1.0.0, and with one carrying
# 0.0.0 (pyproject's version) -- the last must be BLOCKED, or this check can't
# see the failure it is here for.
PIN_LABEL=$(docker image inspect -f '{{index .Config.Labels "org.hermes.fork_revision"}}' "$IMG")
for bv in 1.0.0 0.0.0; do
  printf '{"schemaVersion": 2, "commit": "%s", "distribution": "docker", "source": "ci", "updateMechanism": "external", "baseVersion": "%s", "pmRuntime": "/opt/hermes/pm-runtime"}\n' \
    "$PIN_LABEL" "$bv" > "$RUNNER_TEMP/stamp-$bv.json"
done
gate_check() {
  local label="$1"; shift
  docker run --rm --network none "$@" -w /opt/hermes --entrypoint /opt/hermes/.venv/bin/python "$IMG" -c '
import pathlib, sys
sys.path.insert(0, "/opt/hermes")
try:
    # v1 images ship no PyYAML; utils.fast_safe_load is how v1 itself reads plugin manifests.
    from utils import fast_safe_load
    from hermes_cli.plugins_manifest import requires_hermes_error, running_hermes_version
except Exception as exc:
    print(f"gate_api=absent ({type(exc).__name__})")
    raise SystemExit(0)
print(f"running_version={running_hermes_version()}")
for name in ("feishu", "qqbot", "weixin"):
    manifest = pathlib.Path("/opt/hermes/plugins/platforms") / name / "plugin.yaml"
    if not manifest.is_file():
        print(f"{name}=no-manifest")
        continue
    err = requires_hermes_error(fast_safe_load(manifest.read_text(encoding="utf-8")) or {})
    print(f"{name}=" + ("ok" if err is None else f"BLOCKED ({err})"))
' 2>&1 | sed "s/^/[gate:$label] /" | tee -a "$SUMMARY"
}
gate_check shipped
gate_check stamp-1.0.0 -v "$RUNNER_TEMP/stamp-1.0.0.json:/opt/hermes/install-stamp.json:ro"
gate_check stamp-0.0.0 -v "$RUNNER_TEMP/stamp-0.0.0.json:/opt/hermes/install-stamp.json:ro"

# ---------------------------------------------------------------- fake relay
python3 "$HERE/fake_llm.py" "$FAKE_PORT" "$OUT/fake_llm.jsonl" &
FAKE_PID=$!
trap 'kill $FAKE_PID 2>/dev/null || true' EXIT
sleep 1

write_home() {
  local home="$1"
  sudo rm -rf "$home"
  mkdir -p "$home/cache/opt-data"
  # Structural keys only, mirroring APEX's hermes_profile._write_config layout
  # (model via relay with ${MODEL_API_KEY}, api_server on 8642, the hc-379
  # webhook block on 8644, the api_server platform_toolsets list).
  cat > "$home/config.yaml" <<YAML
# p32 smoke config (structure of the APEX-written config, no APEX prompts)
model:
  default: fake-model
  provider: custom
  base_url: http://host.docker.internal:${FAKE_PORT}/v1
  api_key: "\${MODEL_API_KEY}"

auxiliary:
  vision:
    provider: openai
    model: platform-vision
    base_url: http://host.docker.internal:${FAKE_PORT}/v1
    api_key: "\${MODEL_API_KEY}"
    timeout: 120

platforms:
  api_server:
    enabled: true
    host: 0.0.0.0
    port: 8642
    model_name: hermes-agent
  webhook:
    enabled: true
    extra:
      host: 0.0.0.0
      port: 8644
      routes:
        batch_complete:
          secret: ${WEBHOOK_SECRET}
          events: [batch_complete]
          prompt: "{message}"
          deliver: weixin
          deliver_extra:
            chat_id: "{target.chat_id}"
          deliver_only: true

platform_toolsets:
  api_server:
    - web
    - browser
    - file
    - vision
    - image_gen
    - tts
    - skills
    - memory
    - session_search
    - todo
    - code_execution

display:
  language: zh
  busy_input_mode: queue

approvals:
  mode: "off"
YAML
  sudo chown -R 10000:10000 "$home"
  sudo chmod 0770 "$home"
}

run_scenario() {
  local scen="$1"; shift
  local name="p32-$LINE-$scen"
  local home="$RUNNER_TEMP/home-$LINE-$scen"
  local sdir="$OUT/boot-$scen"
  mkdir -p "$sdir"
  write_home "$home"
  docker rm -f "$name" >/dev/null 2>&1 || true
  # Mirrors create_agent_container: command gateway run, image ENTRYPOINT, caps,
  # no-new-privileges, policy defaults (0.5 CPU, 768 MiB, 256 pids, /tmp tmpfs
  # 256m noexec, shm 1g), host-gateway alias, home + opt-data binds, restart policy.
  docker create --name "$name" --hostname "$name" \
    --cap-drop ALL --cap-add CHOWN --cap-add SETUID --cap-add SETGID --cap-add DAC_OVERRIDE \
    --security-opt no-new-privileges:true \
    --pids-limit 256 --memory 768m --cpus 0.5 --cpu-shares 512 --shm-size 1g \
    --tmpfs /tmp:rw,nosuid,nodev,noexec,size=256m \
    --add-host host.docker.internal:host-gateway \
    "$@" \
    -v "$home:/home/hermes/.hermes" -v "$home/cache/opt-data:/opt/data" \
    -e AGENT_ID=00000000-0000-4000-8000-000000000032 -e AGENT_NAME=p32-smoke -e RUNTIME_MODE=native \
    -e FEISHU_CONNECTION_MODE=websocket -e CONTAINER_ROLE=agent -e FEISHU_DOMAIN=feishu \
    -e MODEL_DEFAULT=fake-model -e MODEL_PROVIDER=custom \
    -e MODEL_BASE_URL="http://host.docker.internal:${FAKE_PORT}/v1" \
    -e HERMES_PLATFORM_API_BASE="http://host.docker.internal:8000/api/v1" \
    -e HERMES_HOME=/home/hermes/.hermes -e HERMES_GATEWAY_BUSY_INPUT_MODE=queue \
    -e XDG_CACHE_HOME=/tmp/agent-cache \
    -e API_SERVER_ENABLED=true -e API_SERVER_HOST=0.0.0.0 -e API_SERVER_PORT=8642 \
    -e API_SERVER_MODEL_NAME=hermes-agent -e GATEWAY_ALLOW_ALL_USERS=true \
    -e MODEL_API_KEY="$KEY" -e API_SERVER_KEY="$KEY" \
    --restart unless-stopped \
    "$IMG" gateway run > "$sdir/create.txt" 2>&1
  local t0; t0=$(date +%s)
  docker start "$name" >/dev/null
  local ip=""; local code="000"; local waited=0
  while [ "$waited" -lt 480 ]; do
    ip=$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$name" 2>/dev/null)
    if [ -n "$ip" ]; then
      code=$(curl -s -o "$sdir/health.json" -w '%{http_code}' --max-time 3 "http://$ip:8642/health" || true)
      [ "$code" = "200" ] && break
    fi
    sleep 2; waited=$(( $(date +%s) - t0 ))
  done
  local secs=$(( $(date +%s) - t0 ))
  note "[$scen] health_code=$code seconds_to_health=$secs ip=$ip"
  echo "$ip" > "$sdir/ip"
  docker exec "$name" ps -eo pid,user,rss,etimes,args > "$sdir/ps.txt" 2>&1 || true
  docker stats --no-stream --format '{{.MemUsage}} cpu={{.CPUPerc}} pids={{.PIDs}}' "$name" > "$sdir/stats-at-health.txt" 2>&1
  note "[$scen] stats_at_health=$(cat "$sdir/stats-at-health.txt")"
  sleep 60
  docker stats --no-stream --format '{{.MemUsage}} cpu={{.CPUPerc}} pids={{.PIDs}}' "$name" > "$sdir/stats-plus60.txt" 2>&1
  note "[$scen] stats_plus60=$(cat "$sdir/stats-plus60.txt")"
  note "[$scen] state=$(docker inspect -f 'running={{.State.Running}} oom={{.State.OOMKilled}} restarts={{.RestartCount}} exit={{.State.ExitCode}}' "$name")"
  curl -s --max-time 5 "http://$ip:8642/health/detailed" -H "Authorization: Bearer $KEY" > "$sdir/health-detailed.json" 2>&1 || true
  docker logs "$name" > "$sdir/docker-logs.txt" 2>&1 || true
  note "[$scen] docker_log_lines=$(wc -l < "$sdir/docker-logs.txt")"
  grep -i -E "default.plugin|default_plugins|ensure|mobile|install|lazy|timed out|timeout|error|traceback|refus|denied|warn" "$sdir/docker-logs.txt" | head -80 > "$sdir/docker-logs-interesting.txt"
  sudo find "$home" -maxdepth 3 -printf '%M %u:%g %s %p\n' 2>/dev/null | sort -k4 > "$sdir/home-tree.txt"
  sudo du -sh "$home" "$home/cache/opt-data" "$home"/* "$home/cache/opt-data"/* 2>/dev/null > "$sdir/home-du.txt"
  note "[$scen] home_du=$(sudo du -sh "$home" 2>/dev/null | cut -f1) opt_data_du=$(sudo du -sh "$home/cache/opt-data" 2>/dev/null | cut -f1)"
  note "[$scen] home_owners=$(sudo find "$home" -printf '%u:%g\n' 2>/dev/null | sort | uniq -c | tr '\n' ' ')"
  note "[$scen] plugin_dirs=$(sudo sh -c "ls -d $home/plugins/* $home/cache/opt-data/plugins/* $home/cache/opt-data/installs/* 2>/dev/null" | sed "s#$home#HOME#g" | tr '\n' ' ')"
  sudo cat "$home/gateway_state.json" > "$sdir/gateway_state.json" 2>/dev/null || true
  sudo cat "$home/config.yaml" > "$sdir/config-after.yaml" 2>/dev/null || true
  sudo sh -c "ls -la $home/logs 2>/dev/null; tail -n 200 $home/logs/agent.log 2>/dev/null" > "$sdir/agent-log-tail.txt" 2>&1 || true
  sudo sh -c "tail -n 120 $home/logs/gateway.log 2>/dev/null; tail -n 120 $home/logs/errors.log 2>/dev/null" > "$sdir/gateway-log-tail.txt" 2>&1 || true
}

# Scenario 1: open network (GitHub reachable, as on GitHub's runners).
run_scenario open
# Scenario 2: GitHub blackholed (connect hangs), closer to the CN server, where
# GitHub is slow or unreachable from containers.
# The plugin catalog lives on hermes-agent.nousresearch.com, which 301s to
# nousresearch.github.io; both are blackholed too (run 48643294443 missed them).
BLOCK_HOSTS=(
  --add-host github.com:10.255.255.1 --add-host api.github.com:10.255.255.1
  --add-host codeload.github.com:10.255.255.1 --add-host raw.githubusercontent.com:10.255.255.1
  --add-host objects.githubusercontent.com:10.255.255.1
  --add-host release-assets.githubusercontent.com:10.255.255.1
  --add-host hermes-agent.nousresearch.com:10.255.255.1 --add-host nousresearch.github.io:10.255.255.1
)
run_scenario ghblock "${BLOCK_HOSTS[@]}"

# ---------------------------------------------------------------- API + webhook on the ghblock container
IP=$(cat "$OUT/boot-ghblock/ip")
API="$OUT/api"
mkdir -p "$API"
for mode in plain stream; do
  stream=false; [ "$mode" = stream ] && stream=true
  t0=$(date +%s%N)
  code=$(curl -s -o "$API/chat-$mode.out" -w '%{http_code}' --max-time 180 \
    -H "Authorization: Bearer $KEY" -H 'Content-Type: application/json' \
    -d "{\"model\":\"hermes-agent\",\"stream\":$stream,\"messages\":[{\"role\":\"user\",\"content\":\"ping\"}]}" \
    "http://$IP:8642/v1/chat/completions" || true)
  ms=$(( ($(date +%s%N) - t0) / 1000000 ))
  got=$(grep -c P32_SMOKE_REPLY_OK "$API/chat-$mode.out" || true)
  note "[api] chat_$mode code=$code ms=$ms reply_seen=$got"
done
code=$(curl -s -o "$API/chat-nokey.out" -w '%{http_code}' --max-time 30 -H 'Content-Type: application/json' \
  -d '{"model":"hermes-agent","messages":[{"role":"user","content":"ping"}]}' "http://$IP:8642/v1/chat/completions" || true)
note "[api] chat_without_key code=$code"
code=$(curl -s -o "$API/models.out" -w '%{http_code}' --max-time 15 -H "Authorization: Bearer $KEY" "http://$IP:8642/v1/models" || true)
note "[api] models code=$code"

python3 - "$OUT/fake_llm.jsonl" "$API/tools-sent-to-model.txt" <<'PY'
import json, sys
rows = [json.loads(l) for l in open(sys.argv[1]) if l.strip()]
chat = [r for r in rows if r.get("path", "").endswith("/chat/completions")]
paths = sorted({(r["method"], r["path"]) for r in rows})
with open(sys.argv[2], "w") as out:
    out.write(f"requests={len(rows)} chat_requests={len(chat)}\n")
    out.write("paths=" + json.dumps(paths) + "\n")
    if chat:
        last = chat[-1]
        out.write(f"n_tools={last['n_tools']}\n")
        out.write("\n".join(last["tool_names"]) + "\n")
print(open(sys.argv[2]).read().splitlines()[0:3])
PY
note "[api] tools_sent_to_model=$(sed -n 3p "$API/tools-sent-to-model.txt")"

WH="$OUT/webhook"
mkdir -p "$WH"
python3 - "$IP" "$WEBHOOK_SECRET" "$WH" <<'PY' | tee -a "$SUMMARY"
import hashlib, hmac, json, sys, time, urllib.request, urllib.error
ip, secret, outdir = sys.argv[1], sys.argv[2].encode(), sys.argv[3]
url = f"http://{ip}:8644/webhooks/batch_complete"
def post(name, headers, body):
    req = urllib.request.Request(url, data=body, headers={"Content-Type": "application/json", **headers}, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=20) as r:
            code, text = r.status, r.read().decode("utf-8", "replace")
    except urllib.error.HTTPError as e:
        code, text = e.code, e.read().decode("utf-8", "replace")
    except Exception as e:  # noqa: BLE001
        code, text = 0, repr(e)
    open(f"{outdir}/{name}.txt", "w").write(f"{code}\n{text[:2000]}\n")
    print(f"[webhook] {name} code={code} body={text[:160]!r}")
def body(i):
    return json.dumps({"event_type": "batch_complete", "message": f"p32 smoke {i}",
                       "target": {"chat_id": "p32-chat"}}, sort_keys=True).encode()
b = body(1)
post("v1_only", {"X-Webhook-Signature": hmac.new(secret, b, hashlib.sha256).hexdigest(),
                 "X-Request-ID": "p32-v1", "X-Hermes-Event": "batch_complete"}, b)
b = body(2); ts = str(int(time.time()))
post("v2", {"X-Webhook-Timestamp": ts,
            "X-Webhook-Signature-V2": hmac.new(secret, f"{ts}.".encode() + b, hashlib.sha256).hexdigest(),
            "X-Request-ID": "p32-v2", "X-Hermes-Event": "batch_complete"}, b)
b = body(3); old = str(int(time.time()) - 301)
post("v2_stale_301s", {"X-Webhook-Timestamp": old,
                       "X-Webhook-Signature-V2": hmac.new(secret, f"{old}.".encode() + b, hashlib.sha256).hexdigest(),
                       "X-Request-ID": "p32-v2-old", "X-Hermes-Event": "batch_complete"}, b)
b = body(4)
post("bad_signature", {"X-Webhook-Signature": "0" * 64, "X-Request-ID": "p32-bad"}, b)
PY

# What the running gateway process actually got (NEW re-points TMPDIR at import
# time only when nobody set it).
gateway_env() {
  local scen="$1"
  docker exec -u hermes "p32-$LINE-$scen" sh -c 'for p in /proc/[0-9]*; do
      if tr "\0" " " < "$p/cmdline" 2>/dev/null | grep -q "gateway run"; then
        echo "pid=${p#/proc/} $(tr "\0" "\n" < "$p/environ" | grep -E "^(TMPDIR|TMP|TEMP|HERMES_DISABLE_LAZY_INSTALLS)=" | tr "\n" " ")"
      fi
    done' > "$OUT/boot-$scen/gateway-env.txt" 2>&1 || true
  note "[$scen] gateway_env=$(head -3 "$OUT/boot-$scen/gateway-env.txt" | tr '\n' ' ')"
}

docker logs "p32-$LINE-ghblock" > "$OUT/boot-ghblock/docker-logs-final.txt" 2>&1 || true
gateway_env ghblock
for c in $(docker ps -aq --filter "name=p32-$LINE-"); do docker rm -f "$c" >/dev/null 2>&1 || true; done

# Scenario 3: the env APEX's _build_env would add for p32 (seams A1, A5, B14),
# with the same blackholed hosts: lazy installs off (default-plugins ensure
# should be SKIPPED), TMPDIR kept on the /tmp tmpfs, boot-time config migration
# skipped (config.yaml must come back byte-identical).
run_scenario apexenv "${BLOCK_HOSTS[@]}" \
  -e HERMES_DISABLE_LAZY_INSTALLS=1 -e TMPDIR=/tmp -e HERMES_SKIP_CONFIG_MIGRATION=1
write_home "$RUNNER_TEMP/home-fresh-config" >/dev/null 2>&1
if sudo cmp -s "$RUNNER_TEMP/home-fresh-config/config.yaml" "$OUT/boot-apexenv/config-after.yaml"; then
  note "[apexenv] config_after_boot=unchanged"
else
  note "[apexenv] config_after_boot=CHANGED"
fi
note "[apexenv] home_dirs=$(sudo sh -c "ls -d $RUNNER_TEMP/home-$LINE-apexenv/installs $RUNNER_TEMP/home-$LINE-apexenv/cache/uv $RUNNER_TEMP/home-$LINE-apexenv/cache/scratch 2>/dev/null" | sed "s#$RUNNER_TEMP/home-$LINE-apexenv#HOME#g" | tr '\n' ' ')"
gateway_env apexenv
for c in $(docker ps -aq --filter "name=p32-$LINE-"); do docker rm -f "$c" >/dev/null 2>&1 || true; done
note "done"
