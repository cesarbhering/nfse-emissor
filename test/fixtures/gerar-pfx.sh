#!/bin/sh
# Gera um PFX autoassinado descartavel em $1 (diretorio existente). Senha: teste.
set -e
d="$1"
openssl req -x509 -newkey rsa:2048 -nodes -days 365 \
  -subj "/CN=EMPRESA TESTE:11222333000181" \
  -keyout "$d/k.tmp" -out "$d/c.tmp" 2>/dev/null
openssl pkcs12 -export -inkey "$d/k.tmp" -in "$d/c.tmp" -passout pass:teste -out "$d/teste.pfx"
rm -f "$d/k.tmp" "$d/c.tmp"
