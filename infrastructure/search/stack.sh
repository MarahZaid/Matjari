#!/usr/bin/env bash
# Runs the pinned Elasticsearch and Kibana for Matjari with rootless Podman, on this machine only.
#   stack.sh up        start both (creates certificates, passwords, containers and API keys the first time)
#   stack.sh down      stop both; the indexes and dashboards stay in named volumes
#   stack.sh status    state, health, memory
#   stack.sh dashboards  import kibana/dashboards.ndjson again (up does it the first time)
#   stack.sh login     check and print the read-only Kibana login; changes nothing (secret: for your own terminal)
#   stack.sh repair-viewer  set the viewer's password, role and enabled state again (nothing else changes an existing viewer)
#   stack.sh env       print the settings for the API (secret: use it in $(...) or a private file only)
# A second, separate copy needs its own MATJARI_SEARCH_DIR, _NAME, _PORT and MATJARI_KIBANA_PORT.
# compose.shared.yaml describes the same two services for a machine with Docker Compose.
set -Eeuo pipefail
umask 077
PRIVATE="${MATJARI_SEARCH_DIR:-$HOME/.config/matjari-search}"
PREFIX="${MATJARI_SEARCH_NAME:-matjari-search}"
ES_PORT="${MATJARI_SEARCH_PORT:-19200}"; KB_PORT="${MATJARI_KIBANA_PORT:-15601}"; VERSION=9.6.0
ES="$PREFIX-es"; KB="$PREFIX-kibana"; NET="$PREFIX"
CA="$PRIVATE/tls/ca.crt"

random() { od -An -N24 -tx1 /dev/urandom | tr -d ' \n'; }
# The credentials go in through a file descriptor, so they are not visible in the process list.
es() { local method="$1" path="$2"; shift 2; curl -sS --fail-with-body --cacert "$CA" -K <(printf 'user = "elastic:%s"\n' "$(<"$PRIVATE/elastic-password")") \
  -X "$method" "https://localhost:$ES_PORT$path" -H 'Content-Type: application/json' "$@"; }
field() { node -e 'let v=JSON.parse(require("fs").readFileSync(0));for(const k of process.argv[1].split("."))v=v?.[k];process.stdout.write(String(v??""))' "$1"; }

certificates() {
  [[ -s "$PRIVATE/tls/search.crt" ]] && return
  mkdir -p "$PRIVATE/tls"
  openssl req -x509 -newkey rsa:3072 -nodes -days 365 -subj '/CN=Matjari local search CA' -keyout "$PRIVATE/ca.key" -out "$CA" 2>/dev/null
  openssl req -newkey rsa:3072 -nodes -subj '/CN=localhost' -keyout "$PRIVATE/tls/search.key" -out "$PRIVATE/search.csr" 2>/dev/null
  printf 'subjectAltName=DNS:localhost,DNS:elasticsearch,IP:127.0.0.1\nextendedKeyUsage=serverAuth\n' >"$PRIVATE/search.ext"
  openssl x509 -req -in "$PRIVATE/search.csr" -CA "$CA" -CAkey "$PRIVATE/ca.key" -CAcreateserial -days 365 -sha256 \
    -extfile "$PRIVATE/search.ext" -out "$PRIVATE/tls/search.crt" 2>/dev/null
}

