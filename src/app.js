import Fastify from 'fastify';
import { registrarAuth } from './auth.js';
import { registrarRotasNotas } from './rotas/notas.js';
import { registrarRotasArquivos } from './rotas/arquivos.js';
import { registrarAdmin } from './admin.js';

// deps = { db, cert, fila } (preenchidas por tarefas posteriores; {} aceito)
export function construirApp(deps = {}) {
  const app = Fastify({
    logger: {
      level: process.env.LOG_LEVEL || 'info',
      redact: ['req.headers.authorization'],
    },
  });

  app.get('/v1/saude', async () => ({
    ambiente: deps.ambiente ?? 'restrita',
    certificado: deps.cert?.estado?.() ?? { ok: false, motivo: 'nao carregado' },
    fila: deps.fila?.contagem?.() ?? { pendentes: 0, falhas: 0 },
    ultima_emissao: deps.db?.ultimaEmissao?.() ?? null,
  }));

  registrarAuth(app, deps.db);
  if (deps.db) {
    registrarRotasNotas(app, { db: deps.db });
    registrarRotasArquivos(app, { db: deps.db });
    if (deps.config?.adminUser && deps.config?.adminSenha) registrarAdmin(app, { db: deps.db, config: deps.config });
  }

  return app;
}
