import Database from 'better-sqlite3';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { gerarId } from './id.js';

const DIR_MIGRACOES = join(fileURLToPath(new URL('.', import.meta.url)), 'migrations');

function migrar(raw) {
  raw.exec('CREATE TABLE IF NOT EXISTS migrations (nome TEXT PRIMARY KEY, aplicada_em TEXT NOT NULL)');
  const feitas = new Set(raw.prepare('SELECT nome FROM migrations').all().map((r) => r.nome));
  const arquivos = readdirSync(DIR_MIGRACOES).filter((f) => f.endsWith('.sql')).sort();
  for (const nome of arquivos) {
    if (feitas.has(nome)) continue;
    const sql = readFileSync(join(DIR_MIGRACOES, nome), 'utf8');
    raw.transaction(() => {
      raw.exec(sql);
      raw.prepare('INSERT INTO migrations (nome, aplicada_em) VALUES (?, ?)').run(nome, new Date().toISOString());
    })();
  }
}

const COLUNAS_ATUALIZAVEIS = new Set([
  'estado', 'id_dps', 'chave_acesso', 'numero_nfse', 'tentativas', 'proxima_tentativa_em',
  'erro_codigo', 'erro_msg', 'xml_dps', 'xml_nfse', 'xml_evento_cancel', 'motivo_cancel',
  'danfse_path', 'emitida_em', 'cancelada_em', 'email', 'metadados',
]);

const COLUNAS_WEBHOOK = new Set(['tentativas', 'proxima_em', 'entregue_em', 'ultimo_status']);

