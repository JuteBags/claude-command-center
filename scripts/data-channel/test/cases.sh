#!/bin/bash
# Runs inside the throwaway ubuntu+nginx container of run.sh. /src = the repo (read-only), /t = this directory.
cp /t/systemctl /usr/local/sbin/systemctl
P=0 F=0; ok() { if eval "$2"; then echo "PASS $1"; P=$((P+1)); else echo "FAIL $1"; F=$((F+1)); fi; }
SETUP=/src/scripts/data-channel/setup.sh
fp() { timeout 5 openssl s_client -connect 127.0.0.1:443 ${1:+-servername $1} </dev/null 2>/dev/null | openssl x509 -noout -subject 2>/dev/null; }
code() { curl -s -o /dev/null -w '%{http_code}' --max-time 5 "$@"; }
mkdir -p /etc/work; openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -days 30 -subj /CN=work-site -keyout /etc/work/k -out /etc/work/c >/dev/null 2>&1
work443() { cat > /etc/nginx/sites-available/work <<W
server { listen 443 ssl default_server; ${1:-listen [::]:443 ssl default_server;} server_name work.example; ssl_certificate /etc/work/c; ssl_certificate_key /etc/work/k; location / { return 200 "work\n"; } }
W
ln -sf /etc/nginx/sites-available/work /etc/nginx/sites-enabled/work; }
work443; nginx; sleep 0.5
before_default=$(cat /etc/nginx/sites-enabled/default | md5sum)

echo "== 1. install on a box like ours (default on 80, a work site on 443, IPv4 and IPv6)"
$SETUP install --user=ubuntu --data-port=7702; r=$?
ok "install exits 0" "[ $r = 0 ]"
ok "site file + link" "[ -f /etc/nginx/sites-available/zz-ccc-data ] && [ \"\$(readlink /etc/nginx/sites-enabled/zz-ccc-data)\" = /etc/nginx/sites-available/zz-ccc-data ]"
ok "IPv6 listens kept (the box has them)" "grep -q 'listen \[::\]:80;' /etc/nginx/sites-available/zz-ccc-data && grep -q 'listen \[::\]:443 ssl;' /etc/nginx/sites-available/zz-ccc-data"
ok "hook + units installed, path/timer enabled" "[ -x /usr/local/lib/ccc/ccc-data-tls ] && [ -f /var/lib/enabled.ccc-data-tls.path ] && [ -f /var/lib/enabled.ccc-data-tls.timer ]"
ok "placeholder cert, root 0600" "[ \"\$(stat -c '%U %a' /etc/ccc/data-tls/data.key)\" = 'root 600' ]"
ok "hook first run: no certificate yet, exit 0" "grep -q 'no certificate yet' /var/log/hook.log && [ ! -f /var/lib/failed ]"
ok "default site file untouched" "[ \"\$(md5sum < /etc/nginx/sites-enabled/default)\" = \"$before_default\" ]"
ok "bare IP :443 still the work site's cert" "fp | grep -q work-site"
ok "bare IP :80 still the default site (200)" "[ \$(code http://127.0.0.1/) = 200 ]"
ok "unknown name :443 still the work site" "[ \"\$(curl -sk --resolve x.example:443:127.0.0.1 https://x.example/)\" = work ]"
ok "our name: challenge path proxied (502: nothing on 7702 here)" "[ \$(code --resolve 1-2-3-4.sslip.io:80:127.0.0.1 http://1-2-3-4.sslip.io/.well-known/acme-challenge/t) = 502 ]"
ok "our name: other path 404" "[ \$(code --resolve 1-2-3-4.sslip.io:80:127.0.0.1 http://1-2-3-4.sslip.io/api/state) = 404 ]"
ok "our name :443 /ws proxied (502), / 404" "[ \$(code -k --resolve 1-2-3-4.sslip.io:443:127.0.0.1 https://1-2-3-4.sslip.io/ws) = 502 ] && [ \$(code -k --resolve 1-2-3-4.sslip.io:443:127.0.0.1 https://1-2-3-4.sslip.io/) = 404 ]"
ok "look-alike name goes to the work site" "[ \"\$(curl -sk --resolve 1-2-3-4.sslip.io.evil.example:443:127.0.0.1 https://1-2-3-4.sslip.io.evil.example/)\" = work ]"

echo "== 2. CCC writes a certificate: the hook installs it"
mkdir -p /home/ubuntu/.config/ccc/tls; openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -days 30 -subj /CN=ccc -addext subjectAltName=DNS:1-2-3-4.sslip.io -keyout /home/ubuntu/.config/ccc/tls/data.key -out /home/ubuntu/.config/ccc/tls/data.crt >/dev/null 2>&1
chown -R ubuntu:ubuntu /home/ubuntu/.config
systemctl start ccc-data-tls.service
ok "hook installed it, served for our name" "grep -q installed /var/log/hook.log && fp 1-2-3-4.sslip.io | grep -q 'CN *= *ccc'"
ok "bare IP still the work site" "fp | grep -q work-site"

