import { test } from 'node:test';
import assert from 'node:assert/strict';
import { construirApp } from '../src/app.js';
import { abrirDb } from '../src/db.js';
import { hashChave } from '../src/auth.js';
import { validarDocumento } from '../src/documento.js';
import { criarCliente } from '../src/cli.js';

process.env.LOG_LEVEL = 'silent';

function montar() {
  const db = abrirDb(':memory:');
  const a = db.clientes.criar({ nome: 'A', chaveHash: hashChave('chave-a') });
  const b = db.clientes.criar({ nome: 'B', chaveHash: hashChave('chave-b') });
  const app = construirApp({ db });
  return { db, app, a, b };
}
const H = (k = 'chave-a') => ({ authorization: `Bearer ${k}` });
const corpo = (extra = {}) => ({
  referencia: 'ped-1', valor_centavos: 1990, competencia: '2026-11-12', descricao: 'Servico',
  tomador: { documento: '123.456.789-09', nome: 'Fulano' }, ...extra,
});
const criar = (app, c = corpo(), k) =>
  app.inject({ method: 'POST', url: '/v1/notas', headers: H(k), payload: c });

test('documento: fixtures validos e invalido', () => {
  assert.deepEqual(validarDocumento('123.456.789-09'), { tipo: 'CPF', digitos: '12345678909' });
  assert.deepEqual(validarDocumento('12.345.678/0001-95'), { tipo: 'CNPJ', digitos: '12345678000195' });
  assert.deepEqual(validarDocumento('11.222.333/0001-81'), { tipo: 'CNPJ', digitos: '11222333000181' });
  assert.equal(validarDocumento('123.456.789-00'), null);
  assert.equal(validarDocumento('11111111111'), null);
  assert.equal(validarDocumento('123'), null);
});

test('401 sem chave ou com chave errada; saude livre', async () => {
  const { app } = montar();
  assert.equal((await app.inject({ method: 'GET', url: '/v1/notas/x' })).statusCode, 401);
  const r = await app.inject({ method: 'GET', url: '/v1/notas/x', headers: H('errada') });
  assert.equal(r.statusCode, 401);
  assert.deepEqual(r.json(), { erro: 'chave_invalida' });
  assert.equal((await app.inject({ method: 'GET', url: '/v1/saude' })).statusCode, 200);
});

test('POST /v1/notas 202 e repetir devolve o mesmo id', async () => {
  const { app } = montar();
  const r1 = await criar(app);
  assert.equal(r1.statusCode, 202);
  assert.equal(r1.json().estado, 'pendente');
  const r2 = await criar(app);
  assert.equal(r2.statusCode, 202);
  assert.equal(r2.json().id, r1.json().id);
});

test('validacao 422', async () => {
  const { app } = montar();
  const r = await criar(app, { referencia: '', valor_centavos: 1.5, competencia: '12/11/2026' });
  assert.equal(r.statusCode, 422);
  const j = r.json();
  assert.equal(j.erro, 'corpo_invalido');
  assert.deepEqual(j.campos.sort(), ['competencia', 'descricao', 'referencia', 'valor_centavos']);
});

test('sem tomador vira aguardando_tomador; CPF invalido vira sem_tomador', async () => {
  const { app, db, a } = montar();
  const r = await criar(app, corpo({ referencia: 'r1', tomador: undefined }));
  assert.equal(r.json().estado, 'aguardando_tomador');
  const r2 = await criar(app, corpo({ referencia: 'r2', tomador: { documento: '123.456.789-00', nome: 'X' } }));
  assert.equal(r2.json().estado, 'sem_tomador');
  const n = db.notas.porId(r2.json().id);
  assert.equal(n.tomador_doc, null);
  assert.equal(n.cliente_id, a.id);
});

