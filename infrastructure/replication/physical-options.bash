# Shared by the offline config check and the candidate launch.
mysql_image=mysql@sha256:7dcddc01f13bab2f15cde676d44d01f61fc9f99fe7785e86196dfc07d358ae2b
pxb_image=percona/percona-xtrabackup@sha256:2632657137c57a0ed626f2c731880f57a0dec368bcaf369a75f7c5321ac4de04
prefix=matjari-t08-hiba-physical
node=$prefix-1
stage=$prefix-stage
data=$prefix-data
isolated=(--pull=never --network none --restart=no --read-only --cap-drop ALL
  --security-opt no-new-privileges=true --cpus 2 --memory 2560m --memory-swap 2560m
  --pids-limit 256 --tmpfs /tmp:rw,noexec,nosuid,size=256m,mode=1777)
server=("${isolated[@]}" --user 999:999 --entrypoint mysqld
  --tmpfs /var/run/mysqld:rw,noexec,nosuid,size=8m,mode=0710,uid=999,gid=0)
options=(--no-defaults --datadir=/var/lib/mysql --server-id=8203 --skip-networking
  --mysqlx=OFF --skip-replica-start --event-scheduler=DISABLED --persisted-globals-load=OFF
  --local-infile=OFF --secure-file-priv=NULL --skip-ssl --skip-auto-generate-certs
  --plugin-load-add=auth_socket.so --socket=/var/run/mysqld/hiba.sock
  --pid-file=/var/run/mysqld/hiba.pid --gtid-mode=ON --enforce-gtid-consistency=ON
  --log-bin=physical-bin --relay-log=physical-relay --binlog-format=ROW
  --read-only=ON --super-read-only=ON --innodb-page-size=16384 --lower-case-table-names=0
  --innodb-buffer-pool-size=1G --innodb-redo-log-capacity=512M --max-connections=32)
