// The two Apps this product did not define, now that it does.
//
// `rancher-single` is a Rancher server: one node, GitHub login, an address of its own.
// `rancher-share` is a public link in front of one of them, serving a build somebody made in a
// workspace. Both were authored straight into the cluster - one by hand, one by the agents'
// share skill - which meant they existed on the Rancher that happened to have them and nowhere
// else, and an edit to either was an edit to a live object with no copy anywhere.
//
// They are definitions here now, like every other App this extension needs, so installing the
// extension is what puts them on a cluster and a change to one arrives with a version rather
// than with somebody remembering to apply it. See ensureDefaultApp: the App carries the
// fingerprint of the definition that wrote it, so this takes ownership of the copies already
// out there on the first load and leaves existing Installations rendering what they rendered.
//
// The text below is those Apps as they were, to the character, with one change: `rancher-single`
// grew a second Ingress rule carrying a name of its own (`${host}`, filled in by ranchers.ts
// once the node has an address), because a rule with no host is a rule with nothing for the
// certificate controller to certify. See certs.ts.
/* eslint-disable */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

/**
 * The Rancher an instance runs when nobody picks a version.
 *
 * Here rather than in ranchers.ts because this App owns the `image` value and its default has
 * to be the same number the create form starts on; ranchers.ts imports it (nothing in this file
 * imports anything, so there is no cycle to make).
 */
export const DEFAULT_RANCHER_VERSION = 'v2.15.1';

