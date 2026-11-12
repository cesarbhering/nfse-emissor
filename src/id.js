import { randomBytes } from 'node:crypto';

const ALFABETO = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-';

// 21 caracteres, 64 simbolos (6 bits cada): sem vies de modulo.
export function gerarId() {
  const bytes = randomBytes(21);
  let id = '';
  for (let i = 0; i < 21; i++) id += ALFABETO[bytes[i] & 63];
  return id;
}
