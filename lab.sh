#!/usr/bin/env bash
# OpenBao HA lab: one OpenBao cluster, three pods on each of two isolated k3s clusters (sites a
# and b), storage in one Postgres, and a load balancer that follows the active pod's site.
#
#   ./lab.sh up              start everything, install OpenBao on both sites, initialise once
#   ./lab.sh status          pods per site, the active pod, where the load balancer points
#   ./lab.sh failover        kill the active pod (no grace period) and time the takeover
#   ./lab.sh site down a     stop site a's k3s cluster outright (a site outage); "up" brings it back
#   ./lab.sh lb a|b          put site a or b first in the load balancer's list
#   ./lab.sh auth            Kubernetes auth per site (auth/setup.sh)
#   ./lab.sh workload        the demo secret reader on each site (workload/deploy.sh)
#   ./lab.sh logs a          follow site a's reader
#   ./lab.sh bao …           the bao CLI in a pod, as root (token from secrets/init.json)
#   ./lab.sh kubectl a …     kubectl against site a
#   ./lab.sh down            stop (keeps the data)
#   ./lab.sh destroy         stop and delete everything, keys and tokens included
set -euo pipefail
cd "$(dirname "$0")"
export PATH="/opt/podman/bin:$PATH"

CHART_VERSION=0.30.8
HELM_IMG=registry.access.redhat.com/hi/helm:4.3.1@sha256:77c7d9e13c020c31dff315240e4933c8cf5f99ac7e0ade6ea164973b02444923
NET=openbao-ha-lab_lab
LB=http://127.0.0.1:8240

compose() { podman compose "$@"; }
api_port() { [ "$1" = a ] && echo 16443 || echo 26443; }
node_ip() { [ "$1" = a ] && echo 10.89.60.11 || echo 10.89.60.12; }
site_of() { case "$1" in *10.42.*) echo a ;; *10.44.*) echo b ;; *) echo "?" ;; esac; }
kc() { local c=$1; shift; kubectl --kubeconfig "kube/$c/host.yaml" "$@"; }
site_up() { kc "$1" get --raw /readyz --request-timeout=3s >/dev/null 2>&1; }
say() { printf '\033[1m%s\033[0m\n' "$*"; }
leader() { curl -s -m 2 "$LB/v1/sys/leader" | python3 -c 'import json,sys;print(json.load(sys.stdin).get("leader_address",""))' 2>/dev/null || true; }

kubeconfigs() {  # host.yaml (from the Mac) and net.yaml (from containers on the lab network)
  local c=$1 i
  for i in $(seq 1 60); do [ -s "kube/$c/kubeconfig.yaml" ] && break; sleep 2; done
  sed "s#https://127.0.0.1:6443#https://127.0.0.1:$(api_port "$c")#" "kube/$c/kubeconfig.yaml" > "kube/$c/host.yaml"
  sed "s#https://127.0.0.1:6443#https://k3s-$c:6443#" "kube/$c/kubeconfig.yaml" > "kube/$c/net.yaml"
}

chart() {
  local f="helm/openbao-$CHART_VERSION.tgz"
  if [ ! -s "$f" ]; then
    curl -fsSL -o "$f" "https://github.com/openbao/openbao-helm/releases/download/openbao-$CHART_VERSION/openbao-$CHART_VERSION.tgz"
  fi
  local sum; sum=$(shasum -a 256 "$f" | cut -d' ' -f1)
  if [ -s helm/chart.sha256 ]; then
    [ "$sum" = "$(cat helm/chart.sha256)" ] || { echo "chart checksum changed: $f" >&2; exit 1; }
  else
    echo "$sum" > helm/chart.sha256
  fi
}

