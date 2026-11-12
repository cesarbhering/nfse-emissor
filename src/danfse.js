import fs from 'node:fs';
import path from 'node:path';
import PDFDocument from 'pdfkit';
import qrcode from 'qrcode';

export function lerTag(xml, nome) {
  const m = new RegExp(`<${nome}(?:\\s[^>]*)?>([\\s\\S]*?)</${nome}>`).exec(xml);
  if (!m) return '';
  return m[1]
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'").replace(/&amp;/g, '&').trim();
}

export function lerGrupo(xml, nome) {
  const m = new RegExp(`<${nome}(?:\\s[^>]*)?>([\\s\\S]*?)</${nome}>`).exec(xml);
  return m ? m[1] : '';
}

const fmtCnpj = (d) => d.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5');
const fmtCpf = (d) => d.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, '$1.$2.$3-$4');
const fmtCep = (d) => d.replace(/^(\d{5})(\d{3})$/, '$1-$2');
const fmtTrib = (d) => d.replace(/^(\d{2})(\d{2})(\d{2})$/, '$1.$2.$3');
const fmtDataIso = (s) => (s ? s.slice(0, 10).split('-').reverse().join('/') : '');
const fmtDataHora = (s) => (s ? `${fmtDataIso(s)} ${s.slice(11, 16)}` : '');
const fmtMoeda = (v) => 'R$ ' + Number(v || 0).toFixed(2).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))/g, '.');
const grupos4 = (s) => s.replace(/(\d{4})(?=\d)/g, '$1 ');

function dataCancelamento(v) {
  const s = v instanceof Date ? v.toISOString() : String(v);
  return fmtDataIso(s);
}

export function criarDanfse({ dir, qr = qrcode }) {
  async function gerar(nota, xmlNfse) {
    const inf = lerGrupo(xmlNfse, 'infNFSe');
    const idAttr = /<infNFSe[^>]*\sId="NFS(\d+)"/.exec(xmlNfse);
    const chave = nota?.chave_acesso || (idAttr ? idAttr[1] : '');
    if (!chave) throw new Error('chave de acesso ausente');
    const tpAmb = lerTag(xmlNfse, 'tpAmb') || lerTag(xmlNfse, 'ambGer');
    const base = tpAmb === '1' ? 'https://www.nfse.gov.br' : 'https://www.producaorestrita.nfse.gov.br';
    const url = `${base}/ConsultaPublica/?chave=${chave}`;
    const qrBuf = await qr.toBuffer(url, { margin: 1, width: 160 });

    const emit = lerGrupo(inf, 'emit');
    const ender = lerGrupo(emit, 'enderNac');
    const toma = lerGrupo(xmlNfse, 'toma');
    const cnpjT = lerTag(toma, 'CNPJ');
    const docToma = cnpjT ? `CNPJ ${fmtCnpj(cnpjT)}` : lerTag(toma, 'CPF') ? `CPF ${fmtCpf(lerTag(toma, 'CPF'))}` : '';
    const cTrib = lerTag(xmlNfse, 'cTribNac');
    const vServ = lerTag(lerGrupo(xmlNfse, 'vServPrest'), 'vServ');
    const vLiq = lerTag(lerGrupo(inf, 'valores'), 'vLiq');

    fs.mkdirSync(dir, { recursive: true });
    const destino = path.join(dir, `${chave}.pdf`);
    const doc = new PDFDocument({ size: 'A4', margin: 40, info: { Title: `DANFSe ${chave}` } });
    const saida = fs.createWriteStream(destino);
    const fim = new Promise((res, rej) => { saida.on('finish', res); saida.on('error', rej); });
    doc.pipe(saida);

    const L = 40;
    const W = doc.page.width - 2 * L;
    const secao = (t) => {
      doc.moveDown(0.8).font('Helvetica-Bold').fontSize(11).fillColor('#000').text(t, L, doc.y);
      doc.moveTo(L, doc.y + 1).lineTo(L + W, doc.y + 1).lineWidth(0.5).stroke('#888');
      doc.moveDown(0.4);
    };
    const linha = (rot, val) => {
      doc.font('Helvetica-Bold').fontSize(9).fillColor('#444').text(`${rot}: `, L, doc.y, { continued: true });
      doc.font('Helvetica').fillColor('#000').text(val || '-');
    };

    doc.font('Helvetica-Bold').fontSize(16).text('DANFSe - Documento Auxiliar da NFS-e', L, 40, { width: W, align: 'center' });
    const topo = doc.y + 14;
    doc.font('Helvetica-Bold').fontSize(10).fillColor('#444').text('Chave de acesso', L, topo);
    doc.font('Courier').fontSize(10).fillColor('#000').text(grupos4(chave), L, doc.y + 2, { width: W - 180 });
    doc.image(qrBuf, L + W - 150, topo - 4, { width: 150 });
    doc.y = Math.max(doc.y, topo + 150);
    doc.moveDown(0.5);
    linha('Número', lerTag(inf, 'nNFSe'));
    linha('Série', lerTag(xmlNfse, 'serie'));
    linha('Emissão', fmtDataHora(lerTag(inf, 'dhProc')));
    linha('Competência', fmtDataIso(lerTag(xmlNfse, 'dCompet')));

    secao('Emitente');
    linha('CNPJ', fmtCnpj(lerTag(emit, 'CNPJ')));
    linha('Razão social', lerTag(emit, 'xNome'));
    const cpl = lerTag(ender, 'xCpl');
    linha('Endereço', `${lerTag(ender, 'xLgr')}, ${lerTag(ender, 'nro')}${cpl ? ' ' + cpl : ''} - ${lerTag(ender, 'xBairro')}`);
    linha('Município/UF', `${lerTag(inf, 'xLocEmi') || lerTag(ender, 'cMun')}/${lerTag(ender, 'UF')}`);
    linha('CEP', fmtCep(lerTag(ender, 'CEP')));

    secao('Tomador');
    linha('Documento', docToma);
    linha('Nome', lerTag(toma, 'xNome'));

    secao('Serviço');
    linha('Código de tributação nacional', `${fmtTrib(cTrib)} ${lerTag(inf, 'xTribNac')}`.trim());
    linha('Descrição', lerTag(xmlNfse, 'xDescServ'));

    secao('Valores');
    linha('Valor do serviço', fmtMoeda(vServ));
    linha('ISSQN', 'Simples Nacional, não retido');
    linha('Valor líquido', fmtMoeda(vLiq));

    doc.font('Helvetica-Oblique').fontSize(9).fillColor('#444')
      .text('Consulte a autenticidade no Portal Nacional da NFS-e', L, doc.page.height - 70, { width: W, align: 'center', lineBreak: false });

    if (nota?.cancelada_em) {
      doc.save();
      doc.fillColor('#cc0000').fillOpacity(0.55).font('Helvetica-Bold').fontSize(30);
      doc.rotate(-12, { origin: [doc.page.width / 2, 120] });
      doc.text(`CANCELADA em ${dataCancelamento(nota.cancelada_em)}`, 0, 100, { width: doc.page.width, align: 'center', lineBreak: false });
      doc.restore();
    }

    doc.end();
    await fim;
    return destino;
  }
  return { gerar };
}
