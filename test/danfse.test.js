import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { criarDanfse } from '../src/danfse.js';

const xml = fs.readFileSync(new URL('./fixtures/sefin/nfse-completa.xml', import.meta.url), 'utf8');
const CHAVE = '35503082112223300018100027000000000000112345678901';

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'danfse-'));
  const urls = [];
  const qr = { toBuffer: async (url, opts) => { urls.push({ url, opts: { ...opts } }); return (await import('qrcode')).default.toBuffer(url, opts); } };
  return { dir, urls, d: criarDanfse({ dir, qr }) };
}
const paginas = (buf) => (buf.toString('latin1').match(/\/Type \/Page(?!s)/g) || []).length;

test('gera PDF de uma pagina com QR da producao restrita (tpAmb 2)', async () => {
  const { dir, urls, d } = setup();
  const p = await d.gerar({ chave_acesso: CHAVE }, xml);
  assert.equal(p, path.join(dir, `${CHAVE}.pdf`));
  const buf = fs.readFileSync(p);
  assert.equal(buf.subarray(0, 4).toString(), '%PDF');
  assert.ok(buf.length > 5000);
  assert.equal(paginas(buf), 1);
  assert.equal(urls.length, 1);
  assert.equal(urls[0].url, `https://www.producaorestrita.nfse.gov.br/ConsultaPublica/?chave=${CHAVE}`);
  assert.deepEqual(urls[0].opts, { margin: 1, width: 160 });
  if (process.env.DANFSE_SAMPLE) fs.copyFileSync(p, process.env.DANFSE_SAMPLE);
});

test('tpAmb 1 usa URL de producao; chave vem do XML quando ausente na nota', async () => {
  const { dir, urls, d } = setup();
  const p = await d.gerar({}, xml.replace('<tpAmb>2</tpAmb>', '<tpAmb>1</tpAmb>'));
  assert.equal(p, path.join(dir, `${CHAVE}.pdf`));
  assert.equal(urls[0].url, `https://www.nfse.gov.br/ConsultaPublica/?chave=${CHAVE}`);
});

test('nota cancelada ainda gera PDF de uma pagina com QR', async () => {
  const { urls, d } = setup();
  const p = await d.gerar({ chave_acesso: CHAVE, cancelada_em: '2026-11-13T10:00:00-03:00' }, xml);
  const buf = fs.readFileSync(p);
  assert.equal(urls.length, 1);
  assert.equal(paginas(buf), 1);
  assert.ok(buf.length > 5000);
});

test('tomador CNPJ e CPF sao aceitos', async () => {
  const { d } = setup();
  const x = xml.replace('<CPF>12345678909</CPF>', '<CNPJ>12345678000195</CNPJ>');
  assert.ok(fs.existsSync(await d.gerar({ chave_acesso: CHAVE }, x)));
});
