# NFS-e Emitter Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A standalone HTTP service (`nfse-emissor`) that receives a sale from any client, builds and signs the national NFS-e DPS, submits it to Sefin Nacional with mTLS, retries safely, cancels on request, generates the DANFSe PDF and notifies the client by webhook.

**Architecture:** Node 22 + Fastify + better-sqlite3 in one container, mirroring `/opt/vin-decoder` (multi-stage alpine Dockerfile, tini, no public port, `coolify` network alias `nfse`). Pure modules (`dps.js`, `assinatura.js`, `danfse.js`) are tested without network; `sefin.js` is the only module that talks to the API and is tested with undici `MockAgent`. A single in-process worker loop (`fila.js`) drives every state transition; HTTP handlers only enqueue.

**Tech Stack:** Node 22 (`node --test`), fastify 5, better-sqlite3 11, xml-crypto 6, undici (bundled), pdfkit, qrcode, openssl CLI (PFX → PEM at container start), `xmllint` (libxml2-utils) in the test stage for XSD validation.

**Spec:** `/root/nfse-emissor/DESIGN.md` (same text in `placa-completa/docs/superpowers/specs/2026-11-12-nfse-design.md`).

## Global Constraints

- Repo may become public: no real CNPJ/CPF/chave/PFX/password in code, fixtures, tests or commits. Fixture emitter CNPJ `11.222.333/0001-81`, fixture CPF `123.456.789-09`, fixture CNPJ tomador `12.345.678/0001-95` (all digit-valid, fictitious). Commit messages in English.
- Company parameters come only from env: `NFSE_CNPJ`, `NFSE_RAZAO`, `NFSE_IM` (may be empty), `NFSE_LOGRADOURO`, `NFSE_NUMERO`, `NFSE_BAIRRO`, `NFSE_CEP`, `NFSE_COD_MUN` (IBGE 7), `NFSE_UF`, `NFSE_SERIE` (default `27`), `NFSE_CTRIB_NAC` (default `170102`), `NFSE_AMBIENTE` (`restrita`|`producao`), `NFSE_CERT_PFX` (path), `NFSE_CERT_SENHA`, `NFSE_DB_PATH`, `NFSE_DANFSE_DIR`, `NFSE_VER_APLIC` (default `nfse-emissor/<package version>`).
- API base per ambiente: restrita `https://sefin.producaorestrita.nfse.gov.br/SefinNacional`, producao `https://sefin.nfse.gov.br/SefinNacional`. `tpAmb` 2 for restrita, 1 for producao.
- No em dash anywhere. Service name neutral: nothing says "PlacaCompleta" except seeded client rows.
- Tomador is stored only inside the XML columns; no `tomador_*` columns.
- State machine (exact strings): `aguardando_tomador`, `sem_tomador`, `pendente`, `emitida`, `rejeitada`, `falhou`, `cancelando`, `cancelada`, `cancelamento_rejeitado`, `nao_emitir`.
- Retry schedule: 1 min, 5 min, 30 min, 2 h, 12 h, then every 12 h; max 10 attempts within 3 days; before each resend `GET /dps/{id}` first.
- Tests never reach the internet.

## Review Focus

1. Timeout on `POST /nfse` whose DPS was actually accepted: the next attempt must find it via `GET /dps/{id}` and mark `emitida`, never emit a duplicate (Task 8 test `recupera nota apos timeout`).
2. Two concurrent `POST /v1/notas` with the same `referencia`: exactly one row, same id returned (Task 3 test `referencia repetida devolve a mesma nota`).
3. `nDPS` must never repeat or skip after a crash between number allocation and insert: allocation happens inside the same transaction as the insert (Task 2 test `numeracao sobrevive a rollback`).
4. Cancel request for a nota still `pendente`/`aguardando_tomador` must become `nao_emitir` without calling Sefin (Task 9 test `cancelar antes de emitir vira nao_emitir`).
5. Certificate expired or PFX password wrong at boot: `/v1/saude` reports it and `POST /v1/notas` still accepts (queues) so the client never fails; worker does not attempt submission (Task 5 test `certificado invalido nao derruba o servico`).

