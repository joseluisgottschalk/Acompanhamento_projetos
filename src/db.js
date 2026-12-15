import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const DATA_DIR = process.env.DATA_DIR || './data';
fs.mkdirSync(DATA_DIR, { recursive: true });

export const db = new DatabaseSync(path.join(DATA_DIR, 'atas.db'));
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');

db.exec(`
CREATE TABLE IF NOT EXISTS empresas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nome TEXT NOT NULL,
  cnpj TEXT,
  codigo TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'pendente' CHECK (status IN ('pendente','ativa','suspensa')),
  config TEXT NOT NULL DEFAULT '{}',
  solicitante_id INTEGER,
  criado_em TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS usuarios (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  empresa_id INTEGER REFERENCES empresas(id) ON DELETE CASCADE,
  plataforma INTEGER NOT NULL DEFAULT 0,
  usuario TEXT NOT NULL UNIQUE COLLATE NOCASE,
  nome TEXT,
  email TEXT,
  senha_hash TEXT NOT NULL,
  nivel TEXT NOT NULL DEFAULT 'usuario' CHECK (nivel IN ('admin','gerente','lider','usuario')),
  ativo INTEGER NOT NULL DEFAULT 1,
  trocar_senha INTEGER NOT NULL DEFAULT 0,
  falhas INTEGER NOT NULL DEFAULT 0,
  bloqueado_ate TEXT,
  criado_em TEXT NOT NULL DEFAULT (datetime('now')),
  ultimo_acesso TEXT
);

CREATE TABLE IF NOT EXISTS sessoes (
  token TEXT PRIMARY KEY,
  usuario_id INTEGER NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  criado_em TEXT NOT NULL DEFAULT (datetime('now')),
  ultimo_uso TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS log_admin (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  empresa_id INTEGER,
  admin_id INTEGER,
  alvo_id INTEGER,
  acao TEXT NOT NULL,
  detalhe TEXT,
  criado_em TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS pessoas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  empresa_id INTEGER REFERENCES empresas(id) ON DELETE CASCADE,
  nome TEXT NOT NULL,
  email TEXT,
  area TEXT,
  usuario_id INTEGER REFERENCES usuarios(id) ON DELETE SET NULL,
  ativo INTEGER NOT NULL DEFAULT 1,
  criado_em TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS projetos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  empresa_id INTEGER REFERENCES empresas(id) ON DELETE CASCADE,
  nome TEXT NOT NULL,
  descricao TEXT,
  status TEXT NOT NULL DEFAULT 'ativo' CHECK (status IN ('ativo','pausado','concluido')),
  lider_id INTEGER REFERENCES usuarios(id) ON DELETE SET NULL,
  prazo TEXT,
  criado_em TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS reunioes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  empresa_id INTEGER REFERENCES empresas(id) ON DELETE CASCADE,
  projeto_id INTEGER REFERENCES projetos(id) ON DELETE SET NULL,
  titulo TEXT NOT NULL,
  data TEXT,
  plataforma TEXT,
  arquivo_nome TEXT,
  transcricao TEXT,
  resumo TEXT,
  participantes TEXT,
  palavras_chave TEXT,
  ata_json TEXT,
  modo_extracao TEXT,
  status TEXT NOT NULL DEFAULT 'rascunho' CHECK (status IN ('processando','rascunho','confirmada','erro')),
  erro TEXT,
  criado_por INTEGER REFERENCES usuarios(id) ON DELETE SET NULL,
  criado_em TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS decisoes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  reuniao_id INTEGER NOT NULL REFERENCES reunioes(id) ON DELETE CASCADE,
  texto TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tarefas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  empresa_id INTEGER REFERENCES empresas(id) ON DELETE CASCADE,
  projeto_id INTEGER REFERENCES projetos(id) ON DELETE SET NULL,
  reuniao_id INTEGER REFERENCES reunioes(id) ON DELETE SET NULL,
  titulo TEXT NOT NULL,
  descricao TEXT,
  pessoa_id INTEGER REFERENCES pessoas(id) ON DELETE SET NULL,
  inicio TEXT,
  prazo TEXT,
  prioridade TEXT NOT NULL DEFAULT 'media' CHECK (prioridade IN ('baixa','media','alta')),
  status TEXT NOT NULL DEFAULT 'pendente' CHECK (status IN ('pendente','andamento','concluida','cancelada')),
  criado_em TEXT NOT NULL DEFAULT (datetime('now')),
  concluida_em TEXT,
  ultimo_lembrete TEXT
);

CREATE TABLE IF NOT EXISTS tarefa_historico (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  empresa_id INTEGER,
  tarefa_id INTEGER NOT NULL REFERENCES tarefas(id) ON DELETE CASCADE,
  usuario_id INTEGER REFERENCES usuarios(id) ON DELETE SET NULL,
  inicio_de TEXT, inicio_para TEXT,
  prazo_de TEXT, prazo_para TEXT,
  motivo TEXT,
  criado_em TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS notificacoes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  empresa_id INTEGER,
  pessoa_id INTEGER REFERENCES pessoas(id) ON DELETE SET NULL,
  usuario_id INTEGER REFERENCES usuarios(id) ON DELETE SET NULL,
  tarefa_id INTEGER REFERENCES tarefas(id) ON DELETE SET NULL,
  tipo TEXT NOT NULL,
  nome TEXT,
  destino TEXT,
  assunto TEXT,
  corpo TEXT,
  status TEXT NOT NULL,
  erro TEXT,
  lida INTEGER NOT NULL DEFAULT 0,
  criado_em TEXT NOT NULL DEFAULT (datetime('now'))
);
`);

