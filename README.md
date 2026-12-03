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

## Use

```sh
./lab.sh up              # start, install on both sites, initialise once (first run: a few minutes)
./lab.sh status          # pods per site, the active pod, what the load balancer sees
./lab.sh failover        # kill the active pod, wherever it is, and time the takeover
./lab.sh site down a     # stop site a's k3s outright (a site outage)
./lab.sh site up a       # bring it back
./lab.sh lb b            # put site b first in the load balancer's list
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