---

### Task 1: Repo scaffold, config, health route

**Files:**
- Create: `package.json`, `.gitignore`, `.env.example`, `Dockerfile`, `docker-compose.yml`, `src/config.js`, `src/server.js`, `src/app.js`, `test/config.test.js`, `test/app.test.js`, `README.md` (skeleton)

**Interfaces:**
- Produces: `config()` in `src/config.js` → `{ cnpj, razao, im, endereco:{logradouro,numero,bairro,cep,codMun,uf}, serie, cTribNac, ambiente, tpAmb, baseUrl, certPfx, certSenha, dbPath, danfseDir, verAplic }`, throws `Error('config: faltam NFSE_CNPJ, ...')` listing missing vars.
- Produces: `construirApp(deps)` in `src/app.js` → Fastify instance; `deps = { db, cert, fila }` (later tasks fill them; Task 1 accepts `{}`).

- [ ] **Step 1: Write `test/config.test.js`**: with every `NFSE_*` set to fixture values, `config().tpAmb === 2` when ambiente `restrita`, `baseUrl` equals the restrita URL, `serie === '27'` by default; with `NFSE_CNPJ` unset it throws a message containing `NFSE_CNPJ`.
- [ ] **Step 2: Run `node --test test/` → FAIL (module not found).**
- [ ] **Step 3: Implement `src/config.js`** (reads `process.env` once per call; digits-only normalization for CNPJ, CEP).
- [ ] **Step 4: Write `test/app.test.js`**: `GET /v1/saude` without auth returns 200 `{ ambiente:'restrita', certificado:{ ok:false, motivo:'nao carregado' }, fila:{ pendentes:0, falhas:0 }, ultima_emissao:null }` when deps are empty.
- [ ] **Step 5: Implement `src/app.js` and `src/server.js`** (`server.js` = `construirApp` + `listen({ host:'0.0.0.0', port: process.env.PORT||3000 })`). Fastify logger on, `pino` redaction of `req.headers.authorization`.
- [ ] **Step 6: `package.json`**: `"type":"module"`, `engines.node >=22`, scripts `start`, `test` (`node --test test/`), deps `fastify@^5.1.0 better-sqlite3@^11.5.0 xml-crypto@^6.0.0 pdfkit@^0.15.0 qrcode@^1.5.4`. Copy `/opt/vin-decoder/src-build/Dockerfile` shape: build stage installs deps + `apk add libxml2-utils openssl` and runs `npm test`; runtime stage `apk add openssl tini`, `ENTRYPOINT ["tini","--","sh","/app/entrypoint.sh"]` (entrypoint created in Task 5; for now `node src/server.js`).
- [ ] **Step 7: `docker-compose.yml`** modeled on `/opt/vin-decoder/docker-compose.yml`: service `nfse`, image `nfse-emissor:latest`, network `coolify` alias `nfse`, volumes `/opt/nfse-emissor/data:/data`, `/opt/nfse-emissor/certs:/certs:ro`, env_file `/opt/nfse-emissor/.env`, healthcheck on `/v1/saude`, no ports.
- [ ] **Step 8: Run tests → PASS. Commit** `feat: scaffold service with config and health route`.

### Task 2: SQLite schema and repository

**Files:**
- Create: `src/db.js`, `src/migrations/001-inicial.sql`, `test/db.test.js`

