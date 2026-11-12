CREATE TABLE clientes (
  id TEXT PRIMARY KEY,
  nome TEXT NOT NULL,
  chave_hash TEXT NOT NULL UNIQUE,
  ativo INTEGER NOT NULL DEFAULT 1,
  webhook_url TEXT,
  webhook_segredo TEXT,
  criado_em TEXT NOT NULL
);

CREATE TABLE numeracao (
  serie TEXT PRIMARY KEY,
  ultimo INTEGER NOT NULL
);

CREATE TABLE notas (
  id TEXT PRIMARY KEY,
  cliente_id TEXT NOT NULL REFERENCES clientes(id),
  referencia TEXT NOT NULL,
  estado TEXT NOT NULL,
  serie TEXT NOT NULL,
  numero_dps INTEGER NOT NULL,
  id_dps TEXT,
  chave_acesso TEXT,
  numero_nfse TEXT,
  valor_centavos INTEGER NOT NULL CHECK (typeof(valor_centavos) = 'integer'),
  competencia TEXT NOT NULL,
  descricao TEXT NOT NULL,
  email TEXT,
  metadados TEXT CHECK (metadados IS NULL OR json_valid(metadados)),
  tentativas INTEGER NOT NULL DEFAULT 0,
  proxima_tentativa_em TEXT,
  erro_codigo TEXT,
  erro_msg TEXT,
  xml_dps TEXT,
  xml_nfse TEXT,
  xml_evento_cancel TEXT,
  motivo_cancel TEXT,
  danfse_path TEXT,
  tomador_doc TEXT,
  tomador_nome TEXT,
  criado_em TEXT NOT NULL,
  emitida_em TEXT,
  cancelada_em TEXT,
  atualizado_em TEXT NOT NULL,
  UNIQUE (cliente_id, referencia)
);

CREATE INDEX notas_estado_proxima ON notas (estado, proxima_tentativa_em);

CREATE TABLE webhooks_envios (
  id TEXT PRIMARY KEY,
  nota_id TEXT NOT NULL REFERENCES notas(id),
  evento TEXT NOT NULL,
  tentativas INTEGER NOT NULL DEFAULT 0,
  proxima_em TEXT,
  entregue_em TEXT,
  ultimo_status INTEGER
);
