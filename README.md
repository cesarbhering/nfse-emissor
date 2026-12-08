# nfse-emissor

NFS-e national invoice emitter (Node 20+, Fastify, SQLite). A small HTTP service: a client posts a
sale, the service builds and signs the DPS, sends it to the national Sefin API with the company's A1
certificate, keeps the XML, generates the DANFSe PDF and reports the result by polling or webhook.

See `DESIGN.md` for the design, `docs/openapi.yaml` for the HTTP contract and
`docs/producao-restrita.md` for the test checklist.

## Development

    npm install
    npm test
    npm start

Tests never reach the internet.

## Install on any VPS

Requirements: Docker with Compose, an external docker network named `coolify` (create it with
`docker network create coolify` if you do not use Coolify), the company's e-CNPJ A1 `.pfx`.

1. Run the installer as root from a checkout (idempotent):

       ./ops/instalar.sh

   It creates `/opt/nfse-emissor/{data,data/danfse,certs}` (mode 700), installs `pc-nfse-backup` and
   `pc-nfse-check` in `/usr/local/bin`, the systemd units, enables both timers and creates
   `/opt/nfse-emissor/.env` from `.env.example` only if absent. It never copies a certificate or a password.
2. Fill `/opt/nfse-emissor/.env` by hand (real company data, `NFSE_CERT_SENHA`, admin user and password).
   Start with `NFSE_AMBIENTE=restrita`.
3. Copy the certificate to `/opt/nfse-emissor/certs/certificado.pfx` (`chmod 600`). The volume is mounted
   read-only; the entrypoint converts it to PEM in `/run/nfse` inside the container. `/run/nfse` is a
   tmpfs (`mode=0700,size=1m` in `docker-compose.yml`), so the private key exists only in memory and
   disappears when the container stops.
4. Start:

       docker compose build && docker compose up -d
       curl -s http://127.0.0.1:8405/v1/saude

   Expect `certificado.ok: true` and `cnpj_confere: true`. A bad PFX or password does not crash the
   container; `/v1/saude` reports it.
5. Create an API client (the key is printed once):

       docker exec nfse-emissor node src/cli.js cliente criar --nome <nome>

Ports: the container listens on 3000; compose publishes it only on `127.0.0.1:8405` and it is
reachable as `http://nfse:3000` on the `coolify` network. There is no public port.

### Environment

| Variable | Meaning |
|----------|---------|
| `NFSE_CNPJ`, `NFSE_RAZAO`, `NFSE_IM` | Emitter identity (IM may be empty) |
| `NFSE_LOGRADOURO`, `NFSE_NUMERO`, `NFSE_BAIRRO`, `NFSE_CEP`, `NFSE_COD_MUN`, `NFSE_UF` | Emitter address (IBGE 7 digits) |
| `NFSE_SERIE` | DPS series, default `27` |
| `NFSE_CTRIB_NAC` | National service code, default `170102` |
| `NFSE_PTOT_TRIB_SN` | Approximate Simples tax percentage sent as `pTotTribSN` (informational, Lei 12.741), default `6.00`; confirm with the accountant |
| `NFSE_LEIAUTE` | `nt009` (sends `finNFSe`) or `antigo`; unset follows the ambiente (`restrita` = `nt009`, `producao` = `antigo`) |
| `NFSE_AMBIENTE` | `restrita` (tpAmb 2) or `producao` (tpAmb 1) |
| `NFSE_CERT_PFX`, `NFSE_CERT_SENHA` | PFX path inside the container and its password |
| `NFSE_DB_PATH`, `NFSE_DANFSE_DIR` | SQLite file and PDF directory (under the `/data` volume) |
| `NFSE_ADMIN_USER`, `NFSE_ADMIN_SENHA` | Enable `/admin` (both required) |
| `NFSE_VER_APLIC` | Optional, default `nfse-emissor/<package version>` |

### Admin area and Cloudflare Access exposure

