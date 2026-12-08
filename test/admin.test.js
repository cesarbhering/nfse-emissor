import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { construirApp } from '../src/app.js';
import { abrirDb } from '../src/db.js';
import { hashChave } from '../src/auth.js';

process.env.LOG_LEVEL = 'silent';

const config = { adminUser: 'dono', adminSenha: 'segredo-teste' };
const AUTH = { authorization: `Basic ${Buffer.from('dono:segredo-teste').toString('base64')}` };
const FORM = { ...AUTH, 'content-type': 'application/x-www-form-urlencoded' };
const form = (o) => new URLSearchParams(o).toString();

function montar(cfg = config) {
  const db = abrirDb(':memory:');
  const a = db.clientes.criar({ nome: 'Loja A', chaveHash: hashChave('chave-a') });
  const b = db.clientes.criar({ nome: 'Loja B', chaveHash: hashChave('chave-b') });
  const base = { competencia: '2026-11-12', descricao: 'S', valorCentavos: 3990 };
  const emitida = db.notas.criar({ ...base, clienteId: a.id, referencia: 'ped-emitida', tomadorDoc: '12345678909', tomadorNome: 'Fulano' });
  db.notas.atualizar(emitida.id, {
    estado: 'emitida', numero_nfse: '42', emitida_em: '2026-11-12T10:00:00.000Z',
    xml_dps: '<DPS><toma><CPF>12345678909</CPF><xNome>Fulano</xNome></toma></DPS>', xml_nfse: '<NFSe>x</NFSe>',
  });
  db.raw.prepare('UPDATE notas SET tomador_doc = NULL, tomador_nome = NULL WHERE id = ?').run(emitida.id);
  const pendente = db.notas.criar({ ...base, clienteId: b.id, referencia: 'ped-pend', tomadorDoc: '12345678000195', tomadorNome: 'Empresa' });
  const aguardando = db.notas.criar({ ...base, clienteId: b.id, referencia: 'ped-ag' });
  const app = construirApp({ db, config: cfg });
  return { db, app, emitida, pendente, aguardando };
}

test('admin desligado sem credenciais na config', async () => {
  const { app } = montar({});
  assert.equal((await app.inject({ method: 'GET', url: '/admin', headers: AUTH })).statusCode, 404);
});

test('401 sem credenciais ou com senha errada, com WWW-Authenticate', async () => {
  const { app } = montar();
  let r = await app.inject({ method: 'GET', url: '/admin' });
  assert.equal(r.statusCode, 401);
  assert.equal(r.headers['www-authenticate'], 'Basic realm="nfse"');
  const ruim = { authorization: `Basic ${Buffer.from('dono:errada').toString('base64')}` };
  r = await app.inject({ method: 'GET', url: '/admin', headers: ruim });
  assert.equal(r.statusCode, 401);
  r = await app.inject({ method: 'POST', url: '/admin/notas', headers: { 'content-type': 'application/x-www-form-urlencoded' }, payload: 'a=b' });
  assert.equal(r.statusCode, 401);
  r = await app.inject({ method: 'GET', url: '/admin', headers: { authorization: 'Bearer chave-a' } });
  assert.equal(r.statusCode, 401);
});

test('tabela lista notas de todos os clientes com documento mascarado', async () => {
  const { app } = montar();
  const r = await app.inject({ method: 'GET', url: '/admin', headers: AUTH });
  assert.equal(r.statusCode, 200);
  assert.match(r.headers['content-type'], /text\/html/);
  for (const t of ['ped-emitida', 'ped-pend', 'ped-ag', 'Loja A', 'Loja B', 'emitida', 'pendente', 'R$ 39,90']) {
    assert.ok(r.body.includes(t), t);
  }
  assert.ok(r.body.includes('***.456.789-**'));
  assert.ok(r.body.includes('**.345.678/0001-**'));
  assert.ok(!r.body.includes('12345678909'));
  assert.ok(!r.body.includes('12345678000195'));
  assert.ok(!r.body.includes('—'));
});

test('filtro ?estado=emitida', async () => {
  const { app } = montar();
  const r = await app.inject({ method: 'GET', url: '/admin?estado=emitida', headers: AUTH });
  assert.ok(r.body.includes('ped-emitida'));
  assert.ok(!r.body.includes('ped-pend'));
  assert.ok(!r.body.includes('ped-ag'));
});

test('escapa HTML em valores', async () => {
  const { app, db, pendente } = montar();
  db.notas.atualizar(pendente.id, { erro_msg: '<script>alert(1)</script>' });
  const r = await app.inject({ method: 'GET', url: '/admin', headers: AUTH });
  assert.ok(!r.body.includes('<script>alert'));
  assert.ok(r.body.includes('&lt;script&gt;'));
});

