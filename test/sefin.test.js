import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gzipSync, gunzipSync } from 'node:zlib';
import { MockAgent } from 'undici';
import { criarSefin, ErroTransitorio } from '../src/sefin.js';

const BASE = 'https://sefin.test';
const PATH = '/SefinNacional';
const fx = (n) => readFileSync(new URL(`./fixtures/sefin/${n}`, import.meta.url), 'utf8');
const fxJson = (n) => JSON.parse(fx(n));
const JSON_H = { headers: { 'content-type': 'application/json' } };
const CHAVE = fxJson('emitida.json').chaveAcesso;

let agent, pool, sefin;
beforeEach(() => {
  agent = new MockAgent();
  agent.disableNetConnect();
  pool = agent.get(BASE);
  sefin = criarSefin({ baseUrl: BASE + PATH, cert: { key: 'k', cert: 'c' }, dispatcher: agent });
});
afterEach(() => agent.close());

test('chave fixture tem 50 digitos e prefixo 3550308', () => {
  assert.match(CHAVE, /^3550308\d{43}$/);
});

test('enviarDps 201: decodifica NFS-e e extrai nNFSe; corpo gzip+base64', async () => {
  let corpo, ct;
  const xmlNfse = fx('nfse.xml');
  pool.intercept({ path: `${PATH}/nfse`, method: 'POST' }).reply(201, (opts) => {
    corpo = JSON.parse(opts.body);
    ct = opts.headers['content-type'];
    return JSON.stringify({ ...fxJson('emitida.json'), nfseXmlGZipB64: gzipSync(xmlNfse).toString('base64') });
  }, JSON_H);
  const r = await sefin.enviarDps('<DPS>x</DPS>');
  assert.equal(r.tipo, 'emitida');
  assert.equal(r.chaveAcesso, CHAVE);
  assert.equal(r.idDps, fxJson('emitida.json').idDPS);
  assert.equal(r.numeroNfse, '42');
  assert.equal(r.xmlNfse, xmlNfse);
  assert.equal(ct, 'application/json');
  assert.equal(gunzipSync(Buffer.from(corpo.dpsXmlGZipB64, 'base64')).toString(), '<DPS>x</DPS>');
});

test('2xx com XML ilegivel (base64/gzip quebrado): ErroTransitorio, nunca erro generico', async () => {
  pool.intercept({ path: `${PATH}/nfse`, method: 'POST' })
    .reply(201, JSON.stringify({ ...fxJson('emitida.json'), nfseXmlGZipB64: 'nao-e-gzip' }), JSON_H);
  await assert.rejects(sefin.enviarDps('<DPS/>'), ErroTransitorio);
  pool.intercept({ path: `${PATH}/nfse/${CHAVE}/eventos`, method: 'POST' })
    .reply(201, JSON.stringify({ eventoXmlGZipB64: Buffer.from('lixo').toString('base64') }), JSON_H);
  await assert.rejects(sefin.enviarEvento(CHAVE, '<evt/>'), ErroTransitorio);
  pool.intercept({ path: `${PATH}/nfse/${CHAVE}`, method: 'GET' })
    .reply(200, JSON.stringify({ nfseXmlGZipB64: 'AAAA' }), JSON_H);
  await assert.rejects(sefin.consultarNfse(CHAVE), ErroTransitorio);
});

test('enviarDps 400 com erros: rejeitada', async () => {
  pool.intercept({ path: `${PATH}/nfse`, method: 'POST' }).reply(400, fx('rejeitada.json'), JSON_H);
  assert.deepEqual(await sefin.enviarDps('<DPS/>'), {
    tipo: 'rejeitada', codigo: 'E0014', mensagem: 'CNPJ do prestador invalido campo emit/CNPJ',
  });
});

test('enviarDps 503 e 429: ErroTransitorio', async () => {
  pool.intercept({ path: `${PATH}/nfse`, method: 'POST' }).reply(503, 'indisponivel');
  await assert.rejects(sefin.enviarDps('<DPS/>'), ErroTransitorio);
  pool.intercept({ path: `${PATH}/nfse`, method: 'POST' }).reply(429, '{}', JSON_H);
  await assert.rejects(sefin.enviarDps('<DPS/>'), ErroTransitorio);
});

test('enviarDps erro de rede: ErroTransitorio com causa', async () => {
  pool.intercept({ path: `${PATH}/nfse`, method: 'POST' }).replyWithError(new Error('ECONNRESET'));
  await assert.rejects(sefin.enviarDps('<DPS/>'), (e) => e instanceof ErroTransitorio && e.causa instanceof Error);
});

