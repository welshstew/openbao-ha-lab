#!/usr/bin/env bash
# Kubernetes auth for each site, plus what the demo reader needs. Safe to run again.
#
#   auth/setup.sh          both sites
#   auth/setup.sh b        site b only
#
# For each site <s> it:
#   1. applies auth/reviewer.yaml: a service account OpenBao uses to check tokens;
#   2. enables the auth mount kubernetes-<s> and points it at that cluster: its API at the
#      node's address on the lab network (reachable from OpenBao's pods on either site), its
#      CA, and the reviewer's token;
#   3. adds the role "secret-reader": service account secret-reader in namespace demo gets the
#      policy demo-reader.
# Once for the whole cluster: the KV v2 mount "lab", the policy demo-reader (read lab/demo/*),
# and the secret lab/demo/config if it isn't there yet.
#
# It talks to OpenBao through the load balancer as root (secrets/init.json).
set -euo pipefail
cd "$(dirname "$0")/.."

sites=("$@"); [ $# -gt 0 ] || sites=(a b)
node_ip() { [ "$1" = a ] && echo 10.89.60.11 || echo 10.89.60.12; }
kc() { local c=$1; shift; kubectl --kubeconfig "kube/$c/host.yaml" "$@"; }
export BAO_ADDR=http://127.0.0.1:8240
BAO_TOKEN=$(python3 -c 'import json;print(json.load(open("secrets/init.json"))["root_token"])')
export BAO_TOKEN

# api METHOD PATH [JSON-from-stdin]: one OpenBao API call; prints the response body
API_PY=$(cat <<'EOF'
import json, os, sys, urllib.request, urllib.error
method, path = sys.argv[1], sys.argv[2]
data = sys.stdin.read().encode() if method in ("POST", "PUT") else None
req = urllib.request.Request(os.environ["BAO_ADDR"] + "/v1/" + path, data=data, method=method,
                             headers={"X-Vault-Token": os.environ["BAO_TOKEN"]})
try:
    print(urllib.request.urlopen(req, timeout=10).read().decode())
except urllib.error.HTTPError as e:
    if e.code == 404 and method == "GET":
        print("{}")
    else:
        sys.exit(f"{method} {path}: {e.code} {e.read().decode()}")
EOF
)
api() { python3 -c "$API_PY" "$@"; }
js() { python3 -c "import json,sys; print(json.dumps(dict(a.split('=',1) for a in sys.argv[1:])))" "$@"; }

# --- once: the KV mount, the policy and the demo secret
if ! api GET sys/mounts | grep -q '"lab/"'; then
  echo '{"type":"kv","options":{"version":"2"}}' | api POST sys/mounts/lab >/dev/null
  echo "enabled KV v2 at lab/"
fi
python3 -c 'import json; print(json.dumps({"policy": """
path "lab/data/demo/*" { capabilities = ["read"] }
"""}))' | api PUT sys/policies/acl/demo-reader >/dev/null
if [ "$(api GET lab/data/demo/config)" = "{}" ]; then
  sleep 1   # a new mount takes a moment to reach every pod
  echo '{"data":{"message":"hello from openbao","api_key":"lab-not-a-real-key"}}' \
    | api POST lab/data/demo/config >/dev/null
  echo "wrote lab/demo/config"
fi
echo "policy demo-reader: read lab/demo/*"

# --- per site
for c in "${sites[@]}"; do
  kc "$c" apply -f auth/reviewer.yaml >/dev/null
  for i in $(seq 1 30); do
    jwt=$(kc "$c" -n openbao-auth get secret openbao-auth-token -o jsonpath='{.data.token}' | base64 -d)
    [ -n "$jwt" ] && break; sleep 1
  done
  ca=$(kc "$c" -n openbao-auth get secret openbao-auth-token -o jsonpath='{.data.ca\.crt}' | base64 -d)

  mount="kubernetes-$c"
  if ! api GET sys/auth | grep -q "\"$mount/\""; then
    echo '{"type":"kubernetes","description":"site '"$c"'"}' | api POST "sys/auth/$mount" >/dev/null
  fi
  JWT="$jwt" CA="$ca" HOST="https://$(node_ip "$c"):6443" python3 -c '
import json, os
print(json.dumps({"kubernetes_host": os.environ["HOST"], "kubernetes_ca_cert": os.environ["CA"],
                  "token_reviewer_jwt": os.environ["JWT"]}))' | api POST "auth/$mount/config" >/dev/null
  js bound_service_account_names=secret-reader bound_service_account_namespaces=demo \
     token_policies=demo-reader token_ttl=5m token_max_ttl=15m audience= \
    | api POST "auth/$mount/role/secret-reader" >/dev/null
  echo "site $c: auth/$mount -> https://$(node_ip "$c"):6443, role secret-reader (demo/secret-reader -> demo-reader)"
done
