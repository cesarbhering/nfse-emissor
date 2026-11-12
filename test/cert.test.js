import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { carregarCert, converterPfx, estadoCert } from '../src/cert.js';
import { construirApp } from '../src/app.js';
import { abrirDb } from '../src/db.js';
import { criarCliente } from '../src/cli.js';

process.env.LOG_LEVEL = 'silent';
const GERAR = fileURLToPath(new URL('./fixtures/gerar-pfx.sh', import.meta.url));

function pfx() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nfse-pfx-'));
  execFileSync('sh', [GERAR, dir]);
  return { dir, pfx: path.join(dir, 'teste.pfx') };
}
const saida = () => fs.mkdtempSync(path.join(os.tmpdir(), 'nfse-out-'));

test('conversao produz key.pem e cert.pem', () => {
  const p = pfx(); const out = saida();
  const r = converterPfx({ pfx: p.pfx, senha: 'teste', dir: out });
  assert.equal(r.ok, true);
  assert.ok(fs.existsSync(path.join(out, 'cert.pem')));
  assert.ok(fs.existsSync(path.join(out, 'key.pem')));
});

test('carregarCert ok com cnpj do subject', () => {
  const p = pfx(); const out = saida();
  converterPfx({ pfx: p.pfx, senha: 'teste', dir: out });
  const c = carregarCert(out);
  assert.equal(c.ok, true);
  assert.equal(c.cnpj, '11222333000181');
  assert.ok(c.validoAte instanceof Date);
  assert.match(c.key, /PRIVATE KEY/);
  const e = estadoCert(c, '11222333000181');
  assert.equal(e.ok, true);
  assert.equal(e.cnpj_confere, true);
  assert.ok(e.dias_para_vencer >= 364 && e.dias_para_vencer <= 365);
  assert.equal(estadoCert(c, '99999999999999').cnpj_confere, false);
  const futuro = estadoCert(c, '11222333000181', new Date(Date.now() + 400 * 864e5));
  assert.equal(futuro.ok, false);
});

test('senha errada: ok false', () => {
  const p = pfx(); const out = saida();
  const r = converterPfx({ pfx: p.pfx, senha: 'errada', dir: out });
  assert.equal(r.ok, false);
  const c = carregarCert(out);
  assert.equal(c.ok, false);
  assert.ok(c.motivo);
});

test('erro.txt vira motivo', () => {
  const out = saida();
  fs.writeFileSync(path.join(out, 'erro.txt'), 'senha incorreta\n');
  assert.deepEqual(carregarCert(out), { ok: false, motivo: 'senha incorreta' });
  assert.deepEqual(carregarCert(saida()), { ok: false, motivo: 'arquivos ausentes' });
});

test('certificado invalido nao derruba o servico', async () => {
  const db = abrirDb(':memory:');
  const cert = { ok: false, motivo: 'senha incorreta', estado: () => ({ ok: false, motivo: 'senha incorreta' }) };
  const app = construirApp({ db, cert });
  const { chave } = criarCliente(db, 'C');
  const r = await app.inject({
    method: 'POST', url: '/v1/notas', headers: { authorization: `Bearer ${chave}` },
    payload: {
      referencia: 'ped-1', valor_centavos: 1990, competencia: '2026-11-12', descricao: 'Servico',
      tomador: { documento: '123.456.789-09', nome: 'Fulano' },
    },
  });
  assert.equal(r.statusCode, 202);
  const s = await app.inject({ method: 'GET', url: '/v1/saude' });
  assert.equal(s.json().certificado.ok, false);
});
