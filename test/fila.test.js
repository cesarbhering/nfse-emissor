import { test } from 'node:test';
import assert from 'node:assert/strict';
import { abrirDb } from '../src/db.js';
import { criarFila, atraso } from '../src/fila.js';
import { ErroTransitorio } from '../src/sefin.js';
import { cancelarNota, retryNote } from '../src/notas-servico.js';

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
  const { db, fila, nova, chamadas, avancar } = cenario({
    sefin: {
      enviarDps: async () => { chamadas.enviar++; throw new ErroTransitorio('timeout'); },
      consultarDps: async () => { chamadas.consultarDps++; return { existe: true, chaveAcesso: 'CH9' }; },
    },
  });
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
  const { db, nova, chamadas } = cenario();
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
});

test('erro inesperado antes do id_dps marca falhou com o nome do erro e segue para a proxima', async () => {
  let k = 0;
  const { db, nova } = cenario();
  const fila = criarFila({
    db, config, cert: { ok: true, key: 'k', cert: 'c' }, agora: () => new Date(),
    assinar: (xml) => { if (k++ === 0) throw new TypeError('segredo no stack'); return xml; },
    sefin: { enviarDps: async () => ({ tipo: 'emitida', chaveAcesso: 'C', idDps: 'x', xmlNfse: XML_NFSE, numeroNfse: '1' }) },
  });
  const a = nova('a');
  const b = nova('b');
  await fila.tick();
  assert.equal(db.notas.porId(a.id).estado, 'falhou');
  assert.equal(db.notas.porId(a.id).erro_msg, 'TypeError');
  assert.equal(db.notas.porId(a.id).id_dps, null);
  assert.equal(db.notas.porId(b.id).estado, 'emitida');
});

test('erro inesperado depois do id_dps fica pendente e retentavel (tentativas+1)', async () => {
  const { db, fila, nova, agora } = cenario({
    sefin: { enviarDps: async () => { throw new TypeError('resposta estranha'); } },
  });
  const n = nova();
  await fila.tick();
  const r = db.notas.porId(n.id);
  assert.equal(r.estado, 'pendente');
  assert.ok(r.id_dps);
  assert.equal(r.tentativas, 1);
  assert.equal(r.proxima_tentativa_em, new Date(agora().getTime() + 60000).toISOString());
});

test('nada roda com certificado invalido', async () => {
  const { db, fila, nova, chamadas } = cenario({ cert: { ok: false, motivo: 'x' } });
  const n = nova();
  await fila.tick();
  assert.equal(db.notas.porId(n.id).estado, 'pendente');
  assert.equal(chamadas.enviar, 0);
});

test('aguardando_tomador nao e tocado', async () => {
  const { db, fila, chamadas } = cenario();
  const c = db.clientes.criar({ nome: 'Outro', chaveHash: 'h2' });
  const a = db.notas.criar({ clienteId: c.id, referencia: 'a', valorCentavos: 100, competencia: '2026-11-01', descricao: 'x' });
  assert.equal(a.estado, 'aguardando_tomador');
  await fila.tick();
  assert.equal(db.notas.porId(a.id).estado, 'aguardando_tomador');
  assert.equal(chamadas.enviar, 0);
});

test('contagem soma falhou e rejeitada em falhas', async () => {
  const { db, fila, nova } = cenario();
  const a = nova('a'); const b = nova('b'); nova('c');
  db.notas.atualizar(a.id, { estado: 'falhou' });
  db.notas.atualizar(b.id, { estado: 'rejeitada' });
  assert.deepEqual(fila.contagem(), { pendentes: 1, falhas: 2 });
});

test('guarda roda sempre que id_dps existe, mesmo com tentativas 0', async () => {
  const { db, fila, nova, chamadas } = cenario({
    sefin: { consultarDps: async () => ({ existe: true, chaveAcesso: 'CHX' }) },
  });
  const n = nova();
  db.notas.atualizar(n.id, { id_dps: 'DPSX', xml_dps: '<x/>' });
  await fila.tick();
  const r = db.notas.porId(n.id);
  assert.equal(r.estado, 'emitida');
  assert.equal(r.chave_acesso, 'CHX');
  assert.equal(chamadas.enviar, 0);
});

