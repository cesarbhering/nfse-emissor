import { esc, dhBrasilia } from './xml-util.js';

const NS = 'http://www.sped.fazenda.gov.br/nfse';

const digitos = (s) => String(s ?? '').replace(/\D/g, '');

export function montarDps({ nota, emitente, tpAmb, verAplic, agora, finNFSe = true }) {
  const cnpj = digitos(emitente.cnpj);
  const codMun = String(emitente.endereco.codMun);
  // Lei 12.741: percentual aproximado dos tributos (Simples). E0712: ME/EPP nao pode usar indTotTrib.
  const pTotTribSN = Number(emitente.pTotTribSN ?? 6).toFixed(2);
  const serie = String(nota.serie);
  const numero = String(nota.numero_dps);
  const idDps = 'DPS' + codMun + '2' + cnpj + serie.padStart(5, '0') + numero.padStart(15, '0');

  if (cnpj.length !== 14) throw new Error('dps: CNPJ do emitente deve ter 14 digitos');
  if (!/^\d{7}$/.test(codMun)) throw new Error('dps: codMun deve ter 7 digitos');
  const doc = digitos(nota.tomador_doc);
  if (doc.length !== 11 && doc.length !== 14) throw new Error('dps: documento do tomador deve ter 11 ou 14 digitos');
  const nome = typeof nota.tomador_nome === 'string' ? nota.tomador_nome.trim() : '';
  if (!nome) throw new Error('dps: nome do tomador obrigatorio');
  const tomaDoc = doc.length === 14 ? `<CNPJ>${doc}</CNPJ>` : `<CPF>${doc}</CPF>`;
  const im = emitente.im ? `<IM>${esc(emitente.im)}</IM>` : '';
  const vServ = (nota.valor_centavos / 100).toFixed(2);

  const xml =
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<DPS versao="1.01" xmlns="${NS}"><infDPS Id="${idDps}">` +
    `<tpAmb>${tpAmb}</tpAmb>` +
    `<dhEmi>${dhBrasilia(agora)}</dhEmi>` +
    `<verAplic>${esc(verAplic)}</verAplic>` +
    `<serie>${esc(serie)}</serie>` +
    `<nDPS>${esc(numero)}</nDPS>` +
    `<dCompet>${esc(nota.competencia)}</dCompet>` +
    `<tpEmit>1</tpEmit>` +
    (finNFSe ? `<finNFSe>0</finNFSe>` : '') +
    `<cLocEmi>${codMun}</cLocEmi>` +
    `<prest><CNPJ>${cnpj}</CNPJ>${im}` +
    `<regTrib><opSimpNac>3</opSimpNac><regApTribSN>1</regApTribSN><regEspTrib>0</regEspTrib></regTrib></prest>` +
    `<toma>${tomaDoc}<xNome>${esc(nome.slice(0, 300))}</xNome></toma>` +
    `<serv><locPrest><cLocPrestacao>${codMun}</cLocPrestacao></locPrest>` +
    `<cServ><cTribNac>${esc(nota.cTribNac ?? emitente.cTribNac ?? '170102')}</cTribNac>` +
    `<xDescServ>${esc(String(nota.descricao).slice(0, 2000))}</xDescServ></cServ></serv>` +
    `<valores><vServPrest><vServ>${vServ}</vServ></vServPrest>` +
    `<trib><tribMun><tribISSQN>1</tribISSQN><tpRetISSQN>1</tpRetISSQN></tribMun>` +
    `<totTrib><pTotTribSN>${pTotTribSN}</pTotTribSN></totTrib></trib></valores>` +
    `</infDPS></DPS>`;

  return { xml, idDps };
}
