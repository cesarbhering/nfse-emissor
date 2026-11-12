import { test } from 'node:test';
import assert from 'node:assert/strict';
import { abrirDb } from '../src/db.js';
import { criarFila, atraso } from '../src/fila.js';
import { ErroTransitorio } from '../src/sefin.js';

const config = {
  cnpj: '11222333000181', im: '', cTribNac: '170102', tpAmb: 2, verAplic: 'teste/1',
  endereco: { logradouro: 'Rua A', numero: '1', bairro: 'Centro', cep: '01001000', codMun: '3550308', uf: 'SP' },
};
const CPF = '12345678909';
const XML_NFSE = '<NFSe><nNFSe>42</nNFSe></NFSe>';

function cenario({ sefin = {}, cert = { ok: true, key: 'k', cert: 'c' }, inicio = new Date().toISOString() } = {}) {
  const db = abrirDb(':memory:');
  const c = db.clientes.criar({ nome: 'Cliente Teste', chaveHash: 'h' });
  let t = new Date(inicio);
  const agora = () => new Date(t);
  const avancar = (ms) => { t = new Date(t.getTime() + ms); };
  const chamadas = { danfse: [], webhook: [], enviar: 0, consultarDps: 0 };
  const sf = {
    enviarDps: async () => { chamadas.enviar++; return { tipo: 'emitida', chaveAcesso: 'CH1', idDps: 'x', xmlNfse: XML_NFSE, numeroNfse: '42' }; },
    consultarDps: async () => { chamadas.consultarDps++; return { existe: false }; },
    consultarNfse: async () => ({ xmlNfse: XML_NFSE }),
    ...sefin,
  };
  const fila = criarFila({
    db, sefin: sf, cert, config, agora,
    assinar: (xml) => xml,
    gerarDanfse: async (n) => { chamadas.danfse.push(n.id); return '/tmp/x.pdf'; },
    webhook: { enfileirar: (ev, n) => chamadas.webhook.push([ev, n.id]) },
  });
  const nova = (ref = 'r1') => db.notas.criar({
    clienteId: c.id, referencia: ref, valorCentavos: 1990, competencia: '2026-11-01',
    descricao: 'Servico', tomadorDoc: CPF, tomadorNome: 'Fulano',
  });
  return { db, fila, nova, chamadas, avancar, agora };
}

test('caminho feliz: emitida, tomador limpo, XML guarda o CPF', async () => {
  const { db, fila, nova, chamadas, agora } = cenario();
  const n = nova();
  await fila.tick();
  const r = db.notas.porId(n.id);
  assert.equal(r.estado, 'emitida');
  assert.equal(r.tomador_doc, null);
  assert.equal(r.tomador_nome, null);
  assert.ok(r.xml_dps.includes(CPF));
  assert.equal(r.chave_acesso, 'CH1');
  assert.equal(r.numero_nfse, '42');
  assert.equal(r.xml_nfse, XML_NFSE);
  assert.equal(r.emitida_em, new Date(agora()).toISOString());
  assert.equal(r.danfse_path, '/tmp/x.pdf');
  assert.deepEqual(chamadas.webhook, [['nota.emitida', n.id]]);
  assert.deepEqual(chamadas.danfse, [n.id]);
});

test('rejeitada guarda codigo e mensagem e avisa webhook', async () => {
  const { db, fila, nova, chamadas } = cenario({
    sefin: { enviarDps: async () => ({ tipo: 'rejeitada', codigo: 'E123', mensagem: 'ruim' }) },
  });
  const n = nova();
  await fila.tick();
  const r = db.notas.porId(n.id);
  assert.equal(r.estado, 'rejeitada');
  assert.equal(r.erro_codigo, 'E123');
  assert.equal(r.erro_msg, 'ruim');
  assert.deepEqual(chamadas.webhook, [['nota.rejeitada', n.id]]);
});

test('reenvio reutiliza o xml_dps gravado (tomador ja limpo)', async () => {
  let n1 = 0; const enviados = [];
  const { db, fila, nova, avancar } = cenario({ sefin: { enviarDps: async (x) => { enviados.push(x); if (n1++ === 0) throw new ErroTransitorio('x'); return { tipo: 'emitida', chaveAcesso: 'C', idDps: 'x', xmlNfse: XML_NFSE, numeroNfse: '1' }; } } });
  const n = nova();
  await fila.tick(); avancar(61000); await fila.tick();
  assert.equal(db.notas.porId(n.id).estado, 'emitida');
  assert.equal(enviados[0], enviados[1]);
  assert.ok(enviados[1].includes(CPF));
});

test('recupera nota apos timeout sem reenviar', async () => {
  let primeira = true;
  const { db, fila, nova, chamadas, avancar } = cenario({
    sefin: {
      enviarDps: async () => { chamadas.enviar++; throw new ErroTransitorio('timeout'); },
      consultarDps: async () => { chamadas.consultarDps++; return { existe: true, chaveAcesso: 'CH9' }; },
    },
  });
  void primeira;
  const n = nova();
  await fila.tick();
  let r = db.notas.porId(n.id);
  assert.equal(r.estado, 'pendente');
  assert.equal(r.tentativas, 1);
  assert.equal(chamadas.enviar, 1);
  avancar(61000);
  await fila.tick();
  r = db.notas.porId(n.id);
  assert.equal(r.estado, 'emitida');
  assert.equal(r.chave_acesso, 'CH9');
  assert.equal(r.numero_nfse, '42');
  assert.equal(chamadas.enviar, 1);
  assert.equal(chamadas.consultarDps, 1);
});

