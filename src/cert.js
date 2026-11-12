import { X509Certificate } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

// Mesmas flags do entrypoint.sh (manter em sincronia). O runtime usa o shell;
// este helper existe para os testes provarem a invocacao do openssl.
export function converterPfx({ pfx, senha, dir }) {
  const env = { ...process.env, NFSE_CERT_SENHA: senha };
  const rodar = (extra) => {
    execFileSync('openssl', ['pkcs12', ...extra, '-in', pfx, '-passin', 'env:NFSE_CERT_SENHA',
      '-nokeys', '-clcerts', '-out', path.join(dir, 'cert.pem')], { env, stdio: 'pipe' });
    execFileSync('openssl', ['pkcs12', ...extra, '-in', pfx, '-passin', 'env:NFSE_CERT_SENHA',
      '-nocerts', '-nodes', '-out', path.join(dir, 'key.pem')], { env, stdio: 'pipe' });
  };
  try {
    try { rodar([]); } catch { rodar(['-legacy']); }
    return { ok: true };
  } catch (e) {
    const motivo = 'falha ao converter PFX (senha incorreta ou arquivo invalido)';
    fs.writeFileSync(path.join(dir, 'erro.txt'), `${motivo}\n`);
    for (const f of ['cert.pem', 'key.pem']) fs.rmSync(path.join(dir, f), { force: true });
    return { ok: false, motivo };
  }
}

export function carregarCert(dir = '/run/nfse') {
  const ler = (f) => { try { return fs.readFileSync(path.join(dir, f), 'utf8'); } catch { return null; } };
  const erro = ler('erro.txt');
  if (erro && erro.trim()) return { ok: false, motivo: erro.trim() };
  const cert = ler('cert.pem');
  const key = ler('key.pem');
  if (!cert || !key) return { ok: false, motivo: 'arquivos ausentes' };
  try {
    const x = new X509Certificate(cert);
    const cn = /(?:^|\n)CN=([^\n]*)/.exec(x.subject)?.[1] ?? '';
    const cnpj = cn.includes(':') ? cn.split(':').pop().replace(/\D/g, '') : '';
    return { ok: true, key, cert, validoAte: new Date(x.validTo), cnpj };
  } catch (e) {
    return { ok: false, motivo: `certificado ilegivel: ${e.message}` };
  }
}

export function estadoCert(c, cnpjEsperado, agora = new Date()) {
  if (!c?.ok) return { ok: false, motivo: c?.motivo ?? 'nao carregado' };
  const dias = Math.floor((c.validoAte - agora) / 864e5);
  const e = {
    ok: dias >= 0,
    valido_ate: c.validoAte.toISOString(),
    dias_para_vencer: dias,
    cnpj_confere: c.cnpj === cnpjEsperado,
  };
  if (dias < 0) e.motivo = 'certificado vencido';
  return e;
}
