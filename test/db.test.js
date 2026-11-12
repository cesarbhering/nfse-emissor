import { test } from 'node:test';
import assert from 'node:assert/strict';
import { abrirDb } from '../src/db.js';

const base = (o = {}) => ({
  clienteId: null,
  referencia: 'ref-1',
  valorCentavos: 1990,
  competencia: '2026-11-01',
  descricao: 'Servico de teste',
  tomadorDoc: '12345678909',
  tomadorNome: 'Fulano de Tal',
  email: 'x@example.com',
  metadados: { a: 1 },
  ...o,
});

function novo() {
  const db = abrirDb(':memory:');
  const c = db.clientes.criar({ nome: 'Cliente Teste', chaveHash: 'hash1' });
  return { db, c };
}

test('cria nota com numero 1 e 2 em sequencia', () => {
  const { db, c } = novo();
  const a = db.notas.criar(base({ clienteId: c.id, referencia: 'a' }));
  const b = db.notas.criar(base({ clienteId: c.id, referencia: 'b' }));
  assert.equal(a.numero_dps, 1);
  assert.equal(b.numero_dps, 2);
  assert.equal(a.id.length, 21);
  assert.equal(a.estado, 'pendente');
  assert.deepEqual(JSON.parse(a.metadados), { a: 1 });
});

test('referencia repetida devolve a mesma nota', () => {
  const { db, c } = novo();
  const a = db.notas.criar(base({ clienteId: c.id }));
  const b = db.notas.criar(base({ clienteId: c.id }));
  assert.equal(a.id, b.id);
  const { ultimo } = db.raw.prepare('SELECT ultimo FROM numeracao').get();
  assert.equal(ultimo, 1);
});

test('numeracao sobrevive a rollback', () => {
  const { db, c } = novo();
  db.notas.criar(base({ clienteId: c.id, referencia: 'ok' }));
  assert.throws(() => db.notas.criar(base({ clienteId: c.id, referencia: 'ruim', valorCentavos: 'abc' })));
  assert.throws(() => db.notas.criar(base({ clienteId: 'inexistente', referencia: 'fk' })));
  const { ultimo } = db.raw.prepare('SELECT ultimo FROM numeracao').get();
  assert.equal(ultimo, 1);
  const n = db.notas.criar(base({ clienteId: c.id, referencia: 'prox' }));
  assert.equal(n.numero_dps, 2);
});

test('sem tomador entra como aguardando_tomador', () => {
  const { db, c } = novo();
  const n = db.notas.criar(base({ clienteId: c.id, tomadorDoc: null, tomadorNome: null }));
  assert.equal(n.estado, 'aguardando_tomador');
});

test('limparTomador zera as colunas', () => {
  const { db, c } = novo();
  const n = db.notas.criar(base({ clienteId: c.id }));
  assert.equal(n.tomador_doc, '12345678909');
  assert.equal(n.tomador_nome, 'Fulano de Tal');
  db.notas.limparTomador(n.id);
  const r = db.notas.porId(n.id);
  assert.equal(r.tomador_doc, null);
  assert.equal(r.tomador_nome, null);
});

test('clientes: chave hash e webhook', () => {
  const { db, c } = novo();
  const r = db.clientes.porChaveHash('hash1');
  assert.equal(r.id, c.id);
  assert.equal(r.ativo, 1);
  assert.equal(db.clientes.porChaveHash('nada'), undefined);
  db.clientes.definirWebhook(c.id, { url: 'https://example.com/h', segredo: 's' });
  const r2 = db.clientes.porChaveHash('hash1');
  assert.equal(r2.webhook_url, 'https://example.com/h');
  assert.equal(r2.webhook_segredo, 's');
});

test('notas: atualizar, porReferencia, pendentes, contagem, ultimaEmissao', () => {
  const { db, c } = novo();
  assert.equal(db.ultimaEmissao(), null);
  const a = db.notas.criar(base({ clienteId: c.id, referencia: 'a' }));
  const b = db.notas.criar(base({ clienteId: c.id, referencia: 'b', tomadorDoc: null }));
  assert.equal(db.notas.porReferencia(c.id, 'a').id, a.id);
  const agora = '2026-11-12T12:00:00.000Z';
  assert.equal(db.notas.pendentesParaProcessar(agora).length, 1);
  db.notas.atualizar(a.id, { proxima_tentativa_em: '2026-11-12T13:00:00.000Z' });
  assert.equal(db.notas.pendentesParaProcessar(agora).length, 0);
  db.notas.atualizar(a.id, { estado: 'cancelando', proxima_tentativa_em: agora });
  assert.equal(db.notas.pendentesParaProcessar(agora).length, 1);
  assert.deepEqual(db.notas.contagem(), { pendentes: 1, falhas: 0, rejeitadas: 0, sem_tomador: 0 });
  db.notas.atualizar(b.id, { estado: 'sem_tomador' });
  db.notas.atualizar(a.id, { estado: 'emitida', emitida_em: '2026-11-12T10:00:00.000Z' });
  assert.equal(db.ultimaEmissao(), '2026-11-12T10:00:00.000Z');
  assert.equal(db.notas.contagem().sem_tomador, 1);
});