test('consultarDps: 200 existe, 404 nao existe, 401 e 500 transitorio', async () => {
  const p = `${PATH}/dps/DPS1`;
  pool.intercept({ path: p, method: 'GET' }).reply(200, fx('consulta-dps.json'), JSON_H);
  assert.deepEqual(await sefin.consultarDps('DPS1'), { existe: true, chaveAcesso: CHAVE });
  pool.intercept({ path: p, method: 'GET' }).reply(404, '{}', JSON_H);
  assert.deepEqual(await sefin.consultarDps('DPS1'), { existe: false });
  pool.intercept({ path: p, method: 'GET' }).reply(401, '');
  await assert.rejects(sefin.consultarDps('DPS1'), ErroTransitorio);
  pool.intercept({ path: p, method: 'GET' }).reply(500, '');
  await assert.rejects(sefin.consultarDps('DPS1'), ErroTransitorio);
});

test('enviarEvento 201: registrado, corpo com pedidoRegistroEventoXmlGZipB64', async () => {
  let corpo;
  pool.intercept({ path: `${PATH}/nfse/${CHAVE}/eventos`, method: 'POST' }).reply(201, (opts) => {
    corpo = JSON.parse(opts.body);
    return JSON.stringify({ chaveAcesso: CHAVE, eventoXmlGZipB64: gzipSync('<evento ok/>').toString('base64') });
  }, JSON_H);
  const r = await sefin.enviarEvento(CHAVE, '<evt/>');
  assert.equal(r.tipo, 'registrado');
  assert.equal(r.xmlEvento, '<evento ok/>');
  assert.equal(gunzipSync(Buffer.from(corpo.pedidoRegistroEventoXmlGZipB64, 'base64')).toString(), '<evt/>');
});

test('enviarEvento 422 com erros: rejeitada', async () => {
  pool.intercept({ path: `${PATH}/nfse/${CHAVE}/eventos`, method: 'POST' }).reply(422, fx('rejeitada.json'), JSON_H);
  assert.equal((await sefin.enviarEvento(CHAVE, '<evt/>')).tipo, 'rejeitada');
});

test('consultarNfse: 200 devolve xmlNfse; outro status transitorio', async () => {
  const p = `${PATH}/nfse/${CHAVE}`;
  pool.intercept({ path: p, method: 'GET' }).reply(200, JSON.stringify({ nfseXmlGZipB64: gzipSync(fx('nfse.xml')).toString('base64') }), JSON_H);
  assert.deepEqual(await sefin.consultarNfse(CHAVE), { xmlNfse: fx('nfse.xml') });
  pool.intercept({ path: p, method: 'GET' }).reply(404, '{}', JSON_H);
  await assert.rejects(sefin.consultarNfse(CHAVE), ErroTransitorio);
});

test('enviarDps 400 com erros em PascalCase (Sefin real): rejeitada com Complemento', async () => {
  const corpo = {
    tipoAmbiente: 2,
    versaoAplicativo: 'SefinNacional_1.6.0',
    idDPS: 'DPS355030821122233300018100027000000000000001',
    erros: [{
      Codigo: 'E1235',
      Descricao: 'Falha no esquema XML do DF-e.',
      Complemento: "The element 'infDPS' has invalid child element 'cLocEmi'. List of possible elements expected: 'cMotivoEmisTI, finNFSe'",
    }],
  };
  pool.intercept({ path: `${PATH}/nfse`, method: 'POST' }).reply(400, JSON.stringify(corpo), JSON_H);
  const r = await sefin.enviarDps('<DPS/>');
  assert.equal(r.tipo, 'rejeitada');
  assert.equal(r.codigo, 'E1235');
  assert.match(r.mensagem, /Falha no esquema XML.*finNFSe/);
});

test('enviarEvento 400 com `erro` (singular): rejeitada com o codigo', async () => {
  pool.intercept({ path: `${PATH}/nfse/${CHAVE}/eventos`, method: 'POST' }).reply(400, JSON.stringify({ tipoAmbiente: 1, erro: [{ codigo: 'E0840', descricao: 'ja vinculado' }] }), JSON_H);
  const r = await sefin.enviarEvento(CHAVE, '<evt/>');
  assert.deepEqual(r, { tipo: 'rejeitada', codigo: 'E0840', mensagem: 'ja vinculado' });
});