export function abrirDb(caminho, { serie = process.env.NFSE_SERIE || '27' } = {}) {
  const raw = new Database(caminho);
  raw.pragma('journal_mode = WAL');
  raw.pragma('foreign_keys = ON');
  // Escrita concorrente (CLI, backup) espera em vez de lancar SQLITE_BUSY depois que a Sefin ja emitiu.
  raw.pragma('busy_timeout = 5000');
  migrar(raw);

  const agora = () => new Date().toISOString();

  const clientes = {
    criar({ nome, chaveHash }) {
      const id = gerarId();
      raw.prepare('INSERT INTO clientes (id, nome, chave_hash, criado_em) VALUES (?, ?, ?, ?)')
        .run(id, nome, chaveHash, agora());
      return { id, nome };
    },
    porChaveHash(hash) {
      return raw.prepare(
        'SELECT id, nome, ativo, webhook_url, webhook_segredo FROM clientes WHERE chave_hash = ?',
      ).get(hash);
    },
    porNome(nome) {
      return raw.prepare('SELECT id, nome, ativo, webhook_url, webhook_segredo FROM clientes WHERE nome = ?').get(nome);
    },
    porId(id) {
      return raw.prepare('SELECT id, nome, ativo, webhook_url, webhook_segredo FROM clientes WHERE id = ?').get(id);
    },
    definirWebhook(id, { url, segredo }) {
      raw.prepare('UPDATE clientes SET webhook_url = ?, webhook_segredo = ? WHERE id = ?').run(url, segredo, id);
    },
  };

  const numeracao = {
    // Deve ser chamado dentro de transacao do chamador para o rollback devolver o numero.
    proximo(s) {
      raw.prepare(
        'INSERT INTO numeracao (serie, ultimo) VALUES (?, 1) ON CONFLICT(serie) DO UPDATE SET ultimo = ultimo + 1',
      ).run(s);
      return raw.prepare('SELECT ultimo FROM numeracao WHERE serie = ?').get(s).ultimo;
    },
  };

  const porId = (id) => raw.prepare('SELECT * FROM notas WHERE id = ?').get(id);
  const porReferencia = (clienteId, ref) =>
    raw.prepare('SELECT * FROM notas WHERE cliente_id = ? AND referencia = ?').get(clienteId, ref);

  const criarTx = raw.transaction((d) => {
    const existente = porReferencia(d.clienteId, d.referencia);
    if (existente) return existente;
    const numero = numeracao.proximo(serie);
    const id = gerarId();
    const t = agora();
    raw.prepare(`INSERT INTO notas (id, cliente_id, referencia, estado, serie, numero_dps, valor_centavos,
        competencia, descricao, email, metadados, tomador_doc, tomador_nome, criado_em, atualizado_em)
      VALUES (@id, @clienteId, @referencia, @estado, @serie, @numero, @valorCentavos,
        @competencia, @descricao, @email, @metadados, @tomadorDoc, @tomadorNome, @t, @t)`).run({
      id,
      clienteId: d.clienteId,
      referencia: d.referencia,
      estado: d.tomadorDoc ? 'pendente' : 'aguardando_tomador',
      serie,
      numero,
      valorCentavos: d.valorCentavos,
      competencia: d.competencia,
      descricao: d.descricao,
      email: d.email ?? null,
      metadados: d.metadados == null ? null : JSON.stringify(d.metadados),
      tomadorDoc: d.tomadorDoc ?? null,
      tomadorNome: d.tomadorNome ?? null,
      t,
    });
    return porId(id);
  });

  const notas = {
    criar: (dados) => criarTx(dados),
    porId,
    porReferencia,
    atualizar(id, campos) {
      const chaves = Object.keys(campos);
      for (const k of chaves) {
        if (!COLUNAS_ATUALIZAVEIS.has(k)) throw new Error(`coluna nao atualizavel: ${k}`);
      }
      if (chaves.length === 0) return porId(id);
      const valores = chaves.map((k) => (k === 'metadados' && campos[k] != null && typeof campos[k] !== 'string'
        ? JSON.stringify(campos[k]) : campos[k]));
      raw.prepare(`UPDATE notas SET ${chaves.map((k) => `${k} = ?`).join(', ')}, atualizado_em = ? WHERE id = ?`)
        .run(...valores, agora(), id);
      return porId(id);
    },
    listar({ estado, limite = 200 } = {}) {
      return raw.prepare(`SELECT n.*, c.nome AS cliente_nome FROM notas n JOIN clientes c ON c.id = n.cliente_id
        ${estado ? 'WHERE n.estado = ?' : ''} ORDER BY n.criado_em DESC, n.numero_dps DESC LIMIT ?`)
        .all(...(estado ? [estado] : []), limite);
    },
    contarPorPrefixo(clienteId, prefixo) {
      return raw.prepare('SELECT COUNT(*) AS n FROM notas WHERE cliente_id = ? AND substr(referencia, 1, ?) = ?')
        .get(clienteId, prefixo.length, prefixo).n;
    },
    limparTomador(id) {
      raw.prepare('UPDATE notas SET tomador_doc = NULL, tomador_nome = NULL, atualizado_em = ? WHERE id = ?')
        .run(agora(), id);
    },
    pendentesParaProcessar(agoraIso) {
      return raw.prepare(`SELECT * FROM notas WHERE estado IN ('pendente', 'cancelando')
        AND (proxima_tentativa_em IS NULL OR proxima_tentativa_em <= ?) ORDER BY criado_em, numero_dps`).all(agoraIso);
    },
    contagem() {
      const r = raw.prepare(`SELECT
        COALESCE(SUM(estado IN ('pendente', 'cancelando')), 0) AS pendentes,
        COALESCE(SUM(estado = 'falhou'), 0) AS falhas,
        COALESCE(SUM(estado = 'rejeitada'), 0) AS rejeitadas,
        COALESCE(SUM(estado = 'sem_tomador'), 0) AS sem_tomador FROM notas`).get();
      return { ...r };
    },
  };

  const webhooks = {
    criar({ notaId, evento, proximaEm = null, entregueEm = null }) {
      const id = gerarId();
      raw.prepare(`INSERT INTO webhooks_envios (id, nota_id, evento, tentativas, proxima_em, entregue_em)
        VALUES (?, ?, ?, 0, ?, ?)`).run(id, notaId, evento, proximaEm, entregueEm);
      return raw.prepare('SELECT * FROM webhooks_envios WHERE id = ?').get(id);
    },
    pendentes(agoraIso) {
      return raw.prepare(`SELECT * FROM webhooks_envios WHERE entregue_em IS NULL
        AND proxima_em IS NOT NULL AND proxima_em <= ? ORDER BY proxima_em, id`).all(agoraIso);
    },
    atualizar(id, campos) {
      const chaves = Object.keys(campos);
      for (const k of chaves) {
        if (!COLUNAS_WEBHOOK.has(k)) throw new Error(`coluna nao atualizavel: ${k}`);
      }
      if (chaves.length > 0) {
        raw.prepare(`UPDATE webhooks_envios SET ${chaves.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`)
          .run(...chaves.map((k) => campos[k]), id);
      }
      return raw.prepare('SELECT * FROM webhooks_envios WHERE id = ?').get(id);
    },
  };

  return {
    raw,
    clientes,
    webhooks,
    notas,
    numeracao,
    ultimaEmissao: () => raw.prepare('SELECT MAX(emitida_em) AS m FROM notas').get().m ?? null,
  };
}
