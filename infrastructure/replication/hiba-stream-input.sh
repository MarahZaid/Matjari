#!/usr/bin/env bash
# Local terminal only. Hand off the password once in memory through an owner-only FIFO.
set +x
set -euo pipefail
umask 077
cd "$HOME/t08-private"
[[ $(stat -c %a:%u .) == "700:$UID" && -t 0 ]]
pipe=physical-stream-once
mkfifo -m600 "$pipe"
trap '[[ ! -p $pipe ]] || unlink "$pipe"' EXIT
read -rsp 'Batch C t08_stream password: ' value
echo
[[ $value =~ ^[0-9a-f]{32}$ ]] || { echo 'Expected the 32 lowercase hex characters from Batch C.'; exit 1; }
echo 'Ready for the local receiver. Keep this terminal open.'
printf '%s\n' "$value" > "$pipe"
unset value
echo 'Password delivered to the local receiver.'
