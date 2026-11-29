import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { montarDps } from '../src/dps.js';

const nota = JSON.parse(readFileSync(new URL('./fixtures/nota-exemplo.json', import.meta.url), 'utf8'));
const emitente = { cnpj: '11222333000181', im: '12345', endereco: { codMun: '3550308' } };
const agora = new Date('2026-11-12T15:30:00Z');
const base = (n = {}, e = {}) => ({ nota: { ...nota, ...n }, emitente: { ...emitente, ...e }, tpAmb: 2, verAplic: 'nfse-emissor/0.1.0', agora });

function xmllintDisponivel() {
  return !spawnSync('xmllint', ['--version']).error;
}
function validar(xml) {
  const dir = mkdtempSync(join(tmpdir(), 'dps-'));
  try {
    const f = join(dir, 'dps.xml');
    writeFileSync(f, xml);
    return spawnSync('xmllint', ['--noout', '--schema', 'test/fixtures/xsd/DPS_v1.01.xsd', f], { encoding: 'utf8' });
  } finally {
    rmSync(dir, { recursive: true });
  }
}

test('idDps tem 45 chars e layout correto', () => {
  const { idDps } = montarDps(base());
  assert.equal(idDps.length, 45);
  assert.equal(idDps, 'DPS' + '3550308' + '2' + '11222333000181' + '00027' + '000000000000001');
});

test('vServ de 3990 centavos e 39.90 e dhEmi em -03:00', () => {
  const { xml } = montarDps(base());
  assert.match(xml, /<vServ>39\.90<\/vServ>/);
  assert.match(xml, /<dhEmi>2026-11-12T12:29:00-03:00<\/dhEmi>/);
  assert.match(xml, /versao="1\.01"/);
  assert.match(xml, /<tpEmit>1<\/tpEmit><finNFSe>0<\/finNFSe><cLocEmi>/);
  const semFin = montarDps({ ...base(), finNFSe: false }).xml;
  assert.match(semFin, /<tpEmit>1<\/tpEmit><cLocEmi>/);
  assert.doesNotMatch(semFin, /finNFSe/);
});

test('tomador CPF e CNPJ', () => {
  const cpf = montarDps(base()).xml;
  assert.match(cpf, /<toma><CPF>12345678909<\/CPF>/);
  const cnpj = montarDps(base({ tomador_doc: '12345678000195' })).xml;
  assert.match(cnpj, /<toma><CNPJ>12345678000195<\/CNPJ>/);
});

test('escapa texto XML e omite IM vazio', () => {
  const { xml } = montarDps(base({ tomador_nome: 'A & B <C>' }, { im: '' }));
  assert.match(xml, /<xNome>A &amp; B &lt;C&gt;<\/xNome>/);
  assert.doesNotMatch(xml, /<IM>/);
});

test('XSD oficial valida (CPF, CNPJ, sem IM)', (t) => {
  if (!xmllintDisponivel()) return t.skip('xmllint ausente');
  for (const [n, e] of [[{}, {}], [{ tomador_doc: '12345678000195' }, {}], [{}, { im: '' }]]) {
    const r = validar(montarDps(base(n, e)).xml);
    assert.equal(r.status, 0, r.stderr);
  }
});

test('XSD rejeita DPS quebrada (sanidade do validador)', (t) => {
  if (!xmllintDisponivel()) return t.skip('xmllint ausente');
  const r = validar(montarDps(base()).xml.replace('<serie>27</serie>', ''));
  assert.notEqual(r.status, 0);
});

test('xDescServ e cortada em 2000 chars e valida no XSD', (t) => {
  const { xml } = montarDps(base({ descricao: 'a'.repeat(2500) }));
  const m = xml.match(/<xDescServ>(.*)<\/xDescServ>/);
  assert.equal(m[1].length, 2000);
  if (!xmllintDisponivel()) return t.skip('xmllint ausente');
  const r = validar(xml);
  assert.equal(r.status, 0, r.stderr);
});

test('entradas invalidas lancam erro dps:', () => {
  assert.throws(() => montarDps(base({}, { cnpj: '123' })), /^Error: dps:/);
  assert.throws(() => montarDps(base({}, { endereco: { codMun: '355' } })), /^Error: dps:/);
  assert.throws(() => montarDps(base({ tomador_doc: '123' })), /^Error: dps:/);
});

test('dhEmi muda de dia ao converter para -03:00', () => {
  const { xml } = montarDps({ ...base(), agora: new Date('2026-11-12T01:30:00Z') });
  assert.match(xml, /<dhEmi>2026-11-11T22:29:00-03:00<\/dhEmi>/);
});

test('sem nome do tomador nao monta DPS (nunca xNome "null")', () => {
  for (const tomador_nome of [null, undefined, '', '  ']) {
    assert.throws(() => montarDps(base({ tomador_nome })), /nome do tomador/);
  }
});

test('dhEmi is stamped 60 s before our clock (Sefin clock lag, E0008)', () => {
  const { xml } = montarDps({ ...base({ competencia: '2026-11-29' }), agora: new Date('2026-11-29T15:18:07Z') });
  assert.match(xml, /<dhEmi>2026-11-29T12:17:07-03:00<\/dhEmi>/);
});

test('margin never moves dhEmi to before the competence day', () => {
  const { xml } = montarDps({ ...base({ competencia: '2026-11-30' }), agora: new Date('2026-11-30T03:00:20Z') });
  assert.match(xml, /<dhEmi>2026-11-30T00:00:00-03:00<\/dhEmi>/);
  assert.match(xml, /<dCompet>2026-11-30<\/dCompet>/);
});
