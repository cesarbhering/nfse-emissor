import Fastify from 'fastify';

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

  return app;
}
