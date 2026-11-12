import { createHmac } from 'node:crypto';

const ATRASOS_MIN = [1, 5, 30, 120];
const MAX_FALHAS = ATRASOS_MIN.length + 1;
const TIMEOUT_MS = 10000;

export function criarWebhook({ db, fetch = globalThis.fetch, agora = () => new Date() }) {
  let timer = null;
  let emTick = null;

  const corpoDe = (evento, n) => JSON.stringify({
    evento,
    nota: {
      id: n.id,
      referencia: n.referencia,
      estado: n.estado,
      numero: n.numero_nfse,
      serie: n.serie,
      chave_acesso: n.chave_acesso,
      emitida_em: n.emitida_em,
      cancelada_em: n.cancelada_em,
      erro: n.erro_codigo || n.erro_msg ? { codigo: n.erro_codigo, mensagem: n.erro_msg } : null,
    },
  });

  async function entregar(envio) {
    const t = agora();
    const nota = db.notas.porId(envio.nota_id);
    const cliente = nota && db.clientes.porId(nota.cliente_id);
    if (!cliente?.webhook_url) {
      db.webhooks.atualizar(envio.id, { entregue_em: t.toISOString(), proxima_em: null });
      return;
    }
    const corpo = corpoDe(envio.evento, nota);
    const assinatura = createHmac('sha256', cliente.webhook_segredo ?? '').update(corpo).digest('hex');
    let status;
    try {
      const r = await fetch(cliente.webhook_url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Nfse-Evento': envio.evento,
          'X-Nfse-Entrega': envio.id,
          'X-Nfse-Assinatura': `sha256=${assinatura}`,
        },
        body: corpo,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      status = r.status;
      if (r.status >= 200 && r.status < 300) {
        db.webhooks.atualizar(envio.id, { entregue_em: agora().toISOString(), proxima_em: null, ultimo_status: status });
        return;
      }
      try { await r.body?.cancel?.(); } catch { /* ignora */ }
    } catch (e) {
      status = e?.name || 'Error';
    }
    const tentativas = envio.tentativas + 1;
    const min = tentativas >= MAX_FALHAS ? null : ATRASOS_MIN[tentativas - 1];
    db.webhooks.atualizar(envio.id, {
      tentativas,
      ultimo_status: status,
      proxima_em: min == null ? null : new Date(t.getTime() + min * 60000).toISOString(),
    });
  }

  function tick() {
    if (emTick) return emTick;
    emTick = (async () => {
      for (const envio of db.webhooks.pendentes(agora().toISOString())) {
        try {
          await entregar(envio);
        } catch (e) {
          console.warn(`[webhook] entrega falhou envio=${envio.id}: ${e?.name}`);
        }
      }
    })().finally(() => { emTick = null; });
    return emTick;
  }

  return {
    enfileirar(evento, nota) {
      const t = agora().toISOString();
      const cliente = db.clientes.porId(nota.cliente_id);
      return db.webhooks.criar({
        notaId: nota.id,
        evento,
        proximaEm: cliente?.webhook_url ? t : null,
        entregueEm: cliente?.webhook_url ? null : t,
      });
    },
    tick,
    iniciar(intervaloMs = 15000) {
      if (timer) return;
      timer = setInterval(async () => {
        try { await tick(); } catch (e) { console.warn('[webhook] tick falhou:', e?.name); }
      }, intervaloMs);
      timer.unref();
    },
    async parar() {
      if (timer) clearInterval(timer);
      timer = null;
      try { await emTick; } catch { /* ja registrado */ }
    },
  };
}