**Interfaces:**
- Produces: `abrirDb(path)` → `{ raw, clientes, notas, numeracao }`.
- `clientes.criar({ nome, chaveHash })`, `clientes.porChaveHash(hash)` → `{ id, nome, ativo, webhook_url, webhook_segredo }`, `clientes.definirWebhook(id, { url, segredo })`.
- `notas.criar({ clienteId, referencia, valorCentavos, competencia, descricao, tomadorDoc, tomadorNome, email, metadados })` → inserts with `estado` = `pendente` if tomadorDoc else `aguardando_tomador`, allocates `numero_dps` **in the same transaction** via `numeracao.proximo(serie)`; on `UNIQUE(cliente_id, referencia)` conflict returns existing row (no new number).
- `notas.porId(id)`, `notas.porReferencia(clienteId, ref)`, `notas.atualizar(id, campos)`, `notas.pendentesParaProcessar(agoraIso)` (estado in `pendente`,`cancelando` and `proxima_tentativa_em <= agora`), `notas.contagem()` → `{ pendentes, falhas, rejeitadas, sem_tomador }`.
- Columns of `notas`: `id TEXT PK (nanoid 21)`, `cliente_id`, `referencia`, `estado`, `serie`, `numero_dps INTEGER`, `id_dps`, `chave_acesso`, `numero_nfse`, `valor_centavos`, `competencia`, `descricao`, `email`, `metadados JSON`, `tentativas INTEGER DEFAULT 0`, `proxima_tentativa_em`, `erro_codigo`, `erro_msg`, `xml_dps`, `xml_nfse`, `xml_evento_cancel`, `motivo_cancel`, `danfse_path`, `criado_em`, `emitida_em`, `cancelada_em`, `atualizado_em`. Table `numeracao(serie TEXT PK, ultimo INTEGER)`. Table `webhooks_envios(id, nota_id, evento, tentativas, proxima_em, entregue_em, ultimo_status)`.
- Tomador doc/nome are passed to `criar` only to build the XML in Task 4; `db.js` stores them in `xml_dps` input? No: store them in two columns `tomador_doc`, `tomador_nome` **only until** `xml_dps` is written, then Task 8 nulls them (`notas.limparTomador(id)`). Test asserts the clearing.

- [ ] **Step 1: Tests**: `cria nota com numero 1 e 2 em sequencia`; `referencia repetida devolve a mesma nota` (two `criar` same ref → same id, `numeracao.ultimo === 1`); `numeracao sobrevive a rollback` (force insert failure with a bad column value inside the transaction → `ultimo` unchanged); `sem tomador entra como aguardando_tomador`; `limparTomador zera as colunas`.
- [ ] **Step 2: Run → FAIL.**
- [ ] **Step 3: Implement** with `better-sqlite3` `WAL`, `foreign_keys=ON`, migrations applied by filename order (table `migrations`).
- [ ] **Step 4: Run → PASS. Commit** `feat: sqlite schema and repository`.

### Task 3: API key auth and nota routes (state only)

**Files:**
- Create: `src/auth.js`, `src/rotas/notas.js`, `src/cli.js`, `test/rotas-notas.test.js`
- Modify: `src/app.js`

**Interfaces:**
- `auth.js`: `hashChave(chave)` = sha256 hex; Fastify `onRequest` hook for `/v1/*` except `/v1/saude`: `Authorization: Bearer <chave>` → `req.cliente` or 401 `{ erro:'chave_invalida' }`.
- `cli.js`: `node src/cli.js cliente criar --nome X` prints the generated key once (32 bytes base64url) and stores the hash; `cliente webhook --id ID --url U --segredo S`.
- Routes (all JSON pt-BR, 422 `{ erro:'corpo_invalido', campos:[...] }`): `POST /v1/notas` → 202 `{ id, estado }`; `GET /v1/notas/:id` → body per spec §4.8 (`links.pdf`/`links.xml` only when `emitida`/`cancelada`); `POST /v1/notas/:id/tomador` `{ documento, nome }` → 202 (only from `aguardando_tomador`/`sem_tomador`, else 409); `POST /v1/notas/:id/cancelar` `{ motivo }` → 202, sets `cancelando` when `emitida`, `nao_emitir` when not yet emitted, 409 when already `cancelada`/`nao_emitir`; `POST /v1/clientes/:id/webhook` (own id only).
- Validation: `documento` digits-only 11 or 14 with valid check digits (`src/documento.js: validarDocumento(doc) → { tipo:'CPF'|'CNPJ', digitos } | null`); invalid doc on create → nota created with `estado` `sem_tomador` (per spec: emitter also accepts delegation).

