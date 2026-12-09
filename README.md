# Istio for Thatch

A plugin for [Thatch](https://github.com/thatch2000/thatch), the desktop app for
Kubernetes: Istio as you work with it every day, in a perspective of its own,
and in the Kubernetes perspective where your namespaces and workloads are.

It needs Thatch 0.4 or later. Thatch offers it when a cluster serves
`networking.istio.io`, `security.istio.io` or `telemetry.istio.io`.

## What it shows

- **Overview**: the control plane (revisions, versions, trust domain, root
  namespace, outbound policy), the data plane per namespace (mode, pods with a
  proxy, proxy versions), the mTLS posture, what needs attention, and the
  most recent configuration changes with who made them.
- **Validation**, like `istioctl analyze`: routes to hosts or subsets that do
  not exist, VirtualServices that shadow each other, gateways and selectors
  that match nothing, ports without a protocol, sidecars older than istiod,
  STRICT mTLS with clients that have no proxy, policies in dry run, and more.
  Codes `IST0xxx` are `istioctl`'s for the same check; `MESH0xx` are the
  plugin's own. Most findings come with their fix: an action or a flow.
- **Services**: what happens to a request to each service, as a chain:
  routing, destination rule, mTLS, authorization, pods; with the objects
  behind each stage and the findings about them.
- **Traffic graph**: workloads and services, from the configuration (routes
  and their weights, who may call whom by AuthorizationPolicy) and live:
  requests per second, error and denied shares, mTLS or plain text, read
  from the proxies' own statistics twice, a few seconds apart, or from
  Prometheus when the cluster has one. Drawn as SVG, in light and dark.
- **Proxies**: every sidecar with its version, revision, sync state and mTLS
  mode; and per pod its listeners, routes, clusters, endpoints and
  certificates. Secrets are never shown.
- In the **Kubernetes perspective**: a Mesh tab on namespaces, workloads and
  services, a Proxy tab on pods, and mesh columns in their lists.

## What it does

Every change is a guided flow: what happens, a check of what is in the way,
your rights, a dry run on the server with the diff, Apply, and then it
follows what the change did.

| Flow | What it does |
|---|---|
| Join the mesh | labels a namespace for sidecars (or ambient), then restarts its workloads and waits until every pod has its proxy |
| Strict mTLS | sets a namespace's (or the mesh's) PeerAuthentication; lists who would be refused, from the policies and from live plain-text traffic, before you apply it |
| Shift traffic | defines subsets by version, then moves 10 %, half and all of the traffic, with each version's error rate after each step and a roll back |
| Expose a service | an HTTPRoute (Gateway API) or a VirtualService bound to an Istio Gateway, checked against the gateway's listeners |
| Allow access | an ALLOW AuthorizationPolicy, with who would be denied, from live traffic, before it applies; optionally in dry run first |
| Try a fault | a delay, an abort, a timeout or retries for two minutes, put back by itself however the flow ends |
| Switch revision | moves a namespace to another control plane revision, for canary upgrades |

And actions on single objects: *Restart to get the proxy*, *Switch to
PERMISSIVE*, *Switch to STRICT*, *Roll back*, *Remove the fault*, *Enforce
it* or *Switch to dry run* for an AuthorizationPolicy, *Set its ports'
protocols*. Claude sees these actions and flows as tools of Thatch's MCP
server, with their descriptions; Thatch asks you before anything changes.

## What it may do

Its permissions, which Thatch shows before you grant them:

- read Istio's objects, namespaces, services, pods, workloads, the mesh
  config map and the sidecar injector's webhooks;
- create, patch and delete VirtualServices and DestinationRules; create and
  patch PeerAuthentications and AuthorizationPolicies; create HTTPRoutes;
  patch namespaces' labels, services' ports and workloads' pod templates (to
  restart them);
- `GET` on `pods/proxy` and `services/proxy`, to read a proxy's statistics
  (`:15090/stats/prometheus`), its health (`:15020`) and Prometheus. Never
  anything else on a proxy's admin port.

It reads no Secret and writes nothing cluster-wide.

As of Thatch 0.4, the window refuses a plugin's requests below a pod's proxy
subresource (`…/pods/<pod>:15090/proxy/…`), though the backend would allow
them. Until it passes them, the live traffic, the proxies' sync and the
Prometheus source say so and show the configuration instead; everything else
works.

## Building

    npm test
    npm run build

`npm run build` writes `dist/maltej.istio-<version>.thatch`, the same bytes
for the same sources. `thatch-plugin.json` is written by
`npm run manifest` from `scripts/manifest.js`; the tests check they agree.

To try it in Thatch's dev server, start it with
`THATCH_DEV_PLUGINS=../thatch-plugin-istio`.

## License

Apache License 2.0, see [LICENSE](LICENSE).