test('no limite, consulta final: se existe, emitida em vez de falhou', async () => {
  const { db, nova, chamadas } = cenario();
  const n = nova();
  db.notas.atualizar(n.id, { tentativas: 9, id_dps: 'DPSX', xml_dps: '<x/>' });
  // 1a consulta (guarda) nao acha; envio falha; consulta final acha
  const f2 = criarFila({
    db, cert: { ok: true }, config, agora: () => new Date(), assinar: (x) => x,
    webhook: { enfileirar: (ev, x) => chamadas.webhook.push([ev, x.id]) },
    sefin: (() => {
      let k = 0;
      return {
        consultarDps: async () => (k++ === 0 ? { existe: false } : { existe: true, chaveAcesso: 'CHY' }),
        consultarNfse: async () => ({ xmlNfse: XML_NFSE }),
        enviarDps: async () => { throw new ErroTransitorio('x'); },
      };
    })(),
  });
  await f2.tick();
  assert.equal(db.notas.porId(n.id).estado, 'emitida');
  assert.deepEqual(chamadas.webhook, [['nota.emitida', n.id]]);
});

test('cert.estado().ok falso bloqueia o tick', async () => {
  const { db, nova } = cenario();
  const n = nova();
  let ok = true;
  const f = criarFila({
    db, config, assinar: (x) => x, cert: { ok: true, key: 'k', cert: 'c', estado: () => ({ ok }) },
    sefin: { enviarDps: async () => { throw new Error('nao deveria'); } },
  });
  ok = false;
  await f.tick();
  assert.equal(db.notas.porId(n.id).estado, 'pendente');
});

test('tick sobreposto nao reprocessa e parar() espera o tick em andamento', async () => {
  let liberar; const trava = new Promise((r) => { liberar = r; });
  const { db, fila, nova, chamadas } = cenario({
    sefin: { enviarDps: async () => { chamadas.enviar++; await trava; return { tipo: 'emitida', chaveAcesso: 'C', idDps: 'x', xmlNfse: XML_NFSE, numeroNfse: '1' }; } },
  });
  const n = nova();
  const t1 = fila.tick();
  const t2 = fila.tick();
  let parou = false;
  const p = fila.parar().then(() => { parou = true; });
  await new Promise((r) => setImmediate(r));
  assert.equal(parou, false);
  liberar();
  await Promise.all([t1, t2, p]);
  assert.equal(chamadas.enviar, 1);
  assert.equal(db.notas.porId(n.id).estado, 'emitida');
});

test('falha de tick no intervalo nao vira rejeicao nao tratada', async () => {
  const { db, fila } = cenario();
  db.notas.pendentesParaProcessar = () => { throw new TypeError('boom'); };
  const aviso = [];
  const orig = console.warn; console.warn = (...a) => aviso.push(a.join(' '));
  try {
    fila.iniciar(5);
    await new Promise((r) => setTimeout(r, 30));
    await fila.parar();
  } finally { console.warn = orig; }
  assert.ok(aviso.some((l) => l.includes('[fila] tick falhou: TypeError')));
});

test('danfse com erro: nota continua emitida e loga aviso', async () => {
  const { db, nova } = cenario();
  const n = nova();
  const f = criarFila({
    db, config, assinar: (x) => x, cert: { ok: true, key: 'k', cert: 'c' },
    sefin: { enviarDps: async () => ({ tipo: 'emitida', chaveAcesso: 'C', idDps: 'x', xmlNfse: XML_NFSE, numeroNfse: '1' }) },
    gerarDanfse: async () => { throw new RangeError('x'); },
  });
  const aviso = [];
  const orig = console.warn; console.warn = (...a) => aviso.push(a.join(' '));
  try { await f.tick(); } finally { console.warn = orig; }
  assert.equal(db.notas.porId(n.id).estado, 'emitida');
  assert.ok(aviso.some((l) => l.includes(n.id) && l.includes('RangeError')));
});

test('falha ao enfileirar webhook nao rebaixa nota emitida', async () => {
  const { db, nova } = cenario();
  const n = nova();
  const f = criarFila({
    db, config, assinar: (x) => x, cert: { ok: true, key: 'k', cert: 'c' },
    sefin: { enviarDps: async () => ({ tipo: 'emitida', chaveAcesso: 'C', idDps: 'x', xmlNfse: XML_NFSE, numeroNfse: '1' }) },
    webhook: { enfileirar: async () => { throw new RangeError('fila cheia'); } },
  });
  const orig = console.warn; const av = []; console.warn = (...a) => av.push(a.join(' '));
  try { await f.tick(); } finally { console.warn = orig; }
  assert.equal(db.notas.porId(n.id).estado, 'emitida');
  assert.ok(av.some((l) => l.includes('RangeError')));
});

