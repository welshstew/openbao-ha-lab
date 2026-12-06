# Moving the lab to OpenShift

This keeps the same design as the lab: one OpenBao cluster on two sites, sharing one Postgres
database. Each site is now an OpenShift cluster with a Route, and an external load balancer in
front sends traffic to whichever site holds the active pod. TLS ends at the OpenBao pods
(passthrough Routes).

```
clients ──► openbao.example.com (external LB, TCP :443)
              ├─ 1st: router on site a ─► Route (passthrough) ─► openbao-active ─► pod
              └─ 2nd: router on site b ─► Route (passthrough) ─► openbao-active ─► pod
                                 both sites' pods ──► Postgres (data + HA lock)
```

## The Route is in the chart

The OpenBao Helm chart (0.30.8, pinned in `helm/`) has `templates/server-route.yaml`. It creates
the Route when both `global.openshift` and `server.route.enabled` are `true`. Its defaults are
already what we want:

- `server.route.activeService: true`: in HA mode the Route targets `openbao-active`.
- `server.route.tls.termination: passthrough`.

You only need to set `host`. You don't have to add a Route yourself.

## Steps

### 1. Helm values

`helm/values-openshift.yaml` holds these, used on top of `helm/values.yaml` (the full file also
sets `updateStrategyType: RollingUpdate` and the whole `server.ha.config`). In short:

```yaml
global:
  openshift: true      # turns on the Route; drops the fixed UID/GID so restricted-v2 SCC assigns them
  tlsDisable: false    # probes and the in-pod CLI use https
server:
  service:
    type: ClusterIP    # no NodePorts: traffic comes in through the router
  route:
    enabled: true
    host: openbao.example.com   # the same name on both sites: the name clients use
    # activeService: true and tls.termination: passthrough are the chart defaults
  volumes:
    - name: seal
      secret: {secretName: openbao-seal, defaultMode: 0440}   # group-readable: the UID is random
    - name: tls
      secret: {secretName: openbao-tls, defaultMode: 0440}
  volumeMounts:
    - {name: seal, mountPath: /openbao/seal, readOnly: true}
    - {name: tls, mountPath: /openbao/tls, readOnly: true}
  extraEnvironmentVars:
    BAO_CACERT: /openbao/tls/ca.crt
```

In `server.ha.config`:

```hcl
api_addr = "https://openbao.example.com"

listener "tcp" {
  address         = "[::]:8200"
  cluster_address = "[::]:8201"
  tls_cert_file   = "/openbao/tls/tls.crt"
  tls_key_file    = "/openbao/tls/tls.key"
}
```

Keep `clusterAddr: "https://$(POD_IP):8201"` as it is. The pods still have the same names on
both sites, and they still can't reach each other.

### 2. Certificates for the pods

- Create a Secret `openbao-tls` (`tls.crt`, `tls.key`, `ca.crt`) in namespace `openbao` on each
  site. Use cert-manager per cluster or copy one certificate to both.
- The certificate needs `openbao.example.com` as a SAN. Also add `localhost` and `127.0.0.1` for
  the CLI inside the pod.

### 3. Postgres

- Allow both clusters' pods to reach Postgres: an egress NetworkPolicy, and an EgressIP per site
  if the database has an allow-list.
- Change `sslmode=disable` to `sslmode=verify-full` in the `openbao-pg` Secret, and give the
  pods the database's CA.

### 4. External load balancer

- Run it in TCP mode on :443, so the client's TLS reaches the pod.
- Target each site's router (ingress VIP) on :443, site a first and site b as backup.
- The health check goes through the Route. It must send the SNI, because passthrough Routes are
  chosen by SNI. A site with no active pod has no endpoints, its router answers 503, and the
  check fails.

```
frontend openbao
  mode tcp
  bind :443
  default_backend sites

backend sites
  mode tcp
  option httpchk
  http-check send meth GET uri /v1/sys/health hdr Host openbao.example.com
  http-check expect status 200
  default-server inter 2s fall 2 rise 2 check-ssl check-sni openbao.example.com verify required ca-file /etc/haproxy/openbao-ca.pem
  server site-a <router-a VIP>:443 check
  server site-b <router-b VIP>:443 check backup
```

- Point DNS for `openbao.example.com` at the load balancer.

### 5. Install, one cluster at a time

