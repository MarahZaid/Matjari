#!/usr/bin/env bash
# Runs the pinned Elasticsearch and Kibana for Matjari with rootless Podman, on this machine only.
#   stack.sh up        start both (creates certificates, passwords, containers and API keys the first time)
#   stack.sh down      stop both; the indexes and dashboards stay in named volumes
#   stack.sh status    state, health, memory
#   stack.sh dashboards  import kibana/dashboards.ndjson again (up does it the first time)
#   stack.sh login     print the Kibana address and the read-only viewer login (secret: for your own terminal)
#   stack.sh env       print the settings for the API (secret: use it in $(...) or a private file only)
# compose.shared.yaml describes the same two services for a machine with Docker Compose.
set -Eeuo pipefail
umask 077
PRIVATE="${MATJARI_SEARCH_DIR:-$HOME/.config/matjari-search}"
PREFIX="${MATJARI_SEARCH_NAME:-matjari-search}"
ES_PORT=19200; KB_PORT=15601; VERSION=9.6.0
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
  # A viewer for demonstrations: it reads the metrics and dashboards, never the search index, and changes nothing.
  if [[ ! -s "$PRIVATE/viewer-password" ]]; then
    random >"$PRIVATE/viewer-password"
    es PUT /_security/role/matjari_viewer -d '{"indices":[{"names":["matjari-monitor-*"],"privileges":["read","view_index_metadata"]}],"applications":[{"application":"kibana-.kibana","privileges":["feature_dashboard.read","feature_discover.read","feature_visualize.read"],"resources":["space:default"]}]}' >/dev/null
    es PUT /_security/user/matjari_viewer -d @<(printf '{"password":"%s","roles":["matjari_viewer"],"full_name":"Matjari dashboards"}' "$(<"$PRIVATE/viewer-password")") >/dev/null
  fi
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
  login) echo "https://localhost:$KB_PORT   user matjari_viewer   password $(<"$PRIVATE/viewer-password")" ;;
  env) printf 'export SHARED_SEARCH_URL=https://localhost:%s SHARED_SEARCH_CA_FILE=%q SHARED_SEARCH_API_KEY=%q SHARED_SEARCH_SYNC_KEY=%q SHARED_SEARCH_METRICS_KEY=%q SHARED_SEARCH_CURSOR_SECRET=%q\n' \
      "$ES_PORT" "$CA" "$(<"$PRIVATE/read-key")" "$(<"$PRIVATE/sync-key")" "$(<"$PRIVATE/metrics-key")" "$(<"$PRIVATE/cursor-secret")" ;;
  *) sed -n '2,9p' "$0"; exit 1 ;;
esac