const CHAVE50 = '4'.repeat(50);
function notaCancelando(c, motivo = 'Cliente pediu estorno do pagamento') {
  const n = c.nova();
  c.db.notas.atualizar(n.id, { estado: 'cancelando', chave_acesso: CHAVE50, motivo_cancel: motivo, id_dps: 'DPSX' });
  return n;
}

test('cancelando vira cancelada com evento assinado e webhook', async () => {
  const enviados = [];
  const c = cenario({ sefin: { enviarEvento: async (ch, xml) => { enviados.push([ch, xml]); return { tipo: 'registrado' }; } } });
  const n = notaCancelando(c);
  await c.fila.tick();
  const r = c.db.notas.porId(n.id);
  assert.equal(r.estado, 'cancelada');
  assert.equal(r.cancelada_em, c.agora().toISOString());
  assert.equal(enviados[0][0], CHAVE50);
  assert.equal(r.xml_evento_cancel, enviados[0][1]);
  assert.match(r.xml_evento_cancel, /<chNFSe>4{50}<\/chNFSe>/);
  assert.match(r.xml_evento_cancel, /Cliente pediu estorno do pagamento/);
  assert.deepEqual(c.chamadas.webhook, [['nota.cancelada', n.id]]);
});

test('E0840 (cancelamento ja vinculado) conta como cancelada', async () => {
  const c = cenario({ sefin: { enviarEvento: async () => ({ tipo: 'rejeitada', codigo: 'E0840', mensagem: 'ja cancelada' }) } });
  const n = notaCancelando(c);
  await c.fila.tick();
  const r = c.db.notas.porId(n.id);
  assert.equal(r.estado, 'cancelada');
  assert.equal(r.erro_codigo, null);
  assert.deepEqual(c.chamadas.webhook, [['nota.cancelada', n.id]]);
});

test('cancelamento rejeitado guarda codigo e avisa', async () => {
  const c = cenario({ sefin: { enviarEvento: async () => ({ tipo: 'rejeitada', codigo: 'E999', mensagem: 'fora do prazo' }) } });
  const n = notaCancelando(c);
  await c.fila.tick();
  const r = c.db.notas.porId(n.id);
  assert.equal(r.estado, 'cancelamento_rejeitado');
  assert.equal(r.erro_codigo, 'E999');
  assert.equal(r.erro_msg, 'fora do prazo');
  assert.equal(r.xml_evento_cancel, null);
  assert.deepEqual(c.chamadas.webhook, [['nota.cancelamento_rejeitado', n.id]]);
});

test('cancelamento transitorio fica cancelando com backoff', async () => {
  const c = cenario({ sefin: { enviarEvento: async () => { throw new ErroTransitorio('x'); } } });
  const n = notaCancelando(c);
  await c.fila.tick();
  const r = c.db.notas.porId(n.id);
  assert.equal(r.estado, 'cancelando');
  assert.equal(r.tentativas, 1);
  assert.equal(r.proxima_tentativa_em, new Date(c.agora().getTime() + 60000).toISOString());
  assert.equal(c.chamadas.consultarDps, 0);
});

test('cancelamento no limite de tentativas vira cancelamento_rejeitado, sem recuperar como emitida', async () => {
  const c = cenario({ sefin: { enviarEvento: async () => { throw new ErroTransitorio('x'); } } });
  const n = notaCancelando(c);
  c.db.notas.atualizar(n.id, { tentativas: 9 });
  await c.fila.tick();
  const r = c.db.notas.porId(n.id);
  assert.equal(r.estado, 'cancelamento_rejeitado');
  assert.equal(r.erro_msg, 'limite de tentativas');
  assert.equal(c.chamadas.consultarDps, 0);
  assert.deepEqual(c.chamadas.webhook, [['nota.cancelamento_rejeitado', n.id]]);
});

test('erro inesperado no cancelamento vira cancelamento_rejeitado', async () => {
  const c = cenario({ sefin: { enviarEvento: async () => { throw new TypeError('boom'); } } });
  const n = notaCancelando(c);
  await c.fila.tick();
  const r = c.db.notas.porId(n.id);
  assert.equal(r.estado, 'cancelamento_rejeitado');
  assert.equal(r.erro_msg, 'TypeError');
  assert.deepEqual(c.chamadas.webhook, [['nota.cancelamento_rejeitado', n.id]]);
});

test('cancelando nao tem corte de 3 dias: so o limite de tentativas', async () => {
  const c = cenario({ sefin: { enviarEvento: async () => { throw new ErroTransitorio('x'); } } });
  const n = notaCancelando(c);
  c.avancar(10 * 24 * 3600 * 1000);
  await c.fila.tick();
  const r = c.db.notas.porId(n.id);
  assert.equal(r.estado, 'cancelando');
  assert.equal(r.tentativas, 1);
  assert.deepEqual(c.chamadas.webhook, []);
});

