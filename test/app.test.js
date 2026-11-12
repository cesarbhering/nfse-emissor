import { test } from 'node:test';
import assert from 'node:assert/strict';
import { construirApp } from '../src/app.js';

test('GET /v1/saude sem auth e deps vazias', async () => {
  process.env.LOG_LEVEL = 'silent';
  const app = construirApp({});
  const res = await app.inject({ method: 'GET', url: '/v1/saude' });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.json(), {
    ambiente: 'restrita',
    certificado: { ok: false, motivo: 'nao carregado' },
    fila: { pendentes: 0, falhas: 0 },
    ultima_emissao: null,
  });
  await app.close();
});