With Argo CD, see [Installing with Argo CD](#installing-with-argo-cd) below. By hand:

```sh
oc new-project openbao
oc -n openbao create secret generic openbao-seal --from-file=key=secrets/seal.key
oc -n openbao create secret generic openbao-pg --from-literal=url='postgres://…?sslmode=verify-full'
oc -n openbao create secret generic openbao-tls --from-file=tls.crt --from-file=tls.key --from-file=ca.crt
helm upgrade --install openbao helm/openbao-0.30.8.tgz -n openbao \
  -f helm/values.yaml -f helm/values-openshift.yaml
```

Run `bao operator init` once, on site a only, as `lab.sh` does today. Site b's pods find the
cluster already initialised in Postgres and unseal themselves.

### 6. Kubernetes auth (`auth/setup.sh`)

- Set each mount's `kubernetes_host` to that cluster's API, for example
  `https://api.site-a.example.com:6443`.
- Set `kubernetes_ca_cert` to the API server's CA, not the router's.
- The active pod must be able to reach both clusters' APIs, as it does today.
- The reviewer service account and its `system:auth-delegator` binding (`auth/reviewer.yaml`)
  don't change.

### 7. Workloads

- Set `BAO_ADDR=https://openbao.example.com`.
- Mount the CA, from a ConfigMap or OpenShift's injected trust bundle, and set `BAO_CACERT`.

### 8. Before production

- Replace the static seal key with a KMS or transit seal.
- Decide whether the UI (`ui = true`) should be reachable.
- If audit logs must show client IPs, turn on the PROXY protocol on the load balancer and the
  IngressController, and set `proxy_protocol_behavior` on the listener.

## Installing with Argo CD

Each cluster runs its own Argo CD (OpenShift GitOps, namespace `openshift-gitops`) and installs
only onto itself. You apply one root application per cluster, and it creates the rest.

```
openshift/argocd/
  root-site-a.yaml, root-site-b.yaml   the root application; apply one on each cluster by hand
  common/                              the same on both sites
    openbao-config.yaml                  wave 0: namespace, certificate, token reviewer
    openbao.yaml                         wave 1: the chart, with helm/values.yaml + values-openshift.yaml
  site-a/, site-b/                     common/ plus the site's own demo-reader.yaml (wave 2)
openshift/manifests/
  openbao-config/                      Namespace openbao, cert-manager Certificate openbao-tls,
                                       admission policy openbao-protect
  demo-reader/base, site-a, site-b     the reader for OpenShift, with a kustomize overlay per site
```

| Application | Source | What it installs |
|---|---|---|
| `openbao-config` | `openshift/manifests/openbao-config` and `auth/reviewer.yaml` | namespace `openbao`, the pods' certificate, the token reviewer for Kubernetes auth |
| `openbao` | chart `openbao` 0.30.8 from `https://openbao.github.io/openbao-helm`, with values files from this repo | the StatefulSet, Services, and the Route to `openbao-active` |
| `demo-reader` | `openshift/manifests/demo-reader/site-<x>` | the reader, logging in at `auth/kubernetes-<x>` |

**Order on a new cluster:**

1. Install cert-manager and create the ClusterIssuer `openbao-ca` (the name in
   `certificate.yaml`). Use the same CA on both sites.
2. Create the Secrets that aren't in git, in namespace `openbao`: `openbao-seal` and
   `openbao-pg` (step 5's `oc create secret` lines). You can also use External Secrets from a
   store that isn't OpenBao: OpenBao can't hold its own seal key.
3. Let Argo CD manage cluster-scoped objects (Namespaces, the reviewer's ClusterRoleBinding).
   The default OpenShift GitOps instance can't do this until you grant it.
4. `oc apply -f openshift/argocd/root-site-a.yaml` on site a, and the `site-b` one on site b.
5. On the first site only, run `bao operator init` once. The pods stay not ready, and the
   `openbao` application stays Progressing, until the cluster is initialised.
6. Run `auth/setup.sh`'s OpenBao steps through the load balancer, with `kubernetes_host` set to
   each cluster's API. Argo CD doesn't do this: it's OpenBao configuration, not Kubernetes.
   Until then the readers log `login failed` and retry.

**Notes:**

- **Sync waves:** waves order the child applications only if Argo CD reports an Application's
  health, which it doesn't by default. Add the `argoproj.io/Application` health check to the
  Argo CD config, or accept a few failed retries on the first sync.
- **Upgrades:** `helm/values-openshift.yaml` sets `updateStrategyType: RollingUpdate`. Argo CD
  never deletes pods, so with the chart's `OnDelete` a change would never reach them. A
  rolling update can restart the active pod, and a standby takes over, as in `./lab.sh failover`.
- **Fail-back stays manual:** Argo CD doesn't choose the active site. `bao operator step-down`
  is still the way to move it.
- **Chart pinning:** Argo CD fetches the chart from the Helm repository and doesn't check
  `helm/chart.sha256`. Mirror the chart to an OCI registry by digest if that matters.
- **Repo:** the applications point at `https://github.com/welshstew/openbao-ha-lab.git`, branch
  `main`. Change `repoURL` for a fork or the Gitea copy.
- **Placeholders:** replace `openbao.example.com` in `helm/values-openshift.yaml`,
  `certificate.yaml` and the reader's `BAO_ADDR`.

## Protecting the install

**Where the data is:** a site's pods hold no data. Secrets and the lock are in Postgres. So
deleting OpenBao on one cluster takes that site down, and the other site takes the lock within
about 15 s. Two things can't be rebuilt:

- **The seal key** (Secret `openbao-seal`). Without it, the data in Postgres can't be decrypted.
  Keep a copy outside both clusters, for example in your password vault or an HSM, never only
  in OpenBao. Replacing the static seal with a KMS seal moves the key out of the cluster.
- **The Postgres database.** Back it up, as you would any database.

**Three layers stop an accidental delete:**

1. **No cascade from the Applications.** The Applications have no
   `resources-finalizer.argocd.argoproj.io`. So `oc delete application openbao` removes only the
   Application, and OpenBao keeps running. The UI's delete dialog can still choose a cascade,
   which is why layer 2 exists.
2. **`argocd.argoproj.io/sync-options: Delete=false,Prune=false`** is on the objects that
   matter. With it, Argo CD never deletes them: not in a cascade delete, and not when they
   disappear from git.

   | Object | Where the annotation is set |
   |---|---|
   | Applications `openbao`, `openbao-config` (so deleting the root application can't remove them) | `openshift/argocd/common/*.yaml` |
   | Namespace `openbao` (deleting it would delete the seal key Secret) | `openshift/manifests/openbao-config/namespace.yaml` |
   | StatefulSet and Route | `helm/values-openshift.yaml` (`server.statefulSet.annotations`, `server.route.annotations`) |
   | The admission policy below | `protect.yaml` |

   Argo CD shows an object it left behind as orphaned or as needing a prune. It doesn't delete it.
3. **An admission policy** (`openshift/manifests/openbao-config/protect.yaml`, a
   ValidatingAdmissionPolicy; needs OpenShift 4.17 or later). The API server refuses a DELETE
   of these objects from anyone, `oc` users and Argo CD alike, unless the user is in the group
   `openbao-breakglass`:
   - namespace `openbao`
   - Secrets `openbao-seal` and `openbao-pg`
   - StatefulSet and Route `openbao`
   - Applications `openbao-lab`, `openbao-config` and `openbao`

   To delete one on purpose:

   ```sh
   oc adm groups new openbao-breakglass        # once
   oc adm groups add-users openbao-breakglass "$(oc whoami)"
   oc delete …
   oc adm groups remove-users openbao-breakglass "$(oc whoami)"
   ```

   It stops accidents, not a cluster admin who means it: they can delete the policy itself.

**Also worth doing:**

- **Argo CD RBAC:** put the applications in their own AppProject and deny `delete` on it to
  everyone but the platform team. In the `ArgoCD` resource's `spec.rbac.policy`:
  `p, role:developer, applications, delete, openbao/*, deny`.
- **Kubernetes RBAC:** give only the platform team `delete` on `applications.argoproj.io` in
  `openshift-gitops`, and on the `openbao` namespace.
- **Self-heal:** the applications use `selfHeal: true`. If someone deletes an object the policy
  doesn't cover, such as a Service, Argo CD recreates it.

## Why TLS ends at the pod

| | Edge | Reencrypt | Passthrough (chosen) |
|---|---|---|---|
| Who can read tokens and secrets in transit | router and cluster network | router | only OpenBao |
| `cert` auth method (client certificates) | no | no | yes |
| Certificates to manage | router | router and pod | pod |
| External load balancer | HTTP or TCP | HTTP or TCP | TCP, with an SNI health check |
| Client IP in audit logs | yes (`X-Forwarded-For`) | yes | only with the PROXY protocol |

- OpenBao holds the secrets. With edge or reencrypt, every token and secret is decrypted in the
  shared router.
- OpenBao's guidance is end-to-end TLS to its listener.
- Client-certificate auth only works when TLS ends at OpenBao.
- Use reencrypt only if policy requires TLS inspection at the edge. Don't use edge.