test('backoff: 60s, 5min, 30min, 2h, 12h, 12h', async () => {
  assert.deepEqual([1, 2, 3, 4, 5, 6, 9].map(atraso), [60, 300, 1800, 7200, 43200, 43200, 43200]);
  const { db, fila, nova, avancar, agora } = cenario({
    sefin: { enviarDps: async () => { throw new ErroTransitorio('x'); } },
  });
  const n = nova();
  const esperado = [60, 300, 1800, 7200, 43200];
  for (let i = 0; i < esperado.length; i++) {
    await fila.tick();
    const r = db.notas.porId(n.id);
    assert.equal(r.tentativas, i + 1);
    assert.equal(r.proxima_tentativa_em, new Date(agora().getTime() + esperado[i] * 1000).toISOString());
    avancar(esperado[i] * 1000);
  }
});

test('nao processa antes da hora', async () => {
  const { db, fila, nova, chamadas } = cenario({
    sefin: { enviarDps: async () => { throw new ErroTransitorio('x'); } },
  });
  const n = nova();
  await fila.tick();
  await fila.tick();
  assert.equal(db.notas.porId(n.id).tentativas, 1);
  assert.equal(chamadas.consultarDps, 0);
});

test('falhou na decima tentativa transitoria, com webhook', async () => {
  const { db, fila, nova, chamadas, avancar } = cenario({
    sefin: { enviarDps: async () => { throw new ErroTransitorio('x'); } },
  });
  const n = nova();
  db.notas.atualizar(n.id, { tentativas: 9, id_dps: 'DPSX', xml_dps: '<x/>' });
  await fila.tick();
  const r = db.notas.porId(n.id);
  assert.equal(r.estado, 'falhou');
  assert.equal(r.erro_msg, 'limite de tentativas');
  assert.equal(r.tentativas, 10);
  assert.deepEqual(chamadas.webhook, [['nota.falhou', n.id]]);
});

test('falhou depois de 3 dias', async () => {
  const { db, fila, nova, chamadas, avancar } = cenario({
    sefin: { enviarDps: async () => { throw new ErroTransitorio('x'); } },
  });
  const n = nova();
  avancar(3 * 24 * 3600 * 1000 + 1000);
  await fila.tick();
  assert.equal(db.notas.porId(n.id).estado, 'falhou');
  assert.deepEqual(chamadas.webhook, [['nota.falhou', n.id]]);
});

test('guarda de duplicidade transitoria agenda nova tentativa', async () => {
  const { db, fila, nova, chamadas, avancar } = cenario();
  const n = nova();
  db.notas.atualizar(n.id, { tentativas: 1, id_dps: 'DPSX' });
  const f2 = criarFila({
    db, cert: { ok: true, key: 'k', cert: 'c' }, config, agora: () => new Date(),
    assinar: (x) => x,
    sefin: {
      consultarDps: async () => { throw new ErroTransitorio('x'); },
      enviarDps: async () => { chamadas.enviar++; },
    },
  });
  await f2.tick();
  const r = db.notas.porId(n.id);
  assert.equal(r.estado, 'pendente');
  assert.equal(r.tentativas, 2);
  assert.equal(chamadas.enviar, 0);
  void fila; void avancar;
});

test('erro inesperado marca falhou com o nome do erro e segue para a proxima', async () => {
  let k = 0;
  const { db, fila, nova } = cenario({
    sefin: {
      enviarDps: async () => {
        if (k++ === 0) throw new TypeError('segredo no stack');
        return { tipo: 'emitida', chaveAcesso: 'C', idDps: 'x', xmlNfse: XML_NFSE, numeroNfse: '1' };
      },
    },
  });
  const a = nova('a');
  const b = nova('b');
  await fila.tick();
  assert.equal(db.notas.porId(a.id).estado, 'falhou');
  assert.equal(db.notas.porId(a.id).erro_msg, 'TypeError');
  assert.equal(db.notas.porId(b.id).estado, 'emitida');
});

test('nada roda com certificado invalido', async () => {
  const { db, fila, nova, chamadas } = cenario({ cert: { ok: false, motivo: 'x' } });
  const n = nova();
  await fila.tick();
  assert.equal(db.notas.porId(n.id).estado, 'pendente');
  assert.equal(chamadas.enviar, 0);
});

test('aguardando_tomador e cancelando nao sao tocados', async () => {
  const { db, fila, chamadas } = cenario();
  const c = db.clientes.criar({ nome: 'Outro', chaveHash: 'h2' });
  const a = db.notas.criar({ clienteId: c.id, referencia: 'a', valorCentavos: 100, competencia: '2026-11-01', descricao: 'x' });
  assert.equal(a.estado, 'aguardando_tomador');
  const b = db.notas.criar({ clienteId: c.id, referencia: 'b', valorCentavos: 100, competencia: '2026-11-01', descricao: 'x', tomadorDoc: CPF, tomadorNome: 'F' });
  db.notas.atualizar(b.id, { estado: 'cancelando' });
  await fila.tick();
  assert.equal(db.notas.porId(a.id).estado, 'aguardando_tomador');
  assert.equal(db.notas.porId(b.id).estado, 'cancelando');
  assert.equal(chamadas.enviar, 0);
});

test('contagem soma falhou e rejeitada em falhas', async () => {
  const { db, fila, nova } = cenario();
  const a = nova('a'); const b = nova('b'); nova('c');
  db.notas.atualizar(a.id, { estado: 'falhou' });
  db.notas.atualizar(b.id, { estado: 'rejeitada' });
  assert.deepEqual(fila.contagem(), { pendentes: 1, falhas: 2 });
});

test('iniciar/parar nao deixa timer pendurado', async () => {
  const { fila } = cenario();
  fila.iniciar(10);
  fila.iniciar(10);
  fila.parar();
});