- [ ] **Step 1: Tests** (inject app with temp db): 401 without key; 202 + same id on repeat; `sem_tomador` on invalid CPF; `cancelar antes de emitir vira nao_emitir`; 409 on cancel of `nao_emitir`; tomador endpoint moves `aguardando_tomador` → `pendente`; `documento` tests for the three fixture documents and one invalid.
- [ ] **Step 2: FAIL. Step 3: Implement. Step 4: PASS. Step 5: Commit** `feat: api key auth and nota routes`.

### Task 4: DPS XML builder with XSD validation

**Files:**
- Create: `src/dps.js`, `test/dps.test.js`, `test/fixtures/xsd/` (official DPS_v1.00.xsd and its includes, downloaded from the Portal NFS-e "Documentação Técnica" Anexo I package), `test/fixtures/nota-exemplo.json`

**Interfaces:**
- `montarDps({ nota, emitente, tpAmb, verAplic, agora })` → `{ xml, idDps }`. `idDps = 'DPS' + codMun(7) + '2' + cnpj(14) + serie.padStart(5,'0') + numero.padStart(15,'0')` (45 chars).
- Element order (XSD): `DPS[@versao="1.00" xmlns="http://www.sped.fazenda.gov.br/nfse"] > infDPS[@Id] > tpAmb, dhEmi (ISO with -03:00), verAplic, serie, nDPS, dCompet (YYYY-MM-DD), tpEmit=1, cLocEmi, prest{CNPJ, IM?, regTrib{opSimpNac=3, regApTribSN=1, regEspTrib=0}}, toma{CPF|CNPJ, xNome}, serv{locPrest{cLocPrestacao=codMun}, cServ{cTribNac, xDescServ}}, valores{vServPrest{vServ "0.00"}, trib{tribMun{tribISSQN=1, tpRetISSQN=1}, totTrib{indTotTrib=0}}}`. `prest` has no `xNome`/`end` (CNPJ is enough for the prestador emitting). `opSimpNac=3` (optante ME/EPP), `regApTribSN=1` (regime de apuração pelo SN). `cNBS` omitted (optional). IBS/CBS omitted.
- `xDescServ` is passed by the client in `descricao` as-is (max 2000 chars, XML-escaped).

- [ ] **Step 1: Tests**: id has 45 chars and correct layout; `vServ` of 3990 centavos is `39.90`; CPF tomador yields `<CPF>`, CNPJ yields `<CNPJ>`; `xmllint --noout --schema test/fixtures/xsd/DPS_v1.00.xsd` on the output exits 0 (skip with `t.skip` if `xmllint` not on PATH, but the Docker test stage has it).
- [ ] **Step 2: FAIL. Step 3: Implement** by string building with an `esc()` helper (no DOM lib); fixed element order as above. **Step 4: PASS. Step 5: Commit** `feat: DPS XML builder validated against the official XSD`.

### Task 5: Certificate loading at boot

**Files:**
- Create: `entrypoint.sh`, `src/cert.js`, `test/cert.test.js`, `test/fixtures/gerar-pfx.sh`

**Interfaces:**
- `entrypoint.sh`: `openssl pkcs12 -in "$NFSE_CERT_PFX" -passin env:NFSE_CERT_SENHA -nokeys -clcerts -out /run/nfse/cert.pem` and `-nocerts -nodes -out /run/nfse/key.pem` (dir `chmod 700`, legacy provider fallback `-legacy` on failure), then `exec node src/server.js`. Failure to convert must NOT exit: it writes `/run/nfse/erro.txt` and starts the server anyway.
- `carregarCert(dir='/run/nfse')` → `{ ok:true, key, cert, validoAte: Date, cnpj }` parsed with `new crypto.X509Certificate(cert)` (CNPJ from subject `CN=... :<cnpj>`), or `{ ok:false, motivo }`.
- `/v1/saude.certificado` → `{ ok, valido_ate, dias_para_vencer, cnpj_confere }` (`cnpj_confere` = cert CNPJ === config CNPJ).