test('estorno de pendente com id_dps: DPS existe na Sefin, guarda a chave e cancela', async () => {
  const eventos = [];
  const c = cenario({
    sefin: {
      consultarDps: async () => { c.chamadas.consultarDps++; return { existe: true, chaveAcesso: CHAVE50 }; },
      enviarEvento: async (ch) => { eventos.push(ch); return { tipo: 'registrado' }; },
    },
  });
  const n = c.nova();
  c.db.notas.atualizar(n.id, { id_dps: 'DPSX', xml_dps: '<x/>', tentativas: 2 });
  const r0 = cancelarNota(c.db, c.db.notas.porId(n.id), 'estorno do pagamento');
  assert.equal(r0.nota.estado, 'cancelando');
  assert.equal(r0.nota.tentativas, 0);
  await c.fila.tick();
  const r = c.db.notas.porId(n.id);
  assert.equal(r.estado, 'cancelada');
  assert.equal(r.chave_acesso, CHAVE50);
  assert.equal(r.numero_nfse, '42');
  assert.equal(r.xml_nfse, XML_NFSE);
  assert.ok(r.emitida_em);
  assert.deepEqual(eventos, [CHAVE50]);
  assert.equal(c.chamadas.enviar, 0);
  assert.deepEqual(c.chamadas.webhook, [['nota.cancelada', n.id]]);
});

test('estorno de pendente com id_dps: DPS nao existe na Sefin vira nao_emitir sem evento', async () => {
  let eventos = 0;
  const c = cenario({ sefin: { enviarEvento: async () => { eventos++; return { tipo: 'registrado' }; } } });
  const n = c.nova();
  c.db.notas.atualizar(n.id, { id_dps: 'DPSX', xml_dps: '<x/>' });
  cancelarNota(c.db, c.db.notas.porId(n.id), 'estorno');
  await c.fila.tick();
  const r = c.db.notas.porId(n.id);
  assert.equal(r.estado, 'nao_emitir');
  assert.equal(c.chamadas.consultarDps, 1);
  assert.equal(eventos, 0);
  assert.equal(c.chamadas.enviar, 0);
});

test('estorno durante o envio: nunca fica emitida; cancelando e depois cancelada', async () => {
  let liberar; const trava = new Promise((r) => { liberar = r; });
  let chegou; const enviando = new Promise((r) => { chegou = r; });
  const eventos = [];
  const c = cenario({
    sefin: {
      enviarDps: async () => { chegou(); await trava; return { tipo: 'emitida', chaveAcesso: CHAVE50, idDps: 'x', xmlNfse: XML_NFSE, numeroNfse: '42' }; },
      enviarEvento: async (ch) => { eventos.push(ch); return { tipo: 'registrado' }; },
    },
  });
  const n = c.nova();
  const t = c.fila.tick();
  await enviando;
  const r0 = cancelarNota(c.db, c.db.notas.porId(n.id), 'estorno do pagamento');
  assert.equal(r0.nota.estado, 'cancelando');
  liberar();
  await t;
  let r = c.db.notas.porId(n.id);
  assert.equal(r.estado, 'cancelando');
  assert.equal(r.chave_acesso, CHAVE50);
  assert.equal(r.numero_nfse, '42');
  assert.equal(r.proxima_tentativa_em, null);
  assert.deepEqual(c.chamadas.webhook, []);
  await c.fila.tick();
  r = c.db.notas.porId(n.id);
  assert.equal(r.estado, 'cancelada');
  assert.deepEqual(eventos, [CHAVE50]);
  assert.deepEqual(c.chamadas.webhook, [['nota.cancelada', n.id]]);
});

test('estorno sem id_dps entre a lista do tick e o processamento: nada e enviado', async () => {
  let liberar; const trava = new Promise((r) => { liberar = r; });
  let k = 0;
  const c = cenario({
    sefin: {
      enviarDps: async () => { c.chamadas.enviar++; if (k++ === 0) await trava; return { tipo: 'emitida', chaveAcesso: 'C', idDps: 'x', xmlNfse: XML_NFSE, numeroNfse: '1' }; },
    },
  });
  const a = c.nova('a');
  const b = c.nova('b');
  const t = c.fila.tick();
  await new Promise((r) => setImmediate(r));
  const rb = cancelarNota(c.db, c.db.notas.porId(b.id), 'estorno');
  assert.equal(rb.nota.estado, 'nao_emitir');
  liberar();
  await t;
  assert.equal(c.db.notas.porId(a.id).estado, 'emitida');
  assert.equal(c.db.notas.porId(b.id).estado, 'nao_emitir');
  assert.equal(c.chamadas.enviar, 1);
});

