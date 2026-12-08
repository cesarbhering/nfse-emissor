import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { hashChave } from './auth.js';
import { validarDocumento } from './documento.js';
import { ehTexto, validarCorpoNota, criarNota, cancelarNota, retryNote } from './notas-servico.js';
import { paginaAdmin, DESCRICAO_PADRAO } from './admin-html.js';

const sha = (s) => createHash('sha256').update(String(s)).digest();
const igual = (a, b) => timingSafeEqual(sha(a), sha(b));

export function valorParaCentavos(texto) {
  let s = String(texto ?? '').replace(/R\$|\s/g, '');
  if (s.includes(',')) s = s.replaceAll('.', '').replace(',', '.');
  const m = /^(\d+)(?:\.(\d{1,2}))?$/.exec(s);
  if (!m) return null;
  const c = Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0') || 0);
  return Number.isSafeInteger(c) && c > 0 ? c : null;
}

export function registrarAdmin(app, { db, config }) {
  app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string' }, (req, body, done) => {
    done(null, Object.fromEntries(new URLSearchParams(body)));
  });

  app.addHook('onRequest', async (req, reply) => {
    const m = /^Basic (.+)$/.exec(req.headers.authorization ?? '');
    const decodificado = m ? Buffer.from(m[1], 'base64').toString('utf8') : '';
    const i = decodificado.indexOf(':');
    const usuario = i >= 0 ? decodificado.slice(0, i) : '';
    const senha = i >= 0 ? decodificado.slice(i + 1) : '';
    const okUsuario = igual(usuario, config.adminUser);
    const okSenha = igual(senha, config.adminSenha);
    if (!(m && i >= 0 && okUsuario && okSenha)) {
      return reply.code(401).header('WWW-Authenticate', 'Basic realm="nfse"').type('text/plain').send('autenticacao necessaria');
    }
  });

  const pagina = (reply, status, extra = {}) => {
    const estado = extra.estado ?? '';
    return reply.code(status).type('text/html; charset=utf-8')
      .send(paginaAdmin({ notas: db.notas.listar({ estado: estado || undefined }), ...extra, estado }));
  };
  const voltar = (reply, msg) => reply.redirect(`/admin?msg=${encodeURIComponent(msg)}`, 303);
  const corpoForm = (req) => (req.body && typeof req.body === 'object' ? req.body : {});

  const clienteAdmin = () => {
    const existente = db.clientes.porNome('admin');
    if (existente) return existente;
    return db.clientes.criar({ nome: 'admin', chaveHash: hashChave(randomBytes(32).toString('base64url')) });
  };

  app.get('/admin', async (req, reply) => pagina(reply, 200, { estado: req.query.estado, msg: req.query.msg }));

  app.post('/admin/notas', async (req, reply) => {
    const f = corpoForm(req);
    const valores = { ...f, descricao: f.descricao ?? DESCRICAO_PADRAO };
    const campos = [];
    const centavos = valorParaCentavos(f.valor);
    if (centavos == null) campos.push('valor');
    const documento = String(f.documento ?? '').trim();
    const nome = String(f.nome ?? '').trim();
    if (documento && !validarDocumento(documento)) campos.push('documento');
    if (documento && !ehTexto(nome, 300)) campos.push('nome');
    const email = String(f.email ?? '').trim();
    if (email && !/^[^\s@]+@[^\s@]+$/.test(email)) campos.push('email');

    const hoje = new Date().toISOString().slice(0, 10).replaceAll('-', '');
    const cliente = campos.length === 0 ? clienteAdmin() : null;
    let referencia = '';
    if (cliente) {
      const prefixo = `manual-${hoje}-`;
      let n = db.notas.contarPorPrefixo(cliente.id, prefixo) + 1;
      while (db.notas.porReferencia(cliente.id, `${prefixo}${n}`)) n += 1;
      referencia = `${prefixo}${n}`;
    }
    const v = validarCorpoNota({
      referencia: referencia || 'x', valor_centavos: centavos, competencia: f.competencia, descricao: f.descricao,
      tomador: documento ? { documento, nome } : undefined, email: email || undefined,
    });
    if (!v.ok) campos.push(...v.campos.map((c) => ({ valor_centavos: 'valor', 'tomador.nome': 'nome' }[c] ?? c)).filter((c) => !campos.includes(c)));
    if (campos.length) {
      return pagina(reply, 422, { erro: `Dados invalidos, confira: ${[...new Set(campos)].join(', ')}`, valores });
    }
    const nota = criarNota(db, cliente.id, v.dados);
    return voltar(reply, `Nota ${nota.referencia} criada (${nota.estado})`);
  });

  app.post('/admin/notas/:id/cancelar', async (req, reply) => {
    const nota = db.notas.porId(req.params.id);
    if (!nota) return reply.code(404).type('text/plain').send('nota nao encontrada');
    const motivo = String(corpoForm(req).motivo ?? '').trim();
    if (!ehTexto(motivo, 255)) return pagina(reply, 422, { erro: 'Dados invalidos, confira: motivo' });
    const r = cancelarNota(db, nota, motivo);
    if (!r.ok) return pagina(reply, r.status, { erro: `Nota no estado ${nota.estado} nao pode ser cancelada` });
    return voltar(reply, `Cancelamento de ${nota.referencia} solicitado (${r.nota.estado})`);
  });

  app.post('/admin/notas/:id/retry', async (req, reply) => {
    const nota = db.notas.porId(req.params.id);
    if (!nota) return reply.code(404).type('text/plain').send('nota nao encontrada');
    const r = retryNote(db, nota);
    if (!r.ok) return pagina(reply, r.status, { erro: `Nota no estado ${nota.estado} nao pode ser tentada de novo` });
    return voltar(reply, `Nota ${nota.referencia} voltou para a fila (${r.nota.estado}); o envio sai em ate 30 segundos`);
  });

  const naoEncontrada = (reply) => reply.code(404).type('text/plain').send('nao encontrada');

  app.get('/admin/notas/:id/pdf', async (req, reply) => {
    const n = db.notas.porId(req.params.id);
    if (!n || !n.danfse_path) return naoEncontrada(reply);
    let bytes;
    try { bytes = await readFile(n.danfse_path); } catch { return naoEncontrada(reply); }
    return reply.header('Content-Type', 'application/pdf')
      .header('Content-Disposition', `inline; filename="nfse-${n.numero_nfse || n.id}.pdf"`).send(bytes);
  });

  app.get('/admin/notas/:id/xml', async (req, reply) => {
    const n = db.notas.porId(req.params.id);
    if (!n || !n.xml_nfse) return naoEncontrada(reply);
    return reply.header('Content-Type', 'application/xml').send(n.xml_nfse);
  });
}
