import { validarDocumento } from './documento.js';

export const ehTexto = (v, max) => typeof v === 'string' && v.length >= 1 && v.length <= max;
export const ehData = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v));

export function validarCorpoNota(corpo) {
  const b = corpo && typeof corpo === 'object' ? corpo : {};
  const campos = [];
  if (!ehTexto(b.referencia, 120)) campos.push('referencia');
  if (!Number.isInteger(b.valor_centavos) || b.valor_centavos <= 0) campos.push('valor_centavos');
  if (!ehData(b.competencia)) campos.push('competencia');
  if (!ehTexto(b.descricao, 2000)) campos.push('descricao');
  if (b.tomador != null && (typeof b.tomador !== 'object' || Array.isArray(b.tomador))) campos.push('tomador');
  if (b.email != null && typeof b.email !== 'string') campos.push('email');
  if (b.metadados != null && (typeof b.metadados !== 'object' || Array.isArray(b.metadados))) campos.push('metadados');
  if (campos.length) return { ok: false, campos };
  return { ok: true, dados: b };
}

export function criarNota(db, clienteId, b) {
  const informouDoc = b.tomador?.documento != null && b.tomador.documento !== '';
  const doc = informouDoc ? validarDocumento(b.tomador.documento) : null;
  const nota = db.notas.criar({
    clienteId,
    referencia: b.referencia,
    valorCentavos: b.valor_centavos,
    competencia: b.competencia,
    descricao: b.descricao,
    tomadorDoc: doc?.digitos ?? null,
    tomadorNome: doc ? (b.tomador.nome ?? null) : null,
    email: b.email ?? null,
    metadados: b.metadados ?? null,
  });
  if (informouDoc && !doc && nota.estado === 'aguardando_tomador') {
    return db.notas.atualizar(nota.id, { estado: 'sem_tomador' });
  }
  return nota;
}

export function cancelarNota(db, nota, motivo) {
  if (nota.estado === 'cancelada' || nota.estado === 'nao_emitir' || nota.estado === 'cancelando') {
    return { ok: false, status: 409 };
  }
  const estado = nota.estado === 'emitida' || nota.estado === 'cancelamento_rejeitado' ? 'cancelando' : 'nao_emitir';
  const atualizada = db.notas.atualizar(nota.id, {
    estado, motivo_cancel: motivo,
    ...(estado === 'cancelando' ? { tentativas: 0, proxima_tentativa_em: null } : {}),
  });
  return { ok: true, nota: atualizada };
}

export function definirTomador(db, nota, { documento, nome }) {
  db.raw.transaction(() => {
    db.raw.prepare('UPDATE notas SET tomador_doc = ?, tomador_nome = ? WHERE id = ?')
      .run(validarDocumento(documento).digitos, nome, nota.id);
    db.notas.atualizar(nota.id, { estado: 'pendente' });
  })();
  return db.notas.porId(nota.id);
}
