import { createHash } from 'node:crypto';

export const hashChave = (chave) => createHash('sha256').update(String(chave)).digest('hex');

export function registrarAuth(app, db) {
  app.decorateRequest('cliente', null);
  app.addHook('onRequest', async (req, reply) => {
    const caminho = req.url.split('?')[0];
    if (!caminho.startsWith('/v1/') || caminho === '/v1/saude') return;
    const m = /^Bearer (.+)$/.exec(req.headers.authorization ?? '');
    const cliente = m && db?.clientes?.porChaveHash(hashChave(m[1]));
    if (!cliente || !cliente.ativo) {
      return reply.code(401).send({ erro: 'chave_invalida' });
    }
    req.cliente = cliente;
  });
}