- [ ] **Step 1: `test/fixtures/gerar-pfx.sh`** creates a throwaway self-signed PFX in a temp dir with `openssl req -x509 ... -subj "/CN=EMPRESA TESTE:11222333000181"` and `openssl pkcs12 -export` (password `teste`); tests call it via `child_process`.
- [ ] **Step 2: Tests**: entrypoint conversion produces both PEMs; `carregarCert` returns ok with `cnpj === '11222333000181'`; wrong password → `ok:false`, and `certificado invalido nao derruba o servico`: app with `cert.ok=false` still answers 202 on `POST /v1/notas` and saude shows `ok:false`.
- [ ] **Step 3: FAIL. Step 4: Implement. Step 5: PASS. Commit** `feat: load A1 certificate from PFX at boot`.

### Task 6: XMLDSig signature

**Files:**
- Create: `src/assinatura.js`, `test/assinatura.test.js`

**Interfaces:**
- `assinar(xml, { key, cert }, idAttr='Id')` → signed XML string: enveloped signature appended inside the root element (`DPS` or `pedRegEvento`), `Reference URI="#<Id of first child>"`, transforms `enveloped-signature` + `c14n` (`http://www.w3.org/TR/2001/REC-xml-c14n-20010315`), `SignatureMethod rsa-sha256`, `DigestMethod sha256`, `KeyInfo/X509Data/X509Certificate` (base64 DER without headers).
- `verificar(xmlAssinado)` → boolean (uses the embedded certificate).

- [ ] **Step 1: Tests** (use PFX from Task 5): signed DPS verifies; tampering `vServ` after signing makes `verificar` false; signature element is the last child of `DPS`; `xmllint` schema check still passes on the signed XML.
- [ ] **Step 2: FAIL. Step 3: Implement with `xml-crypto` `SignedXml` (`canonicalizationAlgorithm`, `signatureAlgorithm`, `getKeyInfoContent` override). Step 4: PASS. Commit** `feat: XMLDSig enveloped signature`.

### Task 7: Sefin Nacional client

**Files:**
- Create: `src/sefin.js`, `test/sefin.test.js`, `test/fixtures/sefin/` (handwritten JSON responses, fictitious chave `3550308…` 50 digits)

**Interfaces:**
- `criarSefin({ baseUrl, cert, dispatcher? })` → `{ enviarDps(xmlAssinado), consultarDps(idDps), enviarEvento(chave, xmlEventoAssinado), consultarNfse(chave) }`.
- `enviarDps` gzips + base64 → `POST /nfse` body `{ dpsXmlGZipB64 }`, headers `Content-Type: application/json`. Returns `{ tipo:'emitida', chaveAcesso, idDps, xmlNfse (gunzipped), numeroNfse (from `<nNFSe>`) }` on 201; `{ tipo:'rejeitada', codigo, mensagem }` on 4xx with `erros[]` body (first `codigo`/`descricao`); throws `ErroTransitorio` on 5xx, timeout (15 s), network error.
- `consultarDps(id)` → `{ existe:true, chaveAcesso }` on 200, `{ existe:false }` on 404, throws `ErroTransitorio` otherwise.
- mTLS: `new undici.Agent({ connect:{ key, cert } })`; `dispatcher` injectable for tests (`MockAgent`).
- `enviarEvento` → `POST /nfse/{chave}/eventos` body `{ pedidoRegistroEventoXmlGZipB64 }`, same result shapes with `tipo:'registrado'`.

- [ ] **Step 1: Tests** with `MockAgent`: 201 path decodes `nfseXmlGZipB64` and extracts `nNFSe`; 400 with `erros` → `rejeitada` with the code; 503 → throws `ErroTransitorio`; the request body is valid JSON whose `dpsXmlGZipB64` gunzips back to the input; `consultarDps` 404 → `existe:false`.
- [ ] **Step 2: FAIL. Step 3: Implement. Step 4: PASS. Commit** `feat: Sefin Nacional client with mTLS`.

