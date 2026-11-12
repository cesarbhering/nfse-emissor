import { validarDocumento } from '../documento.js';
import { ehTexto, validarCorpoNota, criarNota, cancelarNota, definirTomador } from '../notas-servico.js';

const invalido = (reply, campos) => reply.code(422).send({ erro: 'corpo_invalido', campos });

export function registrarRotasNotas(app, { db }) {
  const doCliente = (req) => {
    const n = db.notas.porId(req.params.id);
    return n && n.cliente_id === req.cliente.id ? n : null;
  };
  const naoEncontrada = (reply) => reply.code(404).send({ erro: 'nao_encontrada' });

  app.post('/v1/notas', async (req, reply) => {
    const v = validarCorpoNota(req.body);
    if (!v.ok) return invalido(reply, v.campos);
    const nota = criarNota(db, req.cliente.id, v.dados);
    const { estado } = nota;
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
    definirTomador(db, n, { documento: b.documento, nome: b.nome });
    return reply.code(202).send({ id: n.id, estado: 'pendente' });
  });

  app.post('/v1/notas/:id/cancelar', async (req, reply) => {
    const n = doCliente(req);
    if (!n) return naoEncontrada(reply);
    const b = req.body && typeof req.body === 'object' ? req.body : {};
    if (!ehTexto(b.motivo, 255)) return invalido(reply, ['motivo']);
    const r = cancelarNota(db, n, b.motivo);
    if (!r.ok) return reply.code(r.status).send({ erro: 'estado_invalido', estado: n.estado });
    const estado = r.nota.estado;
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