test('GET nota: campos, links so quando emitida/cancelada, escopo por cliente', async () => {
  const { app, db } = montar();
  const { id } = (await criar(app)).json();
  let r = await app.inject({ method: 'GET', url: `/v1/notas/${id}`, headers: H() });
  assert.equal(r.statusCode, 200);
  assert.equal(r.json().links, null);
  assert.equal(r.json().erro, null);
  assert.equal(r.json().referencia, 'ped-1');
  db.notas.atualizar(id, { estado: 'emitida', numero_nfse: '77', chave_acesso: 'CH', erro_codigo: 'E1', erro_msg: 'm' });
  r = await app.inject({ method: 'GET', url: `/v1/notas/${id}`, headers: H() });
  const j = r.json();
  assert.equal(j.numero, '77');
  assert.equal(j.chave_acesso, 'CH');
  assert.deepEqual(j.erro, { codigo: 'E1', mensagem: 'm' });
  assert.deepEqual(j.links, { pdf: `/v1/notas/${id}/pdf`, xml: `/v1/notas/${id}/xml` });
  assert.equal((await app.inject({ method: 'GET', url: `/v1/notas/${id}`, headers: H('chave-b') })).statusCode, 404);
});

test('tomador: aguardando_tomador vira pendente; outros estados 409; doc invalido 422', async () => {
  const { app, db } = montar();
  const { id } = (await criar(app, corpo({ tomador: undefined }))).json();
  const url = `/v1/notas/${id}/tomador`;
  let r = await app.inject({ method: 'POST', url, headers: H(), payload: { documento: '123.456.789-00', nome: 'F' } });
  assert.equal(r.statusCode, 422);
  r = await app.inject({ method: 'POST', url, headers: H(), payload: { documento: '12.345.678/0001-95', nome: 'Empresa' } });
  assert.equal(r.statusCode, 202);
  const n = db.notas.porId(id);
  assert.equal(n.estado, 'pendente');
  assert.equal(n.tomador_doc, '12345678000195');
  assert.equal(n.tomador_nome, 'Empresa');
  r = await app.inject({ method: 'POST', url, headers: H(), payload: { documento: '12.345.678/0001-95', nome: 'E' } });
  assert.equal(r.statusCode, 409);
});

test('tomador: sem_tomador aceita correcao', async () => {
  const { app, db } = montar();
  const { id } = (await criar(app, corpo({ tomador: { documento: '1', nome: 'x' } }))).json();
  assert.equal(db.notas.porId(id).estado, 'sem_tomador');
  const r = await app.inject({ method: 'POST', url: `/v1/notas/${id}/tomador`, headers: H(), payload: { documento: '12345678909', nome: 'F' } });
  assert.equal(r.statusCode, 202);
  assert.equal(db.notas.porId(id).estado, 'pendente');
});

test('cancelar antes de emitir vira nao_emitir; 409 se repetir', async () => {
  const { app, db } = montar();
  const { id } = (await criar(app)).json();
  const url = `/v1/notas/${id}/cancelar`;
  let r = await app.inject({ method: 'POST', url, headers: H(), payload: { motivo: 'erro de cadastro' } });
  assert.equal(r.statusCode, 202);
  assert.equal(db.notas.porId(id).estado, 'nao_emitir');
  assert.equal(db.notas.porId(id).motivo_cancel, 'erro de cadastro');
  r = await app.inject({ method: 'POST', url, headers: H(), payload: { motivo: 'outra vez' } });
  assert.equal(r.statusCode, 409);
});

test('cancelar pendente/falhou com id_dps vira cancelando (a fila consulta a Sefin)', async () => {
  const { app, db } = montar();
  for (const [ref, estado] of [['p1', 'pendente'], ['p2', 'falhou'], ['p3', 'rejeitada']]) {
    const { id } = (await criar(app, corpo({ referencia: ref }))).json();
    db.notas.atualizar(id, { estado, id_dps: `DPS-${ref}`, tentativas: 5, proxima_tentativa_em: '2030-01-01T00:00:00.000Z' });
    const r = await app.inject({ method: 'POST', url: `/v1/notas/${id}/cancelar`, headers: H(), payload: { motivo: 'estorno' } });
    assert.equal(r.statusCode, 202);
    assert.equal(r.json().estado, 'cancelando');
    const n = db.notas.porId(id);
    assert.equal(n.estado, 'cancelando', estado);
    assert.equal(n.motivo_cancel, 'estorno');
    assert.equal(n.tentativas, 0);
    assert.equal(n.proxima_tentativa_em, null);
  }
});

