. /tmp/claude-1000/s/870317500809/scratchpad/env.sh
S=/tmp/claude-1000/s/870317500809/scratchpad; L=$E/release/after-run.log
exec > >(tee -a "$L") 2>&1
step() { echo "=== $(date '+%F %T') $*"; timeout 2700 "$@"; local r=$?; echo "=== $(date '+%F %T') exit $r"; [ $r = 0 ] || { echo "STOPPED at: $*"; exit 1; }; }
echo "# $(date '+%F %T') verify again: the first verify lost its connection while the computer slept, without a result" >> $E/release/derived.txt
echo "=== $(date '+%F %T') verify"; timeout 2700 node apps/api/scripts/derived-data.mjs verify --approved events 2>&1 | tee -a $E/release/derived.txt || { echo "STOPPED at verify"; exit 1; }
tail -1 $E/release/derived.txt | grep -q '"differences":\[\]' || { echo "STOPPED: verify reported differences"; exit 1; }
$R status | tee $E/release/status-after.txt
[ "$(grep -c ': applied$' $E/release/status-after.txt)" = 3 ] && grep -q '019 (deferred): absent' $E/release/status-after.txt && grep -q 'ORIGINAL 016 creates: none' $E/release/status-after.txt || { echo "STOPPED at status"; exit 1; }
step node $S/schema.mjs schema-after.json
OLD=$(mktemp -d -p $S); git archive 5e379d2 apps/api/src apps/api/package.json | tar -x -C "$OLD"; ln -s "$PWD/apps/api/node_modules" "$OLD/apps/api/node_modules"
M="node database/experiments/t01-t05/measure-readonly.mjs --approved --parameters=$E/before/parameters.json --out=$E/after"
for g in catalogue merchant orders events; do step $M --group=$g --original="$OLD/apps/api/src"; done
for g in catalogue merchant orders events; do step $M --group=$g --clients=8; done
T="node database/experiments/t01-t05/rank-readonly.mjs --approved --parameters=$E/t01-before/workload-parameters.json --out=$E/t01-after"
step $T --clients=1; step $T --clients=4; step $T --clients=8 --plans
step node $S/schema.mjs state-after-measurements.json
echo "ALL DONE $(date '+%F %T')"
