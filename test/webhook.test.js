import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { abrirDb } from '../src/db.js';
import { hashChave } from '../src/auth.js';
import { criarWebhook } from '../src/webhook.js';

function montar({ webhook = true, respostas = [200] } = {}) {
  const db = abrirDb(':memory:');
  const c = db.clientes.criar({ nome: 'A', chaveHash: hashChave('k') });
  if (webhook) db.clientes.definirWebhook(c.id, { url: 'https://cliente.example/hook', segredo: 'segredo-x' });
  const nota = db.notas.criar({
    clienteId: c.id, referencia: 'r1', valorCentavos: 100, competencia: '2026-11-12', descricao: 'S',
  });
  db.notas.atualizar(nota.id, { estado: 'emitida', numero_nfse: '7', chave_acesso: 'CH', emitida_em: 'x' });
  const chamadas = [];
  const fila = [...respostas];
  const fetch = async (url, opts) => {
    chamadas.push({ url, opts });
    const r = fila.length > 1 ? fila.shift() : fila[0];
    if (r instanceof Error) throw r;
    return { status: r, ok: r >= 200 && r < 300 };
  };
  let t = new Date('2026-11-12T10:00:00Z');
  const agora = () => t;
  const avancar = (min) => { t = new Date(t.getTime() + min * 60000); };
  const wh = criarWebhook({ db, fetch, agora });
  return { db, nota, chamadas, wh, avancar };
}
const envios = (db) => db.raw.prepare('SELECT * FROM webhooks_envios').all();

test('assinatura HMAC confere com o corpo recebido e headers corretos', async () => {
  const { db, nota, chamadas, wh } = montar();
  await wh.enfileirar('nota.emitida', db.notas.porId(nota.id));
  await wh.tick();
  assert.equal(chamadas.length, 1);
  const { url, opts } = chamadas[0];
  assert.equal(url, 'https://cliente.example/hook');
  const esperado = crypto.createHmac('sha256', 'segredo-x').update(opts.body).digest('hex');
  assert.equal(opts.headers['X-Nfse-Assinatura'], `sha256=${esperado}`);
  assert.equal(opts.headers['X-Nfse-Evento'], 'nota.emitida');
  assert.equal(opts.headers['Content-Type'], 'application/json');
  const e = envios(db)[0];
  assert.equal(opts.headers['X-Nfse-Entrega'], e.id);
  const corpo = JSON.parse(opts.body);
  assert.deepEqual(corpo, {
    evento: 'nota.emitida',
    nota: {
      id: nota.id, referencia: 'r1', estado: 'emitida', numero: '7', serie: '27',
      chave_acesso: 'CH', emitida_em: 'x', cancelada_em: null, erro: null,
    },
  });
  assert.ok(e.entregue_em);
});

test('500 e depois 200: entregue no segundo tick com tentativas 1', async () => {
  const { db, nota, chamadas, wh, avancar } = montar({ respostas: [500, 200] });
  await wh.enfileirar('nota.emitida', db.notas.porId(nota.id));
  await wh.tick();
  let e = envios(db)[0];
  assert.equal(e.tentativas, 1);
  assert.equal(e.ultimo_status, 500);
  assert.equal(e.entregue_em, null);
  await wh.tick(); // ainda nao venceu
  assert.equal(chamadas.length, 1);
  avancar(1);
  await wh.tick();
  e = envios(db)[0];
  assert.equal(chamadas.length, 2);
  assert.ok(e.entregue_em);
  assert.equal(e.tentativas, 1);
});

test('cliente sem webhook: marcado entregue e fetch nunca chamado', async () => {
  const { db, nota, chamadas, wh } = montar({ webhook: false });
  await wh.enfileirar('nota.emitida', db.notas.porId(nota.id));
  await wh.tick();
  assert.equal(chamadas.length, 0);
  assert.ok(envios(db)[0].entregue_em);
});

test('desiste apos 5 falhas nos atrasos 1, 5, 30, 120 min', async () => {
  const { db, nota, chamadas, wh, avancar } = montar({ respostas: [new Error('x'), 503] });
  await wh.enfileirar('nota.emitida', db.notas.porId(nota.id));
  const agendado = [];
  for (const min of [0, 1, 5, 30, 120]) {
    avancar(min);
    await wh.tick();
    agendado.push(envios(db)[0].proxima_em);
  }
  assert.equal(chamadas.length, 5);
  const e = envios(db)[0];
  assert.equal(e.tentativas, 5);
  assert.equal(e.entregue_em, null);
  assert.equal(e.proxima_em, null);
  assert.equal(e.ultimo_status, 503);
  // 4a falha agenda 120 min depois da 4a tentativa (10:36 + 120 min)
  assert.equal(agendado[3], '2026-11-12T12:36:00.000Z');
  assert.equal(agendado[4], null);
  avancar(1000);
  await wh.tick();
  assert.equal(chamadas.length, 5);
});