test('POST /v1/notas: documento valido exige nome 1..300; documento invalido nao exige', async () => {
  const { app, db } = montar();
  for (const [i, nome] of [undefined, null, '', '   ', 'x'.repeat(301), 42].entries()) {
    const r = await criar(app, corpo({ referencia: `n${i}`, tomador: { documento: '123.456.789-09', nome } }));
    assert.equal(r.statusCode, 422, String(nome));
    assert.deepEqual(r.json().campos, ['tomador.nome']);
  }
  let r = await criar(app, corpo({ referencia: 'ok', tomador: { documento: '123.456.789-09', nome: ' ' + 'x'.repeat(300) + ' ' } }));
  assert.equal(r.statusCode, 202);
  assert.equal(db.notas.porId(r.json().id).tomador_nome, 'x'.repeat(300));
  r = await criar(app, corpo({ referencia: 'inv', tomador: { documento: '123.456.789-00' } }));
  assert.equal(r.statusCode, 202);
  assert.equal(r.json().estado, 'sem_tomador');
});

test('cancelar emitida vira cancelando; cancelada 409; motivo obrigatorio', async () => {
  const { app, db } = montar();
  const { id } = (await criar(app)).json();
  db.notas.atualizar(id, { estado: 'emitida' });
  const url = `/v1/notas/${id}/cancelar`;
  let r = await app.inject({ method: 'POST', url, headers: H(), payload: {} });
  assert.equal(r.statusCode, 422);
  r = await app.inject({ method: 'POST', url, headers: H(), payload: { motivo: 'm' } });
  assert.equal(r.statusCode, 202);
  assert.equal(db.notas.porId(id).estado, 'cancelando');
  db.notas.atualizar(id, { estado: 'cancelada' });
  r = await app.inject({ method: 'POST', url, headers: H(), payload: { motivo: 'm' } });
  assert.equal(r.statusCode, 409);
});

test('cancelar zera tentativas e proxima_tentativa_em da emissao', async () => {
  const { app, db } = montar();
  const { id } = (await criar(app)).json();
  db.notas.atualizar(id, { estado: 'emitida', tentativas: 4, proxima_tentativa_em: '2030-01-01T00:00:00.000Z' });
  const r = await app.inject({ method: 'POST', url: `/v1/notas/${id}/cancelar`, headers: H(), payload: { motivo: 'm' } });
  assert.equal(r.statusCode, 202);
  const n = db.notas.porId(id);
  assert.equal(n.estado, 'cancelando');
  assert.equal(n.tentativas, 0);
  assert.equal(n.proxima_tentativa_em, null);
});

test('webhook so no proprio id', async () => {
  const { app, db, a, b } = montar();
  let r = await app.inject({ method: 'POST', url: `/v1/clientes/${b.id}/webhook`, headers: H(), payload: { url: 'https://x.test/h', segredo: 's' } });
  assert.equal(r.statusCode, 404);
  r = await app.inject({ method: 'POST', url: `/v1/clientes/${a.id}/webhook`, headers: H(), payload: { url: 'nao-url', segredo: 's' } });
  assert.equal(r.statusCode, 422);
  r = await app.inject({ method: 'POST', url: `/v1/clientes/${a.id}/webhook`, headers: H(), payload: { url: 'https://x.test/h', segredo: 's' } });
  assert.equal(r.statusCode, 200);
  assert.equal(db.clientes.porChaveHash(hashChave('chave-a')).webhook_url, 'https://x.test/h');
});

test('cli criarCliente gera chave de 32 bytes e guarda so o hash', () => {
  const db = abrirDb(':memory:');
  const { id, chave } = criarCliente(db, 'Loja');
  assert.equal(Buffer.from(chave, 'base64url').length, 32);
  assert.equal(db.clientes.porChaveHash(hashChave(chave)).id, id);
});

test('percent-encoding no caminho /v1 nao contorna o Bearer', async () => {
  const { app } = montar();
  for (const url of ['/%761/notas/x', '/v1/%6Eotas/x', '/v1/notas/x/%70df']) {
    const r = await app.inject({ method: 'GET', url });
    assert.ok(r.statusCode === 401 || r.statusCode === 404, `${url} ${r.statusCode}`);
  }
  const r = await app.inject({ method: 'POST', url: '/%761/notas', payload: corpo() });
  assert.ok(r.statusCode === 401 || r.statusCode === 404);
});
