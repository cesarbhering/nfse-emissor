const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export const DESCRICAO_PADRAO = 'Consulta veicular por placa: relatório Completo com dados cadastrais, débitos, restrições e histórico de leilão do veículo de placa ';

export const ESTADOS = [
  'aguardando_tomador', 'sem_tomador', 'pendente', 'emitida', 'rejeitada', 'falhou',
  'cancelando', 'cancelada', 'cancelamento_rejeitado', 'nao_emitir',
];

export const reais = (centavos) => {
  const c = Number(centavos) || 0;
  const inteiro = String(Math.floor(c / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return `R$ ${inteiro},${String(c % 100).padStart(2, '0')}`;
};

export function mascarar(digitos) {
  const d = String(digitos ?? '').replace(/\D/g, '');
  if (d.length === 11) return `***.${d.slice(3, 6)}.${d.slice(6, 9)}-**`;
  if (d.length === 14) return `**.${d.slice(2, 5)}.${d.slice(5, 8)}/${d.slice(8, 12)}-**`;
  return '';
}

export function documentoDaNota(n) {
  if (n.tomador_doc) return n.tomador_doc;
  const m = /<toma>\s*<(?:CPF|CNPJ)>(\d{11}|\d{14})</.exec(n.xml_dps ?? '');
  return m ? m[1] : '';
}

const dataHora = (iso) => (iso ? esc(iso.replace('T', ' ').slice(0, 16)) : '');

const CSS = `body{font:14px/1.4 system-ui,sans-serif;margin:16px;color:#222}
table{border-collapse:collapse;width:100%}th,td{border:1px solid #ccc;padding:4px 6px;text-align:left;vertical-align:top}
th{background:#f3f3f3}.msg{padding:8px;background:#eef6ee;border:1px solid #9c9}.erro{background:#fbeaea;border-color:#c99}
fieldset{margin:12px 0}label{display:inline-block;margin:4px 12px 4px 0}input{padding:3px}.num{white-space:nowrap}`;

function linha(n) {
  const arquivos = n.estado === 'emitida' || n.estado === 'cancelada';
  const links = [
    n.danfse_path ? `<a href="/admin/notas/${esc(n.id)}/pdf">PDF</a>` : '',
    arquivos && n.xml_nfse ? `<a href="/admin/notas/${esc(n.id)}/xml">XML</a>` : '',
  ].filter(Boolean).join(' ');
  const cancelar = n.estado === 'emitida' || n.estado === 'cancelamento_rejeitado'
    ? `<form method="post" action="/admin/notas/${esc(n.id)}/cancelar"><input name="motivo" placeholder="motivo" maxlength="255" required> <button>Cancelar</button></form>`
    : '';
  const retry = n.estado === 'rejeitada' || n.estado === 'falhou'
    ? `<form method="post" action="/admin/notas/${esc(n.id)}/retry"><button>Tentar de novo</button></form>`
    : '';
  const erro = [n.erro_codigo, n.erro_msg].filter(Boolean).join(': ');
  return `<tr><td>${esc(n.referencia)}<br><small>${esc(n.cliente_nome)}</small></td><td>${esc(n.numero_nfse)}</td>`
    + `<td>${esc(n.serie)}</td><td>${esc(n.estado)}</td><td class="num">${reais(n.valor_centavos)}</td>`
    + `<td>${esc(mascarar(documentoDaNota(n)))}</td><td>${dataHora(n.criado_em)}</td><td>${dataHora(n.emitida_em)}</td>`
    + `<td>${dataHora(n.cancelada_em)}</td><td>${esc(erro)}</td><td>${links}</td><td>${cancelar}${retry}</td></tr>`;
}

export function paginaAdmin({ notas, estado = '', msg = '', erro = '', valores = {} }) {
  const v = (k, padrao = '') => esc(valores[k] ?? padrao);
  const opcoes = ['<option value="">todos</option>',
    ...ESTADOS.map((e) => `<option value="${e}"${e === estado ? ' selected' : ''}>${e}</option>`)].join('');
  return `<!doctype html>
<html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Notas fiscais</title><style>${CSS}</style></head><body>
<h1>Notas fiscais</h1>
${msg ? `<p class="msg">${esc(msg)}</p>` : ''}${erro ? `<p class="msg erro">${esc(erro)}</p>` : ''}
<fieldset><legend>Nova nota</legend>
<form method="post" action="/admin/notas">
<label>Valor (R$) <input name="valor" value="${v('valor')}" placeholder="39,90" required></label>
<label>Competência <input type="date" name="competencia" value="${v('competencia')}" required></label>
<label>Documento do tomador <input name="documento" value="${v('documento')}"></label>
<label>Nome <input name="nome" value="${v('nome')}"></label>
<label>E-mail <input name="email" type="email" value="${v('email')}"></label><br>
<label>Descrição <input name="descricao" size="110" value="${v('descricao', DESCRICAO_PADRAO)}" required></label>
<button>Emitir</button></form></fieldset>
<form method="get" action="/admin"><label>Estado <select name="estado">${opcoes}</select></label> <button>Filtrar</button></form>
<table><thead><tr><th>Referência</th><th>Número</th><th>Série</th><th>Estado</th><th>Valor</th><th>Tomador</th>
<th>Criada em</th><th>Emitida em</th><th>Cancelada em</th><th>Erro</th><th>Arquivos</th><th>Ações</th></tr></thead>
<tbody>${notas.map(linha).join('\n')}</tbody></table>
</body></html>`;
}
