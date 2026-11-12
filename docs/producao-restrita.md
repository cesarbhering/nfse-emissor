# Checklist: producao restrita

Run by hand before switching `NFSE_AMBIENTE` to `producao`. Use the real company in the restrita
environment (`NFSE_AMBIENTE=restrita`) and a fixture or consented CPF/CNPJ as tomador.
All commands run on the VPS against the loopback port. Never paste real keys, CPFs or chaves into
the repo; record only Sefin codes and statuses here.

    export NFSE=http://127.0.0.1:8405
    export KEY=<api-key>            # placeholder: the real one lives outside the repo (chmod 600)
    auth=(-H "Authorization: Bearer $KEY" -H 'Content-Type: application/json')

## 0. Preconditions

    curl -s $NFSE/v1/saude

Expect `ambiente: "restrita"`, `certificado.ok: true`, `certificado.cnpj_confere: true`.
Create the client once: `docker exec nfse-emissor node src/cli.js cliente criar --nome <nome>` (the key is shown once).

If the first POST returns a credential/authorization error, the company is not enrolled in the restrita
environment: log in at `https://www.producaorestrita.nfse.gov.br/EmissorNacional` with the e-CNPJ
(Playwright login from `/root/nfse-cadastro/`, adapting the URL), complete the enrolment, then retry.

## 1. Emit with CPF tomador

    curl -s "${auth[@]}" -X POST $NFSE/v1/notas -d '{
      "referencia":"restrita-cpf-1","valor_centavos":3990,"competencia":"2026-11-12",
      "descricao":"Consulta veicular por placa: relatorio Completo (teste restrita).",
      "tomador":{"documento":"123.456.789-09","nome":"Fulano de Teste"}}'
    # -> 202 {"id":"...","estado":"pendente"}
    curl -s "${auth[@]}" $NFSE/v1/notas/<id>       # poll until estado = emitida (queue tick is 30 s)

- [ ] `estado: emitida`, `chave_acesso` has 50 digits, `numero` filled, `links` present.
- [ ] Re-POST with the same `referencia` returns the same `id` (idempotent).

## 2. Download PDF and XML

    curl -s "${auth[@]}" -o nota.pdf $NFSE/v1/notas/<id>/pdf && file nota.pdf
    curl -s "${auth[@]}" -o nota.xml $NFSE/v1/notas/<id>/xml

- [ ] `nota.pdf` is a PDF; it shows number, chave, QR code, tomador and value.
- [ ] XML contains the same `chave_acesso` (as `Id="NFS..."`) and the number.

## 3. Consult by chave on Sefin and compare

The chave comes from `GET /v1/notas/<id>`. Check it against the national portal (restrita) or with
the certificate (mTLS) against `GET /nfse/{chave}` of
`https://sefin.producaorestrita.nfse.gov.br/SefinNacional`.

- [ ] The NFS-e returned by Sefin matches the stored XML (number, value, tomador, date).

## 4. Cancel

    curl -s "${auth[@]}" -X POST $NFSE/v1/notas/<id>/cancelar -d '{"motivo":"teste de cancelamento na restrita"}'
    # -> 202 {"estado":"cancelando"}; poll until "cancelada"

- [ ] `estado: cancelada`, `cancelada_em` filled, PDF and XML still downloadable.
- [ ] A second cancel answers 409 `estado_invalido`.

## 5. Repeat with CNPJ tomador

Same as step 1 with `"referencia":"restrita-cnpj-1"` and `"documento":"12.345.678/0001-95"`; then PDF, consult, cancel.

- [ ] emitida, PDF, consulta e cancelamento OK with a CNPJ tomador.

## 6. sem_tomador

    curl -s "${auth[@]}" -X POST $NFSE/v1/notas -d '{"referencia":"restrita-sem-1","valor_centavos":3990,
      "competencia":"2026-11-12","descricao":"teste","tomador":{"documento":"111.111.111-11","nome":"X"}}'
    # invalid document -> estado sem_tomador (omitting tomador gives aguardando_tomador)
    curl -s "${auth[@]}" -X POST $NFSE/v1/notas/<id>/tomador -d '{"documento":"123.456.789-09","nome":"Fulano de Teste"}'
    # -> 202 pendente, then emitida

- [ ] `sem_tomador` observed; supplying a valid tomador moves it to `pendente` and then `emitida`.
- [ ] `pc-nfse-check --dry-run` lists the nota (id and referencia only, no CPF/name).

## 7. Invalid value (0)

    curl -s "${auth[@]}" -X POST $NFSE/v1/notas -d '{"referencia":"restrita-zero","valor_centavos":0,
      "competencia":"2026-11-12","descricao":"teste"}'
    # the API itself answers 422 corpo_invalido {campos:["valor_centavos"]}

The service rejects value 0 before Sefin. To see a real Sefin rejection, send a nota the service accepts
but the rule engine refuses (for example a very old `competencia`, or a tomador data Sefin rejects) and
record the resulting `rejeitada` and its `erro.codigo`.

- [ ] One nota reaches `rejeitada` with a Sefin code and message in `erro`; it is not retried.

## 8. Webhook and e-mail alert (optional)

    curl -s "${auth[@]}" -X POST $NFSE/v1/clientes/<client-id>/webhook -d '{"url":"https://example.invalid/hook","segredo":"<segredo>"}'

- [ ] Receiver gets `X-Nfse-Evento`, `X-Nfse-Entrega`, `X-Nfse-Assinatura` and the JSON from `docs/openapi.yaml`.

## Record of returned Sefin codes

Fill in during the run (code and message exactly as in `erro` or the Sefin response).

| Step | Referencia | HTTP / estado | Sefin codigo | Mensagem | Notes |
|------|-----------|---------------|--------------|----------|-------|
| 1 emit CPF | restrita-cpf-1 | | | | |
| 3 consult | restrita-cpf-1 | | | | |
| 4 cancel | restrita-cpf-1 | | | | |
| 5 emit CNPJ | restrita-cnpj-1 | | | | |
| 5 cancel CNPJ | restrita-cnpj-1 | | | | |
| 6 sem_tomador then tomador | restrita-sem-1 | | | | |
| 7 rejeitada | | | | | |
| Other | | | | | |

Open items from the run (aliquota do Simples if Sefin demands `pAliq`, NBS, anything else):

-
