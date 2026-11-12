import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { construirApp } from '../src/app.js';
import { abrirDb } from '../src/db.js';
import { hashChave } from '../src/auth.js';

process.env.LOG_LEVEL = 'silent';

function montar() {
  const db = abrirDb(':memory:');
  const a = db.clientes.criar({ nome: 'A', chaveHash: hashChave('chave-a') });
  db.clientes.criar({ nome: 'B', chaveHash: hashChave('chave-b') });
  const nota = db.notas.criar({
    clienteId: a.id, referencia: 'r', valorCentavos: 100, competencia: '2026-11-12', descricao: 'S',
  });
  return { db, app: construirApp({ db }), nota };
}
const H = (k = 'chave-a') => ({ authorization: `Bearer ${k}` });

test('PDF serve os bytes do arquivo', async () => {
  const { db, app, nota } = montar();
  const f = join(mkdtempSync(join(tmpdir(), 'nfse-')), 'a.pdf');
  const bytes = Buffer.from('%PDF-1.4 teste\x00\xff');
  writeFileSync(f, bytes);
  db.notas.atualizar(nota.id, { danfse_path: f, numero_nfse: '42' });
  const r = await app.inject({ method: 'GET', url: `/v1/notas/${nota.id}/pdf`, headers: H() });
  assert.equal(r.statusCode, 200);
  assert.equal(r.headers['content-type'], 'application/pdf');
  assert.equal(r.headers['content-disposition'], 'inline; filename="nfse-42.pdf"');
  assert.deepEqual(r.rawPayload, bytes);
});

test('PDF 404: sem danfse_path, arquivo ausente, nota de outro cliente', async () => {
  const { db, app, nota } = montar();
  const url = `/v1/notas/${nota.id}/pdf`;
  let r = await app.inject({ method: 'GET', url, headers: H() });
  assert.equal(r.statusCode, 404);
  assert.deepEqual(r.json(), { erro: 'nao_encontrada' });
  db.notas.atualizar(nota.id, { danfse_path: '/nao/existe.pdf' });
  r = await app.inject({ method: 'GET', url, headers: H() });
  assert.equal(r.statusCode, 404);
  const f = join(mkdtempSync(join(tmpdir(), 'nfse-')), 'a.pdf');
  writeFileSync(f, 'x');
  db.notas.atualizar(nota.id, { danfse_path: f });
  r = await app.inject({ method: 'GET', url, headers: H('chave-b') });
  assert.equal(r.statusCode, 404);
});

test('XML serve xml_nfse; 404 quando ausente ou de outro cliente', async () => {
  const { db, app, nota } = montar();
  const url = `/v1/notas/${nota.id}/xml`;
  assert.equal((await app.inject({ method: 'GET', url, headers: H() })).statusCode, 404);
  db.notas.atualizar(nota.id, { xml_nfse: '<NFSe>ok</NFSe>' });
  const r = await app.inject({ method: 'GET', url, headers: H() });
  assert.equal(r.statusCode, 200);
  assert.match(r.headers['content-type'], /^application\/xml/);
  assert.equal(r.body, '<NFSe>ok</NFSe>');
  assert.equal((await app.inject({ method: 'GET', url, headers: H('chave-b') })).statusCode, 404);
});