/** A Rancher server of its own: one node, GitHub login, an sslip address. */
export function rancherSingleApp(): Json {
  return {
    apiVersion: 'appsplus.io/v1alpha1',
    kind:       'App',
    metadata:   { name: 'rancher-single' },
    spec:       {
      description: "A Rancher server on one EC2 node, provisioned for it: the quickest Rancher of your own. GitHub login is wired to the same GitHub app the parent uses; reach it at <name>.<node ip>.sslip.io and add that /verify-auth URL to the app's callback list. Not HA: one node, one replica.",
      values:      {
        // No password here (P2's design section 3): Dev makes one for each instance as it creates it
        // (instance-password.mjs) and keeps it in the instance's own Secret rancher-admin. Empty for an
        // instance made by hand, whose Rancher then makes a random bootstrap password of its own.
        adminPassword: "",
        cloudCredentials: "# no cloud credentials selected",
        // The managing Rancher's own GitHub app, read from its AuthConfig at create time (ranchers.ts,
        // managedValues). Empty is an instance with local login only.
        githubClientId: "",
        // Empty, and filled in at create time from the managing Rancher's own GitHub config -
        // see githubSecretValues in ranchers.ts. It used to be the literal secret, committed
        // here: every reader of this repository had an org's OAuth credential, and rotating it
        // silently broke every instance already installed, because nothing compared the two.
        githubClientSecret: "",
        // Whether the instance logs in with GitHub: "false" when the managing Rancher has no GitHub
        // app to share, which leaves the bootstrap admin (adminPassword) as the only login.
        githubAuth: "true",
        // Who made it, as `<login> (github)` or `<user id> (local)`, for a person reading the
        // Installation. Set at create time; an Installation without it predates per-creator admins.
        creator: "",
        // The administrators, from the managing Rancher at create time: the creator, everyone in
        // dev-system/dev-instance-admins and the organizations of the `instanceAdminOrgs` setting.
        // createRancherInstance renders them into these two (instance-admins.mjs).
        // YAML comments rather than empty, because an empty value is an unset one and the install
        // form would ask for it.
        adminPrincipals: "      # nobody else listed",
        adminUsers: "    # nobody else listed",
        // The bearer an agent uses to talk to this instance, generated per instance by the
        // browser that creates it (ranchers.ts, agentBearer) and empty for an instance made by
        // hand - in which case no machine account is created and nothing else changes.
        agentToken: "",
        host: "none",
        image: `rancher/rancher:${ DEFAULT_RANCHER_VERSION }`,
        // `{}` base64, which is an empty and valid docker config: the instance pulls anonymously
        // and this changes nothing. A Prime instance gets a real one at create time only when a
        // SUSE registry login is set (ranchers.ts, primeAuth). The resource is in the bundle either way because Apps Plus
        // substitutes exact `${names}` and has no conditionals - see 25-pull-secret.yaml.
        primeAuth: "e30=",
      },
      valueLabels: {
        adminPassword: "Admin password: made for each instance, kept in its Secret rancher-admin",
        creator: "Who made it",
        host: "Public name this Rancher answers on, so it can be given a certificate; none for the address alone",
        image: "Rancher image",
        primeAuth: "Docker config the image is pulled with, base64; e30= (an empty config) for a community image",
      },
      clusterTemplate: `apiVersion: rke-machine-config.cattle.io/v1
kind: Amazonec2Config
metadata:
  name: \${cluster}-machine
region: \${region}
zone: \${zone}
instanceType: \${instanceType}
rootSize: "\${rootSize}"
# gp3, not the driver's gp2 default: a gp2 volume's baseline is 3 IOPS per GiB, so the 100 GiB
# root these run on gets 300 - and that root carries etcd, which is the one thing on a
# single-node Rancher whose latency everything else waits behind. gp3 is a flat 3000 IOPS and
# 125 MB/s at any size, and is cheaper per GiB than gp2.
volumeType: gp3
securityGroup:
  - rancher-nodes
securityGroupReadonly: true
vpcId: \${vpcId}
subnetId: \${subnetId}
---
apiVersion: provisioning.cattle.io/v1
kind: Cluster
metadata:
  name: \${cluster}
spec:
  cloudCredentialSecretName: \${cloudCredential}
  kubernetesVersion: \${kubernetesVersion}
  rkeConfig:
    machineGlobalConfig:
      cni: \${cni}
    machinePools:
      # One node: this is the single-instance Rancher, for a person or a team that wants a
      # Rancher of their own quickly and does not need it to survive losing a node.
      - name: pool1
        controlPlaneRole: true
        etcdRole: true
        workerRole: true
        quantity: 1
        machineConfigRef:
          kind: Amazonec2Config
          name: \${cluster}-machine
`,
      templates: [
        {
          name:    "10-rbac.yaml",
          content: `# Every resource in this app is pinned to cattle-system rather than taking the installation's namespace.
#
# Rancher only works there. Released anywhere else it comes up, serves pages, and answers
# "API Aggregation not ready" on all of them, because the APIService for v1.ext.cattle.io is
# registered against cattle-system/imperative-api-extension by name. The chart of this app
# refuses to render at all in another namespace; this is the same rule, applied by not
# offering the choice. The installation's target namespace still decides where anything
# unqualified would go - it just no longer decides where Rancher goes.
# Rancher is a controller of the cluster it runs in, and the upstream chart binds it to
# cluster-admin for exactly that reason. Copied rather than narrowed: a Rancher on a smaller
# role fails in ways that look like bugs in Rancher.
# The account is named \`rancher\`, not \`\${install}-rancher\`, and the name is load-bearing.
#
# Rancher's own admission webhook, which Rancher installs into cattle-system once its
# controllers are running, marks the \`cacerts\` setting read-only for everybody except one
# identity, spelled out in its source as system:serviceaccount:cattle-system:rancher. Rancher
# started with --no-cacerts clears that setting on every boot. So a Rancher running under any
# other account starts fine exactly once - before its webhook exists - and every pod after
# that dies on the way up with "failed to setup TLS listener: setting is read only". The first
# rollout is where it shows, as one replica crash-looping while the other two, which predate
# the webhook, carry on. This app is pinned to cattle-system and a cluster holds one Rancher,
# so a per-install name here was buying nothing anyway.
apiVersion: v1
kind: ServiceAccount
metadata:
  name: rancher
  namespace: cattle-system
  labels:
    app: \${install}-rancher
---
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRoleBinding
metadata:
  # Cluster-scoped, so the name carries the installation's - two installations of this app in
  # one cluster must not land on one binding.
  name: \${install}-rancher
  labels:
    app: \${install}-rancher
subjects:
  - kind: ServiceAccount
    name: rancher
    namespace: cattle-system
roleRef:
  kind: ClusterRole
  name: cluster-admin
  apiGroup: rbac.authorization.k8s.io
`,
        },
        {
          name:    "20-bootstrap-secret.yaml",
          content: `# The password the first login uses.
#
# Rancher reads it once, on the first start of a cluster that has no admin yet, and stores a
# hash - so changing this afterwards changes nothing, and the secret is kept only because
# Rancher re-reads it while bootstrapping is still in progress. Quoted, so an instance with no
# password of its own renders an empty string (Rancher then makes one) rather than a null.
apiVersion: v1
kind: Secret
metadata:
  name: \${install}-rancher-bootstrap
  namespace: cattle-system
  labels:
    app: \${install}-rancher
type: Opaque
stringData:
  bootstrapPassword: "\${adminPassword}"
---
# The admin password as Dev reads it back to copy for the person (instance-password.mjs): the
# same value, under the name a Rancher tool's has. Empty for an instance made before passwords
# were its own, which is how Dev knows to offer "Set a new password"; that press sets the new
# one on the instance and then in adminPassword, so this render follows it.
apiVersion: v1
kind: Secret
metadata:
  name: rancher-admin
  namespace: cattle-system
  labels:
    app: \${install}-rancher
type: Opaque
stringData:
  password: "\${adminPassword}"
`,
        },
        {
          name:    "25-pull-secret.yaml",
          content: `# What the server image is pulled with.
#
# Always here, never conditional: Apps Plus renders a bundle by substituting exact \${names} and
# has no way to leave a resource out, so the choice is expressed in the value rather than in
# whether the file exists. \`e30=\` is \`{}\` - a valid, empty docker config - which is what a
# community instance gets, and a kubelet pulling anonymously is unaffected by it.
#
# A Prime instance gets a real config: both SUSE registries refuse an anonymous pull
# (\`www-authenticate: Bearer realm="https://scc.suse.com/api/registry/authorize"\`), so without
# this the pods sit in ImagePullBackOff saying "unauthorized" and nothing else explains why.
apiVersion: v1
kind: Secret
metadata:
  name: \${install}-rancher-pull
  namespace: cattle-system
  labels:
    app: \${install}-rancher
type: kubernetes.io/dockerconfigjson
data:
  .dockerconfigjson: \${primeAuth}
`,
        },
        {
          name:    "30-service.yaml",
          content: `# Three services, and none of them is optional.
#
# The first is what the ingress sends traffic to. The second is how the three replicas find
# each other: CATTLE_PEER_SERVICE names a service, and Rancher reads its endpoints to learn
# the pods it is sharing leadership with. Without it three replicas are three Ranchers.
#
# The THIRD is named plain 'rancher', points at the same pods, and exists for one reader: the
# PARENT's cattle-cluster-agent, running in this same namespace.
#
# That agent asks for cattle-system/rancher on its first Service event
# (pkg/agent/rancher/rancher.go, OnChange). Finding it means "there is already a Rancher here,
# stand down". Not finding it means the agent believes it is the only Rancher in the cluster and
# starts a SECOND, full Rancher server inside its own process - which then dies at startup, and
# logrus.Fatal takes the agent and its remotedialer tunnel down with it.
#
# Every instance this App has ever built did exactly that, from its first minute. Measured in
# the parent's own log across four instances and fifty days: 357 tunnel sessions, 318 of them
# exactly 3 seconds, none longer than 5, every one ending in 'websocket: close 1006', reconnecting
# on the kubelet's 5-minute CrashLoopBackOff cap for ever. One instance did it 1,329 times. That is the
# whole of "the instances are unstable": the management link never held for five seconds, and the
# dashboard reported the 5-minute cycle as a Rancher flapping between ready and installing.
#
# The other two Services cannot do this job: the agent matches the literal name 'rancher', and
# they are named \${install}-rancher - a name CATTLE_PEER_SERVICE, the ingress backends,
# ranchers.ts and rancher-share's upstream all depend on, so they are not renamed. This is a
# third name for the same pods, which is the cheapest thing that makes the agent stand down.
apiVersion: v1
kind: Service
metadata:
  name: \${install}-rancher
  namespace: cattle-system
  labels:
    app: \${install}-rancher
spec:
  type: ClusterIP
  ports:
    - port: 80
      targetPort: 80
      protocol: TCP
      name: http
    - port: 443
      targetPort: 443
      protocol: TCP
      name: https
  selector:
    app: \${install}-rancher
---
apiVersion: v1
kind: Service
metadata:
  name: \${install}-rancher-internal
  namespace: cattle-system
  labels:
    app: \${install}-rancher
spec:
  type: ClusterIP
  ports:
    - port: 443
      targetPort: 444
      protocol: TCP
      name: https-internal
  selector:
    app: \${install}-rancher
---
# The one the parent's agent looks for. Same pods, plain name. See the note at the top.
apiVersion: v1
kind: Service
metadata:
  name: rancher
  namespace: cattle-system
  labels:
    app: \${install}-rancher
spec:
  type: ClusterIP
  ports:
    - port: 80
      targetPort: 80
      protocol: TCP
      name: http
    - port: 443
      targetPort: 443
      protocol: TCP
      name: https
  selector:
    app: \${install}-rancher
`,
        },
        {
          name:    "40-deployment.yaml",
          content: `# Rancher itself: one replica, on the one node.
#
# The anti-affinity is \`required\`, not \`preferred\`, and that is the whole of what makes this an
# HA install rather than three pods that might all be on one machine. It is also what makes the
# app refuse a cluster smaller than three nodes: with fewer, the spare replicas have nowhere to
# go and stay Pending.
#
# The chart of this app checks the node count up front and says so in a sentence. There is no
# equivalent here on purpose. Fleet owns every resource in a bundle and watches it for drift,
# so a check Job is a resource that has to exist for ever: leave it and its pod template is
# immutable, so changing the image is an update Fleet cannot apply; give it a TTL and Fleet
# reports the installation as modified the moment it cleans itself up. A Helm hook is outside
# the release, which is why the chart can have one and this cannot.
apiVersion: apps/v1
kind: Deployment
metadata:
  name: \${install}-rancher
  namespace: cattle-system
  labels:
    app: \${install}-rancher
spec:
  replicas: 1
  selector:
    matchLabels:
      app: \${install}-rancher
  # No surge, because there is nowhere for a surge pod to go.
  #
  # The anti-affinity below is \`required\` on hostname and there are as many replicas as nodes,
  # so during a rollout a fourth pod has no node it is allowed on and sits Pending for ever -
  # and with it the rollout, which is what "ReplicaSet has timed out progressing" on an
  # otherwise healthy install turns out to mean. Taking one down and then bringing one up is
  # the only order that fits, and it costs nothing here: two replicas stay up throughout.
  strategy:
    type: RollingUpdate
    rollingUpdate:
      maxSurge: 0
      maxUnavailable: 1
  template:
    metadata:
      labels:
        app: \${install}-rancher
    spec:
      serviceAccountName: rancher
      # Named whatever the image is from. A kubelet that finds no credentials for the registry
      # in it falls through to an anonymous pull, so this is inert for a community image rather
      # than a second thing to keep in step with the first.
      imagePullSecrets:
        - name: \${install}-rancher-pull
      affinity:
        podAntiAffinity:
          requiredDuringSchedulingIgnoredDuringExecution:
            - labelSelector:
                matchExpressions:
                  - key: app
                    operator: In
                    values:
                      - \${install}-rancher
              topologyKey: kubernetes.io/hostname
      containers:
        - name: rancher
          image: \${image}
          imagePullPolicy: IfNotPresent
          ports:
            - containerPort: 80
              protocol: TCP
            - containerPort: 443
              protocol: TCP
            - containerPort: 444
              protocol: TCP
            - containerPort: 6666
              protocol: TCP
          args:
            # TLS is terminated by the ingress controller in front of this, so Rancher does not
            # serve a CA of its own and does not need its certificates cleared for one.
            - --no-cacerts
            - --http-listen-port=80
            - --https-listen-port=443
            # Not a choice: the flag has been deprecated since Rancher 2.5 and the server
            # refuses to start with it off. So this Rancher adopts the cluster it runs on as
            # its \`local\` cluster, and installs its own webhook, Fleet and provisioning
            # controllers into cattle-system there.
            #
            # Which is why this app wants a cluster of its own: two Ranchers reconciling one
            # cattle-system is a fight nobody planned.
            #
            # It is NOT, however, what was happening here. This comment used to say the second
            # Rancher takes fleet-agent over and "the first one loses the cluster", and that was
            # read as explaining the parent's disconnected agent. Measured instead: a day after
            # install, an instance's fleet-agent is still owned by the parent and still reporting, and
            # the parent's agent had already been crash-looping for 42 seconds before this app's
            # bundle even existed. The agent was dying for its own reason - see the Service note
            # in 30-service.yaml - and this sentence was the alibi.
            - --add-local=true
          env:
            # What makes this a fully featured Rancher rather than a single-cluster one.
            #
            # These are read ONCE, on the first start of a Rancher whose cluster has no Feature
            # objects yet: that is when Rancher creates them and writes what it was told as
            # each one's default. After that the objects exist, and changing this value does
            # nothing at all - the pod restarts with a new string and every flag keeps the
            # default it was born with.
            #
            # That is not a theory. An instance made on 22 September, nine days before this
            # line first shipped, first booted with no flags at all and took Rancher's own
            # defaults, where multi-cluster-management and fleet are false. The App later
            # gained this value, its pod restarted with it, and the flags stayed false: it has
            # had no Cluster Management since, which is the fault that was being chased. A
            # fresh instance made from the same App and the same image gets all three.
            #
            # So for an existing instance the environment is not the lever; the Feature object
            # is. The sidecar below sets spec.value on any flag that did not take and restarts
            # Rancher once, which is the only way to turn one of these on after the fact.
            #
            # "provisioningv2" was in this list and is not a feature this Rancher has (it knows
            # thirty; that is not one). It is dropped because naming something that does not
            # exist is wrong, not because it was the cause - an instance rendered with it in
            # the string still came up with all three flags on.
            - name: CATTLE_FEATURES
              value: multi-cluster-management=true,fleet=true,rke2=true
            - name: CATTLE_NAMESPACE
              value: cattle-system
            - name: CATTLE_PEER_SERVICE
              value: \${install}-rancher
            - name: CATTLE_BOOTSTRAP_PASSWORD
              valueFrom:
                secretKeyRef:
                  name: \${install}-rancher-bootstrap
                  key: bootstrapPassword
            - name: IMPERATIVE_API_DIRECT
              value: "true"
            - name: IMPERATIVE_API_APP_SELECTOR
              value: \${install}-rancher
            # Skip the first-run wizard, and do it through the environment rather than by
            # writing the Setting object.
            #
            # Rancher ships with first-login=true, and while it is true every successful login -
            # GitHub included - is sent to the setup page, which wants the local admin's bootstrap
            # password and a new one to replace it. A GitHub user has neither, so the page hands
            # them back to the login screen, which greets them as a first-time visitor, and
            # round it goes.
            #
            # Any setting can be given as CATTLE_<NAME>, and one given that way is marked
            # \`source: env\`: Rancher treats it as authoritative and its own webhook refuses to
            # let anything else change it. That is exactly the shape wanted here. The
            # alternative - declaring the Setting object in this bundle - does not land: Rancher
            # creates and manages that object itself, Helm records the release as deployed, and
            # the live object comes out the other side unchanged and un-owned, with Fleet
            # reporting it "not owned by us" indefinitely. The environment is the channel Rancher
            # actually listens on for this.
            #
            # eula-agreed is left alone: the Rancher these apps are managed from has it empty and
            # logs in fine.
            #
            # server-url is NOT set here, and the reason is ordering rather than principle. It
            # was once left out on the grounds that an instance manages no downstream clusters,
            # which turned out to be false the first time somebody made one from an instance:
            # without it, a cluster provisioned here hands its agents no address to call home to
            # and hangs for ever, which is what "cluster management does not work" looks like.
            # Its value is this instance's own hostname, which carries a node IP nobody knows at
            # template time - so it is set by the sidecar below, which runs after the address is
            # known and re-checks it hourly. Setting it from the environment would mean writing
            # "https://none" on the first render and correcting it later, and a wrong
            # server-url that Rancher marks authoritative (source: env) is worse than none.
            - name: CATTLE_FIRST_LOGIN
              value: "false"
          startupProbe:
            httpGet:
              path: /healthz
              port: 80
            timeoutSeconds: 5
            periodSeconds: 10
            failureThreshold: 30
          livenessProbe:
            httpGet:
              path: /healthz
              port: 80
            timeoutSeconds: 5
            periodSeconds: 30
            failureThreshold: 5
          readinessProbe:
            httpGet:
              path: /healthz
              port: 80
            timeoutSeconds: 5
            periodSeconds: 30
            failureThreshold: 5
        # GitHub login and the admins, applied once this Rancher has installed its CRDs: see
        # 70-admins.yaml for why they cannot be resources of the bundle.
        - name: bootstrap-auth
          image: \${image}
          imagePullPolicy: IfNotPresent
          command:
            - /bin/sh
            - -c
            - |
              # The Rancher these apps are managed from installed system-upgrade-controller
              # on this cluster while provisioning it, as Helm release
              # mcc-\${install}-managed-system-upgrade-controller, and then let go of it. This
              # Rancher installs the same chart into its local cluster as release
              # system-upgrade-controller; Helm refuses to adopt objects another release name
              # owns, so without this it fails and retries every half minute, a helm-operation
              # pod each time, until the node is full. Handing the objects over is what lets
              # the first install here succeed.
              handover() { for kind in deployment serviceaccount configmap clusterrolebinding; do for n in $(kubectl get $kind -n cattle-system -o jsonpath='{range .items[?(@.metadata.annotations.meta\\.helm\\.sh/release-name=="mcc-\${install}-managed-system-upgrade-controller")]}{.metadata.name}{" "}{end}' 2>/dev/null); do kubectl annotate $kind -n cattle-system $n meta.helm.sh/release-name=system-upgrade-controller --overwrite; done; done; }
              handover || true
              # The address this Rancher tells everything else to reach it on.
              #
              # Every agent of every cluster provisioned from here is handed server-url and
              # calls home to it; empty, they have nowhere to go, and the cluster sits in
              # Provisioning until somebody gives up on it. It cannot be an env var on the
              # container above because its value is this instance's own hostname, which
              # carries the node's IP and is therefore unknown until after the node exists -
              # the first render would write "https://none", and a wrong server-url set from
              # the environment is one Rancher marks authoritative and refuses to correct.
              #
              # So: here, where it can be skipped until the host is real, and re-checked on
              # the hourly pass so that the first render after the address lands fixes it.
              # Rancher creates the Setting itself at startup, so this patches rather than
              # creates: a kubectl create racing Rancher's own would make this the second
              # owner of an object Rancher manages, which is the mistake 70-admins.yaml
              # describes. A patch that fails because the Setting is not there yet is a
              # "return 1", and the caller waits.
              server_url() {
                [ -n "\${host}" ] && [ "\${host}" != none ] || return 0
                want="https://\${host}"
                have=$(kubectl get setting server-url -o jsonpath='{.value}' 2>/dev/null) || return 1
                [ "$have" = "$want" ] && return 0
                echo "setting server-url to $want"
                # Single quotes around the JSON and the value spliced in: an escaped double
                # quote inside this template survives into the YAML as a plain one, which left
                # the shell reading {value:https://...} - not JSON, refused by the apiserver,
                # and refused quietly because this redirects its output.
                kubectl patch setting server-url --type=merge -p '{"value":"'"$want"'"}' >/dev/null 2>&1
              }
              # Did the feature flags actually take?
              #
              # A backstop, not the mechanism: CATTLE_FEATURES above is what sets them, and
              # this is here because the way that fails is silent. One unknown name in the
              # string discards all of it, every flag drops to its built-in default, and the
              # only visible symptom is a Rancher that quietly has no Cluster Management - an
              # instance ran that way for weeks.
              #
              # So each wanted flag is read back, and one that did not take is set on the
              # Feature itself, which Rancher reads at boot and which no string can discard.
              # These flags are not dynamic, so a patch only takes effect on the next start:
              # the restart is done once and recorded in a ConfigMap of this script own, so a
              # flag that refuses to stick cannot turn this into a restart loop.
              features() {
                patched=
                for f in multi-cluster-management fleet rke2; do
                  on=$(kubectl get feature "$f" -o jsonpath='{.spec.value}' 2>/dev/null)
                  [ "$on" = true ] && continue
                  [ -z "$on" ] && [ "$(kubectl get feature "$f" -o jsonpath='{.status.default}' 2>/dev/null)" = true ] && continue
                  echo "feature $f is not on; setting it"
                  kubectl patch feature "$f" --type=merge -p '{"spec":{"value":true}}' >/dev/null 2>&1 && patched=yes
                done
                [ -n "$patched" ] || return 0
                kubectl get configmap \${install}-rancher-features >/dev/null 2>&1 && {
                  echo "features were patched again after a restart; leaving it to a person"
                  return 0
                }
                kubectl create configmap \${install}-rancher-features --from-literal=restarted="$(date -u +%FT%TZ)" >/dev/null 2>&1 || true
                echo "restarting Rancher once so the flags take"
                kubectl rollout restart deployment/\${install}-rancher >/dev/null 2>&1 || true
              }
              echo "waiting for Rancher's CRDs"
              until kubectl get crd authconfigs.management.cattle.io users.management.cattle.io globalrolebindings.management.cattle.io >/dev/null 2>&1; do sleep 15; done
              echo "waiting to set server-url"
              until server_url; do sleep 15; done
              features || true
              echo "waiting for Rancher to create the github AuthConfig"
              until kubectl get authconfig github >/dev/null 2>&1; do sleep 10; done
              # The machine account only when one was asked for: an instance created by hand
              # carries no agentToken, and an empty 'token:' would be a credential anybody could
              # guess. Applied with the rest, retried with the rest.
              agent_files=""
              grep -q 'token: .\+' /bootstrap/agent.yaml 2>/dev/null && agent_files="-f /bootstrap/agent.yaml"

              until kubectl apply -f /bootstrap/authconfig.yaml -f /bootstrap/admins.yaml $agent_files; do echo "not yet, retrying"; sleep 15; done

              # Say whether that credential actually works, because nothing else can.
              #
              # The bearer is declared rather than issued, which is only valid while token
              # hashing is off - and a Rancher that turns it on, or a schema that moves, would
              # leave agents with a credential that silently 401s. So the pod asks Rancher about
              # itself, as the agent would, and records the answer where the browser can read it
              # without a credential of its own. One line, once, at the end of the bootstrap.
              agent_check() {
                [ -n "$agent_files" ] || return 0
                secret=$(sed -n 's/^    token: //p' /bootstrap/agent.yaml | tail -1)
                [ -n "$secret" ] || return 0
                code=$(curl -sk -o /dev/null -w '%{http_code}' --max-time 20 \
                  -H "Authorization: Bearer dev-agent:$secret" \
                  "https://localhost/v3/users?me=true" 2>/dev/null)
                kubectl create configmap \${install}-rancher-agent-token -n cattle-system \
                  --from-literal=checked="$(date -u +%FT%TZ)" --from-literal=status="$code" \
                  --dry-run=client -o yaml 2>/dev/null | kubectl apply -f - >/dev/null 2>&1 || true
                [ "$code" = 200 ] && echo "[agent] the machine token works" || echo "[agent] the machine token answered $code"
              }

              agent_check || true
              echo "github login and admins configured"
              while true; do sleep 3600; handover >/dev/null 2>&1 || true; server_url >/dev/null 2>&1 || true; features >/dev/null 2>&1 || true; kubectl apply -f /bootstrap/authconfig.yaml -f /bootstrap/admins.yaml $agent_files >/dev/null 2>&1 || true; agent_check >/dev/null 2>&1 || true; done
          volumeMounts:
            - name: bootstrap-auth
              mountPath: /bootstrap
              readOnly: true
      volumes:
        - name: bootstrap-auth
          configMap:
            name: \${install}-rancher-bootstrap-auth
`,
        },
        {
          name:    "50-ingress.yaml",
          content: `# How the browser gets in: by address, and by a name of its own once there is one.
#
# The second rule carries no host, so it matches every request that reaches the ingress controller -
# which means the public IP of any of the three nodes is a working address for this Rancher,
# with no DNS to arrange first. The controller answers 443 with its own self-signed
# certificate, so the browser warns once and the session is still TLS: Rancher sets secure
# cookies, and over plain HTTP the login would not stick.
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: \${install}-rancher
  namespace: cattle-system
  labels:
    app: \${install}-rancher
  annotations:
    # Rancher's own numbers. The long read timeout is what keeps its websockets - the shell,
    # log tailing, every live-updating page - from being cut at the proxy after a minute.
    nginx.ingress.kubernetes.io/proxy-connect-timeout: "30"
    nginx.ingress.kubernetes.io/proxy-read-timeout: "1800"
    nginx.ingress.kubernetes.io/proxy-send-timeout: "1800"
    nginx.ingress.kubernetes.io/proxy-body-size: "0"
spec:
  ingressClassName: traefik
  rules:
    # The same service under a name of its own, so there is something to put on a certificate.
    # \`none\` until the browser knows the node's address (see ranchers.ts, ensureRancherHosts);
    # a rule for the literal host "none" matches nothing, which is the state this starts in.
    # TLS is not declared here: the cluster's certificate controller adds it when it has a
    # certificate for this name, and an Ingress naming a Secret that does not exist yet is an
    # error in that controller's log every few seconds.
    - host: \${host}
      http:
        paths:
          - path: /
            pathType: Prefix
            backend:
              service:
                name: \${install}-rancher
                port:
                  number: 80
    - http:
        paths:
          - path: /
            pathType: Prefix
            backend:
              service:
                name: \${install}-rancher
                port:
                  number: 80
`,
        },
        {
          name:    "60-github-auth.yaml",
          content: `# GitHub login on this instance, against the same GitHub app the parent Rancher uses.
#
# Sharing one app across instances turns on a detail of how Rancher asks for the redirect.
# The server publishes only \`https://github.com/login/oauth/authorize?client_id=...\`; it is the
# dashboard that appends \`redirect_uri\`, and it builds that from \`window.location.origin\` -
# the host in the address bar - not from server-url. So each instance sends GitHub its own
# hostname, and GitHub checks that against the callback URLs registered on the app.
#
# A classic OAuth app has exactly one callback URL and matches on host, so it cannot serve two
# instances at once. A GitHub app takes up to ten. That is the arrangement this expects: reach
# an instance at \`<install>.dev-extension.<node ip>.sslip.io\` - sslip.io resolves any name with
# an IP embedded in it, so the prefix is free - which the host-less ingress next door already
# serves because sslip.io resolves the name straight back to the node, and add that one URL to
# the app's callback list. Ten instances can be logged into at a time; the eleventh needs a
# slot freed.
#
# All three values are defaulted from whatever the Rancher these apps are managed from already
# has configured - its client id, its client secret, and the GitHub user in its allowed
# principals - so an installation supplies nothing and the instance comes up sharing the app.
#
# The secret is a copy, not a reference, because nothing here can keep it as one. Fleet's
# \`helm.valuesFrom\` does take a secretKeyRef, but the agent resolves it against the cluster it
# is deploying to, which is the cluster that does not have the secret yet; and a bundle's
# resources are literal content by the time they leave. So it is written out - and it was
# already being written into every AppInstance, Bundle and Content on the way down, all of
# which are admin-only, which is why keeping one copy here is not a wider exposure than typing
# it in each time was.
#
# Rotating the GitHub app's secret therefore means updating this default too. Nothing detects
# that: the instances keep the secret they were installed with, and a login stops working.
apiVersion: v1
kind: Namespace
metadata:
  name: cattle-global-data
  annotations:
    # Adopted, not created - so it must survive an uninstall.
    #
    # The bundle takes ownership of objects Rancher made itself, which is what lets this app
    # configure the AuthConfig at all. The cost is that Helm would then delete them on the way
    # out, and cattle-global-data is where that Rancher keeps its global roles and settings.
    # This annotation is Helm's own opt-out and is the whole of what stops an uninstall taking
    # the instance's global data with it. The client-secret Secret below carries no such
    # annotation: that one really is ours, and removing it is right.
    helm.sh/resource-policy: keep
---
# Rancher does not keep the client secret in the AuthConfig. It writes it here and leaves the
# string \`cattle-global-data:githubconfig-clientsecret\` behind as a pointer, which is the form
# the AuthConfig in 70-admins.yaml's ConfigMap uses.
apiVersion: v1
kind: Secret
metadata:
  name: githubconfig-clientsecret
  namespace: cattle-global-data
type: Opaque
stringData:
  clientsecret: \${githubClientSecret}
`,
        },
        {
          name:    "65-cloud-credentials.yaml",
          content: `# Cloud credentials copied from the managing Rancher so this instance can provision clusters on
# the same clouds. Which credentials arrive is chosen in the Dev extension's Settings (an
# annotation on each credential), and createRancherInstance fills the cloudCredentials value at
# provision time; the default below means none were chosen. cattle-global-data is created
# (adopted, resource-policy keep) by 60-github-auth.yaml.
\${cloudCredentials}
`,
        },
        {
          name:    "70-admins.yaml",
          content: `# The GitHub accounts that are administrators of this instance.
#
# Rancher gives a user created by an auth provider the \`user\` global role, which is enough to
# log in and see nothing. Without something here, the first GitHub login lands on an empty
# dashboard or bounces straight back to the login screen, which is what it looks like when it
# happens to you.
#
# The trick that makes this declarable is that Rancher's name for an auth-provider user is not
# random. It is derived from the principal:
#
#     u- + base32(sha256("github_user://<id>"))[:10], lowercased
#
# so the User object can be written before anybody has ever logged in, and the login finds it
# instead of making a second one. The GlobalRoleBinding next to it can then name that user
# directly. Who they are - the person who created this instance, everyone in
# dev-system/dev-instance-admins on the managing Rancher, and the organizations its
# instanceAdminOrgs setting names - is rendered into the adminPrincipals and adminUsers values
# below: the allow-list entry decides who may log in at all, and an admin who is not on it cannot
# get far enough to use the binding. With none of them, only the bootstrap admin can log in.
#
# The label Rancher puts on the users it creates itself is an index and is deliberately not
# reproduced: this Rancher's own admin carries a GitHub principal without one and resolves by
# principalIds alone, so the index is an optimisation rather than the lookup.
#
# Why these are a ConfigMap and a sidecar rather than resources of this bundle: they are
# Rancher's own kinds (management.cattle.io/v3), whose CRDs exist only once the Rancher in
# 40-deployment.yaml has started and installed them. A Fleet bundle is one Helm release, and
# Helm builds every object before it applies any, so a bundle carrying these on a fresh
# cluster fails at "no matches for kind GlobalRoleBinding" with nothing applied - Rancher
# included - and stays there. So the bundle carries them as text, and a second container in
# Rancher's own pod (same image; it has kubectl, and the pod's account is cluster-admin) waits
# for the CRDs and applies them, then re-applies hourly so what is declared here is what holds.
apiVersion: v1
kind: ConfigMap
metadata:
  name: \${install}-rancher-bootstrap-auth
  namespace: cattle-system
data:
  authconfig.yaml: |
    apiVersion: management.cattle.io/v3
    kind: AuthConfig
    metadata:
      name: github
      annotations:
        helm.sh/resource-policy: keep
    type: githubConfig
    enabled: \${githubAuth}
    accessMode: restricted
    allowedPrincipalIds:
\${adminPrincipals}
    clientId: \${githubClientId}
    clientSecret: cattle-global-data:githubconfig-clientsecret
    hostname: github.com
    tls: true
  # The account agents use to talk to this Rancher, and the only credential for it that exists.
  #
  # A person signs in through GitHub; an agent cannot. It has no browser, no GitHub session and
  # no way to answer an OAuth round trip - so before this, an agent could reach an instance's
  # port and nothing else: no API, no kubectl through Rancher, no way to see what it had just
  # provisioned. The product made Ranchers that only humans could use.
  #
  # So: a local machine user, bound to admin, with a token whose secret the creating browser
  # chose ('agentToken', carried in spec.values beside adminPassword and the cloud credentials,
  # which are admin-only for the same reason). The bearer is '<token name>:<secret>', which is
  # Rancher's own format, and the browser therefore knows it without reading anything back.
  #
  # Why it is here and not a resource of the bundle: these are management.cattle.io kinds, whose
  # CRDs do not exist until the Rancher in 40-deployment.yaml has started. Helm builds every
  # object in a release before it applies any, so a bundle carrying them fails at "no matches for
  # kind User" with nothing applied - Rancher included. 70-admins.yaml learned that first; this
  # rides the same sidecar.
  #
  # 'ttl: 0' is Rancher's "does not expire", and that is deliberate: an agent's credential that
  # dies silently is the failure this product already has with the human token in the agent pod.
  # It is revoked by deleting the instance, which is how instances end here.
  agent.yaml: |
    apiVersion: management.cattle.io/v3
    kind: User
    metadata:
      name: u-dev-agent
    displayName: dev-extension agents
    description: Machine account for the agents this Rancher was made by. Not a person.
    principalIds:
      - local://u-dev-agent
    ---
    apiVersion: management.cattle.io/v3
    kind: GlobalRoleBinding
    metadata:
      name: grb-admin-u-dev-agent
    globalRoleName: admin
    userName: u-dev-agent
    ---
    apiVersion: management.cattle.io/v3
    kind: Token
    metadata:
      name: dev-agent
    authProvider: local
    userId: u-dev-agent
    isDerived: true
    ttl: 0
    description: dev-extension agents
    token: \${agentToken}
  admins.yaml: |
\${adminUsers}
`,
        },
        {
          name:    "80-lease-policy.yaml",
          content: `# Who is allowed to be this cluster's Rancher.
#
# A Rancher server elects a leader on the lease kube-system/cattle-controllers and runs its
# management controllers - the ones that create the built-in global roles, honour role
# bindings, and reconcile auth - only on the replica that holds it. The name is a literal in
# the binary, with no way to change it.
#
# The cluster this app is installed on was provisioned by another Rancher, and that Rancher's
# cattle-cluster-agent uses the very same lease for its own downstream controllers. So the two
# contend. Whoever holds it renews every few seconds and never lets go, and the other waits;
# the agent is there first because it arrives with the cluster, and it wins again at every
# restart of this Rancher's leader - a rollout was enough. What that looks like from the
# outside is a Rancher that serves pages but has no global roles, whose first GitHub login
# bounces back to the login screen, and whose admin binding binds to nothing.
#
# Nothing in the agent can be told to stand down and nothing in the parent will stop
# redeploying it; scaling it to zero was undone within the minute. This is the one lever that
# is declarative, precise, and does not fight anybody: a native admission policy that lets
# exactly one identity write exactly one lease. The agent's next renewal is refused, the lease
# lapses, this Rancher takes it and keeps it. The agent goes on doing everything else - the
# tunnel the managing Rancher reaches this cluster through is not the lease - and only its
# downstream controllers stay idle, which is the right outcome on a cluster whose point is to
# host a Rancher of its own.
#
# failurePolicy is Ignore on purpose. The scheduler and the controller-manager keep their own
# leases in kube-system too, and a policy that failed closed on a CEL error would take the
# control plane down with it; failing open turns that same error into "the agent can contend
# again", which is where we started and no worse. The match conditions name the lease, so a
# correctly-evaluating policy touches nothing else.
apiVersion: admissionregistration.k8s.io/v1
kind: ValidatingAdmissionPolicy
metadata:
  name: rancher-owns-cattle-controllers-lease
spec:
  failurePolicy: Ignore
  matchConstraints:
    namespaceSelector:
      matchLabels:
        kubernetes.io/metadata.name: kube-system
    resourceRules:
      - apiGroups: ["coordination.k8s.io"]
        apiVersions: ["v1"]
        operations: ["CREATE", "UPDATE"]
        resources: ["leases"]
  matchConditions:
    - name: is-the-rancher-lease
      expression: "object.metadata.name == 'cattle-controllers'"
  validations:
    - expression: "request.userInfo.username == 'system:serviceaccount:cattle-system:rancher'"
      messageExpression: "'kube-system/cattle-controllers belongs to the Rancher server in this cluster; ' + request.userInfo.username + ' may not take it'"
      reason: Forbidden
---
apiVersion: admissionregistration.k8s.io/v1
kind: ValidatingAdmissionPolicyBinding
metadata:
  name: rancher-owns-cattle-controllers-lease
spec:
  policyName: rancher-owns-cattle-controllers-lease
  validationActions: ["Deny"]
`,
        },
      ],
    },
  };
}

