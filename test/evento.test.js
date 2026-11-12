import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { montarEventoCancelamento } from '../src/evento.js';

const CHAVE = '35503082112223330001810002700000000000112345678901';
const base = (o = {}) => ({
  chaveAcesso: CHAVE, cnpjAutor: '11222333000181', tpAmb: 2, verAplic: 'nfse-emissor/0.1.0',
  motivo: 'Cliente pediu estorno do pagamento', agora: new Date('2026-11-12T15:30:00Z'), ...o,
});

const xmllintDisponivel = () => !spawnSync('xmllint', ['--version']).error;
function validar(xml) {
  const dir = mkdtempSync(join(tmpdir(), 'evt-'));
  try {
    const f = join(dir, 'evt.xml');
    writeFileSync(f, xml);
    return spawnSync('xmllint', ['--noout', '--schema', 'test/fixtures/xsd/pedRegEvento_v1.01.xsd', f], { encoding: 'utf8' });
  } finally {
    rmSync(dir, { recursive: true });
  }
}

test('Id = PRE + chave + 101101 (XSD PRE[0-9]{56})', () => {
  const { id, xml } = montarEventoCancelamento(base());
  assert.equal(id, 'PRE' + CHAVE + '101101');
  assert.equal(id.length, 59);
  assert.match(xml, new RegExp(`<infPedReg Id="${id}">`));
});

test('campos, dhEvento em -03:00 e cMotivo 9', () => {
  const { xml } = montarEventoCancelamento(base());
  assert.match(xml, /<pedRegEvento versao="1\.01" xmlns="http:\/\/www\.sped\.fazenda\.gov\.br\/nfse">/);
  assert.match(xml, /<dhEvento>2026-11-12T12:30:00-03:00<\/dhEvento>/);
  assert.match(xml, /<CNPJAutor>11222333000181<\/CNPJAutor>/);
  assert.match(xml, /<xDesc>Cancelamento de NFS-e<\/xDesc><cMotivo>9<\/cMotivo>/);
});

test('motivo: padrao, curto completado, longo cortado, escapado', () => {
  const m = (motivo) => /<xMotivo>(.*)<\/xMotivo>/.exec(montarEventoCancelamento(base({ motivo })).xml)[1];
  assert.equal(m(undefined), 'Estorno do pagamento ao cliente');
  assert.equal(m('   '), 'Estorno do pagamento ao cliente');
  assert.ok(m('erro').length >= 15);
  assert.equal(m('x'.repeat(400)).length, 255);
  assert.equal(m('A & B pedido de estorno'), 'A &amp; B pedido de estorno');
});

test('XSD oficial valida (motivo normal, padrao, curto, longo)', (t) => {
  if (!xmllintDisponivel()) return t.skip('xmllint ausente');
  for (const motivo of ['Cliente pediu estorno do pagamento', undefined, 'erro', 'y'.repeat(400)]) {
    const r = validar(montarEventoCancelamento(base({ motivo })).xml);
    assert.equal(r.status, 0, r.stderr);
  }
});

test('rejeita chave ou CNPJ invalidos', () => {
  assert.throws(() => montarEventoCancelamento(base({ chaveAcesso: '123' })));
  assert.throws(() => montarEventoCancelamento(base({ cnpjAutor: '1' })));
});