### Task 8: Emission worker with retry and duplicate guard

**Files:**
- Create: `src/fila.js`, `test/fila.test.js`
- Modify: `src/app.js` (start/stop worker; `saude.fila`)

**Interfaces:**
- `criarFila({ db, sefin, cert, config, montarDps, assinar, gerarDanfse, webhook, agora=()=>new Date() })` → `{ processarUma(nota), tick(), iniciar(intervaloMs=30000), parar() }`.
- `processarUma` for `estado=pendente`: if `tentativas>0 && id_dps` → `consultarDps` first; if exists → fetch `consultarNfse` and finalize as `emitida` (no resend). Else build (Task 4), sign (Task 6), store `xml_dps`, `notas.limparTomador`, send. On `emitida`: store `chave_acesso`, `numero_nfse`, `xml_nfse`, `emitida_em`, `danfse_path = gerarDanfse(...)`, enqueue webhook `nota.emitida`. On `rejeitada`: store code/msg, enqueue `nota.rejeitada`. On `ErroTransitorio`: `tentativas++`, `proxima_tentativa_em = agora + atraso(tentativas)` where `atraso = [60, 300, 1800, 7200, 43200]` seconds then 43200; if `tentativas>=10` or `agora - criado_em > 3 d` → `falhou` + webhook `nota.falhou`.
- Also handles `estado=cancelando` (Task 9) and `aguardando_tomador`→ nothing.
- Worker never runs when `cert.ok === false`.

- [ ] **Step 1: Tests** (fake sefin object, fake clock): happy path ends `emitida` with `tomador_doc` null and `xml_dps` containing the CPF; `recupera nota apos timeout` (first call throws, second run: `consultarDps` returns existe → `emitida`, `enviarDps` called once); backoff values; `falhou` after 10; no processing when cert not ok.
- [ ] **Step 2: FAIL. Step 3: Implement. Step 4: PASS. Commit** `feat: emission worker with retry and duplicate guard`.

### Task 9: Cancellation event

**Files:**
- Create: `src/evento.js`, `test/evento.test.js`; Modify: `src/fila.js`, `test/fila.test.js`

**Interfaces:**
- `montarEventoCancelamento({ chaveAcesso, cnpjAutor, tpAmb, verAplic, motivo, agora, nSeq=1 })` → `{ xml, id }` with root `pedRegEvento[@versao="1.00" xmlns=sped nfse] > infPedReg[@Id="PRE"+chave+"101101"+nSeq(3)] > tpAmb, verAplic, dhEvento, CNPJAutor, chNFSe, e101101 > xDesc="Cancelamento de NFS-e", cMotivo=9, xMotivo=<motivo, 15..255 chars, default "Estorno do pagamento ao cliente">`. Confirm element names against Anexo II (`test/fixtures/xsd/evento` from the same package); test validates with `xmllint`.
- Worker, `estado=cancelando`: build, sign, `enviarEvento`; `registrado` → `cancelada`, `cancelada_em`, `xml_evento_cancel`, webhook `nota.cancelada`; `rejeitada` → `cancelamento_rejeitado` with code, webhook `nota.cancelamento_rejeitado`; transient → same backoff.

- [ ] **Step 1: Tests**: XML validates; `cancelando` → `cancelada` with fake sefin; rejection code `E...` → `cancelamento_rejeitado`.
- [ ] **Step 2: FAIL. Step 3: Implement. Step 4: PASS. Commit** `feat: cancellation event`.

### Task 10: DANFSe PDF

**Files:**
- Create: `src/danfse.js`, `test/danfse.test.js`

