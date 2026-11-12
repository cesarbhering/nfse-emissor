import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, spawn } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { construirApp } from '../src/app.js';
import { abrirDb } from '../src/db.js';

process.env.LOG_LEVEL = 'silent';

const OPS = new URL('../ops/', import.meta.url).pathname;

test('shell scripts pass bash -n', () => {
  for (const f of ['instalar.sh', 'ligar-access.sh', 'pc-nfse-backup']) {
    const r = spawnSync('bash', ['-n', join(OPS, f)], { encoding: 'utf8' });
    assert.equal(r.status, 0, `${f}: ${r.stderr}`);
  }
});

test('pc-nfse-check compiles', () => {
  const dir = mkdtempSync(join(tmpdir(), 'nfse-pyc-'));
  const r = spawnSync('python3', ['-c',
    'import py_compile,sys;py_compile.compile(sys.argv[1],cfile=sys.argv[2],doraise=True)',
    join(OPS, 'pc-nfse-check'), join(dir, 'x.pyc')], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
});

test('systemd units and installer carry no secrets and cover both timers', () => {
  const inst = readFileSync(join(OPS, 'instalar.sh'), 'utf8');
  assert.match(inst, /enable --now pc-nfse-backup\.timer pc-nfse-check\.timer/);
  assert.doesNotMatch(inst, /\.pfx\s+\S*certs|cp .*cert-novo/);
});

function rodar(args) {
  return new Promise((resolve) => {
    const p = spawn('python3', [join(OPS, 'pc-nfse-check'), ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; });
    p.on('close', (code) => resolve({ code, out, err }));
  });
}

test('pc-nfse-check --dry-run summarises seeded rows without tomador data', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'nfse-check-'));
  const dbPath = join(dir, 'nfse.db');
  const db = abrirDb(dbPath);
  const c = db.clientes.criar({ nome: 'c', chaveHash: 'h' });
  const base = { clienteId: c.id, competencia: '2026-11-12', descricao: 'S', valorCentavos: 3990 };
  const velha = db.notas.criar({ ...base, referencia: 'ref-velha', tomadorDoc: '12345678909', tomadorNome: 'Fulano Segredo' });
  db.raw.prepare('UPDATE notas SET criado_em = ? WHERE id = ?').run(new Date(Date.now() - 7 * 3600e3).toISOString(), velha.id);
  const nova = db.notas.criar({ ...base, referencia: 'ref-nova', tomadorDoc: '12345678909', tomadorNome: 'Fulano Segredo' });
  for (const [ref, estado] of [['ref-rej', 'rejeitada'], ['ref-fal', 'falhou'], ['ref-ag', 'aguardando_tomador'], ['ref-cr', 'cancelamento_rejeitado']]) {
    const n = db.notas.criar({ ...base, referencia: ref, tomadorDoc: '12345678909', tomadorNome: 'Fulano Segredo' });
    db.notas.atualizar(n.id, { estado });
  }
  const st = db.notas.criar({ ...base, referencia: 'ref-st' });
  db.notas.atualizar(st.id, { estado: 'sem_tomador' });
  db.raw.pragma('wal_checkpoint(TRUNCATE)');

  const cert = { estado: () => ({ ok: true, dias_para_vencer: 30, cnpj_confere: true }) };
  const app = construirApp({ db, cert });
  await app.listen({ host: '127.0.0.1', port: 0 });
  const url = `http://127.0.0.1:${app.server.address().port}/v1/saude`;
  try {
    const r = await rodar(['--dry-run', '--url', url, '--db', dbPath, '--state', join(dir, 'estado.json')]);
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /Assunto: NFS-e: 7 item\(ns\) para olhar/);
    assert.match(r.out, /Certificado vence em 30 dia/);
    assert.match(r.out, /pendente ha mais de 6 h: 1 -> \S+ \(ref-velha\)/);
    assert.doesNotMatch(r.out, /ref-nova/);
    for (const label of ['falhou', 'rejeitada', 'sem_tomador', 'aguardando_tomador', 'cancelamento_rejeitado']) {
      assert.match(r.out, new RegExp(`${label}: 1 -> `));
    }
    assert.doesNotMatch(r.out, /Segredo|12345678909/);
    assert.ok(nova.id);
  } finally {
    await app.close();
  }
});

test('pc-nfse-check exits 0 and reports when the API is down', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'nfse-check-'));
  const dbPath = join(dir, 'nfse.db');
  abrirDb(dbPath);
  const r = await rodar(['--dry-run', '--url', 'http://127.0.0.1:1/v1/saude', '--db', dbPath, '--state', join(dir, 'e.json')]);
  assert.equal(r.code, 0);
  assert.match(r.out, /NFS-e: 1 item\(ns\) para olhar/);
  assert.match(r.out, /API fora do ar/);
});
