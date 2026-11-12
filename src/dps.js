const NS = 'http://www.sped.fazenda.gov.br/nfse';

const esc = (s) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');

const digitos = (s) => String(s ?? '').replace(/\D/g, '');

// America/Sao_Paulo, offset fixo -03:00
function dhEmi(agora) {
  const local = new Date(agora.getTime() - 3 * 3600 * 1000);
  return local.toISOString().slice(0, 19) + '-03:00';
}

export function montarDps({ nota, emitente, tpAmb, verAplic, agora }) {
  const cnpj = digitos(emitente.cnpj);
  const codMun = String(emitente.endereco.codMun);
  const serie = String(nota.serie);
  const numero = String(nota.numero_dps);
  const idDps = 'DPS' + codMun + '2' + cnpj + serie.padStart(5, '0') + numero.padStart(15, '0');

  if (cnpj.length !== 14) throw new Error('dps: CNPJ do emitente deve ter 14 digitos');
  if (!/^\d{7}$/.test(codMun)) throw new Error('dps: codMun deve ter 7 digitos');
  const doc = digitos(nota.tomador_doc);
  if (doc.length !== 11 && doc.length !== 14) throw new Error('dps: documento do tomador deve ter 11 ou 14 digitos');
  const tomaDoc = doc.length === 14 ? `<CNPJ>${doc}</CNPJ>` : `<CPF>${doc}</CPF>`;
  const im = emitente.im ? `<IM>${esc(emitente.im)}</IM>` : '';
  const vServ = (nota.valor_centavos / 100).toFixed(2);

  const xml =
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<DPS versao="1.01" xmlns="${NS}"><infDPS Id="${idDps}">` +
    `<tpAmb>${tpAmb}</tpAmb>` +
    `<dhEmi>${dhEmi(agora)}</dhEmi>` +
    `<verAplic>${esc(verAplic)}</verAplic>` +
    `<serie>${esc(serie)}</serie>` +
    `<nDPS>${esc(numero)}</nDPS>` +
    `<dCompet>${esc(nota.competencia)}</dCompet>` +
    `<tpEmit>1</tpEmit>` +
    `<cLocEmi>${codMun}</cLocEmi>` +
    `<prest><CNPJ>${cnpj}</CNPJ>${im}` +
    `<regTrib><opSimpNac>3</opSimpNac><regApTribSN>1</regApTribSN><regEspTrib>0</regEspTrib></regTrib></prest>` +
    `<toma>${tomaDoc}<xNome>${esc(String(nota.tomador_nome).slice(0, 300))}</xNome></toma>` +
    `<serv><locPrest><cLocPrestacao>${codMun}</cLocPrestacao></locPrest>` +
    `<cServ><cTribNac>${esc(nota.cTribNac ?? emitente.cTribNac ?? '170102')}</cTribNac>` +
    `<xDescServ>${esc(String(nota.descricao).slice(0, 2000))}</xDescServ></cServ></serv>` +
    `<valores><vServPrest><vServ>${vServ}</vServ></vServPrest>` +
    `<trib><tribMun><tribISSQN>1</tribISSQN><tpRetISSQN>1</tpRetISSQN></tribMun>` +
    `<totTrib><indTotTrib>0</indTotTrib></totTrib></trib></valores>` +
    `</infDPS></DPS>`;

  return { xml, idDps };
}
