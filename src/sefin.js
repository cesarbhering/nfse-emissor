import { Agent, request } from 'undici';
import { gzipSync, gunzipSync } from 'node:zlib';

const TIMEOUT_MS = 15000;

export class ErroTransitorio extends Error {
  constructor(mensagem, causa) {
    super(mensagem);
    this.name = 'ErroTransitorio';
    this.causa = causa;
  }
}

const gzipB64 = (s) => gzipSync(Buffer.from(s, 'utf8')).toString('base64');
const gunzipB64 = (s) => gunzipSync(Buffer.from(s, 'base64')).toString('utf8');

// Corpo 2xx ilegivel: a Sefin pode ter emitido; tratar como transitorio (a fila consulta antes de reenviar).
function decodificar(s, quem) {
  try {
    return gunzipB64(s);
  } catch (e) {
    throw new ErroTransitorio(`sefin: ${quem} com XML ilegivel (${e.code ?? e.name})`, e);
  }
}

export function criarSefin({ baseUrl, cert, dispatcher }) {
  const disp = dispatcher ?? new Agent({ connect: { key: cert.key, cert: cert.cert } });
  const base = baseUrl.replace(/\/+$/, '');

  async function chamar(metodo, caminho, corpo) {
    let res;
    try {
      res = await request(`${base}${caminho}`, {
        method: metodo,
        dispatcher: disp,
        signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: corpo ? { 'content-type': 'application/json', accept: 'application/json' } : { accept: 'application/json' },
        body: corpo ? JSON.stringify(corpo) : undefined,
      });
    } catch (e) {
      throw new ErroTransitorio(`sefin: falha de rede ou timeout (${e.code ?? e.name})`, e);
    }
    let texto;
    try {
      texto = await res.body.text();
    } catch (e) {
      throw new ErroTransitorio('sefin: falha lendo resposta', e);
    }
    let json = null;
    try { json = texto ? JSON.parse(texto) : null; } catch { /* corpo nao JSON */ }
    return { status: res.statusCode, json };
  }

  const transitorio = (status, quem) => {
    const err = new ErroTransitorio(`sefin: ${quem} respondeu HTTP ${status}`);
    err.status = status;
    return err;
  };

  function rejeicao(json) {
    // DPS responde `erros`; a API de eventos responde `erro` (singular). Ambos sao listas.
    const lista = json?.erros ?? json?.erro ?? json?.Erros;
    const e = Array.isArray(lista) ? lista[0] : null;
    if (!e) return null;
    const descricao = e.descricao ?? e.Descricao ?? '';
    const complemento = e.complemento ?? e.Complemento;
    const mensagem = `${descricao} ${complemento ?? ''}`.trim().slice(0, 1000);
    return { tipo: 'rejeitada', codigo: e.codigo ?? e.Codigo, mensagem };
  }

  async function postar(caminho, campo, xml, tipo) {
    const { status, json } = await chamar('POST', caminho, { [campo]: gzipB64(xml) });
    if (status === 201 || status === 200) {
      if (tipo === 'registrado') {
        // Evento: a Sefin devolve o evento registrado (eventoXmlGZipB64), nao a NFS-e.
        const xmlEvento = json?.eventoXmlGZipB64 ? decodificar(json.eventoXmlGZipB64, 'POST evento') : null;
        return { tipo, chaveAcesso: json?.chaveAcesso ?? null, xmlEvento };
      }
      if (!json?.nfseXmlGZipB64) throw transitorio(status, 'POST (corpo sem nfse)');
      const xmlNfse = decodificar(json.nfseXmlGZipB64, 'POST nfse');
      const m = /<nNFSe>\s*(\d+)\s*<\/nNFSe>/.exec(xmlNfse);
      return {
        tipo,
        chaveAcesso: json.chaveAcesso,
        idDps: json.idDPS,
        xmlNfse,
        numeroNfse: m ? m[1] : null,
      };
    }
    if (status >= 400 && status < 500 && status !== 429) {
      const r = rejeicao(json);
      if (r) return r;
    }
    throw transitorio(status, 'POST');
  }

  return {
    enviarDps: (xml) => postar('/nfse', 'dpsXmlGZipB64', xml, 'emitida'),
    enviarEvento: (chave, xml) =>
      postar(`/nfse/${encodeURIComponent(chave)}/eventos`, 'pedidoRegistroEventoXmlGZipB64', xml, 'registrado'),
    async consultarDps(idDps) {
      const { status, json } = await chamar('GET', `/dps/${encodeURIComponent(idDps)}`);
      if (status === 200) return { existe: true, chaveAcesso: json?.chaveAcesso };
      if (status === 404) return { existe: false };
      throw transitorio(status, 'GET /dps');
    },
    async consultarNfse(chave) {
      const { status, json } = await chamar('GET', `/nfse/${encodeURIComponent(chave)}`);
      if (status === 200 && json?.nfseXmlGZipB64) return { xmlNfse: decodificar(json.nfseXmlGZipB64, 'GET /nfse') };
      throw transitorio(status, 'GET /nfse');
    },
  };
}
