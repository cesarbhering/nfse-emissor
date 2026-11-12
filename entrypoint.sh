#!/bin/sh
# Converte o PFX em PEM em /run/nfse e inicia o servico. Falha de conversao
# NUNCA derruba o container: grava erro.txt e sobe assim mesmo (/v1/saude mostra).
# Manter em sincronia com converterPfx() em src/cert.js (mesmas flags).
D=/run/nfse
mkdir -p "$D" && chmod 700 "$D"
rm -f "$D/erro.txt" "$D/cert.pem" "$D/key.pem"

converte() {
  openssl pkcs12 $1 -in "$NFSE_CERT_PFX" -passin env:NFSE_CERT_SENHA -nokeys -clcerts -out "$D/cert.pem" 2>/dev/null &&
  openssl pkcs12 $1 -in "$NFSE_CERT_PFX" -passin env:NFSE_CERT_SENHA -nocerts -nodes -out "$D/key.pem" 2>/dev/null
}

if ! converte "" && ! converte "-legacy"; then
  rm -f "$D/cert.pem" "$D/key.pem"
  echo "falha ao converter PFX (senha incorreta ou arquivo invalido)" > "$D/erro.txt"
fi
chmod 600 "$D"/*.pem 2>/dev/null

exec node src/server.js
