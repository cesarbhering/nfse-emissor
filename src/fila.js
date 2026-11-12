import { montarDps as montarDpsPadrao } from './dps.js';
import { assinar as assinarPadrao } from './assinatura.js';
import { montarEventoCancelamento } from './evento.js';
import { ErroTransitorio } from './sefin.js';

const ATRASOS = [60, 300, 1800, 7200, 43200];
const MAX_TENTATIVAS = 10;
const MAX_IDADE_MS = 3 * 24 * 3600 * 1000;

export const atraso = (tentativas) => ATRASOS[tentativas - 1] ?? 43200;

export function criarFila({
  db, sefin, cert, config,
  montarDps = montarDpsPadrao,
  assinar = assinarPadrao,
  gerarDanfse = async () => null,
  webhook = { enfileirar() {} },
  agora = () => new Date(),
}) {
  let timer = null;
  let emTick = null;
  const certOk = () => Boolean(cert?.ok) && (cert.estado ? Boolean(cert.estado()?.ok) : true);

  async function avisar(evento, nota) {
    try {
      await webhook.enfileirar(evento, nota);
    } catch (e) {
      console.warn(`[fila] webhook ${evento} falhou nota=${nota.id}: ${e?.name}`);
    }
  }

  async function finalizarEmitida(nota, { chaveAcesso, xmlNfse, numeroNfse }) {
    let atual = db.notas.atualizar(nota.id, {
      estado: 'emitida',
      chave_acesso: chaveAcesso ?? nota.chave_acesso ?? null,
      numero_nfse: numeroNfse ?? null,
      xml_nfse: xmlNfse,
      emitida_em: agora().toISOString(),
      proxima_tentativa_em: null,
      erro_codigo: null,
      erro_msg: null,
    });
    try {
      const caminho = await gerarDanfse(atual, xmlNfse);
      if (caminho) atual = db.notas.atualizar(nota.id, { danfse_path: caminho });
    } catch (e) {
      // DANFSE e secundario: a nota ja esta emitida; nao reverter.
      console.warn(`[fila] danfse falhou nota=${nota.id}: ${e?.name}`);
    }
    await avisar('nota.emitida', atual);
  }

  async function falhar(nota, msg, extra = {}) {
    if (nota.estado === 'cancelando') {
      // Nota emitida nunca vira falhou: o cancelamento e que nao se concluiu.
      const rej = db.notas.atualizar(nota.id, {
        estado: 'cancelamento_rejeitado', erro_msg: msg, proxima_tentativa_em: null, ...extra,
      });
      return avisar('nota.cancelamento_rejeitado', rej);
    }
    const atual = db.notas.atualizar(nota.id, {
      estado: 'falhou', erro_msg: msg, proxima_tentativa_em: null, ...extra,
    });
    await avisar('nota.falhou', atual);
  }

  async function falhaTransitoria(nota) {
    const tentativas = (nota.tentativas ?? 0) + 1;
    const t = agora();
    const idade = t.getTime() - new Date(nota.criado_em).getTime();
    if (tentativas >= MAX_TENTATIVAS || idade > MAX_IDADE_MS) {
      const atualNota = db.notas.porId(nota.id);
      if (atualNota?.estado === 'pendente' && atualNota?.id_dps) {
        try {
          if (await recuperarSeExiste(atualNota)) return;
        } catch { /* sem resposta: segue para falhou */ }
      }
      return falhar(nota, 'limite de tentativas', { tentativas });
    }
    db.notas.atualizar(nota.id, {
      tentativas,
      proxima_tentativa_em: new Date(t.getTime() + atraso(tentativas) * 1000).toISOString(),
    });
  }

  // Se o SEFIN ja tem a DPS (envio anterior aceito mas resposta perdida), finaliza sem reenviar.
  async function recuperarSeExiste(nota) {
    const g = await sefin.consultarDps(nota.id_dps);
    if (!g.existe) return false;
    const { xmlNfse } = await sefin.consultarNfse(g.chaveAcesso);
    const m = /<nNFSe>\s*(\d+)\s*<\/nNFSe>/.exec(xmlNfse);
    await finalizarEmitida(nota, { chaveAcesso: g.chaveAcesso, xmlNfse, numeroNfse: m ? m[1] : null });
    return true;
  }

  async function emitir(nota) {
    if (nota.id_dps && (await recuperarSeExiste(nota))) return;
    // Reenvio reutiliza o DPS assinado ja gravado (o tomador foi limpo na 1a tentativa).
    let assinado = nota.xml_dps;
    if (!assinado) {
      const emitente = {
        cnpj: config.cnpj, im: config.im, endereco: config.endereco, cTribNac: config.cTribNac, pTotTribSN: config.pTotTribSN,
      };
      const { xml, idDps } = montarDps({
        nota, emitente, tpAmb: config.tpAmb, verAplic: config.verAplic, agora: agora(), finNFSe: config.finNFSe !== false,
      });
      assinado = assinar(xml, { key: cert.key, cert: cert.cert });
      db.notas.atualizar(nota.id, { id_dps: idDps, xml_dps: assinado });
      db.notas.limparTomador(nota.id);
    }

    const r = await sefin.enviarDps(assinado);
    if (r.tipo === 'emitida') return finalizarEmitida(nota, r);
    const atual = db.notas.atualizar(nota.id, {
      estado: 'rejeitada', erro_codigo: r.codigo, erro_msg: r.mensagem, proxima_tentativa_em: null,
    });
    await avisar('nota.rejeitada', atual);
  }

  async function cancelar(nota) {
    const { xml } = montarEventoCancelamento({
      chaveAcesso: nota.chave_acesso, cnpjAutor: config.cnpj, tpAmb: config.tpAmb,
      verAplic: config.verAplic, motivo: nota.motivo_cancel, agora: agora(),
    });
    const assinado = assinar(xml, { key: cert.key, cert: cert.cert });
    const r = await sefin.enviarEvento(nota.chave_acesso, assinado);
    // E0840: o cancelamento ja esta vinculado a NFS-e (a tentativa anterior registrou e a resposta se perdeu).
    if (r.tipo === 'registrado' || r.codigo === 'E0840') {
      const atual = db.notas.atualizar(nota.id, {
        estado: 'cancelada', cancelada_em: agora().toISOString(), xml_evento_cancel: assinado,
        proxima_tentativa_em: null, erro_codigo: null, erro_msg: null,
      });
      return avisar('nota.cancelada', atual);
    }
    const atual = db.notas.atualizar(nota.id, {
      estado: 'cancelamento_rejeitado', erro_codigo: r.codigo, erro_msg: r.mensagem, proxima_tentativa_em: null,
    });
    await avisar('nota.cancelamento_rejeitado', atual);
  }

  async function processarUma(nota) {
    if (!certOk()) return;
    if (nota.estado === 'cancelando') {
      try {
        await cancelar(nota);
      } catch (e) {
        if (e instanceof ErroTransitorio) return falhaTransitoria(nota);
        throw e;
      }
      return;
    }
    if (nota.estado !== 'pendente') return;
    try {
      await emitir(nota);
    } catch (e) {
      if (e instanceof ErroTransitorio) return falhaTransitoria(nota);
      throw e;
    }
  }

  function tick() {
    if (emTick) return emTick;
    if (!certOk()) return Promise.resolve();
    emTick = (async () => {
      for (const nota of db.notas.pendentesParaProcessar(agora().toISOString())) {
        try {
          await processarUma(nota);
        } catch (e) {
          try { await falhar(nota, e?.name || 'Error'); } catch { /* segue para a proxima */ }
        }
      }
    })().finally(() => { emTick = null; });
    return emTick;
  }

  return {
    processarUma,
    tick,
    contagem() {
      const c = db.notas.contagem();
      return { pendentes: c.pendentes, falhas: c.falhas + c.rejeitadas };
    },
    iniciar(intervaloMs = 30000) {
      if (timer) return;
      timer = setInterval(async () => {
        try { await tick(); } catch (e) { console.warn('[fila] tick falhou:', e?.name); }
      }, intervaloMs);
      timer.unref();
    },
    async parar() {
      if (timer) clearInterval(timer);
      timer = null;
      try { await emTick; } catch { /* ja registrado pelo chamador do tick */ }
    },
  };
}
