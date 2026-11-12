#!/bin/bash
# Exposes the emitter admin area: 1) Cloudflare Access (OTP app + policy) BEFORE 2) DNS and 3) tunnel ingress.
# Steps are separate: ./ligar-access.sh access | dns | ingress
# Reads credentials from env files on the host (never from this repo).
set -euo pipefail
. /root/.cloudflare-acc-level.env              # CF_ACCOUNT_ID + DNS zone token (CF_API_TOKEN)
[ -f /root/.cloudflare-access.env ] && . /root/.cloudflare-access.env   # CF_ACCESS_TOKEN
HOST="${HOST:-emissor.placacompleta.com.br}"
APPNAME="${APPNAME:-Emissor NFS-e}"
SERVICE="${SERVICE:-http://localhost:8405}"
EMAILS="${EMAILS:-}"                           # space-separated allow list for the Access policy; no default
ZONE="${CF_ZONE_ID:-}"
TUN="${CF_TUNNEL_ID:-}"
need(){ [ -n "$2" ] || { echo "ERRO: $1 nao definido (ponha em /root/.cloudflare-acc-level.env ou /root/.cloudflare-access.env)" >&2; exit 1; }; }
API=https://api.cloudflare.com/client/v4
A="$API/accounts/$CF_ACCOUNT_ID/access"
ax(){ curl -s -H "Authorization: Bearer $CF_ACCESS_TOKEN" -H 'Content-Type: application/json' "$@"; }

case "${1:-}" in
access)
  [ -n "$EMAILS" ] || { echo "ERRO: EMAILS nao definido (ex.: EMAILS='a@x.com b@y.com' $0 access)" >&2; exit 1; }
  IDP=$(ax "$A/identity_providers" | python3 -c 'import sys,json;r=[i["id"] for i in json.load(sys.stdin)["result"] if i["type"]=="onetimepin"];print(r[0] if r else "")')
  if [ -z "$IDP" ]; then
    IDP=$(ax -X POST "$A/identity_providers" -d '{"name":"Codigo por e-mail","type":"onetimepin","config":{}}' | python3 -c 'import sys,json;d=json.load(sys.stdin);print(d["result"]["id"]) if d["success"] else sys.exit(str(d["errors"]))')
  fi
  echo "IdP OTP: $IDP"
  APP=$(ax "$A/apps" | python3 -c "import sys,json;r=[a['id'] for a in json.load(sys.stdin)['result'] if a.get('domain')=='$HOST'];print(r[0] if r else '')")
  if [ -z "$APP" ]; then
    APP=$(ax -X POST "$A/apps" -d "{\"name\":\"$APPNAME\",\"domain\":\"$HOST\",\"type\":\"self_hosted\",\"session_duration\":\"720h\",\"allowed_idps\":[\"$IDP\"],\"auto_redirect_to_identity\":true,\"app_launcher_visible\":false}" | python3 -c 'import sys,json;d=json.load(sys.stdin);print(d["result"]["id"]) if d["success"] else sys.exit(str(d["errors"]))')
  fi
  echo "App: $APP"
  N=$(ax "$A/apps/$APP/policies" | python3 -c 'import sys,json;print(len(json.load(sys.stdin)["result"]))')
  if [ "$N" = 0 ]; then
    INC=$(python3 -c 'import sys,json;print(json.dumps([{"email":{"email":e}} for e in sys.argv[1].split()]))' "$EMAILS")
    ax -X POST "$A/apps/$APP/policies" -d "{\"name\":\"Time\",\"decision\":\"allow\",\"precedence\":1,\"session_duration\":\"720h\",\"include\":$INC}" | python3 -c 'import sys,json;d=json.load(sys.stdin);print("Politica:",d["result"]["id"]) if d["success"] else sys.exit(str(d["errors"]))'
  fi
  ax "$A/apps/$APP" | python3 -c 'import sys,json;a=json.load(sys.stdin)["result"];print(a["domain"],a["session_duration"],a["allowed_idps"])'
  ;;
dns)
  need CF_ZONE_ID "$ZONE"; need CF_TUNNEL_ID "$TUN"
  curl -s -X POST -H "Authorization: Bearer $CF_API_TOKEN" -H 'Content-Type: application/json' "$API/zones/$ZONE/dns_records" \
    -d "{\"type\":\"CNAME\",\"name\":\"$HOST\",\"content\":\"$TUN.cfargotunnel.com\",\"proxied\":true,\"comment\":\"$APPNAME (atras do Access)\"}" \
    | python3 -c 'import sys,json;d=json.load(sys.stdin);print("DNS ok" if d["success"] else d["errors"])'
  ;;
ingress)
  C=/etc/cloudflared/config.yml
  grep -q "$HOST" $C && { echo "ja no ingress"; exit 0; }
  BAK=$C.bak-$(date +%Y%m%d-%H%M)-emissor
  cp $C "$BAK"
  HOST="$HOST" SERVICE="$SERVICE" APPNAME="$APPNAME" python3 - "$C" <<'PY'
import os, sys
p = sys.argv[1]; s = open(p).read()
bloco = "  # %s, atras do Cloudflare Access\n  - hostname: %s\n    service: %s\n\n  - service: http_status:404\n" % (os.environ["APPNAME"], os.environ["HOST"], os.environ["SERVICE"])
assert s.count("  - service: http_status:404\n") == 1
open(p, "w").write(s.replace("  - service: http_status:404\n", bloco))
PY
  if ! cloudflared tunnel --config $C ingress validate; then
    cp "$BAK" $C; echo "ERRO: ingress invalido, config restaurada de $BAK" >&2; exit 1
  fi
  systemctl restart cloudflared      # NEVER SIGHUP/reload (drops the tunnel)
  sleep 8; systemctl is-active cloudflared
  for h in placacompleta.com.br www.placacompleta.com.br app.placacompleta.com.br staging.placacompleta.com.br $HOST; do
    echo "$h $(curl -s -o /dev/null -w '%{http_code}' --max-time 15 https://$h/)"; done
  ;;
*) echo "uso: $0 access|dns|ingress"; exit 1;;
esac