echo "== 3. re-install is clean (same files, IPv6 still mirrored from the other sites, not from ours)"
$SETUP install --user=ubuntu --data-port=7702 >/dev/null; r=$?
ok "re-install exits 0, cert kept" "[ $r = 0 ] && fp 1-2-3-4.sslip.io | grep -q 'CN *= *ccc'"
ok "re-install keeps IPv6 lines" "grep -q 'listen \[::\]:443 ssl;' /etc/nginx/sites-available/zz-ccc-data"

echo "== 3b. preview links (--previews=2): p<n> names get their own block; nothing else changes"
$SETUP install --user=ubuntu --data-port=7702 --previews=2 >/tmp/o 2>&1; r=$?
ok "install --previews exits 0" "[ $r = 0 ]"
ok "p1 name :443 / proxied (502: nothing on 7702 here)" "[ \$(code -k --resolve p1.1-2-3-4.sslip.io:443:127.0.0.1 https://p1.1-2-3-4.sslip.io/some/app.js) = 502 ]"
ok "p1 name :443 enter path proxied" "[ \$(code -k --resolve p1.1-2-3-4.sslip.io:443:127.0.0.1 'https://p1.1-2-3-4.sslip.io/__ccc/enter?t=x') = 502 ]"
ok "p1 name :80 challenge proxied, other path 404" "[ \$(code --resolve p1.1-2-3-4.sslip.io:80:127.0.0.1 http://p1.1-2-3-4.sslip.io/.well-known/acme-challenge/t) = 502 ] && [ \$(code --resolve p1.1-2-3-4.sslip.io:80:127.0.0.1 http://p1.1-2-3-4.sslip.io/x) = 404 ]"
ok "channel name unchanged: /ws 502, / 404" "[ \$(code -k --resolve 1-2-3-4.sslip.io:443:127.0.0.1 https://1-2-3-4.sslip.io/ws) = 502 ] && [ \$(code -k --resolve 1-2-3-4.sslip.io:443:127.0.0.1 https://1-2-3-4.sslip.io/) = 404 ]"
ok "bare IP and unknown names still the work site" "fp | grep -q work-site && [ \"\$(curl -sk --resolve x.example:443:127.0.0.1 https://x.example/)\" = work ]"
ok "look-alike preview name goes to the work site" "[ \"\$(curl -sk --resolve p1.1-2-3-4.sslip.io.evil.example:443:127.0.0.1 https://p1.1-2-3-4.sslip.io.evil.example/)\" = work ]"
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -days 30 -subj /CN=cccp -addext subjectAltName=DNS:1-2-3-4.sslip.io,DNS:p1.1-2-3-4.sslip.io,DNS:p2.1-2-3-4.sslip.io -keyout /home/ubuntu/.config/ccc/tls/data.key -out /home/ubuntu/.config/ccc/tls/data.crt >/dev/null 2>&1
chown -R ubuntu:ubuntu /home/ubuntu/.config
systemctl start ccc-data-tls.service; sleep 1; sed "s/^/    hook: /" /var/log/hook.log
ok "hook installs a certificate with the p<n> names; served for both" "fp 1-2-3-4.sslip.io | grep -q 'CN *= *cccp' && fp p2.1-2-3-4.sslip.io | grep -q 'CN *= *cccp'"
grep -q 'previews 2' /etc/ccc/data-channel.installed; ok "manifest records previews" "[ \$? = 0 ]"
$SETUP install --user=ubuntu --data-port=7702 >/dev/null 2>&1
ok "re-install without --previews: p1 name back to the work site" "[ \"\$(curl -sk --resolve p1.1-2-3-4.sslip.io:443:127.0.0.1 https://p1.1-2-3-4.sslip.io/)\" = work ]"

echo "== 4. status, then uninstall"
$SETUP status | head -3
$SETUP uninstall; r=$?
ok "uninstall exits 0, all gone" "[ $r = 0 ] && [ ! -e /etc/nginx/sites-enabled/zz-ccc-data ] && [ ! -e /etc/nginx/sites-available/zz-ccc-data ] && [ ! -e /usr/local/lib/ccc ] && [ ! -e /etc/ccc ] && ! ls /etc/systemd/system/ccc-data-tls.* 2>/dev/null"
sleep 1; ok "after uninstall our name falls to the work site" "[ \"\$(curl -sk --resolve 1-2-3-4.sslip.io:443:127.0.0.1 https://1-2-3-4.sslip.io/)\" = work ]"

echo "== 5. no IPv6 on 443 elsewhere: ours gets none either"
work443 " "; nginx -s reload; sleep 1
$SETUP install --user=ubuntu >/dev/null; r=$?
ok "install ok, no [::]:443 line, [::]:80 kept" "[ $r = 0 ] && ! grep -q 'listen \[::\]:443' /etc/nginx/sites-available/zz-ccc-data && grep -q 'listen \[::\]:80;' /etc/nginx/sites-available/zz-ccc-data"
$SETUP uninstall >/dev/null; work443; nginx -s reload; sleep 1

