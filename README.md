# nfse-emissor

NFS-e national invoice emitter service (Node 20+, Fastify, SQLite).

See DESIGN.md for the design. Configuration is read from `NFSE_*` environment
variables (see `.env.example`).

## Development

    npm install
    npm test
    npm start

## Routes

- `GET /v1/saude`: health (no auth).

## Admin area

Enabled only when `NFSE_ADMIN_USER` and `NFSE_ADMIN_SENHA` are both set. HTTP Basic on `/admin*`.

- `GET /admin`: table of every nota (filter `?estado=`), PDF/XML links, cancel form, "Nova nota" form.
- `POST /admin/notas`: manual issuance (client `admin`, reference `manual-YYYYMMDD-<n>`).
- `POST /admin/notas/:id/cancelar`, `GET /admin/notas/:id/pdf|xml`.

The hostname `emissor.placacompleta.com.br` is exposed through coolify-proxy behind Cloudflare Access (OTP);
keep Basic auth enabled as a second layer.