`/admin` (HTTP Basic, enabled only when both admin variables are set) lists every nota with a state
filter, PDF/XML links, a cancel form, a "Tentar de novo" button on `rejeitada` and `falhou` notas
(puts the nota back in the queue as `pendente`, attempts reset; the queue checks Sefin for the DPS
before resending the stored signed DPS) and a "Nova nota" form (manual issuance, client `admin`,
reference `manual-YYYYMMDD-<n>`). It is exposed as `emissor.placacompleta.com.br` through the Cloudflare
tunnel, behind Cloudflare Access (one-time PIN by e-mail). Keep Basic auth on as a second layer.

`ops/ligar-access.sh` does it in three separate steps, in this order (Access first, so the host is never
public without a login):

    ./ops/ligar-access.sh access    # OTP identity provider, Access app, allow policy
    ./ops/ligar-access.sh dns       # proxied CNAME to the tunnel
    ./ops/ligar-access.sh ingress   # tunnel ingress to http://localhost:8405, restarts cloudflared

It reads host credentials from `/root/.cloudflare-acc-level.env` and `/root/.cloudflare-access.env`
(outside the repo). Besides the tokens, those files must define `CF_ZONE_ID` (DNS zone of
placacompleta.com.br) and `CF_TUNNEL_ID` (the tunnel UUID); the `dns` step fails with a clear message if unset.
Hostname, app name and service are variables at the top of the script. The Access allow list has no
default: pass it as `EMAILS` (space-separated) to the `access` step, which fails if it is unset:

    EMAILS='person@example.com other@example.com' ./ops/ligar-access.sh access
It restarts cloudflared; never send it SIGHUP.

## API

Everything is under `/v1`, JSON, `Authorization: Bearer <API_KEY>` (except `/v1/saude`). Full contract,
errors and webhook payload in [`docs/openapi.yaml`](docs/openapi.yaml).

| Method and path | Purpose |
|-----------------|---------|
| `GET /v1/saude` | Environment, certificate (days to expire, CNPJ match), queue counts, last emission |
| `POST /v1/notas` | Create an issuance, idempotent by `referencia`; 202 `{id, estado}` |
| `GET /v1/notas/{id}` | State, number, chave, error, links |
| `GET /v1/notas/{id}/pdf`, `/xml` | DANFSe PDF and NFS-e XML |
| `POST /v1/notas/{id}/tomador` | Supply the tomador for `aguardando_tomador` or `sem_tomador` |
| `POST /v1/notas/{id}/cancelar` | Cancel with `motivo` |
| `POST /v1/clientes/{id}/webhook` | Set webhook URL and HMAC secret |

Webhook: `POST` with `X-Nfse-Evento`, `X-Nfse-Entrega` and `X-Nfse-Assinatura: sha256=<hmac of the body>`;
retried after 1 min, 5 min, 30 min and 2 h.

## State machine

| State | Meaning | Next |
|-------|---------|------|
| `aguardando_tomador` | Created without a tomador | `pendente` via `/tomador`; cancel gives `nao_emitir` |
| `sem_tomador` | Tomador document invalid | `pendente` via `/tomador` |
| `pendente` | Queued for Sefin | `emitida`, `rejeitada`, `falhou`; cancel gives `nao_emitir` if the DPS was never sent, else `cancelando` |
| `emitida` | Issued; XML and PDF stored | `cancelando` |
| `rejeitada` | Sefin refused (code kept); not retried automatically | `pendente` via "Tentar de novo" in `/admin` |
| `falhou` | Gave up after network/5xx retries | alert; `pendente` via "Tentar de novo" in `/admin` |
| `cancelando` | Cancel queued. Without a chave the queue first asks Sefin (`GET /dps/{id}`) whether the DPS became a nota | `cancelada`, `cancelamento_rejeitado`, `nao_emitir` (DPS not found) |
| `cancelada` | Cancelled at Sefin | final |
| `cancelamento_rejeitado` | Sefin refused the event (for example deadline passed) | manual fiscal request; may retry cancel |
| `nao_emitir` | Cancelled before being issued | final |

Once a DPS was sent (the nota has an internal DPS id) no state change skips Sefin: a cancel of a
`pendente`, `falhou` or `rejeitada` nota with a DPS id goes through `cancelando`, and an issuance that
finishes after a cancel arrived stores the nota and goes to `cancelando` (no `nota.emitida` webhook).