echo "== 6. refusals change nothing"
snap() { find /etc/nginx /etc/ccc /usr/local/lib/ccc /etc/systemd/system -type f -o -type l 2>/dev/null | sort | xargs md5sum 2>/dev/null | md5sum; }
s0=$(snap)
echo 'server { listen 10.9.8.7:443 ssl; server_name other.example; ssl_certificate /etc/work/c; ssl_certificate_key /etc/work/k; }' > /etc/nginx/sites-enabled/addr; s0=$(snap)
$SETUP install --user=ubuntu >/tmp/o 2>&1; r=$?; sleep 1
ok "a site on one address: refused, nothing changed" "[ $r != 0 ] && grep -q 'single address' /tmp/o && [ \"\$(snap)\" = \"$s0\" ]"
rm /etc/nginx/sites-enabled/addr
echo '# not ours' > /etc/nginx/sites-available/zz-ccc-data; s0=$(snap)
$SETUP install --user=ubuntu >/tmp/o 2>&1; r=$?; sleep 1
ok "a foreign zz-ccc-data: refused, nothing changed" "[ $r != 0 ] && grep -q 'is not CCC' /tmp/o && [ \"\$(snap)\" = \"$s0\" ]"
rm /etc/nginx/sites-available/zz-ccc-data
$SETUP install --user='root' >/tmp/o 2>&1; ok "user root refused" "[ \$? != 0 ]"
$SETUP install --user=ubuntu --home='/home/ubuntu/x;rm -rf /' >/tmp/o 2>&1; ok "odd home refused" "[ \$? != 0 ] && grep -q 'bad CCC home' /tmp/o"
$SETUP install --user=ubuntu --host='a.example;x' >/tmp/o 2>&1; ok "odd host refused" "[ \$? != 0 ]"

echo "== 7. nginx -t fails with the site: taken out, nothing else installed"
mkdir -p /etc/ccc/data-tls; echo garbage > /etc/ccc/data-tls/data.crt; echo garbage > /etc/ccc/data-tls/data.key
$SETUP install --user=ubuntu >/tmp/o 2>&1; r=$?; sleep 1
ok "fails, site removed, no hook/units, nginx still serving work" "[ $r != 0 ] && [ ! -e /etc/nginx/sites-enabled/zz-ccc-data ] && [ ! -e /usr/local/lib/ccc/ccc-data-tls ] && ! ls /etc/systemd/system/ccc-data-tls.* 2>/dev/null && fp | grep -q work-site"
rm -rf /etc/ccc

echo "== 8. would ours become the default for :443? taken out"
rm /etc/nginx/sites-enabled/work; sed 's/ default_server//g' /etc/nginx/sites-available/work > /etc/nginx/sites-available/zzz-work; ln -s /etc/nginx/sites-available/zzz-work /etc/nginx/sites-enabled/zzz-work; nginx -s reload; sleep 1
ok "(setup) bare IP gives the work cert" "fp | grep -q work-site"
$SETUP install --user=ubuntu >/tmp/o 2>&1; r=$?; sleep 1
sleep 1; ok "default cert would change: refused and taken out" "[ $r != 0 ] && grep -q 'default certificate' /tmp/o && [ ! -e /etc/nginx/sites-enabled/zz-ccc-data ] && fp | grep -q work-site && [ ! -e /etc/ccc ]"
rm /etc/nginx/sites-enabled/zzz-work /etc/nginx/sites-available/zzz-work; work443; nginx -s reload; sleep 1

echo "== 9. exact name (dataHost) and another https port"
$SETUP install --user=ubuntu --host=ccc.example.org --https-port=8443 >/dev/null; r=$?
ok "install ok; serves only that name on 8443" "[ $r = 0 ] && [ \$(code -k --resolve ccc.example.org:8443:127.0.0.1 https://ccc.example.org:8443/) = 404 ] && grep -q \"NAME_RE='ccc\\\\\\\\.example\\\\\\\\.org'\" /usr/local/lib/ccc/ccc-data-tls"
ok "no IPv6 on 8443 (nobody else listens there)" "! grep -q 'listen \[::\]:8443' /etc/nginx/sites-available/zz-ccc-data"
$SETUP uninstall >/dev/null

echo "== 10. conf.d layout (no sites-enabled include)"
sed -i 's|^\s*include /etc/nginx/sites-enabled/\*;|#&|' /etc/nginx/nginx.conf; cp /etc/nginx/sites-available/work /etc/nginx/conf.d/work.conf; sed 's/default_server//' /etc/nginx/sites-available/default > /etc/nginx/conf.d/default.conf; nginx -s reload; sleep 1
$SETUP install --user=ubuntu >/dev/null; r=$?
ok "installs to conf.d/zz-ccc-data.conf; bare IP still work" "[ $r = 0 ] && [ -f /etc/nginx/conf.d/zz-ccc-data.conf ] && fp | grep -q work-site"
$SETUP uninstall >/dev/null; ok "uninstall removes it" "[ ! -e /etc/nginx/conf.d/zz-ccc-data.conf ]"
echo "RESULT pass=$P fail=$F"