**Interfaces:**
- `gerarDanfse({ xmlNfse, dir })` → path `<dir>/<chave>.pdf` (A4, pdfkit). Content, in order: title "DANFSe - Documento Auxiliar da NFS-e", `Chave de acesso` (50 digits grouped by 4), QR code (`qrcode.toBuffer`) of `https://www.nfse.gov.br/ConsultaPublica/?chave=<chave>` (restrita: `https://www.producaorestrita.nfse.gov.br/ConsultaPublica/?chave=`; pick by `tpAmb` read from the XML), número/série/data de emissão/competência, Emitente (CNPJ, razão, endereço, município), Tomador (documento and nome), Serviço (cTribNac + xTribNac, descrição), Valores (vServ, ISSQN "Simples Nacional, não retido", vLiq), footer "Consulte a autenticidade no Portal Nacional da NFS-e". Fields read from the NFS-e XML with a tiny tag reader `lerTag(xml, nome)`.
- Cancelled: `gerarDanfse({ ..., cancelada_em })` stamps "CANCELADA em DD/MM/AAAA" in red across the header.

- [ ] **Step 1: Tests**: file exists, starts with `%PDF`, size > 5 KB; extracting text with `pdfkit` is not possible, so assert the generated page count is 1 via the trailer and that `qrcode.toBuffer` was called with the expected URL (inject `qr` dependency).
- [ ] **Step 2: FAIL. Step 3: Implement. Step 4: PASS. Commit** `feat: DANFSe PDF`.

### Task 11: Webhooks and file routes

**Files:**
- Create: `src/webhook.js`, `src/rotas/arquivos.js`, `test/webhook.test.js`, `test/rotas-arquivos.test.js`; Modify: `src/fila.js`, `src/app.js`

**Interfaces:**
- `criarWebhook({ db, fetch, agora })` → `{ enfileirar(notaId, evento), tick() }`. Delivery: `POST <webhook_url>` JSON `{ evento, nota:{ id, referencia, estado, numero, serie, chave_acesso, emitida_em, cancelada_em, erro } }`, headers `X-Nfse-Evento`, `X-Nfse-Assinatura: sha256=<hmac hex of raw body with segredo>`, `X-Nfse-Entrega: <envio id>`. Success = 2xx; otherwise retry at 1, 5, 30, 120 min, then give up (`ultimo_status` kept). Clients with no webhook configured: rows are marked `entregue_em = agora` immediately.
- Routes: `GET /v1/notas/:id/pdf` (`application/pdf`, 404 if no `danfse_path`), `GET /v1/notas/:id/xml` (`application/xml`, `xml_nfse`). Both scoped to `req.cliente`.

- [ ] **Step 1: Tests**: HMAC matches `crypto.createHmac`; 500 then 200 → delivered on second tick; PDF route serves bytes; other client's nota → 404.
- [ ] **Step 2: FAIL. Step 3: Implement. Step 4: PASS. Commit** `feat: webhooks and pdf/xml routes`.

### Task 12: Ops: deploy on the VPS, backup, monitor timer, produção restrita checklist

**Files:**
- Create: `ops/pc-nfse-backup` (rclone to R2 like `/usr/local/bin/pc-vin-decoder-backup`, bucket path `nfse/`, keeps db + pdfs), `ops/pc-nfse-check` (Python: reads `/v1/saude` and `sqlite3` counts; e-mails Cesar via `msmtp -a fe` when pendentes > 6 h, falhas, rejeitadas, `sem_tomador`, `cancelamento_rejeitado`, max 1 e-mail/h via state file; cert warning at 60 days), `ops/systemd/*.timer|service`, `ops/instalar.sh` (copies to `/usr/local/bin`, enables timers), `docs/producao-restrita.md` (checklist)
- Modify: `README.md`