test('estorno durante o envio com DPS rejeitada vira nao_emitir', async () => {
  let liberar; const trava = new Promise((r) => { liberar = r; });
  let chegou; const enviando = new Promise((r) => { chegou = r; });
  const c = cenario({
    sefin: { enviarDps: async () => { chegou(); await trava; return { tipo: 'rejeitada', codigo: 'E1', mensagem: 'x' }; } },
  });
  const n = c.nova();
  const t = c.fila.tick();
  await enviando;
  cancelarNota(c.db, c.db.notas.porId(n.id), 'estorno');
  liberar();
  await t;
  assert.equal(c.db.notas.porId(n.id).estado, 'nao_emitir');
  assert.deepEqual(c.chamadas.webhook, []);
});

test('estorno durante um envio que da timeout nao vira falhou nem perde o cancelamento', async () => {
  let soltar;
  const segurar = new Promise((r) => { soltar = r; });
  const { db, fila, nova } = cenario({ sefin: {
    enviarDps: async () => { await segurar; throw new ErroTransitorio('timeout'); },
    consultarDps: async () => ({ existe: true, chaveAcesso: CHAVE50 }),
    enviarEvento: async () => ({ tipo: 'registrado' }),
  } });
  const n = nova();
  db.notas.atualizar(n.id, { tentativas: 9 });
  const tick1 = fila.tick();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(cancelarNota(db, db.notas.porId(n.id), 'estorno do pagamento').ok, true);
  assert.equal(db.notas.porId(n.id).estado, 'cancelando');
  soltar();
  await tick1;
  assert.equal(db.notas.porId(n.id).estado, 'cancelando');
  await fila.tick();
  assert.equal(db.notas.porId(n.id).estado, 'cancelada');
});

test('a rejected note retried from the panel checks Sefin first, resends the same signed DPS and is issued', async () => {
  let rejeitar = true;
  const enviados = [];
  const { db, fila, nova, chamadas } = cenario({
    sefin: {
      enviarDps: async (xml) => {
        enviados.push(xml);
        return rejeitar
          ? { tipo: 'rejeitada', codigo: 'E999', mensagem: 'Falha de acesso ao banco de dados' }
          : { tipo: 'emitida', chaveAcesso: 'CH1', idDps: 'x', xmlNfse: XML_NFSE, numeroNfse: '42' };
      },
    },
  });
  const n = nova();
  await fila.tick();
  const rejeitada = db.notas.porId(n.id);
  assert.equal(rejeitada.estado, 'rejeitada');

  rejeitar = false;
  const r = retryNote(db, rejeitada);
  assert.equal(r.ok, true);
  assert.equal(r.nota.estado, 'pendente');
  assert.equal(r.nota.erro_codigo, null);
  assert.equal(r.nota.erro_msg, null);
  await fila.tick();

  const final = db.notas.porId(n.id);
  assert.equal(final.estado, 'emitida');
  assert.equal(final.numero_nfse, '42');
  assert.equal(enviados.length, 2);
  assert.equal(enviados[1], enviados[0]);
  assert.equal(chamadas.consultarDps, 1);
  assert.deepEqual(chamadas.webhook.map(([ev]) => ev), ['nota.rejeitada', 'nota.emitida']);
});

test('retryNote: falhou goes back to pendente with attempts reset; any other state is 409', async () => {
  const { db, nova } = cenario();
  const n = nova();
  db.notas.atualizar(n.id, {
    estado: 'falhou', tentativas: 10, erro_msg: 'limite de tentativas', proxima_tentativa_em: '2026-11-02T00:00:00.000Z',
  });
  const r = retryNote(db, db.notas.porId(n.id));
  assert.equal(r.ok, true);
  assert.equal(r.nota.estado, 'pendente');
  assert.equal(r.nota.tentativas, 0);
  assert.equal(r.nota.proxima_tentativa_em, null);
  assert.equal(r.nota.erro_msg, null);
  for (const estado of ['pendente', 'emitida', 'cancelando', 'cancelada', 'cancelamento_rejeitado', 'nao_emitir', 'aguardando_tomador', 'sem_tomador']) {
    db.notas.atualizar(n.id, { estado });
    assert.deepEqual(retryNote(db, db.notas.porId(n.id)), { ok: false, status: 409 }, estado);
  }
});