/** A public link in front of a Rancher, serving a workspace's build over it. */
export function rancherShareApp(): Json {
  return {
    apiVersion: 'appsplus.io/v1alpha1',
    kind:       'App',
    metadata:   { name: 'rancher-share' },
    spec:       {
      description: "A public link in front of a Rancher that serves your own dashboard build and/or extension builds over it, and proxies everything else to that Rancher; or a public link to a static Storybook build. For showing a change to someone without an account here. Removed with the workspace that made it.",
      values:      {
        build: "none",
        host: "none",
        hostCluster: "local",
        ingressClass: "traefik",
        port: 8080,
        rancherUpstream: "none",
      },
      valueLabels: {
        build: "sha256 of the site tarball in the namespace's site ConfigMaps; the pod waits for it",
        host: "Public hostname the cluster's ingress serves the share on, e.g. <name>.dev-extension.<node ip>.sslip.io",
        hostCluster: "Management id of the cluster the share runs on",
        ingressClass: "Ingress class of the cluster the share runs on (traefik on the sidebar's Ranchers)",
        port: "Port nginx listens on",
        rancherUpstream: "The Rancher to front, by its in-cluster Service, e.g. http://<instance>-rancher.cattle-system.svc.cluster.local:80",
      },
      templates: [
        {
          name:    "namespace.yaml",
          content: `apiVersion: v1
kind: Namespace
metadata:
  name: \${namespace}
  labels:
    dev.rancher.io/app: \${app}
    dev.rancher.io/cluster: \${hostCluster}
  annotations:
    dev.rancher.io/port: "\${port}"
    dev.rancher.io/scheme: http
`,
        },
        {
          name:    "rbac.yaml",
          content: `apiVersion: v1
kind: ServiceAccount
metadata:
  namespace: \${namespace}
  name: site-reader
---
apiVersion: rbac.authorization.k8s.io/v1
kind: Role
metadata:
  namespace: \${namespace}
  name: site-reader
rules:
  - apiGroups: [""]
    resources: [configmaps]
    verbs: [get]
---
apiVersion: rbac.authorization.k8s.io/v1
kind: RoleBinding
metadata:
  namespace: \${namespace}
  name: site-reader
roleRef:
  apiGroup: rbac.authorization.k8s.io
  kind: Role
  name: site-reader
subjects:
  - kind: ServiceAccount
    name: site-reader
    namespace: \${namespace}
`,
        },
        {
          name:    "deployment.yaml",
          content: `apiVersion: apps/v1
kind: Deployment
metadata:
  namespace: \${namespace}
  name: \${namespace}
  labels:
    app: \${namespace}
    dev.rancher.io/app: \${app}
spec:
  replicas: 1
  selector:
    matchLabels:
      app: \${namespace}
  strategy:
    type: Recreate
  template:
    metadata:
      labels:
        app: \${namespace}
        dev.rancher.io/app: \${app}
      annotations:
        dev.rancher.io/build: "\${build}"
    spec:
      serviceAccountName: site-reader
      initContainers:
        # Reassembles the site from the namespace's ConfigMaps, checks it is the build
        # this pod was made for, and writes nginx's config from what is in it.
        - name: fetch
          image: nginx:1.27-alpine
          command:
            - /bin/sh
            - -c
            - |
              set -e
              SA=/var/run/secrets/kubernetes.io/serviceaccount
              T=$(cat $SA/token)
              get() { curl -fsS --cacert $SA/ca.crt -H "Authorization: Bearer $T" "https://kubernetes.default.svc/api/v1/namespaces/\${namespace}/configmaps/$1" | tr -d '\\n'; }
              until m=$(get site) && echo "$m" | grep -q '"sha256": *"\${build}"'; do
                echo "waiting for site \${build}"; sleep 5
              done
              n=$(echo "$m" | sed 's/.*"parts": *"\\([0-9]*\\)".*/\\1/')
              rm -f /tmp/s.tgz
              i=0
              while [ $i -lt $n ]; do
                get site-$(printf %02d $i) | sed 's/.*"part": *"\\([^"]*\\)".*/\\1/' | base64 -d >> /tmp/s.tgz
                i=$((i + 1))
              done
              echo "\${build}  /tmp/s.tgz" | sha256sum -c -
              W=/site/www
              rm -rf $W && mkdir -p $W /site/nginx && tar -xzf /tmp/s.tgz -C $W
              C=/site/nginx/default.conf
              echo 'map $http_upgrade $connection_upgrade { default upgrade; "" close; }' > $C
              echo 'server {' >> $C
              echo '  listen \${port};' >> $C
              echo '  client_max_body_size 0;' >> $C
              echo '  location = /.rancher-share-build { default_type text/plain; add_header Cache-Control no-store; return 200 "\${build}"; }' >> $C
              if [ -f $W/iframe.html ]; then
                echo "serving a Storybook build"
                echo '  location / { root /site/www; try_files $uri $uri/ /index.html; add_header Cache-Control no-cache; }' >> $C
                echo '}' >> $C
                cat $C
                exit 0
              fi
              if [ -f $W/uiplugins.json ]; then
                echo "serving extensions: $(ls $W/uiplugins | tr '\\n' ' ')"
                echo '  location = /v1/uiplugins { default_type application/json; add_header Cache-Control no-store; root /site/www; try_files /uiplugins.json =404; }' >> $C
                echo '  location /v1/uiplugins/ { alias /site/www/uiplugins/; add_header Cache-Control no-store; }' >> $C
              fi
              if [ -f $W/dashboard/index.html ]; then
                echo "serving a dashboard build"
                echo '  location /dashboard/ { root /site/www; try_files $uri /dashboard/index.html; add_header Cache-Control no-cache; }' >> $C
              fi
              echo '  location / { proxy_pass \${rancherUpstream}; proxy_http_version 1.1; proxy_set_header Upgrade $http_upgrade; proxy_set_header Connection $connection_upgrade; proxy_set_header Host $host; proxy_set_header X-Forwarded-Proto https; proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for; proxy_read_timeout 1h; proxy_buffering off; }' >> $C
              echo '}' >> $C
              cat $C
          volumeMounts:
            - name: site
              mountPath: /site
      containers:
        - name: nginx
          image: nginx:1.27-alpine
          ports:
            - name: http
              containerPort: \${port}
          volumeMounts:
            - name: site
              mountPath: /site
              readOnly: true
            - name: site
              subPath: nginx
              mountPath: /etc/nginx/conf.d
              readOnly: true
          readinessProbe:
            tcpSocket:
              port: \${port}
            periodSeconds: 10
      volumes:
        - name: site
          emptyDir: {}
`,
        },
        {
          name:    "service.yaml",
          content: `apiVersion: v1
kind: Service
metadata:
  namespace: \${namespace}
  name: \${namespace}
  labels:
    dev.rancher.io/app: \${app}
spec:
  selector:
    app: \${namespace}
  ports:
    - name: http
      port: \${port}
      targetPort: http
`,
        },
        {
          name:    "ingress.yaml",
          content: `apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  namespace: \${namespace}
  name: \${namespace}
  labels:
    dev.rancher.io/app: \${app}
spec:
  ingressClassName: \${ingressClass}
  rules:
    - host: \${host}
      http:
        paths:
          - path: /
            pathType: Prefix
            backend:
              service:
                name: \${namespace}
                port:
                  number: \${port}
`,
        },
      ],
    },
  };
}

