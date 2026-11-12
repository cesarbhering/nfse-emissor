import { SignedXml } from 'xml-crypto';

const C14N = 'http://www.w3.org/TR/2001/REC-xml-c14n-20010315';
const ENVELOPED = 'http://www.w3.org/2000/09/xmldsig#enveloped-signature';
const SHA256 = 'http://www.w3.org/2001/04/xmlenc#sha256';
const RSA_SHA256 = 'http://www.w3.org/2001/04/xmldsig-more#rsa-sha256';

// Id do primeiro elemento depois da raiz que traz o atributo (infDPS, infPedReg).
function primeiroId(xml, idAttr) {
  const semProlog = xml.replace(/^\s*<\?xml[^>]*\?>/, '');
  const raiz = /^\s*<[^>]*>/.exec(semProlog);
  const resto = raiz ? semProlog.slice(raiz[0].length) : semProlog;
  const m = new RegExp(`<[A-Za-z_][^>]*?\\s${idAttr}="([^"]+)"`).exec(resto);
  if (!m) throw new Error(`nenhum elemento filho com atributo ${idAttr}`);
  return m[1];
}

export function assinar(xml, { key, cert }, idAttr = 'Id') {
  const id = primeiroId(xml, idAttr);
  const sig = new SignedXml({
    privateKey: key,
    publicCert: cert,
    canonicalizationAlgorithm: C14N,
    signatureAlgorithm: RSA_SHA256,
  });
  sig.addReference({
    xpath: `/*/*[@${idAttr}='${id}']`,
    digestAlgorithm: SHA256,
    transforms: [ENVELOPED, C14N],
  });
  sig.computeSignature(xml, { location: { reference: '/*', action: 'append' } });
  return sig.getSignedXml();
}

export function verificar(xmlAssinado) {
  const m = /<(?:\w+:)?X509Certificate>([^<]+)<\/(?:\w+:)?X509Certificate>/.exec(xmlAssinado);
  const sm = /<(?:\w+:)?Signature[\s>][\s\S]*<\/(?:\w+:)?Signature>/.exec(xmlAssinado);
  if (!m || !sm) return false;
  const b64 = m[1].replace(/\s+/g, '');
  const pem = `-----BEGIN CERTIFICATE-----\n${b64.match(/.{1,64}/g).join('\n')}\n-----END CERTIFICATE-----\n`;
  try {
    const v = new SignedXml({ publicCert: pem });
    v.loadSignature(sm[0]);
    return v.checkSignature(xmlAssinado);
  } catch {
    return false;
  }
}