lb_config() {  # lb/haproxy.cfg with site $1 primary and the other its backup
  local p=$1 c flag
  mkdir -p lb; echo "$p" > lb/primary
  {
    cat <<'EOF'
# Written by lab.sh (./lab.sh lb a|b). Don't edit: it's rewritten.
global
  log stdout format raw local0

defaults
  mode http
  log global
  option httplog
  timeout connect 3s
  timeout client 60s
  timeout server 60s

frontend openbao
  bind :8200
  default_backend sites

# An ordered list: the primary site first, the other as backup. Each site's target is its
# openbao-active NodePort, which only has an endpoint while the active pod is on that site,
# and the check passes only for the active pod (a standby answers 429). So traffic goes to
# whichever site holds the lock, the primary if both somehow pass. Pods never need to reach
# the other site.
backend sites
  option httpchk GET /v1/sys/health
  http-check expect status 200
  default-server inter 2s fall 2 rise 2
EOF
    for c in a b; do
      flag=""; [ "$c" = "$p" ] || flag=" backup"
      echo "  server site-$c $(node_ip "$c"):30200 check$flag"
    done
    cat <<'EOF'

frontend stats
  bind :8404
  stats enable
  stats uri /
  stats refresh 5s
EOF
  } > lb/haproxy.cfg
}

helm_c() {  # helm for site $1, in a container on the lab network
  local c=$1; shift
  podman run --rm --network "$NET" -v "$PWD:/lab:ro,Z" -e KUBECONFIG="/lab/kube/$c/net.yaml" -e HOME=/tmp \
    "$HELM_IMG" "$@"
}

install() {
  local c=$1
  umask 077; mkdir -p secrets
  [ -s secrets/seal.key ] || openssl rand -out secrets/seal.key 32   # one key: both sites' pods share the data
  umask 022
  kc "$c" get ns openbao >/dev/null 2>&1 || kc "$c" create ns openbao >/dev/null
  kc "$c" -n openbao create secret generic openbao-seal --from-file=key=secrets/seal.key \
    --dry-run=client -o yaml | kc "$c" apply -f - >/dev/null
  kc "$c" -n openbao create secret generic openbao-pg \
    --from-literal=url="postgres://bao:bao-lab@10.89.60.10:5432/bao?sslmode=disable" \
    --dry-run=client -o yaml | kc "$c" apply -f - >/dev/null
  helm_c "$c" upgrade --install openbao "/lab/helm/openbao-$CHART_VERSION.tgz" -n openbao \
    -f /lab/helm/values.yaml --wait=hookOnly >/dev/null
  # The chart's StatefulSet updates OnDelete: replace pods still on an old template
  local rev; rev=$(kc "$c" -n openbao get sts openbao -o jsonpath='{.status.updateRevision}')
  kc "$c" -n openbao get pods -l app.kubernetes.io/name=openbao \
    -o jsonpath='{range .items[*]}{.metadata.name} {.metadata.labels.controller-revision-hash}{"\n"}{end}' \
    | awk -v r="$rev" '$2 != r {print $1}' | xargs -r -n1 kubectl --kubeconfig "kube/$c/host.yaml" -n openbao delete pod >/dev/null
  say "site $c: OpenBao installed"
}

initialise() {  # once for the whole cluster, from site $1
  local c=$1 i st
  for i in $(seq 1 90); do
    st=$(kc "$c" -n openbao exec openbao-0 -- bao status -format=json 2>/dev/null || true)
    [ -n "$st" ] && break; sleep 2
  done
  if echo "$st" | grep -q '"initialized": false'; then
    umask 077
    kc "$c" -n openbao exec openbao-0 -- bao operator init -recovery-shares=1 -recovery-threshold=1 -format=json \
      > secrets/init.json
    umask 022
    say "initialised from site $c (root token and recovery key in secrets/init.json)"
  fi
}

ready() {  # all three pods (the chart starts them one after another)
  kc "$1" -n openbao wait --for=jsonpath='{.status.readyReplicas}'=3 sts/openbao --timeout=300s >/dev/null
}

