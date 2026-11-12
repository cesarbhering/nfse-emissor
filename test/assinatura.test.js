import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { converterPfx, carregarCert } from '../src/cert.js';
import { montarDps } from '../src/dps.js';
import { assinar, verificar } from '../src/assinatura.js';

const GERAR = fileURLToPath(new URL('./fixtures/gerar-pfx.sh', import.meta.url));
const nota = JSON.parse(readFileSync(new URL('./fixtures/nota-exemplo.json', import.meta.url), 'utf8'));
const emitente = { cnpj: '11222333000181', im: '12345', endereco: { codMun: '3550308' } };
const agora = new Date('2026-11-12T15:30:00Z');

function certFixture() {
  const dir = mkdtempSync(join(tmpdir(), 'nfse-sig-'));
  execFileSync('sh', [GERAR, dir]);
  const out = mkdtempSync(join(tmpdir(), 'nfse-sig-out-'));
  converterPfx({ pfx: join(dir, 'teste.pfx'), senha: 'teste', dir: out });
  return carregarCert(out);
}
const dps = () => montarDps({ nota, emitente, tpAmb: 2, verAplic: 'nfse-emissor/0.1.0', agora });

test('DPS assinado verifica; Signature e o ultimo filho de DPS', () => {
  const c = certFixture();
  const { xml, idDps } = dps();
  const ass = assinar(xml, c);
  assert.equal(verificar(ass), true);
  assert.match(ass, new RegExp(`<Reference URI="#${idDps}"`));
  assert.match(ass, /<\/Signature><\/DPS>\s*$/);
  assert.match(ass, /<X509Certificate>[A-Za-z0-9+\/=]+<\/X509Certificate>/);
  assert.doesNotMatch(ass, /BEGIN CERTIFICATE/);
});

test('SignedInfo usa os algoritmos exigidos', () => {
  const ass = assinar(dps().xml, certFixture());
  assert.match(ass, /<CanonicalizationMethod Algorithm="http:\/\/www\.w3\.org\/TR\/2001\/REC-xml-c14n-20010315"/);
  assert.match(ass, /<SignatureMethod Algorithm="http:\/\/www\.w3\.org\/2001\/04\/xmldsig-more#rsa-sha256"/);
  assert.match(ass, /<DigestMethod Algorithm="http:\/\/www\.w3\.org\/2001\/04\/xmlenc#sha256"/);
  assert.match(ass, /<Transform Algorithm="http:\/\/www\.w3\.org\/2000\/09\/xmldsig#enveloped-signature"/);
  assert.match(ass, /<Transform Algorithm="http:\/\/www\.w3\.org\/TR\/2001\/REC-xml-c14n-20010315"/);
});

test('adulterar vServ depois de assinar invalida', () => {
  const ass = assinar(dps().xml, certFixture());
  assert.match(ass, /<vServ>39\.90<\/vServ>/);
  assert.equal(verificar(ass.replace('<vServ>39.90</vServ>', '<vServ>1.00</vServ>')), false);
});

test('xml sem filho com Id lanca erro; xml sem Signature nao verifica', () => {
  assert.throws(() => assinar('<DPS><a/></DPS>', certFixture()));
  assert.equal(verificar(dps().xml), false);
});

test('xmllint valida o DPS assinado contra o XSD', (t) => {
  if (spawnSync('xmllint', ['--version']).error) return t.skip('xmllint ausente');
  const ass = assinar(dps().xml, certFixture());
  const d = mkdtempSync(join(tmpdir(), 'sig-'));
  try {
    const f = join(d, 'dps.xml');
    writeFileSync(f, ass);
    const r = spawnSync('xmllint', ['--noout', '--schema', 'test/fixtures/xsd/DPS_v1.01.xsd', f], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
  } finally { rmSync(d, { recursive: true }); }
});
