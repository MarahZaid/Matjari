#!/usr/bin/env bash
# Read-only verification. Supply Alaa's independently reported digest.
set -euo pipefail
[[ $# == 1 && $1 =~ ^[a-f0-9]{64}$ ]]
cd "$HOME/t08-private"
cert=/mnt/d/Downloads/hiba-f.pem
echo "$1  $cert" | sha256sum -c -
echo '87493ce3c5fa474352f3d3c791224ae646c76e056a5a3c5090d573850d29fe16  ca.pem' | sha256sum -c -
openssl verify -purpose sslserver -verify_hostname desktop-feqilqq.tail6c7067.ts.net -CAfile ca.pem "$cert"
key=batch-f/server-key.pem
[[ ! -L $key && $(stat -c %a:%u "$key") == "600:$UID" ]]
pub=$(openssl pkey -in "$key" -pubout)
[[ -n $pub && $pub == "$(openssl x509 -in "$cert" -pubkey -noout)" ]]
openssl x509 -in "$cert" -noout -dates -subject -issuer