/* ---- Migração de bancos criados pela versão de empresa única ---- */
const colunas = (t) => db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
function addColuna(tabela, coluna, tipo) {
  if (!colunas(tabela).includes(coluna)) db.exec(`ALTER TABLE ${tabela} ADD COLUMN ${coluna} ${tipo}`);
}
for (const t of ['usuarios', 'log_admin', 'pessoas', 'projetos', 'reunioes', 'tarefas', 'notificacoes']) addColuna(t, 'empresa_id', 'INTEGER');
addColuna('usuarios', 'plataforma', 'INTEGER NOT NULL DEFAULT 0');
addColuna('tarefas', 'inicio', 'TEXT');
addColuna('notificacoes', 'usuario_id', 'INTEGER');
addColuna('notificacoes', 'nome', 'TEXT');
db.exec(`UPDATE tarefas SET inicio = coalesce((SELECT r.data FROM reunioes r WHERE r.id = tarefas.reuniao_id), date(criado_em)) WHERE inicio IS NULL`);

// Dados antigos sem empresa vão para uma "Empresa principal"
const orfaos = db.prepare(`SELECT
  (SELECT COUNT(*) FROM usuarios WHERE empresa_id IS NULL AND plataforma = 0) +
  (SELECT COUNT(*) FROM projetos WHERE empresa_id IS NULL) +
  (SELECT COUNT(*) FROM tarefas WHERE empresa_id IS NULL) n`).get().n;
if (orfaos > 0) {
  const id = db.prepare(`INSERT INTO empresas (nome, codigo, status) VALUES ('Empresa principal', ?, 'ativa')`).run(novoCodigo()).lastInsertRowid;
  for (const t of ['pessoas', 'projetos', 'reunioes', 'tarefas', 'notificacoes', 'log_admin']) db.prepare(`UPDATE ${t} SET empresa_id = ? WHERE empresa_id IS NULL`).run(id);
  db.prepare(`UPDATE usuarios SET empresa_id = ? WHERE empresa_id IS NULL AND plataforma = 0`).run(id);
  console.log('[db] Dados existentes migrados para a "Empresa principal".');
}