test('links PDF e XML so quando disponiveis; formulario de cancelar em emitida e cancelamento_rejeitado', async () => {
  const { app, db, emitida, pendente } = montar();
  let r = await app.inject({ method: 'GET', url: '/admin', headers: AUTH });
  assert.ok(r.body.includes(`/admin/notas/${emitida.id}/xml`));
  assert.ok(r.body.includes(`/admin/notas/${emitida.id}/cancelar`));
  assert.ok(!r.body.includes(`/admin/notas/${pendente.id}/xml`));
  assert.ok(!r.body.includes(`/admin/notas/${pendente.id}/cancelar`));
  db.notas.atualizar(emitida.id, { estado: 'cancelamento_rejeitado' });
  r = await app.inject({ method: 'GET', url: '/admin', headers: AUTH });
  assert.ok(r.body.includes(`/admin/notas/${emitida.id}/cancelar`));
});

test('POST /admin/notas com documento valido e sem nome: 422 nome, nada criado', async () => {
  const { app, db } = montar();
  const r = await app.inject({
    method: 'POST', url: '/admin/notas', headers: FORM,
    payload: form({ valor: '39,90', competencia: '2026-11-12', descricao: 'C', documento: '123.456.789-09', nome: '  ' }),
  });
  assert.equal(r.statusCode, 422);
  assert.match(r.body, /confira: nome</);
  assert.equal(db.clientes.porNome('admin'), undefined);
});

test('POST /admin/notas cria nota do cliente admin, referencia manual-AAAAMMDD-n, 303', async () => {
  const { app, db } = montar();
  const payload = form({
    valor: '39,90', competencia: '2026-11-12', descricao: 'Consulta', documento: '123.456.789-09',
    nome: 'Fulano', email: 'f@example.com',
  });
  let r = await app.inject({ method: 'POST', url: '/admin/notas', headers: FORM, payload });
  assert.equal(r.statusCode, 303);
  assert.match(r.headers.location, /^\/admin\?msg=/);
  r = await app.inject({ method: 'POST', url: '/admin/notas', headers: FORM, payload });
  assert.equal(r.statusCode, 303);
  const admin = db.clientes.porNome('admin');
  assert.ok(admin);
  const hoje = new Date().toISOString().slice(0, 10).replaceAll('-', '');
  const linhas = db.raw.prepare('SELECT * FROM notas WHERE cliente_id = ? ORDER BY criado_em, numero_dps').all(admin.id);
  assert.deepEqual(linhas.map((n) => n.referencia), [`manual-${hoje}-1`, `manual-${hoje}-2`]);
  assert.equal(linhas[0].estado, 'pendente');
  assert.equal(linhas[0].valor_centavos, 3990);
  assert.equal(linhas[0].tomador_doc, '12345678909');
  assert.equal(linhas[0].email, 'f@example.com');
});

test('POST /admin/notas com CPF invalido: 422 com mensagem e nada criado', async () => {
  const { app, db } = montar();
  const r = await app.inject({
    method: 'POST', url: '/admin/notas', headers: FORM,
    payload: form({ valor: '39,90', competencia: '2026-11-12', descricao: 'C', documento: '123.456.789-00', nome: 'F' }),
  });
  assert.equal(r.statusCode, 422);
  assert.ok(r.body.includes('documento'));
  assert.equal(db.clientes.porNome('admin'), undefined);
});

test('POST /admin/notas com valor invalido: 422', async () => {
  const { app } = montar();
  for (const valor of ['abc', '0', '-5', '']) {
    const r = await app.inject({
      method: 'POST', url: '/admin/notas', headers: FORM,
      payload: form({ valor, competencia: '2026-11-12', descricao: 'C', documento: '123.456.789-09', nome: 'F' }),
    });
    assert.equal(r.statusCode, 422, valor);
    assert.ok(r.body.includes('valor'));
  }
});

test('cancelar emitida vira cancelando; sem motivo 422; repetir 409', async () => {
  const { app, db, emitida } = montar();
  const url = `/admin/notas/${emitida.id}/cancelar`;
  let r = await app.inject({ method: 'POST', url, headers: FORM, payload: form({ motivo: '' }) });
  assert.equal(r.statusCode, 422);
  r = await app.inject({ method: 'POST', url, headers: FORM, payload: form({ motivo: 'Erro de emissao' }) });
  assert.equal(r.statusCode, 303);
  assert.equal(db.notas.porId(emitida.id).estado, 'cancelando');
  assert.equal(db.notas.porId(emitida.id).motivo_cancel, 'Erro de emissao');
  r = await app.inject({ method: 'POST', url, headers: FORM, payload: form({ motivo: 'x' }) });
  assert.equal(r.statusCode, 409);
  r = await app.inject({ method: 'POST', url: '/admin/notas/inexistente/cancelar', headers: FORM, payload: form({ motivo: 'x' }) });
  assert.equal(r.statusCode, 404);
});

