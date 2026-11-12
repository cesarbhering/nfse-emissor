import { validarDocumento } from '../documento.js';

const ehTexto = (v, max) => typeof v === 'string' && v.length >= 1 && v.length <= max;
const ehData = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v));

const invalido = (reply, campos) => reply.code(422).send({ erro: 'corpo_invalido', campos });

export function registrarRotasNotas(app, { db }) {
  const doCliente = (req) => {
    const n = db.notas.porId(req.params.id);
    return n && n.cliente_id === req.cliente.id ? n : null;
  };
  const naoEncontrada = (reply) => reply.code(404).send({ erro: 'nao_encontrada' });

  app.post('/v1/notas', async (req, reply) => {
    const b = req.body && typeof req.body === 'object' ? req.body : {};
    const campos = [];
    if (!ehTexto(b.referencia, 120)) campos.push('referencia');
    if (!Number.isInteger(b.valor_centavos) || b.valor_centavos <= 0) campos.push('valor_centavos');
    if (!ehData(b.competencia)) campos.push('competencia');
    if (!ehTexto(b.descricao, 2000)) campos.push('descricao');
    if (b.tomador != null && (typeof b.tomador !== 'object' || Array.isArray(b.tomador))) campos.push('tomador');
    if (b.email != null && typeof b.email !== 'string') campos.push('email');
    if (b.metadados != null && (typeof b.metadados !== 'object' || Array.isArray(b.metadados))) campos.push('metadados');
    if (campos.length) return invalido(reply, campos);

    const informouDoc = b.tomador?.documento != null && b.tomador.documento !== '';
    const doc = informouDoc ? validarDocumento(b.tomador.documento) : null;
    const nota = db.notas.criar({
      clienteId: req.cliente.id,
      referencia: b.referencia,
      valorCentavos: b.valor_centavos,
      competencia: b.competencia,
      descricao: b.descricao,
      tomadorDoc: doc?.digitos ?? null,
      tomadorNome: doc ? (b.tomador.nome ?? null) : null,
      email: b.email ?? null,
      metadados: b.metadados ?? null,
    });
    let estado = nota.estado;
    if (informouDoc && !doc && estado === 'aguardando_tomador') {
      estado = db.notas.atualizar(nota.id, { estado: 'sem_tomador' }).estado;
    }
    return reply.code(202).send({ id: nota.id, estado });
  });

  app.get('/v1/notas/:id', async (req, reply) => {
    const n = doCliente(req);
    if (!n) return naoEncontrada(reply);
    const comLinks = n.estado === 'emitida' || n.estado === 'cancelada';
    return {
      id: n.id,
      referencia: n.referencia,
      estado: n.estado,
      numero: n.numero_nfse,
      serie: n.serie,
      chave_acesso: n.chave_acesso,
      emitida_em: n.emitida_em,
      cancelada_em: n.cancelada_em,
      erro: n.erro_codigo || n.erro_msg ? { codigo: n.erro_codigo, mensagem: n.erro_msg } : null,
      links: comLinks ? { pdf: `/v1/notas/${n.id}/pdf`, xml: `/v1/notas/${n.id}/xml` } : null,
    };
  });

  app.post('/v1/notas/:id/tomador', async (req, reply) => {
    const n = doCliente(req);
    if (!n) return naoEncontrada(reply);
    const b = req.body && typeof req.body === 'object' ? req.body : {};
    const doc = validarDocumento(b.documento);
    const campos = [];
    if (!doc) campos.push('documento');
    if (!ehTexto(b.nome, 200)) campos.push('nome');
    if (campos.length) return invalido(reply, campos);
    if (n.estado !== 'aguardando_tomador' && n.estado !== 'sem_tomador') {
      return reply.code(409).send({ erro: 'estado_invalido', estado: n.estado });
    }
    db.raw.transaction(() => {
      db.raw.prepare('UPDATE notas SET tomador_doc = ?, tomador_nome = ? WHERE id = ?')
        .run(doc.digitos, b.nome, n.id);
      db.notas.atualizar(n.id, { estado: 'pendente' });
    })();
    return reply.code(202).send({ id: n.id, estado: 'pendente' });
  });

  app.post('/v1/notas/:id/cancelar', async (req, reply) => {
    const n = doCliente(req);
    if (!n) return naoEncontrada(reply);
    const b = req.body && typeof req.body === 'object' ? req.body : {};
    if (!ehTexto(b.motivo, 255)) return invalido(reply, ['motivo']);
    if (n.estado === 'cancelada' || n.estado === 'nao_emitir' || n.estado === 'cancelando') {
      return reply.code(409).send({ erro: 'estado_invalido', estado: n.estado });
    }
    const estado = n.estado === 'emitida' || n.estado === 'cancelamento_rejeitado' ? 'cancelando' : 'nao_emitir';
    db.notas.atualizar(n.id, {
      estado, motivo_cancel: b.motivo,
      ...(estado === 'cancelando' ? { tentativas: 0, proxima_tentativa_em: null } : {}),
    });
    return reply.code(202).send({ id: n.id, estado });
  });

  app.post('/v1/clientes/:id/webhook', async (req, reply) => {
    if (req.params.id !== req.cliente.id) return naoEncontrada(reply);
    const b = req.body && typeof req.body === 'object' ? req.body : {};
    const campos = [];
    let urlOk = false;
    try { urlOk = ['http:', 'https:'].includes(new URL(b.url).protocol); } catch { /* invalida */ }
    if (!urlOk) campos.push('url');
    if (!ehTexto(b.segredo, 200)) campos.push('segredo');
    if (campos.length) return invalido(reply, campos);
    db.clientes.definirWebhook(req.cliente.id, { url: b.url, segredo: b.segredo });
    return { ok: true };
  });
}