db.exec(`
CREATE INDEX IF NOT EXISTS idx_usuarios_empresa ON usuarios(empresa_id);
CREATE INDEX IF NOT EXISTS idx_pessoas_empresa ON pessoas(empresa_id);
CREATE INDEX IF NOT EXISTS idx_projetos_empresa ON projetos(empresa_id);
CREATE INDEX IF NOT EXISTS idx_reunioes_empresa ON reunioes(empresa_id, projeto_id);
CREATE INDEX IF NOT EXISTS idx_tarefas_empresa ON tarefas(empresa_id, projeto_id);
CREATE INDEX IF NOT EXISTS idx_tarefas_pessoa ON tarefas(pessoa_id);
CREATE INDEX IF NOT EXISTS idx_notif_empresa ON notificacoes(empresa_id);
`);

export function novoCodigo() {
  return crypto.randomBytes(4).toString('hex').toUpperCase();
}

export const one = (sql, ...p) => db.prepare(sql).get(...p);
export const all = (sql, ...p) => db.prepare(sql).all(...p);
export const run = (sql, ...p) => db.prepare(sql).run(...p);

export function tx(fn) {
  db.exec('BEGIN');
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

/* ---- Configurações por empresa ---- */
export const CONFIG_PADRAO = {
  // Prazos
  lembretes_ativos: true,
  lembrete_dias_antes: 2,
  lembrete_atrasadas: 'diario', // diario | uma_vez | nunca
  dias_uteis: false, // prazos e inícios só em dias úteis (fim de semana é ajustado)
  prazo_padrao_dias: 0, // 0 = tarefas sem prazo continuam sem prazo
  nivel_alterar_datas: 'lider', // nível mínimo para mudar datas (inclusive arrastando no Gantt)
  exigir_motivo: false, // pede justificativa ao mudar datas
  notificar_responsavel: true,
  notificar_lider: true,
  notificar_gerentes: false,
  // Usuários
  autocadastro: true,
  dominio_email: '', // ex.: empresa.com.br — restringe o autocadastro
  sessao_horas: 8,
};

export const CHAVES_PRAZO = ['lembretes_ativos', 'lembrete_dias_antes', 'lembrete_atrasadas', 'dias_uteis', 'prazo_padrao_dias',
  'nivel_alterar_datas', 'exigir_motivo', 'notificar_responsavel', 'notificar_lider', 'notificar_gerentes'];
export const CHAVES_USUARIOS = ['autocadastro', 'dominio_email', 'sessao_horas'];

export function configEmpresa(empresaId) {
  const e = one('SELECT config FROM empresas WHERE id = ?', empresaId);
  let c = {};
  try { c = JSON.parse(e?.config || '{}'); } catch { /* usa padrão */ }
  return { ...CONFIG_PADRAO, ...c };
}

/** Valida e normaliza um conjunto parcial de configurações. */
export function normalizarConfig(entrada, chavesPermitidas) {
  const s = {};
  for (const k of chavesPermitidas) {
    if (!(k in (entrada || {}))) continue;
    const v = entrada[k], p = CONFIG_PADRAO[k];
    if (typeof p === 'boolean') s[k] = !!v;
    else if (typeof p === 'number') {
      const n = Math.round(Number(v));
      if (!Number.isFinite(n)) continue;
      s[k] = k === 'sessao_horas' ? Math.min(Math.max(n, 1), 72) : Math.min(Math.max(n, 0), 90);
    } else if (k === 'lembrete_atrasadas') { if (['diario', 'uma_vez', 'nunca'].includes(v)) s[k] = v; }
    else if (k === 'nivel_alterar_datas') { if (['usuario', 'lider', 'gerente', 'admin'].includes(v)) s[k] = v; }
    else if (k === 'dominio_email') s[k] = String(v || '').trim().toLowerCase().replace(/^@/, '').slice(0, 100);
  }
  return s;
}

/** Ajusta para dia útil: início vai para a segunda seguinte, prazo volta para a sexta anterior. */
export function ajustarDiaUtil(iso, tipo) {
  if (!iso) return iso;
  const d = new Date(iso + 'T12:00:00Z');
  const dow = d.getUTCDay();
  if (dow !== 0 && dow !== 6) return iso;
  const delta = tipo === 'inicio' ? (dow === 6 ? 2 : 1) : (dow === 6 ? -1 : -2);
  d.setUTCDate(d.getUTCDate() + delta);
  return d.toISOString().slice(0, 10);
}
