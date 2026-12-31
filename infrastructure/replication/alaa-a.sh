#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
python3 alaa-b.py check
read -rp 'Alaa only, confirm isolated setup and unique ID 8201 [APPROVE A]: ' ok
[[ $ok == 'APPROVE A' ]]
sudo -v
base=/var/lib/matjari-t08
cfg=/etc/matjari-t08.cnf
unit=matjari-t08
[[ $(/usr/sbin/mysqld --no-defaults --version) == *8.0.46* ]]
test -r /usr/lib/mysql/plugin/auth_socket.so
[[ $(stat -fc %T /sys/fs/cgroup) == cgroup2fs ]]
grep -qw cpu /sys/fs/cgroup/cgroup.controllers
grep -qw memory /sys/fs/cgroup/cgroup.controllers
[[ $(systemctl show -p LoadState --value "$unit.service") == not-found ]]
sudo test ! -e "$cfg"
sudo mkdir -m 0750 "$base"
sudo chown root:mysql "$base"
sudo install -o root -g mysql -m 0640 alaa.cnf "$cfg"
sudo install -d -o mysql -g mysql -m 0700 "$base"/{data,tmp,bin,run}
props=(-p User=mysql -p Group=mysql -p UMask=0077 -p CPUQuota=150%
       -p MemoryHigh=4G -p MemoryMax=5G -p MemorySwapMax=0 -p Nice=10
       -p IOWeight=25 -p Restart=no -p TimeoutStopSec=infinity
       -p 'InaccessiblePaths=-/var/lib/mysql -/run/mysqld -/var/log/mysql')
if [[ -e /sys/module/apparmor/parameters/enabled ]] && [[ $(sudo cat /sys/module/apparmor/parameters/enabled) == Y ]]; then
  profile=/etc/apparmor.d/usr.sbin.mysqld
  sudo test ! -e /etc/apparmor.d/matjari-t08
  grep -Fxq '/usr/sbin/mysqld {' "$profile"
  # Separate named profile, no executable attachment or shared profile reload.
  sed -e 's|^/usr/sbin/mysqld {$|profile matjari-t08 {|' \
      -e '/local\/usr.sbin.mysqld/d' -e '/^  \/var\/lib\/mysql/d' \
      -e '/^}/i\  /etc/matjari-t08.cnf r,\n  /var/lib/matjari-t08/ r,\n  /var/lib/matjari-t08/** rwk,' "$profile" |
    sudo tee /etc/apparmor.d/matjari-t08 >/dev/null
  sudo apparmor_parser -a /etc/apparmor.d/matjari-t08
  props+=(-p AppArmorProfile=matjari-t08)
fi
daemon=(/usr/sbin/mysqld --defaults-file="$cfg")
sudo systemd-run "${props[@]}" --wait --collect "${daemon[@]}" --validate-config
sudo systemd-run "${props[@]}" --wait --collect "${daemon[@]}" --initialize-insecure
sudo systemd-run "${props[@]}" --unit="$unit" --collect "${daemon[@]}"
for i in {1..90}; do
  sudo test -S "$base/run/server.sock" && break
  sleep 1
done
python3 alaa-b.py bootstrap
