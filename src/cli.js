import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { abrirDb } from './db.js';
import { config } from './config.js';
import { hashChave } from './auth.js';

export function criarCliente(db, nome) {
  const chave = randomBytes(32).toString('base64url');
  const { id } = db.clientes.criar({ nome, chaveHash: hashChave(chave) });
  return { id, chave };
}

export function definirWebhook(db, { id, url, segredo }) {
  db.clientes.definirWebhook(id, { url, segredo });
}

function main(argv) {
  const [grupo, acao, ...resto] = argv;
  const { values } = parseArgs({
    args: resto,
    options: {
      nome: { type: 'string' }, id: { type: 'string' }, url: { type: 'string' }, segredo: { type: 'string' },
    },
  });
  const db = abrirDb(config().dbPath);
  if (grupo === 'cliente' && acao === 'criar' && values.nome) {
    const { id, chave } = criarCliente(db, values.nome);
    console.log(`id: ${id}\nchave (mostrada uma unica vez): ${chave}`);
  } else if (grupo === 'cliente' && acao === 'webhook' && values.id && values.url && values.segredo) {
    definirWebhook(db, values);
    console.log('webhook definido');
  } else {
    console.error('uso: cli.js cliente criar --nome X | cliente webhook --id ID --url U --segredo S');
    process.exitCode = 1;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
