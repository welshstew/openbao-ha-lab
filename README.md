# OpenBao HA lab

One OpenBao cluster spread over two k3s clusters on this Mac, standing in for two sites. Each
site runs three OpenBao pods. All six pods share one Postgres database and one seal key, so
they form a single cluster: one pod is active and holds the lock, and the other five are
standbys. A load balancer in front sends traffic to one site at a time.

```
                     clients ──► HAProxy 127.0.0.1:8240
                                 primary ─┐   └─ backup
           ┌──────────── site a ──────────▼─┐ ┌──────────── site b ────────────┐
           │ k3s-a 10.89.60.11, pods 10.42/16│ │ k3s-b 10.89.60.12, pods 10.44/16│
           │ openbao-0  openbao-1  openbao-2 │◄►│ openbao-0  openbao-1  openbao-2 │
           └────────────────┬────────────────┘ └────────────────┬────────────────┘
                            └──────────► postgres 10.89.60.10 ◄──┘
                                         database bao (data + HA lock)
```

## Use

```sh
./lab.sh up              # start, install on both sites, initialise once (first run: a few minutes)
./lab.sh status          # pods per site, the active pod, where the load balancer points
./lab.sh failover        # kill the active pod, wherever it is, and time the takeover
./lab.sh site down a     # stop site a's k3s outright (a site outage)
./lab.sh site up a       # bring it back
./lab.sh lb b            # send the load balancer to site b (site a becomes its backup)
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

## How it's built

- **One cluster, two sites:** both sites install the same Helm values, with the same Postgres
  URL (Secret `openbao-pg`) and the same static seal key (`secrets/seal.key`, Secret
  `openbao-seal`).
- **Network between the sites:** standbys forward requests to the active pod at the address it
  advertises, so every pod must reach every other.
  - The sites have different pod networks (10.42/16 and 10.44/16). Each k3s container adds a
    route to the other's, through the other node, when it starts (`compose.yaml`,
    `entrypoint`).
  - The pods advertise their pod IP (`server.ha.clusterAddr` in `helm/values.yaml`) instead of
    the chart's cluster-internal DNS name, which the other site can't resolve.
  - That's a flat network, like the one Cilium ClusterMesh or Submariner gives real clusters.
- **Load balancer:** HAProxy (`lb/haproxy.cfg`, written by `lab.sh lb`).
  - It targets each site's NodePort for all three pods (30201). The other site is a `backup`
    server, used only while the primary fails its check.
  - The check is `GET /v1/sys/health?standbyok=true`. Any unsealed pod passes, active or
    standby, because a standby on either site can serve the request.
  - When the primary site recovers, traffic goes back to it.
- **k3s:** two server containers with the same pinned image as Lockstep's k8s profile. Traefik,
  the service load balancer, metrics-server and local storage are off.
- **OpenBao:** the official Helm chart 0.30.8 with OpenBao 2.7.3, three replicas per site,
  `storage "postgresql"` with `ha_enabled`, and Raft off. Helm runs from a pinned container
  image on the lab network, so there's no Helm to install.
  - **Scheduling:** the chart wants each pod on its own node. With one node per site that rule
    is off (`affinity: ""`).

## What it showed (2026-12-03)

- **Writes across sites:** with the active pod on site a, a mount and a write sent to site b's
  pods succeeded (forwarded to the active pod) and read back from site a.
- **Killing the active pod:** a pod on the *other* site took the lock after **17 s**. That's
  mostly the Postgres HA lock running out (about 15 s).
- **Losing a site:** with both the active pod and the load balancer's primary on site b, I
  stopped site b's k3s container outright. Writes through the load balancer:
  - **0–3 s:** worked, then connections failed (`000`) while HAProxy marked site b down;
  - **about 10 s:** a site a standby answered `307`. The old lock hadn't run out yet, and the
    standby couldn't forward to a pod that was gone;
  - **13 s:** writes worked again, with a site a pod active.
- **Recovery:** `site up b` brought site b back. Its pods unsealed themselves and joined as
  standbys, and the load balancer moved back to site b, its primary.
- **Takeaway:** a site loss costs about 10–15 s of writes, set by the lock timeout. Postgres is
  the single point of failure; making it HA is a separate exercise.

## Resources

With everything running: each k3s container is about 600–700 MB, its three OpenBao pods
included. HAProxy is about 80 MB and Postgres about 30 MB. That's about 1.4 GB of the Podman VM
in all.