test('PDF e XML de qualquer cliente', async () => {
  const { app, db, emitida, pendente } = montar();
  const f = join(mkdtempSync(join(tmpdir(), 'nfse-')), 'a.pdf');
  const bytes = Buffer.from('%PDF-1.4 teste\x00\xff');
  writeFileSync(f, bytes);
  db.notas.atualizar(emitida.id, { danfse_path: f });
  let r = await app.inject({ method: 'GET', url: `/admin/notas/${emitida.id}/pdf`, headers: AUTH });
  assert.equal(r.statusCode, 200);
  assert.equal(r.headers['content-type'], 'application/pdf');
  assert.deepEqual(r.rawPayload, bytes);
  r = await app.inject({ method: 'GET', url: `/admin/notas/${emitida.id}/xml`, headers: AUTH });
  assert.equal(r.statusCode, 200);
  assert.equal(r.headers['content-type'], 'application/xml');
  assert.equal(r.body, '<NFSe>x</NFSe>');
  r = await app.inject({ method: 'GET', url: `/admin/notas/${pendente.id}/pdf`, headers: AUTH });
  assert.equal(r.statusCode, 404);
  r = await app.inject({ method: 'GET', url: `/admin/notas/${emitida.id}/pdf` });
  assert.equal(r.statusCode, 401);
});

test('API /v1 continua exigindo Bearer com admin ligado', async () => {
  const { app } = montar();
  const r = await app.inject({ method: 'GET', url: '/v1/notas/x', headers: AUTH });
  assert.equal(r.statusCode, 401);
  assert.deepEqual(r.json(), { erro: 'chave_invalida' });
});

test('caminho com percent-encoding nao contorna a autenticacao', async () => {
  const { app, emitida } = montar();
  for (const url of ['/%61dmin', '/%61dmin/notas/' + emitida.id + '/xml', `/admin/notas/${emitida.id}/%78ml`, '/%61dmin/notas/' + emitida.id + '/pdf']) {
    const r = await app.inject({ method: 'GET', url });
    assert.ok(r.statusCode === 401 || r.statusCode === 404, `${url} ${r.statusCode}`);
    assert.ok(!r.body.includes('ped-emitida') && !r.body.includes('<NFSe>'), url);
  }
  const r = await app.inject({ method: 'POST', url: `/%61dmin/notas/${emitida.id}/cancelar`, headers: { 'content-type': 'application/x-www-form-urlencoded' }, payload: 'motivo=x' });
  assert.ok(r.statusCode === 401 || r.statusCode === 404);
});

test('retry button only on rejeitada and falhou; POST requeues as pendente; other states 409; unknown note 404', async () => {
  const { app, db, emitida, pendente, aguardando } = montar();
  db.notas.atualizar(pendente.id, {
    estado: 'rejeitada', erro_codigo: 'E999', erro_msg: 'Falha de acesso ao banco de dados', tentativas: 3,
  });
  db.notas.atualizar(aguardando.id, { estado: 'falhou', erro_msg: 'limite de tentativas', tentativas: 10 });
  let r = await app.inject({ method: 'GET', url: '/admin', headers: AUTH });
  assert.ok(r.body.includes(`/admin/notas/${pendente.id}/retry`));
  assert.ok(r.body.includes(`/admin/notas/${aguardando.id}/retry`));
  assert.ok(!r.body.includes(`/admin/notas/${emitida.id}/retry`));
  assert.ok(r.body.includes('Tentar de novo'));

  r = await app.inject({ method: 'POST', url: `/admin/notas/${pendente.id}/retry` });
  assert.equal(r.statusCode, 401);
  assert.equal(db.notas.porId(pendente.id).estado, 'rejeitada');

  for (const nota of [pendente, aguardando]) {
    r = await app.inject({ method: 'POST', url: `/admin/notas/${nota.id}/retry`, headers: FORM, payload: '' });
    assert.equal(r.statusCode, 303);
    assert.match(r.headers.location, /^\/admin\?msg=/);
    const n = db.notas.porId(nota.id);
    assert.equal(n.estado, 'pendente');
    assert.equal(n.tentativas, 0);
    assert.equal(n.proxima_tentativa_em, null);
    assert.equal(n.erro_codigo, null);
    assert.equal(n.erro_msg, null);
  }

  r = await app.inject({ method: 'POST', url: `/admin/notas/${emitida.id}/retry`, headers: FORM, payload: '' });
  assert.equal(r.statusCode, 409);
  assert.equal(db.notas.porId(emitida.id).estado, 'emitida');
  r = await app.inject({ method: 'POST', url: '/admin/notas/inexistente/retry', headers: FORM, payload: '' });
  assert.equal(r.statusCode, 404);
});