- [ ] **Step 1: `ops/instalar.sh`** is idempotent; run on VPS: creates `/opt/nfse-emissor/{data,certs}`, copies `/root/.secrets/cert-novo.pfx` to `certs/cert.pfx` (600), writes `/opt/nfse-emissor/.env` from `.env.example` with real company values and `NFSE_AMBIENTE=restrita` (Lead fills the password by hand, never from the repo).
- [ ] **Step 2: `docker compose build && up -d`; `curl http://nfse:3000/v1/saude` from the site container shows `certificado.ok:true`, `cnpj_confere:true`.**
- [ ] **Step 3: Create client "placacompleta" with the CLI; store the key in `/root/.secrets/nfse-api-key` (600).**
- [ ] **Step 4: Produção restrita checklist (`docs/producao-restrita.md`)**, run by hand with the fixture CPF and real company: emit → `emitida` with chave; download PDF; `GET /nfse/{chave}` matches; cancel → `cancelada`; repeat with CNPJ tomador; one `sem_tomador`; one invalid value (0) → `rejeitada` with code. Record every código returned in the doc. If the first POST returns a credential error, enrol the restrita environment at `producaorestrita.nfse.gov.br/EmissorNacional` with the Playwright login from `/root/nfse-cadastro/` (adapt URL), then retry.
- [ ] **Step 5: Timers**: `pc-nfse-backup` daily 03:40, `pc-nfse-check` every 30 min; `systemctl list-timers | grep nfse` shows both.
- [ ] **Step 6: README**: install on any VPS (compose, envs, cert volume), API contract (copy §4.8 as OpenAPI 3 in `docs/openapi.yaml`), state machine table, NBS omitted and why, retrieval of backups. Commit `docs: ops, openapi and restrita checklist`.

---

## Self-review notes

- Spec §4.2 "site nem chama o emissor sem tomador" is site-side (plan 2). §4.5 e-mail and page block, §4.6 site part, §4.7 `pc-fin-json` line and 9h report, §8 texts, §9.1 Google Play filter and §9.5 non-blocking call: all plan 2 (`placa-completa`).
- `xTribNac` in DANFSe comes from the NFS-e XML returned by Sefin (it fills it), so Task 10 needs no code table.
- Alíquota SN (`pAliq`) is intentionally omitted; if restrita rejects with a rule requiring it, Task 12 step 4 records the code and Cesar supplies the rate (spec §9.3).

### Task 13: Admin area (added 12/11 17h, spec §9.6)

**Files:**
- Create: `src/admin.js` (Basic auth hook + routes), `src/admin-html.js` (templates), `test/admin.test.js`
- Modify: `src/app.js` (register admin when `NFSE_ADMIN_USER` and `NFSE_ADMIN_SENHA` are set), `src/config.js` (`adminUser`, `adminSenha`, optional), `src/db.js` (`notas.listar({ clienteId?, estado?, limite = 200 })`, `clientes.porNome(nome)`), `.env.example`, `README.md`

**Interfaces:**
- Consumes: `db.notas.*`, `db.clientes.*`, `criarDanfse` paths, the same transition rules as `src/rotas/notas.js` (reuse its validation/transition helpers; do not duplicate them: extract `criarNota(db, cliente, corpo)` and `cancelarNota(db, nota, motivo)` into `src/notas-servico.js` used by both the API routes and the admin).
- Produces: `GET /admin` (HTML table, filter `?estado=`, links PDF/XML, cancel form, "Nova nota" form), `POST /admin/notas` (manual issuance; client `admin` created on first use with a random key that is never shown), `POST /admin/notas/:id/cancelar`, `GET /admin/notas/:id/pdf|xml` (any client's nota). Auth: HTTP Basic with `timingSafeEqual`; 401 with `WWW-Authenticate: Basic realm="nfse"`. Tomador document shown masked (`***.456.789-**`). No JavaScript required; plain forms; pt-BR; no em dash.

- [ ] **Step 1: Tests**: 401 without credentials; table lists notas of every client with estado and masked documento; `?estado=emitida` filters; POST creates a nota for client `admin` with referencia `manual-YYYYMMDD-<n>` and estado `pendente`; invalid CPF → 422 page with the error; cancel form moves `emitida` → `cancelando`; PDF route serves the file.
- [ ] **Step 2: FAIL. Step 3: Implement. Step 4: PASS. Commit** `feat: admin area with manual issuance`.
- [ ] **Step 5 (ops, Task 12):** expose `nfse:3000` as `emissor.placacompleta.com.br` through coolify-proxy with a Cloudflare Access policy (OTP for Cesar's e-mail), same pattern as dashboard-tv; document in README.
