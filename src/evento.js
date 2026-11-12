const NS = 'http://www.sped.fazenda.gov.br/nfse';
const MOTIVO_PADRAO = 'Estorno do pagamento ao cliente';

const esc = (s) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');

const digitos = (s) => String(s ?? '').replace(/\D/g, '');

// America/Sao_Paulo, offset fixo -03:00
function dhEvento(agora) {
  const local = new Date(agora.getTime() - 3 * 3600 * 1000);
  return local.toISOString().slice(0, 19) + '-03:00';
}

// xMotivo: 15..255 caracteres. Curto demais completa com o texto padrao; longo demais corta.
function ajustarMotivo(motivo) {
  let m = String(motivo ?? '').replace(/\s+/g, ' ').trim();
  if (!m) m = MOTIVO_PADRAO;
  if (m.length < 15) m = `${m} - ${MOTIVO_PADRAO}`;
  return m.slice(0, 255).trim().padEnd(15, '.');
}

export function montarEventoCancelamento({
  chaveAcesso, cnpjAutor, tpAmb, verAplic, motivo, agora,
  // nSeq: aceito por compatibilidade; o XSD 1.01 (PRE[0-9]{56}) nao tem nPedRegEvento no Id.
  // eslint-disable-next-line no-unused-vars
  nSeq = 1,
}) {
  const chave = digitos(chaveAcesso);
  const cnpj = digitos(cnpjAutor);
  if (chave.length !== 50) throw new Error('evento: chave de acesso deve ter 50 digitos');
  if (cnpj.length !== 14) throw new Error('evento: CNPJ do autor deve ter 14 digitos');
  const id = 'PRE' + chave + '101101';

  const xml =
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<pedRegEvento versao="1.01" xmlns="${NS}"><infPedReg Id="${id}">` +
    `<tpAmb>${tpAmb}</tpAmb>` +
    `<verAplic>${esc(verAplic)}</verAplic>` +
    `<dhEvento>${dhEvento(agora)}</dhEvento>` +
    `<CNPJAutor>${cnpj}</CNPJAutor>` +
    `<chNFSe>${chave}</chNFSe>` +
    `<e101101><xDesc>Cancelamento de NFS-e</xDesc><cMotivo>9</cMotivo>` +
    `<xMotivo>${esc(ajustarMotivo(motivo))}</xMotivo></e101101>` +
    `</infPedReg></pedRegEvento>`;
  return { xml, id };
}
