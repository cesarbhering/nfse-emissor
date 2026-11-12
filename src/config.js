import { readFileSync } from 'node:fs';

const URLS = {
  restrita: 'https://sefin.producaorestrita.nfse.gov.br/SefinNacional',
  producao: 'https://sefin.nfse.gov.br/SefinNacional',
};

const OBRIGATORIAS = [
  'NFSE_CNPJ', 'NFSE_RAZAO', 'NFSE_LOGRADOURO', 'NFSE_NUMERO', 'NFSE_BAIRRO',
  'NFSE_CEP', 'NFSE_COD_MUN', 'NFSE_UF', 'NFSE_AMBIENTE', 'NFSE_CERT_PFX',
  'NFSE_CERT_SENHA', 'NFSE_DB_PATH', 'NFSE_DANFSE_DIR',
];

const digitos = (s) => String(s ?? '').replace(/\D/g, '');

function versaoPacote() {
  const url = new URL('../package.json', import.meta.url);
  return JSON.parse(readFileSync(url, 'utf8')).version;
}

export function config() {
  const e = process.env;
  const faltam = OBRIGATORIAS.filter((k) => !e[k]);
  if (faltam.length) throw new Error(`config: faltam ${faltam.join(', ')}`);

  const ambiente = e.NFSE_AMBIENTE;
  if (!Object.hasOwn(URLS, ambiente)) {
    throw new Error('config: NFSE_AMBIENTE deve ser restrita ou producao');
  }

  return {
    cnpj: digitos(e.NFSE_CNPJ),
    razao: e.NFSE_RAZAO,
    im: e.NFSE_IM ?? '',
    endereco: {
      logradouro: e.NFSE_LOGRADOURO,
      numero: e.NFSE_NUMERO,
      bairro: e.NFSE_BAIRRO,
      cep: digitos(e.NFSE_CEP),
      codMun: e.NFSE_COD_MUN,
      uf: e.NFSE_UF,
    },
    serie: e.NFSE_SERIE || '27',
    cTribNac: e.NFSE_CTRIB_NAC || '170102',
    ambiente,
    tpAmb: ambiente === 'producao' ? 1 : 2,
    baseUrl: URLS[ambiente],
    certPfx: e.NFSE_CERT_PFX,
    certSenha: e.NFSE_CERT_SENHA,
    dbPath: e.NFSE_DB_PATH,
    danfseDir: e.NFSE_DANFSE_DIR,
    adminUser: e.NFSE_ADMIN_USER || '',
    adminSenha: e.NFSE_ADMIN_SENHA || '',
    verAplic: e.NFSE_VER_APLIC || `nfse-emissor/${versaoPacote()}`,
  };
}
