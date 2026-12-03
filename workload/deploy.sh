#!/usr/bin/env bash
# Deploy the demo reader (workload/reader.yaml) to each site. Run auth/setup.sh first.
#
#   workload/deploy.sh      both sites
#   workload/deploy.sh a    site a only
set -euo pipefail
cd "$(dirname "$0")/.."
sites=("$@"); [ $# -gt 0 ] || sites=(a b)
for c in "${sites[@]}"; do
  existed=$(kubectl --kubeconfig "kube/$c/host.yaml" -n demo get deploy secret-reader -o name 2>/dev/null || true)
  sed "s/__SITE__/$c/g" workload/reader.yaml | kubectl --kubeconfig "kube/$c/host.yaml" apply -f - >/dev/null
  # A changed script (ConfigMap) doesn't restart the pod by itself
  [ -z "$existed" ] || kubectl --kubeconfig "kube/$c/host.yaml" -n demo rollout restart deploy/secret-reader >/dev/null
  kubectl --kubeconfig "kube/$c/host.yaml" -n demo rollout status deploy/secret-reader --timeout=120s >/dev/null
  echo "site $c: demo/secret-reader running (./lab.sh logs $c)"
done
