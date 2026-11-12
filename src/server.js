import { construirApp } from './app.js';
import { config } from './config.js';
import { carregarCert, estadoCert } from './cert.js';

const cfg = config();
const carregado = carregarCert(process.env.NFSE_CERT_DIR || '/run/nfse');
const cert = { ...carregado, estado: () => estadoCert(carregado, cfg.cnpj) };

const app = construirApp({ cert, ambiente: cfg.ambiente });
await app.listen({ host: '0.0.0.0', port: Number(process.env.PORT || 3000) });