/**
 * The dashboard's master branch, in front of a Rancher, kept current by itself.
 *
 * A `rancher-share` whose build nobody has to make. rancher/dashboard's own CI uploads an
 * embedded build of master - routed for `/dashboard/`, which is exactly what a share serves - to
 * `releases.rancher.com/dashboard/master.tar.gz` about a quarter of an hour after every push,
 * with the commit in its `VERSION.txt`. So the `sync` container here watches that tarball (and
 * master's head, to say when a build is still on its way), keeps each build it sees under its
 * commit, and points nginx at the newest - or at the one it was told to hold.
 *
 * Kept, because nothing else keeps them: that URL is overwritten on every push, so "go back to
 * yesterday's master" is only possible for builds this pod saw. The last `keep` are on the
 * volume, which survives a restart.
 *
 * Told what to do by the ConfigMap `control` in its namespace, which this App does NOT template:
 * a Fleet bundle owns what it renders and would put it back. The Tools page writes it -
 * `paused: "true"` stops it fetching, `pin: "<sha>"` serves that kept build whatever is newer -
 * and the loop reads it every 15 seconds, so a revert takes effect about that quickly. What it is
 * doing is published at `/.rancher-master.json` on its own address, for the page and for agents.
 */
export function rancherMasterApp(): Json {
  return {
    apiVersion: 'appsplus.io/v1alpha1',
    kind:       'App',
    metadata:   { name: 'rancher-master' },
    spec:       {
      description: "rancher/dashboard's master branch in front of a Rancher, on a public link: the build rancher/dashboard's CI publishes for every push to master, fetched within minutes of it landing. Keeps the builds it has seen, so it can be held on one or moved back to an earlier one from the Tools page. Everything but /dashboard/ is that Rancher's own.",
      values:      {
        host:            "none",
        hostCluster:     "local",
        ingressClass:    "traefik",
        port:            8080,
        rancherUpstream: "none",
        keep:            20,
        interval:        120,
      },
      valueLabels: {
        host:            "Public hostname the cluster's ingress serves it on, e.g. rancher-master.dev-extension.<node ip>.sslip.io",
        hostCluster:     "Management id of the cluster it runs on",
        ingressClass:    "Ingress class of the cluster it runs on (traefik on the sidebar's Ranchers)",
        port:            "Port nginx listens on",
        rancherUpstream: "The Rancher to front, by its in-cluster Service, e.g. http://<instance>-rancher.cattle-system.svc.cluster.local:80",
        keep:            "How many master builds to keep for going back to",
        interval:        "Seconds between looks at master",
      },
      templates: [
        {
          name:    "namespace.yaml",
          content: `apiVersion: v1
kind: Namespace
metadata:
  name: \${namespace}
  labels:
    dev.rancher.io/app: \${app}
    dev.rancher.io/cluster: \${hostCluster}
  annotations:
    dev.rancher.io/port: "\${port}"
    dev.rancher.io/scheme: http
`,
        },
        {
          name:    "rbac.yaml",
          content: `apiVersion: v1
kind: ServiceAccount
metadata:
  namespace: \${namespace}
  name: control-reader
---
apiVersion: rbac.authorization.k8s.io/v1
kind: Role
metadata:
  namespace: \${namespace}
  name: control-reader
rules:
  - apiGroups: [""]
    resources: [configmaps]
    resourceNames: [control]
    verbs: [get]
---
apiVersion: rbac.authorization.k8s.io/v1
kind: RoleBinding
metadata:
  namespace: \${namespace}
  name: control-reader
roleRef:
  apiGroup: rbac.authorization.k8s.io
  kind: Role
  name: control-reader
subjects:
  - kind: ServiceAccount
    name: control-reader
    namespace: \${namespace}
`,
        },
        {
          name:    "storage.yaml",
          content: `apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  namespace: \${namespace}
  name: builds
  labels:
    dev.rancher.io/app: \${app}
spec:
  accessModes: [ReadWriteOnce]
  resources:
    requests:
      storage: 4Gi
`,
        },
        {
          name:    "nginx.yaml",
          content: `apiVersion: v1
kind: ConfigMap
metadata:
  namespace: \${namespace}
  name: nginx
  labels:
    dev.rancher.io/app: \${app}
data:
  default.conf: |
    map $http_upgrade $connection_upgrade { default upgrade; "" close; }
    # A kept build picked by a browser (2026-11-20): the commit in its rm_build cookie, if it is one kept here;
    # anything else is the build served to everybody. /.pick?sha=<commit> sets the cookie, /.pick alone clears
    # it - so an agent's own browser context can look at master as it was beside the PR's build, and nobody
    # else's view moves.
    map $cookie_rm_build $rm_sha { "~^(?<s>[0-9a-f]{7,12})$" $s; default "none"; }
    map $arg_sha $rm_pick { "~^(?<s>[0-9a-f]{7,12})$" $s; default ""; }
    server {
      listen \${port};
      client_max_body_size 0;
      # /.pick's redirect as a path: behind the ingress an absolute one named this port, over plain http.
      absolute_redirect off;
      location = /.rancher-master.json { default_type application/json; add_header Cache-Control no-store; add_header Access-Control-Allow-Origin *; alias /builds/.state/status.json; }
      location = /.pick { add_header Cache-Control no-store; if ($rm_pick = "") { add_header Set-Cookie "rm_build=; Path=/; Max-Age=0"; return 302 /dashboard/; } add_header Set-Cookie "rm_build=$rm_pick; Path=/; SameSite=Lax"; return 302 /dashboard/; }
      location = /dashboard/index.html { set $pick /builds/.serve; if (-d /builds/.by/$rm_sha) { set $pick /builds/.by/$rm_sha; } root $pick; add_header Cache-Control no-store; }
      location /dashboard/ { set $pick /builds/.serve; if (-d /builds/.by/$rm_sha) { set $pick /builds/.by/$rm_sha; } root $pick; try_files $uri /dashboard/index.html; }
      location / { proxy_pass \${rancherUpstream}; proxy_http_version 1.1; proxy_set_header Upgrade $http_upgrade; proxy_set_header Connection $connection_upgrade; proxy_set_header Host $host; proxy_set_header X-Forwarded-Proto https; proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for; proxy_read_timeout 1h; proxy_buffering off; }
    }
`,
        },
        {
          name:    "deployment.yaml",
          content: `apiVersion: apps/v1
kind: Deployment
metadata:
  namespace: \${namespace}
  name: \${namespace}
  labels:
    app: \${namespace}
    dev.rancher.io/app: \${app}
spec:
  replicas: 1
  selector:
    matchLabels:
      app: \${namespace}
  strategy:
    type: Recreate
  template:
    metadata:
      labels:
        app: \${namespace}
        dev.rancher.io/app: \${app}
    spec:
      serviceAccountName: control-reader
      containers:
        # Watches master's build, keeps what it sees, and points nginx at the one wanted.
        # No credentials: the tarball and master's refs are public, and the only thing it reads
        # from the cluster is its own control ConfigMap.
        - name: sync
          image: nginx:1.27-alpine
          command:
            - /bin/sh
            - -c
            - |
              B=/builds
              SA=/var/run/secrets/kubernetes.io/serviceaccount
              TAR=https://releases.rancher.com/dashboard/master.tar.gz
              mkdir -p $B/.serve $B/.state
              log() { echo "$(date -u +%FT%TZ) $*"; }
              field() { echo "$2" | tr -d '\\n' | grep -o "\\"$1\\": *\\"[^\\"]*\\"" | cut -d'"' -f4; }
              control() { curl -fsS --max-time 10 --cacert $SA/ca.crt -H "Authorization: Bearer $(cat $SA/token)" https://kubernetes.default.svc/api/v1/namespaces/\${namespace}/configmaps/control 2>/dev/null; }
              etag=""; head=""; err=""; last=0
              while true; do
                c=$(control); paused=$(field paused "$c"); pin=$(field pin "$c")
                now=$(date +%s)
                if [ $((now - last)) -ge \${interval} ]; then
                  last=$now
                  h=$(curl -fsS --max-time 20 'https://github.com/rancher/dashboard.git/info/refs?service=git-upload-pack' | tr '\\000' '\\n' | grep ' refs/heads/master$' | head -1 | cut -c5-44)
                  [ -n "$h" ] && head=$h
                  if [ "$paused" != true ]; then
                    e=$(curl -fsSI --max-time 20 $TAR | tr -d '\\r' | grep -i '^etag:' | cut -d' ' -f2-)
                    if [ -n "$e" ] && [ "$e" != "$etag" ]; then
                      if curl -fsS --max-time 300 -o /tmp/m.tgz $TAR; then
                        v=$(tar -xzf /tmp/m.tgz -O dist/master-embedded/VERSION.txt 2>/dev/null | tr -dc '0-9a-f' | cut -c1-12)
                        if [ -z "$v" ]; then
                          err="the master build has no VERSION.txt"
                        else
                          if [ ! -d $B/$v ]; then
                            rm -rf $B/.new && mkdir -p $B/.new && tar -xzf /tmp/m.tgz -C $B/.new \\
                              && find $B/.new -name '*.map' -delete \\
                              && date -u +%FT%TZ > $B/.new/dist/master-embedded/.fetched \\
                              && mv $B/.new/dist/master-embedded $B/$v && log "kept the build of $v"
                            rm -rf $B/.new
                          fi
                          etag=$e; err=""
                        fi
                      else
                        err="could not download $TAR"
                      fi
                      rm -f /tmp/m.tgz
                    fi
                  fi
                fi
                cur=$(cat $B/.state/current 2>/dev/null)
                newest=$(ls -t $B | head -1)
                if [ -n "$pin" ] && [ -d "$B/$pin" ]; then want=$pin
                elif [ -n "$pin" ]; then want=$cur; err="$pin is not one of the builds kept here"
                elif [ "$paused" = true ] && [ -n "$cur" ] && [ -d "$B/$cur" ]; then want=$cur
                else want=$newest; fi
                if [ -n "$want" ] && { [ "$want" != "$cur" ] || [ ! -L $B/.serve/dashboard ]; }; then
                  ln -sfn $B/$want $B/.serve/dashboard && echo "$want" > $B/.state/current && log "serving $want"
                  cur=$want
                fi
                # Every kept build where nginx finds one picked by its commit (/.pick): .by/<sha>/dashboard.
                mkdir -p $B/.by
                for d in $(ls $B); do [ -e $B/.by/$d/dashboard ] || { mkdir -p $B/.by/$d && ln -sfn $B/$d $B/.by/$d/dashboard; }; done
                for d in $(ls $B/.by); do [ -d $B/$d ] || rm -rf $B/.by/$d; done
                n=0
                for d in $(ls -t $B); do
                  n=$((n + 1))
                  if [ $n -gt \${keep} ] && [ "$d" != "$pin" ] && [ "$d" != "$cur" ]; then rm -rf "$B/$d"; log "dropped $d"; fi
                done
                builds=""; sep=""
                for d in $(ls -t $B); do
                  builds="$builds$sep{\\"sha\\":\\"$d\\",\\"fetched\\":\\"$(cat $B/$d/.fetched 2>/dev/null)\\"}"; sep=","
                done
                p=false; [ "$paused" = true ] && p=true
                printf '{"head":"%s","current":"%s","paused":%s,"pin":"%s","checked":"%s","error":"%s","builds":[%s]}' "$head" "$cur" "$p" "$pin" "$(date -u +%FT%TZ)" "$err" "$builds" > $B/.state/.s && mv $B/.state/.s $B/.state/status.json
                sleep 15
              done
          resources:
            requests: { cpu: 10m, memory: 32Mi }
            limits: { memory: 256Mi }
          volumeMounts:
            - name: builds
              mountPath: /builds
        - name: nginx
          image: nginx:1.27-alpine
          ports:
            - name: http
              containerPort: \${port}
          resources:
            requests: { cpu: 10m, memory: 32Mi }
            limits: { memory: 256Mi }
          volumeMounts:
            - name: builds
              mountPath: /builds
              readOnly: true
            - name: nginx
              mountPath: /etc/nginx/conf.d
              readOnly: true
          readinessProbe:
            httpGet:
              path: /.rancher-master.json
              port: \${port}
            periodSeconds: 10
      volumes:
        - name: builds
          persistentVolumeClaim:
            claimName: builds
        - name: nginx
          configMap:
            name: nginx
`,
        },
        {
          name:    "service.yaml",
          content: `apiVersion: v1
kind: Service
metadata:
  namespace: \${namespace}
  name: \${namespace}
  labels:
    dev.rancher.io/app: \${app}
spec:
  selector:
    app: \${namespace}
  ports:
    - name: http
      port: \${port}
      targetPort: http
`,
        },
        {
          name:    "ingress.yaml",
          content: `apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  namespace: \${namespace}
  name: \${namespace}
  labels:
    dev.rancher.io/app: \${app}
spec:
  ingressClassName: \${ingressClass}
  rules:
    - host: \${host}
      http:
        paths:
          - path: /
            pathType: Prefix
            backend:
              service:
                name: \${namespace}
                port:
                  number: \${port}
`,
        },
      ],
    },
  };
}
