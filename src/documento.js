function dv(digs, pesos) {
  const soma = pesos.reduce((s, p, i) => s + Number(digs[i]) * p, 0);
  const r = soma % 11;
  return r < 2 ? 0 : 11 - r;
}

// Aceita CPF (11) ou CNPJ (14) com ou sem pontuacao; devolve null se invalido.
export function validarDocumento(doc) {
  if (typeof doc !== 'string') return null;
  const digitos = doc.replace(/[.\-/\s]/g, '');
  if (!/^\d+$/.test(digitos) || /^(\d)\1+$/.test(digitos)) return null;
  if (digitos.length === 11) {
    const d1 = dv(digitos, [10, 9, 8, 7, 6, 5, 4, 3, 2]);
    const d2 = dv(digitos, [11, 10, 9, 8, 7, 6, 5, 4, 3, 2]);
    return d1 === Number(digitos[9]) && d2 === Number(digitos[10]) ? { tipo: 'CPF', digitos } : null;
  }
  if (digitos.length === 14) {
    const d1 = dv(digitos, [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]);
    const d2 = dv(digitos, [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]);
    return d1 === Number(digitos[12]) && d2 === Number(digitos[13]) ? { tipo: 'CNPJ', digitos } : null;
  }
  return null;
}