Retry schedule for network errors, 5xx, timeouts, unreadable 2xx bodies and unexpected errors after the
DPS was sent: 1 min, 5 min, 30 min, 2 h, 12 h, then every 12 h, at most 10 attempts within 3 days, then
`falhou` (a cancellation has no 3-day cutoff, only the 10 attempts, then `cancelamento_rejeitado`, from
which `/admin` can retry). Before every resend the service asks Sefin `GET /dps/{id}` to avoid duplicates
when only the response was lost.

## Series 27

Notas issued by hand on the national portal use their own series (26 at the time of writing). The
service uses series 27, numbered from 1, so the two never collide. Change it with `NFSE_SERIE` only
before the first emission of a new series.

## NBS omitted

The DPS does not send the NBS code (`cNBS`). In the national layout it is optional for this service
code (17.01.02), so Sefin accepts the DPS without it. Choosing the closest NBS item is a fiscal
decision, so it will be added later together with the accountant. The approximate-tax group is sent
as `pTotTribSN` (`NFSE_PTOT_TRIB_SN`, default 6.00; Sefin E0712 forbids `indTotTrib` for ME/EPP); the
Simples `pAliq` is left out.

## Monitoring

`pc-nfse-check` runs every 30 minutes (systemd timer). It reads `/v1/saude` and the database
(read-only) and sends at most one e-mail per hour through `pc-mail`, listing counts and note ids and
references (never CPF or names), for: `pendente` for more than 6 h (by creation), `cancelando` with no
update for more than 6 h, `falhou`, `rejeitada`, `sem_tomador`, `aguardando_tomador`,
`cancelamento_rejeitado` and `nao_emitir` with a DPS already sent (these six only if updated since the
previous report), and a certificate that is expiring (60 days or less), invalid or for another CNPJ.
Persistent conditions (the two 6 h ones, API and certificate) are re-sent only when they change or once a day.
Try it with `pc-nfse-check --dry-run`. State file: `/var/lib/pc-nfse-check/estado.json`.

The destination comes from `NFSE_CHECK_TO` in the environment or in `/etc/pc-nfse-check.env`
(`NFSE_CHECK_TO=person@example.com`). The installer creates that file only if absent, with the variable
commented out; while it is unset the check logs `NFSE_CHECK_TO nao definido` and sends nothing.

## Backup, retention and restore

`pc-nfse-backup` runs daily at 03:40 UTC (timer). It makes a consistent SQLite copy inside the container
(better-sqlite3 `.backup`, safe with WAL), gzips it and uploads with rclone to R2, together with a tar.gz
of the DANFSe PDFs. Credentials come from `/root/.r2-credentials`; log in `/var/log/pc-nfse-backup.log`.

| R2 path | Content | Retention |
|---------|---------|-----------|
| `nfse/db/nfse-<UTC stamp>.db.gz` | SQLite dump (also holds the XMLs) | 30 days |
| `nfse/danfse/danfse-<UTC stamp>.tar.gz` | PDF archive | never deleted (5-year legal retention) |

Restore (set `RCLONE_CONFIG_R2_*` as in `ops/pc-nfse-backup`, or use your own rclone remote):

    rclone lsf R2:$R2_BUCKET/nfse/db/ | tail -3
    rclone copyto R2:$R2_BUCKET/nfse/db/nfse-<stamp>.db.gz /tmp/nfse.db.gz
    docker compose stop
    gunzip -c /tmp/nfse.db.gz > /opt/nfse-emissor/data/nfse.db
    rm -f /opt/nfse-emissor/data/nfse.db-wal /opt/nfse-emissor/data/nfse.db-shm
    rclone copyto R2:$R2_BUCKET/nfse/danfse/danfse-<stamp>.tar.gz /tmp/danfse.tar.gz
    tar -xzf /tmp/danfse.tar.gz -C /opt/nfse-emissor/data/danfse
    docker compose up -d && curl -s http://127.0.0.1:8405/v1/saude

The database and the PDFs contain the tomador's CPF/CNPJ and name inside the XMLs: treat the bucket as private.
