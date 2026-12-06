#!/bin/sh
# Installs or updates Toran on a Debian or Ubuntu server.
# Run as root from inside the unzipped toran folder:
#
#   sh deploy/install.sh               the first household
#   sh deploy/install.sh NAME [PORT]   another, fully separate household on the same server
#
# NAME is lowercase letters, digits and hyphens, for example: sh deploy/install.sh grandma
# Each household gets its own service, system user, data folder, passcode and port.
# Running the script again updates the shared program and restarts every household. Data is untouched,
# and the script never deletes anything.
set -e
if [ "$(id -u)" != "0" ]; then echo "Run this as root (sudo sh deploy/install.sh)."; exit 1; fi
if [ ! -f server.js ]; then echo "Run this from inside the toran folder."; exit 1; fi
if ! command -v node >/dev/null 2>&1; then
  echo "Node.js is not installed. Install it first:  apt install -y nodejs"; exit 1
fi

NAME="$1"; PORT="$2"
if [ -n "$NAME" ]; then
  case "$NAME" in
    *[!a-z0-9-]*|-*) echo "Use only lowercase letters, digits and hyphens for the name."; exit 1;;
  esac
  if [ "${#NAME}" -gt 24 ]; then echo "Keep the name to 24 characters or fewer."; exit 1; fi
  SVC="toran-$NAME"
else
  SVC="toran"
fi
DATA="/var/lib/$SVC"
UNIT="/etc/systemd/system/$SVC.service"

# the port: the one given, else the one this household already uses, else the next free one from 8787
if [ -z "$PORT" ] && [ -f "$UNIT" ]; then PORT=$(sed -n 's/^Environment=PORT=//p' "$UNIT" | head -1); fi
if [ -z "$PORT" ]; then
  PORT=8787
  while grep -qsx "Environment=PORT=$PORT" /etc/systemd/system/toran.service /etc/systemd/system/toran-*.service; do PORT=$((PORT + 1)); done
fi
case "$PORT" in *[!0-9]*|"") echo "The port must be a number."; exit 1;; esac

id "$SVC" >/dev/null 2>&1 || useradd --system --home-dir /opt/toran --shell /usr/sbin/nologin "$SVC"
mkdir -p /opt/toran/public "$DATA/import"
cp server.js package.json /opt/toran/
cp -r public/. /opt/toran/public/
chown -R "$SVC:$SVC" "$DATA"
chmod 700 "$DATA"

# write the service file once; later runs leave it alone so your own settings in it survive
if [ ! -f "$UNIT" ]; then
  sed -e "s#^Description=.*#Description=Toran household board ($SVC)#" \
      -e "s#^User=.*#User=$SVC#" \
      -e "s#^Environment=PORT=.*#Environment=PORT=$PORT#" \
      -e "s#^Environment=TORAN_DATA=.*#Environment=TORAN_DATA=$DATA#" \
      -e "s#^ReadWritePaths=.*#ReadWritePaths=$DATA#" \
      deploy/toran.service > "$UNIT"
fi
systemctl daemon-reload
systemctl enable "$SVC" >/dev/null 2>&1
systemctl restart "$SVC"
# the program is shared, so the other households restart onto the new version too
for other in /etc/systemd/system/toran.service /etc/systemd/system/toran-*.service; do
  [ -f "$other" ] || continue
  o=$(basename "$other" .service)
  [ "$o" = "$SVC" ] || systemctl try-restart "$o" || true
done
sleep 2
systemctl --no-pager --lines=0 status "$SVC" || true
echo
echo "$SVC is listening on 127.0.0.1:$PORT, with its data in $DATA."
echo "Give it its own address: copy deploy/nginx.conf or deploy/Caddyfile, set the host name, and use port $PORT."
if ! command -v convert >/dev/null 2>&1 && ! command -v magick >/dev/null 2>&1; then
  echo "To import photos from a folder, also run:  apt install -y imagemagick"
fi
echo "Household passcode: $(cat "$DATA/passcode.txt" 2>/dev/null || echo "see: journalctl -u $SVC")"
