import { createHash } from 'node:crypto';

export const hashChave = (chave) => createHash('sha256').update(String(chave)).digest('hex');

export function registrarAuth(app, db) {
  // Chamar dentro de um plugin encapsulado: o hook vale para todas as rotas do plugin, sem olhar o caminho.
  app.addHook('onRequest', async (req, reply) => {
    const m = /^Bearer (.+)$/.exec(req.headers.authorization ?? '');
    const cliente = m && db?.clientes?.porChaveHash(hashChave(m[1]));
    if (!cliente || !cliente.ativo) {
      return reply.code(401).send({ erro: 'chave_invalida' });
    }
    req.cliente = cliente;
  });
}
