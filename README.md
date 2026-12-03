# OpenBao HA lab

One OpenBao cluster spread over two k3s clusters on this Mac, standing in for two sites whose
pods can't reach each other. Each site runs three OpenBao pods. All six share one Postgres
database and one seal key, so they form a single cluster: one pod is active and holds the
lock, and the other five are standbys. A load balancer in front sends traffic to whichever site
holds the active pod.

```
                       clients ──► HAProxy 127.0.0.1:8240
                    1st: site a ──┐       └── 2nd: site b
       ┌──────────── site a ──────▼──────┐   ┌──────────── site b ──────▼──────┐
       │ k3s-a 10.89.60.11, pods 10.42/16 │ ✕ │ k3s-b 10.89.60.12, pods 10.44/16 │
       │ openbao-0  openbao-1  openbao-2  │   │ openbao-0  openbao-1  openbao-2  │
       └────────────────┬─────────────────┘   └─────────────────┬────────────────┘
                        └──────────► postgres 10.89.60.10 ◄──────┘
                                     database bao (data + HA lock)
```

**Interactive figure:** [a site outage and recovery](https://welshstew.github.io/openbao-ha-lab/figure/site-outage-light.html)
(`docs/figure/`), showing the racks, the Postgres lock and the load balancer through the
timings below. Rebuild with `node docs/figure/build.mjs` (and `--light`); it needs the
[anatomy](https://github.com/wheresryan22/anatomy) skill installed in `.claude/skills/anatomy`.

## Use

```sh
./lab.sh up              # start, install on both sites, initialise once (first run: a few minutes)
./lab.sh status          # pods per site, the active pod, what the load balancer sees
./lab.sh failover        # kill the active pod, wherever it is, and time the takeover
./lab.sh site down a     # stop site a's k3s outright (a site outage)
./lab.sh site up a       # bring it back
./lab.sh lb b            # put site b first in the load balancer's list
./lab.sh auth            # Kubernetes auth for each site (auth/setup.sh)
./lab.sh workload        # the demo secret reader on each site (workload/deploy.sh)
./lab.sh logs a          # follow site a's reader
./lab.sh bao kv list lab # the bao CLI in a pod, as root
./lab.sh kubectl b -n openbao get pods
./lab.sh down            # stop (data kept)
./lab.sh destroy         # delete everything, keys and tokens included
```

| | |
|---|---|
| OpenBao, through the load balancer | http://127.0.0.1:8240 |
| HAProxy stats | http://127.0.0.1:8404 |
| OpenBao, site a's pods only | http://127.0.0.1:8221 |
| OpenBao, site b's pods only | http://127.0.0.1:8231 |
| Kubernetes API | https://127.0.0.1:16443 (`kube/a/host.yaml`), https://127.0.0.1:26443 (`kube/b/host.yaml`) |
| Postgres | `psql postgres://postgres:lab-postgres@127.0.0.1:15432/bao` |

- **Root token and recovery key:** `secrets/init.json`, mode 600 and git-ignored. `up` runs
  `bao operator init` once, on site a's `openbao-0`, and only if the cluster isn't initialised
  yet. Site b's pods find it initialised in Postgres and unseal themselves.
- **Postgres tables:** `openbao_kv_store` and `openbao_ha_locks`. The lock row shows which pod
  is active.
- **A site's own port (`:8221`/`:8231`)** answers properly only while that site holds the
  active pod. Otherwise its standbys answer `307`, redirecting to a pod on the other site
  that's out of reach.

## Kubernetes auth and the demo reader

Each site runs a small workload, `demo/secret-reader`. Every 5 seconds it reads
`lab/demo/config` from OpenBao **through the load balancer** (`BAO_ADDR=http://10.89.60.20:8200`,
HAProxy's address on the lab network) and logs the result. It logs in with its own Kubernetes
service account token, at its own site's auth mount.

```sh
./lab.sh auth        # once, after up (safe to rerun)
./lab.sh workload    # deploy the reader to both sites
./lab.sh logs a      # 20:12:35 site=a logged in at auth/kubernetes-a
                     # 20:12:35 site=a read demo/config: message="hello from openbao"
```

**What `auth/setup.sh` sets up:**

| | Site a | Site b |
|---|---|---|
| Auth mount | `kubernetes-a` | `kubernetes-b` |
| Kubernetes API OpenBao calls | `https://10.89.60.11:6443` | `https://10.89.60.12:6443` |
| Token reviewer | service account `openbao-auth/openbao-auth`, with `system:auth-delegator` and a long-lived token Secret (`auth/reviewer.yaml`) | the same, on site b |
| Role `secret-reader` | service account `secret-reader` in namespace `demo` → policy `demo-reader`, token TTL 5 min | the same |

It also creates, once for the whole cluster, the KV v2 mount `lab`, the policy `demo-reader`
(read `lab/data/demo/*`), and the secret `lab/demo/config`.

**Why a mount per site:**
- Each cluster has its own service account token issuer and CA, so OpenBao needs one auth
  config per cluster. A workload names its site's mount when it logs in.
- OpenBao checks a login by calling that cluster's TokenReview API. That call comes from the
  **active** pod, which may be on the other site. So each mount points at its cluster's API by
  the node's address on the lab network, which both sites' pods can reach, and uses a reviewer
  token of its own. The active pod's own service account token is valid only on its own
  cluster.
- The sites' *pods* still can't reach each other. Only the Kubernetes APIs, Postgres and the
  load balancer are reachable from both.

**To do the same by hand** for another cluster `c`, with the bao CLI pointed at the load
balancer as root:

```sh
kubectl apply -f auth/reviewer.yaml
JWT=$(kubectl -n openbao-auth get secret openbao-auth-token -o jsonpath='{.data.token}' | base64 -d)
kubectl -n openbao-auth get secret openbao-auth-token -o jsonpath='{.data.ca\.crt}' | base64 -d > ca.crt
bao auth enable -path=kubernetes-c kubernetes
bao write auth/kubernetes-c/config kubernetes_host=https://<node address>:6443 \
    kubernetes_ca_cert=@ca.crt token_reviewer_jwt="$JWT"
bao write auth/kubernetes-c/role/secret-reader bound_service_account_names=secret-reader \
    bound_service_account_namespaces=demo token_policies=demo-reader token_ttl=5m
```

**The reader** (`workload/reader.yaml`) uses the OpenBao image for its `bao` CLI:
- It logs in with `bao write auth/kubernetes-<site>/login role=secret-reader jwt=@<service
  account token>` and keeps the OpenBao token.
- It logs in again when a read is refused (`403`), for example once the token has expired.
- On any other failure it logs the reason and tries again 5 seconds later.

## How it's built

- **One cluster, two sites:** both sites install the same Helm values, with the same Postgres
  URL (Secret `openbao-pg`) and the same static seal key (`secrets/seal.key`, Secret
  `openbao-seal`). Postgres decides which pod is active; the pods never talk across sites.
- **Isolation:** the sites have separate pod ranges (10.42/16 and 10.44/16) and nothing routes
  between them.
  - Pods advertise their pod IP (`server.ha.clusterAddr` in `helm/values.yaml`), not the
    chart's DNS name.
  - The pods have the same names on both sites. With the DNS name, `openbao-0.openbao-internal`
    from site a's active pod would lead site b's standbys to their own `openbao-0`.
- **Load balancer:** HAProxy (`lb/haproxy.cfg`, written by `lab.sh`), an ordered list of the
  two sites.
  - Each site's entry is its `openbao-active` NodePort (30200). That has an endpoint only
    while the active pod is on that site, and the check (`GET /v1/sys/health`, expect `200`)
    passes only for the active pod.
  - So at most one site passes, and traffic follows the lock. The order matters only if both
    pass at once.
  - OpenBao has no way to make the lock prefer a site. To move the active pod back to site a,
    run `./lab.sh bao operator step-down` until it lands there.
- **k3s:** two server containers with the same pinned image as Lockstep's k8s profile. Traefik,
  the service load balancer, metrics-server and local storage are off.
- **OpenBao:** the official Helm chart 0.30.8 with OpenBao 2.7.3, three replicas per site,
  `storage "postgresql"` with `ha_enabled`, and Raft off. Helm runs from a pinned container
  image on the lab network, so there's no Helm to install.
  - **Scheduling:** the chart wants each pod on its own node. With one node per site that rule
    is off (`affinity: ""`).

## What it showed (2026-12-03)

Writes through the load balancer, once a second, with the sites isolated:

- **Killing the active pod** (site a): the writes failed from 2 s, with `000` and then
  HAProxy's `503` while no site passed its check. They worked again at **20 s**, with a site b
  pod active.
- **Stopping the whole site** holding the active pod (b): writes worked again at **19 s**,
  with a site a pod active.
- **The readers during a failover** (active pod killed): both sites' readers failed for about
  15 s (`503` from HAProxy), then read again. They didn't need to log in again: OpenBao tokens
  are stored in Postgres, so they outlive the active pod.
- **The readers during a site outage** (site b stopped, holding the active pod): site a's
  reader saw one timeout and one `503`, then read again about 15 s after the outage. Site b's
  reader went down with its site. When site b came back, it logged in again and carried on.
- **Recovery:** `site up b` brought site b back. Its pods unsealed themselves and waited as
  standbys.
- **Takeaways:**
  - Losing the active pod or its site costs about 20 s of writes. That's mostly the Postgres
    HA lock running out (about 15 s), so clients should retry.
  - Postgres is the single point of failure; making it HA is a separate exercise.
- **Earlier, with the sites' pod networks routed to each other** (a flat network, as Cilium
  ClusterMesh or Submariner would give): the load balancer could target any unsealed pod, and
  a site outage cost about 13 s.
  - Without that network, the same setup fails. The site without the active pod passes a
    standby-friendly check, then answers every request with `307`. Hence the active-pod check.

## Resources

With everything running: each k3s container is about 600–700 MB, its three OpenBao pods
included. HAProxy is about 80 MB and Postgres about 30 MB. That's about 1.4 GB of the Podman VM
in all.
