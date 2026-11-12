import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { construirApp } from './app.js';
import { config } from './config.js';
import { carregarCert, estadoCert } from './cert.js';
import { abrirDb } from './db.js';
import { criarSefin } from './sefin.js';
import { criarFila } from './fila.js';
import { criarWebhook } from './webhook.js';
import { criarDanfse } from './danfse.js';

const cfg = config();
const carregado = carregarCert(process.env.NFSE_CERT_DIR || '/run/nfse');
const cert = { ...carregado, estado: () => estadoCert(carregado, cfg.cnpj) };

mkdirSync(dirname(cfg.dbPath), { recursive: true });
const db = abrirDb(cfg.dbPath, { serie: cfg.serie });
const sefin = criarSefin({ baseUrl: cfg.baseUrl, cert });
mkdirSync(cfg.danfseDir, { recursive: true });
const gerarDanfse = criarDanfse({ dir: cfg.danfseDir }).gerar;
const webhook = criarWebhook({ db });
const fila = criarFila({ db, sefin, cert, config: cfg, gerarDanfse, webhook });
if (carregado.ok) fila.iniciar(30000);
webhook.iniciar(15000);

const app = construirApp({ db, cert, fila, ambiente: cfg.ambiente, config: cfg });

for (const sinal of ['SIGTERM', 'SIGINT']) {
  process.once(sinal, async () => {
    await fila.parar();
    await webhook.parar();
    await app.close();
    process.exit(0);
  });
}

await app.listen({ host: '0.0.0.0', port: Number(process.env.PORT || 3000) });
