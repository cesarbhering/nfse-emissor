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