# The container runs as another user in this account's group. A user mapping would avoid the group right, but it makes
# Podman keep a second copy of each image (3 GB).
readable() { chmod 750 "$PRIVATE/tls"; chmod 640 "$PRIVATE"/tls/*; [[ ! -e "$PRIVATE/kibana.yml" ]] || chmod 640 "$PRIVATE/kibana.yml"; }

wait_for() { # name, seconds, command...
  local name="$1" limit="$2"; shift 2
  for _ in $(seq "$limit"); do "$@" >/dev/null 2>&1 && return; sleep 1; done
  echo "$name did not become ready. See: podman logs $name" >&2; exit 1
}

# Each key can do one job. Reading the catalogue, writing the catalogue and writing metrics are separate.
api_key() { # file, name, indices JSON, cluster JSON
  [[ -s "$PRIVATE/$1" ]] && return
  es POST /_security/api_key -d "{\"name\":\"$2\",\"role_descriptors\":{\"$2\":{\"cluster\":$4,\"indices\":$3}}}" | field encoded >"$PRIVATE/$1.new"
  [[ -s "$PRIVATE/$1.new" ]] && mv "$PRIVATE/$1.new" "$PRIVATE/$1"
}

start_elasticsearch() {
  [[ -s "$PRIVATE/elastic-password" ]] || random >"$PRIVATE/elastic-password"
  podman secret exists "$PREFIX-elastic-password" || podman secret create "$PREFIX-elastic-password" "$PRIVATE/elastic-password" >/dev/null
  if podman container exists "$ES"; then podman start "$ES" >/dev/null; else
    podman network exists "$NET" || podman network create "$NET" >/dev/null
    # Fixed free-space limits: the percentages that Elasticsearch uses by default stop indexing on a small, fairly full laptop disk.
    podman run -d --name "$ES" --network "$NET" --network-alias elasticsearch --publish "127.0.0.1:$ES_PORT:9200" \
      --user 1000:0 --cap-drop all --security-opt no-new-privileges --memory 1536m \
      --volume "$ES-data:/usr/share/elasticsearch/data:U" --volume "$PRIVATE/tls:/usr/share/elasticsearch/config/tls:ro,z" \
      --secret "$PREFIX-elastic-password,target=/run/secrets/elastic_password,uid=1000,gid=0,mode=0400" \
      --env ES_JAVA_OPTS='-Xms640m -Xmx640m' --env ELASTIC_PASSWORD_FILE=/run/secrets/elastic_password \
      --env cluster.name=matjari-search-shared --env discovery.type=single-node --env xpack.ml.enabled=false \
      --env xpack.security.enabled=true --env xpack.security.autoconfiguration.enabled=false \
      --env xpack.security.http.ssl.enabled=true --env xpack.security.http.ssl.key=tls/search.key --env xpack.security.http.ssl.certificate=tls/search.crt \
      --env cluster.routing.allocation.disk.watermark.low=500mb --env cluster.routing.allocation.disk.watermark.high=350mb \
      --env cluster.routing.allocation.disk.watermark.flood_stage=200mb \
      "docker.elastic.co/elasticsearch/elasticsearch:$VERSION" >/dev/null
  fi
  wait_for "$ES" 120 es GET '/_cluster/health?wait_for_status=yellow&timeout=1s'
  # The first key searches, the second maintains the product index, the third only writes metrics.
  api_key read-key matjari-read '[{"names":["matjari-products-*"],"privileges":["read","view_index_metadata"]}]' '["monitor"]'
  api_key sync-key matjari-sync '[{"names":["matjari-products-*"],"privileges":["read","write","manage","view_index_metadata"]}]' '["monitor"]'
  api_key metrics-key matjari-metrics '[{"names":["matjari-monitor-*"],"privileges":["read","write","create_index","manage","view_index_metadata"]}]' '["monitor","manage_index_templates"]'
  [[ -s "$PRIVATE/cursor-secret" ]] || random >"$PRIVATE/cursor-secret"
}

# A viewer for demonstrations: it reads the metrics and dashboards, never the search index, and changes nothing.
VIEWER_ROLE='{"indices":[{"names":["matjari-monitor-*"],"privileges":["read","view_index_metadata"]}],"applications":[{"application":"kibana-.kibana","privileges":["feature_dashboard.read","feature_discover.read","feature_visualize.read"],"resources":["space:default"]}]}'
VIEWER_NEEDS='{"index":[{"names":["matjari-monitor-search"],"privileges":["read"]}],"application":[{"application":"kibana-.kibana","privileges":["feature_dashboard.read"],"resources":["space:default"]}]}'
exists() { # path; stops if Elasticsearch gives any other answer than yes or no
  local code; code="$(es GET "$1" -o /dev/null -w '%{http_code}' 2>/dev/null)" || true
  case "$code" in 200) return 0 ;; 404) return 1 ;; *) echo "Elasticsearch could not be asked about the viewer account (HTTP ${code:-000})" >&2; exit 1 ;; esac
}
as_viewer() { curl -sS --fail --cacert "$CA" -K <(printf 'user = "matjari_viewer:%s"\n' "$(<"$PRIVATE/viewer-password")") -X GET "https://localhost:$ES_PORT$1" -H 'Content-Type: application/json' "${@:2}" 2>/dev/null; }
# Prints what is wrong with the viewer, or nothing. It only reads.
viewer_problem() {
  exists /_security/user/matjari_viewer || { echo 'the account does not exist'; return; }
  [[ "$(es GET /_security/user/matjari_viewer | field matjari_viewer.enabled)" = true ]] || { echo 'the account is disabled'; return; }
  [[ -s "$PRIVATE/viewer-password" ]] || { echo "the password file $PRIVATE/viewer-password is missing"; return; }
  as_viewer /_security/_authenticate >/dev/null || { echo 'the account does not accept the stored password'; return; }
  [[ "$(as_viewer /_security/user/_has_privileges -d "$VIEWER_NEEDS" | field has_all_requested)" = true ]] || echo 'the account may not read the dashboards or their data'
}
viewer_advice() { printf 'Kibana viewer: %s. Nothing was changed.\nIf this is not on purpose, run: stack.sh repair-viewer\n' "$1" >&2; }
put_viewer() { # role, then account; the password is not in the process list
  es PUT /_security/role/matjari_viewer -d "$VIEWER_ROLE" >/dev/null
  es PUT /_security/user/matjari_viewer -d @<(printf '{"password":"%s","roles":["matjari_viewer"],"full_name":"Matjari dashboards","enabled":true}' "$(<"$1")") >/dev/null
}
# Creates the viewer only where nothing of it exists yet. Anything else is reported and left as it is.
provision_viewer() {
  local problem
  if [[ ! -e "$PRIVATE/viewer-password" ]] && ! exists /_security/user/matjari_viewer && ! exists /_security/role/matjari_viewer; then
    random >"$PRIVATE/viewer-password.new"; put_viewer "$PRIVATE/viewer-password.new"
    mv "$PRIVATE/viewer-password.new" "$PRIVATE/viewer-password"
  fi
  problem="$(viewer_problem)"; [[ -z "$problem" ]] || viewer_advice "$problem"
}
running() { es GET / >/dev/null 2>&1 || { echo 'Elasticsearch is not running or does not accept its stored password. Start it with: stack.sh up' >&2; exit 1; }; }
repair_viewer() {
  local problem; running
  problem="$(viewer_problem)"; echo "Before: ${problem:-no problem found}"
  [[ -s "$PRIVATE/viewer-password" ]] || random >"$PRIVATE/viewer-password"
  put_viewer "$PRIVATE/viewer-password"
  problem="$(viewer_problem)"; [[ -z "$problem" ]] || { echo "Still wrong: $problem" >&2; exit 1; }
  echo 'The Kibana viewer is enabled, has its role and accepts the stored password. Show it with: stack.sh login'
}
# Each value stands alone on its line: a space copied with the name or the password makes Kibana refuse the login.
login() {
  local problem; running
  problem="$(viewer_problem)"; [[ -z "$problem" ]] || { viewer_advice "$problem"; exit 1; }
  printf 'Address:\nhttps://localhost:%s\n\nUsername:\nmatjari_viewer\n\nPassword:\n%s\n\nThis login was just accepted by Elasticsearch. Copy without spaces before or after.\n' "$KB_PORT" "$(<"$PRIVATE/viewer-password")"
}

start_kibana() {
  if [[ ! -s "$PRIVATE/kibana.yml" ]]; then
    local token; token="$(es POST /_security/service/elastic/kibana/credential/token | field token.value)"
    [[ -n "$token" ]] || { echo 'No Kibana service token' >&2; exit 1; }
    cat >"$PRIVATE/kibana.yml" <<YML
server.name: matjari-kibana
server.host: 0.0.0.0
server.ssl.enabled: true
server.ssl.certificate: /usr/share/kibana/config/tls/search.crt
server.ssl.key: /usr/share/kibana/config/tls/search.key
server.publicBaseUrl: https://localhost:$KB_PORT
elasticsearch.hosts: ["https://elasticsearch:9200"]
elasticsearch.ssl.certificateAuthorities: [/usr/share/kibana/config/tls/ca.crt]
elasticsearch.serviceAccountToken: "$token"
xpack.encryptedSavedObjects.encryptionKey: "$(random)"
xpack.reporting.encryptionKey: "$(random)"
xpack.security.encryptionKey: "$(random)"
telemetry.optIn: false
telemetry.allowChangingOptInStatus: false
YML
  fi
  readable
  if podman container exists "$KB"; then podman start "$KB" >/dev/null; else
    podman run -d --name "$KB" --network "$NET" --publish "127.0.0.1:$KB_PORT:5601" \
      --user 1000:0 --cap-drop all --security-opt no-new-privileges --memory 1400m \
      --volume "$KB-data:/usr/share/kibana/data:U" --volume "$PRIVATE/tls:/usr/share/kibana/config/tls:ro,z" \
      --volume "$PRIVATE/kibana.yml:/usr/share/kibana/config/kibana.yml:ro,z" \
      --env NODE_OPTIONS=--max-old-space-size=900 "docker.elastic.co/kibana/kibana:$VERSION" >/dev/null
  fi
  wait_for "$KB" 240 curl -sf --cacert "$CA" "https://localhost:$KB_PORT/login" -o /dev/null
  provision_viewer
}

dashboards() {
  curl -sS --fail-with-body --cacert "$CA" -K <(printf 'user = "elastic:%s"\n' "$(<"$PRIVATE/elastic-password")") -H 'kbn-xsrf: true' \
    --form "file=@$(dirname "${BASH_SOURCE[0]}")/kibana/dashboards.ndjson" "https://localhost:$KB_PORT/api/saved_objects/_import?overwrite=true" \
    | node -e 'const r=JSON.parse(require("fs").readFileSync(0));if(!r.success){console.error(JSON.stringify(r.errors));process.exit(1)}console.log(`Imported ${r.successCount} dashboards and data views`)'
}

case "${1:-}" in
  up) mkdir -p "$PRIVATE"; certificates; readable; start_elasticsearch; echo "Elasticsearch $VERSION is ready on https://localhost:$ES_PORT"
      [[ "${2:-}" = --no-kibana ]] || { start_kibana; echo "Kibana $VERSION is ready on https://localhost:$KB_PORT"
        [[ -e "$PRIVATE/dashboards-imported" ]] || { dashboards && touch "$PRIVATE/dashboards-imported"; }; } ;;
  dashboards) dashboards ;;
  down) for c in "$KB" "$ES"; do ! podman container exists "$c" || podman stop -t 30 "$c" >/dev/null; done; echo 'Stopped. The data is kept.' ;;
  status) podman ps -a --filter "name=^$PREFIX-(es|kibana)$" --format '{{.Names}}  {{.Status}}  {{.Ports}}'
      es GET '/_cluster/health?filter_path=cluster_name,status,number_of_nodes,active_shards'; echo
      podman stats --no-stream --format '{{.Name}}  {{.MemUsage}}  {{.CPUPerc}}' $(podman ps -q --filter "name=^$PREFIX-(es|kibana)$") ;;
  login) login ;;
  repair-viewer) repair_viewer ;;
  env) printf 'export SHARED_SEARCH_URL=https://localhost:%s SHARED_SEARCH_CA_FILE=%q SHARED_SEARCH_API_KEY=%q SHARED_SEARCH_SYNC_KEY=%q SHARED_SEARCH_METRICS_KEY=%q SHARED_SEARCH_CURSOR_SECRET=%q\n' \
      "$ES_PORT" "$CA" "$(<"$PRIVATE/read-key")" "$(<"$PRIVATE/sync-key")" "$(<"$PRIVATE/metrics-key")" "$(<"$PRIVATE/cursor-secret")" ;;
  *) sed -n '2,11p' "$0"; exit 1 ;;
esac
