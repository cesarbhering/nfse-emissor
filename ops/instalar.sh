#!/usr/bin/env bash
# Idempotent host installer. Run as root from the repo checkout: ./ops/instalar.sh
# Copies NO certificate and NO password: place the PFX in /opt/nfse-emissor/certs by hand.
set -euo pipefail

AQUI="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
RAIZ="$(dirname "$AQUI")"
BASE="${NFSE_BASE:-/opt/nfse-emissor}"

install -d -m 700 "$BASE" "$BASE/data" "$BASE/data/danfse" "$BASE/certs"
chmod 700 "$BASE" "$BASE/data" "$BASE/data/danfse" "$BASE/certs"

for f in "$AQUI"/pc-nfse-*; do
  install -m 755 "$f" "/usr/local/bin/$(basename "$f")"
done
for u in "$AQUI"/systemd/*.service "$AQUI"/systemd/*.timer; do
  install -m 644 "$u" "/etc/systemd/system/$(basename "$u")"
done

systemctl daemon-reload
systemctl enable --now pc-nfse-backup.timer pc-nfse-check.timer

if [[ ! -e "$BASE/.env" ]]; then
  install -m 600 "$RAIZ/.env.example" "$BASE/.env"
  echo "CRIADO $BASE/.env a partir do .env.example (valores ficticios)."
  echo "  -> Preencha a mao: dados reais da empresa, NFSE_CERT_SENHA, NFSE_ADMIN_USER/SENHA."
else
  echo "$BASE/.env ja existe: mantido."
fi
echo "Certificado: copie o PFX para $BASE/certs/ (chmod 600) manualmente."
systemctl list-timers --no-pager | grep nfse || true
