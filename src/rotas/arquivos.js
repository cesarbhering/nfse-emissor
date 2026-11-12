import { readFile } from 'node:fs/promises';

export function registrarRotasArquivos(app, { db }) {
  const doCliente = (req) => {
    const n = db.notas.porId(req.params.id);
    return n && n.cliente_id === req.cliente.id ? n : null;
  };
  const naoEncontrado = (reply) => reply.code(404).send({ erro: 'nao_encontrada' });

  app.get('/v1/notas/:id/pdf', async (req, reply) => {
    const n = doCliente(req);
    if (!n || !n.danfse_path) return naoEncontrado(reply);
    let bytes;
    try {
      bytes = await readFile(n.danfse_path);
    } catch {
      return naoEncontrado(reply);
    }
    return reply
      .header('Content-Type', 'application/pdf')
      .header('Content-Disposition', `inline; filename="nfse-${n.numero_nfse || n.id}.pdf"`)
      .send(bytes);
  });

  app.get('/v1/notas/:id/xml', async (req, reply) => {
    const n = doCliente(req);
    if (!n || !n.xml_nfse) return naoEncontrado(reply);
    return reply.header('Content-Type', 'application/xml').send(n.xml_nfse);
  });
}