status() {
  local c l
  for c in a b; do
    if ! site_up "$c"; then say "site $c: down"; continue; fi
    say "site $c  (its pods: http://127.0.0.1:$([ "$c" = a ] && echo 8221 || echo 8231))"
    kc "$c" -n openbao get pods -l app.kubernetes.io/name=openbao \
      -o custom-columns='NAME:.metadata.name,PHASE:.status.phase,READY:.status.containerStatuses[0].ready,IP:.status.podIP,ACTIVE:.metadata.labels.openbao-active'
  done
  l=$(leader)
  say "active: ${l:-none answering} (site $(site_of "$l"))"
  curl -s -m 2 "http://127.0.0.1:8404/;csv" | python3 -c '
import csv, sys
rows = [r for r in csv.reader(sys.stdin) if len(r) > 19 and r[0] == "sites" and r[1].startswith("site-")]
for r in rows:
    role = "backup" if r[20] == "1" else "primary"
    print(f"load balancer: {r[1]} {role}, {r[17]}")
' 2>/dev/null || echo "load balancer: not answering"
}

failover() {
  local c pod="" site="" old t new start
  for c in a b; do
    site_up "$c" || continue
    pod=$(kc "$c" -n openbao get pods -l openbao-active=true -o name | head -1)
    [ -n "$pod" ] && { site=$c; break; }
  done
  [ -n "$pod" ] || { echo "no active pod found" >&2; exit 1; }
  old=$(leader)
  say "killing $pod on site $site (leader $old), no grace period"
  start=$(date +%s)
  kc "$site" -n openbao delete "$pod" --grace-period=0 --force >/dev/null 2>&1
  while :; do
    new=$(leader); t=$(( $(date +%s) - start ))
    if [ -n "$new" ] && [ "$new" != "$old" ]; then say "$new (site $(site_of "$new")) is active after ${t}s"; break; fi
    [ "$t" -gt 120 ] && { echo "no new leader after 120s" >&2; exit 1; }
    sleep 1
  done
  status
}

case "${1:-}" in
  up)
    mkdir -p kube/a kube/b
    chart
    [ -s lb/haproxy.cfg ] || lb_config a
    compose up -d --wait
    for c in a b; do kubeconfigs "$c"; done
    install a; initialise a; ready a     # site b's pods find the cluster initialised and unseal
    install b; ready b
    status ;;
  status) status ;;
  failover) failover ;;
  site)
    c=${3:?which site: a or b}
    case "${2:-}" in
      down) say "stopping site $c"; compose stop "k3s-$c" ;;
      up)
        compose start "k3s-$c"
        for i in $(seq 1 60); do site_up "$c" && break; sleep 2; done
        ready "$c" ;;
      *) echo "site down|up a|b" >&2; exit 1 ;;
    esac
    status ;;
  lb)
    c=${2:?which site: a or b}; [ "$c" = a ] || [ "$c" = b ] || { echo "a or b" >&2; exit 1; }
    lb_config "$c"; compose restart lb >/dev/null 2>&1; sleep 3; status ;;
  auth) shift; auth/setup.sh "$@" ;;
  workload) shift; workload/deploy.sh "$@" ;;
  logs) c=${2:?a or b}; kc "$c" -n demo logs -f deploy/secret-reader ;;
  kubectl) c=${2:?a or b}; shift 2; kc "$c" "$@" ;;
  bao)
    shift
    for c in a b; do site_up "$c" && break; done
    tok=$(python3 -c 'import json,sys;print(json.load(open(sys.argv[1]))["root_token"])' secrets/init.json)
    kc "$c" -n openbao exec -i openbao-0 -- env BAO_TOKEN="$tok" BAO_ADDR=http://127.0.0.1:8200 bao "$@" ;;
  down) compose down ;;
  destroy) compose down -v; rm -rf kube secrets lb ;;
  *) sed -n '2,17p' "$0"; exit 1 ;;
esac
