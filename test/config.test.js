import { test } from 'node:test';
import assert from 'node:assert/strict';
import { config } from '../src/config.js';

const FIXTURE = {
  NFSE_CNPJ: '11.222.333/0001-81',
  NFSE_RAZAO: 'EMPRESA FICTICIA LTDA',
  NFSE_IM: '',
  NFSE_LOGRADOURO: 'Rua Exemplo',
  NFSE_NUMERO: '100',
  NFSE_BAIRRO: 'Centro',
  NFSE_CEP: '01001-000',
  NFSE_COD_MUN: '3550308',
  NFSE_UF: 'SP',
  NFSE_AMBIENTE: 'restrita',
  NFSE_CERT_PFX: '/certs/teste.pfx',
  NFSE_CERT_SENHA: 'senha-teste',
  NFSE_DB_PATH: '/data/nfse.db',
  NFSE_DANFSE_DIR: '/data/danfse',
};

function comEnv(vars, fn) {
  const antes = {};
  for (const k of Object.keys(process.env)) {
    if (k.startsWith('NFSE_')) { antes[k] = process.env[k]; delete process.env[k]; }
  }
  Object.assign(process.env, vars);
  try { return fn(); } finally {
    for (const k of Object.keys(process.env)) if (k.startsWith('NFSE_')) delete process.env[k];
    Object.assign(process.env, antes);
  }
}

test('ambiente restrita: tpAmb 2, baseUrl restrita, serie padrao 27', () => {
  const c = comEnv(FIXTURE, () => config());
  assert.equal(c.tpAmb, 2);
  assert.equal(c.baseUrl, 'https://sefin.producaorestrita.nfse.gov.br/SefinNacional');
  assert.equal(c.serie, '27');
  assert.equal(c.cTribNac, '170102');
  assert.equal(c.cnpj, '11222333000181');
  assert.equal(c.endereco.cep, '01001000');
  assert.equal(c.endereco.codMun, '3550308');
  assert.match(c.verAplic, /^nfse-emissor\/\d+\.\d+\.\d+/);
});

test('ambiente producao: tpAmb 1 e baseUrl de producao', () => {
  const c = comEnv({ ...FIXTURE, NFSE_AMBIENTE: 'producao' }, () => config());
  assert.equal(c.tpAmb, 1);
  assert.equal(c.baseUrl, 'https://sefin.nfse.gov.br/SefinNacional');
});

test('sem NFSE_CNPJ lanca erro citando a variavel', () => {
  const { NFSE_CNPJ, ...resto } = FIXTURE;
  assert.throws(() => comEnv(resto, () => config()), /NFSE_CNPJ/);
});

test('NFSE_IM pode ser vazio', () => {
  const c = comEnv(FIXTURE, () => config());
  assert.equal(c.im, '');
});
