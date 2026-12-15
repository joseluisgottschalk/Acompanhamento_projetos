import express from 'express';
import multer from 'multer';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import {
  db, one, all, run, tx, novoCodigo, configEmpresa, normalizarConfig, CHAVES_PRAZO, CHAVES_USUARIOS, ajustarDiaUtil,
} from './db.js';
import {
  temNivel, exigeLogin, exigeNivel, exigePlataforma, carregarUsuario, criarSessao, encerrarSessao, tentarLogin,
  hashSenha, confereSenha, validaSenha, validaUsuario, logAdmin, contarAdminsAtivos, bootstrapAdmin, listarUsuarios, NIVEIS,
} from './auth.js';
import { lerTranscricao, EXT_TEXTO, EXT_MIDIA } from './transcript.js';
import { gerarAta } from './ai.js';
import {
  dispararTarefasDaReuniao, notificarTarefa, verificarLembretes, iniciarAgendador, emailConfigurado, avisarMudancaDatas,
} from './notify.js';

const aqui = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = Number(process.env.PORT || 3000);
const upload = multer({ dest: path.join(os.tmpdir(), 'atas-upload'), limits: { fileSize: 500 * 1024 * 1024 } });

app.disable('x-powered-by');
// Atrás do proxy HTTPS da hospedagem (Render, Railway, nginx…): usa o IP real do cliente.
if (process.env.TRUST_PROXY !== 'false') app.set('trust proxy', 1);
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'same-origin');
  if (process.env.COOKIE_SECURE === 'true') res.setHeader('Strict-Transport-Security', 'max-age=31536000');
  next();
});
// Verificação de saúde para a hospedagem (sem login, sem dados).
app.get('/api/saude', (req, res) => {
  try { one('SELECT 1 AS ok'); res.json({ ok: true }); } catch { res.status(503).json({ ok: false }); }
});
app.use(express.json({ limit: '5mb' }));
app.use(carregarUsuario);
app.use(express.static(path.join(aqui, '..', 'public')));

const hoje = () => new Date().toISOString().slice(0, 10);
const erro = (res, status, msg) => res.status(status).json({ erro: msg });
const asyncH = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const dataValida = (d) => !d || /^\d{4}-\d{2}-\d{2}$/.test(d);
const somaDias = (iso, n) => { const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

/* ======================= Visibilidade por nível (sempre dentro da empresa) ======================= */
// gerente/admin: tudo da empresa · líder: projetos que lidera + onde tem tarefa · usuário: onde é responsável

const E = (req) => req.usuario.empresa_id;

function pessoaDoUsuario(u) {
  return one('SELECT id FROM pessoas WHERE usuario_id = ? AND empresa_id = ?', u.id, u.empresa_id)?.id ?? -1;
}

function filtroProjeto(u, alias = 'p') {
  if (temNivel(u, 'gerente')) return { sql: `${alias}.empresa_id = ?`, params: [u.empresa_id] };
  const pid = pessoaDoUsuario(u);
  return {
    sql: `${alias}.empresa_id = ? AND (${alias}.lider_id = ? OR ${alias}.id IN (SELECT projeto_id FROM tarefas WHERE pessoa_id = ? AND projeto_id IS NOT NULL))`,
    params: [u.empresa_id, temNivel(u, 'lider') ? u.id : -1, pid],
  };
}

function filtroTarefa(u, alias = 't') {
  if (temNivel(u, 'gerente')) return { sql: `${alias}.empresa_id = ?`, params: [u.empresa_id] };
  const pid = pessoaDoUsuario(u);
  if (temNivel(u, 'lider'))
    return { sql: `${alias}.empresa_id = ? AND (${alias}.pessoa_id = ? OR ${alias}.projeto_id IN (SELECT id FROM projetos WHERE lider_id = ?))`, params: [u.empresa_id, pid, u.id] };
  return { sql: `${alias}.empresa_id = ? AND ${alias}.pessoa_id = ?`, params: [u.empresa_id, pid] };
}

function filtroReuniao(u, alias = 'r') {
  if (temNivel(u, 'gerente')) return { sql: `${alias}.empresa_id = ?`, params: [u.empresa_id] };
  const fp = filtroProjeto(u, 'pv');
  const pid = pessoaDoUsuario(u);
  return {
    sql: `${alias}.empresa_id = ? AND (${alias}.projeto_id IN (SELECT pv.id FROM projetos pv WHERE ${fp.sql}) OR ${alias}.criado_por = ? OR ${alias}.id IN (SELECT reuniao_id FROM tarefas WHERE pessoa_id = ?))`,
    params: [u.empresa_id, ...fp.params, u.id, pid],
  };
}

const daEmpresa = (tabela, id, empresaId) => one(`SELECT * FROM ${tabela} WHERE id = ? AND empresa_id = ?`, Number(id), empresaId);

function podeGerirProjeto(u, projetoId) {
  if (projetoId && !daEmpresa('projetos', projetoId, u.empresa_id)) return false;
  if (temNivel(u, 'gerente')) return true;
  if (!temNivel(u, 'lider')) return false;
  if (!projetoId) return true;
  return !!one('SELECT 1 FROM projetos WHERE id = ? AND lider_id = ?', projetoId, u.id);
}

function podeVerReuniao(u, id) {
  const f = filtroReuniao(u);
  return !!one(`SELECT 1 FROM reunioes r WHERE r.id = ? AND ${f.sql}`, id, ...f.params);
}

function podeGerirReuniao(u, r) {
  if (!r || r.empresa_id !== u.empresa_id) return false;
  if (temNivel(u, 'gerente')) return true;
  if (!temNivel(u, 'lider')) return false;
  return r.criado_por === u.id || podeGerirProjeto(u, r.projeto_id);
}

/** Quem pode mudar datas de uma tarefa: nível mínimo definido pela empresa + (gestor do projeto ou responsável). */
function podeMudarDatas(u, t, cfg) {
  if (!temNivel(u, cfg.nivel_alterar_datas)) return false;
  return (temNivel(u, 'lider') && podeGerirProjeto(u, t.projeto_id)) || t.pessoa_id === pessoaDoUsuario(u);
}

/* ======================= Autenticação e cadastro ======================= */

app.post('/api/auth/login', (req, res) => {
  const r = tentarLogin(req.body?.usuario, req.body?.senha);
  if (!r.ok) return erro(res, 401, r.erro);
  criarSessao(res, r.usuario.id);
  res.json({ ok: true, trocar_senha: !!r.usuario.trocar_senha });
});

function validaCadastroBasico(b) {
  const e = validaUsuario(b.usuario) || validaSenha(b.senha);
  if (e) return e;
  if (b.senha !== b.confirmacao) return 'A confirmação de senha não confere.';
  if (!b.nome || String(b.nome).trim().length < 2) return 'Informe seu nome.';
  if (b.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(b.email)) return 'E-mail inválido.';
  if (one('SELECT 1 FROM usuarios WHERE usuario = ?', b.usuario)) return 'Este usuário já existe.';
  return null;
}

/** Autocadastro em empresa existente (pelo código da empresa). Sempre entra como 'usuario'. */
app.post('/api/auth/cadastro', (req, res) => {
  const b = req.body || {};
  const emp = one(`SELECT * FROM empresas WHERE codigo = ? AND status = 'ativa'`, String(b.codigo_empresa || '').trim().toUpperCase());
  if (!emp) return erro(res, 400, 'Código da empresa inválido. Peça o código ao administrador da sua empresa.');
  const cfg = configEmpresa(emp.id);
  if (!cfg.autocadastro) return erro(res, 403, 'Esta empresa não permite autocadastro. Peça ao administrador para criar seu acesso.');
  if (cfg.dominio_email && !String(b.email || '').toLowerCase().endsWith('@' + cfg.dominio_email))
    return erro(res, 400, `Use seu e-mail corporativo (@${cfg.dominio_email}).`);
  const e = validaCadastroBasico(b);
  if (e) return erro(res, 400, e);
  // Nível SEMPRE 'usuario' — qualquer campo "nivel" enviado é ignorado.
  const id = tx(() => {
    const novo = Number(run(`INSERT INTO usuarios (empresa_id, usuario, nome, email, senha_hash, nivel) VALUES (?, ?, ?, ?, ?, 'usuario')`,
      emp.id, b.usuario, String(b.nome).trim(), b.email ? String(b.email).trim() : null, hashSenha(b.senha)).lastInsertRowid);
    const p = b.email ? one('SELECT id FROM pessoas WHERE empresa_id = ? AND lower(email) = lower(?) AND usuario_id IS NULL', emp.id, b.email) : null;
    if (p) run('UPDATE pessoas SET usuario_id = ? WHERE id = ?', novo, p.id);
    else run('INSERT INTO pessoas (empresa_id, nome, email, usuario_id) VALUES (?, ?, ?, ?)', emp.id, String(b.nome).trim(), b.email || null, novo);
    return novo;
  });
  criarSessao(res, id);
  res.json({ ok: true });
});

/**
 * Solicitação de cadastro de nova empresa. A empresa fica 'pendente' e o solicitante entra como 'usuario';
 * quando o administrador da plataforma aprova, o solicitante é promovido a administrador da empresa.
 */
app.post('/api/auth/cadastro-empresa', (req, res) => {
  const b = req.body || {};
  if (!b.empresa_nome || String(b.empresa_nome).trim().length < 2) return erro(res, 400, 'Informe o nome da empresa.');
  const e = validaCadastroBasico(b);
  if (e) return erro(res, 400, e);
  if (!b.email) return erro(res, 400, 'Informe seu e-mail.');
  const id = tx(() => {
    const emp = Number(run(`INSERT INTO empresas (nome, cnpj, codigo, status) VALUES (?, ?, ?, 'pendente')`,
      String(b.empresa_nome).trim(), b.cnpj ? String(b.cnpj).trim() : null, novoCodigo()).lastInsertRowid);
    const u = Number(run(`INSERT INTO usuarios (empresa_id, usuario, nome, email, senha_hash, nivel) VALUES (?, ?, ?, ?, ?, 'usuario')`,
      emp, b.usuario, String(b.nome).trim(), String(b.email).trim(), hashSenha(b.senha)).lastInsertRowid);
    run('UPDATE empresas SET solicitante_id = ? WHERE id = ?', u, emp);
    run('INSERT INTO pessoas (empresa_id, nome, email, usuario_id) VALUES (?, ?, ?, ?)', emp, String(b.nome).trim(), String(b.email).trim(), u);
    return u;
  });
  criarSessao(res, id);
  res.json({ ok: true });
});

app.post('/api/auth/logout', (req, res) => {
  encerrarSessao(req, res);
  res.json({ ok: true });
});

app.get('/api/auth/me', (req, res) => {
  if (!req.usuario) return res.json({ usuario: null });
  const u = req.usuario;
  const empresa = u.empresa_id ? { id: u.empresa_id, nome: u.empresa_nome, status: u.empresa_status, config: configEmpresa(u.empresa_id) } : null;
  if (empresa && !temNivel(u, 'gerente')) {
    // Usuários comuns veem só as regras de que a interface precisa
    empresa.config = { nivel_alterar_datas: empresa.config.nivel_alterar_datas, exigir_motivo: empresa.config.exigir_motivo, dias_uteis: empresa.config.dias_uteis };
  }
  res.json({ usuario: u, empresa, email_configurado: emailConfigurado() });
});

app.post('/api/auth/senha', exigeLogin, (req, res) => {
  const { atual, nova, confirmacao } = req.body || {};
  const u = one('SELECT senha_hash FROM usuarios WHERE id = ?', req.usuario.id);
  if (!confereSenha(String(atual || ''), u.senha_hash)) return erro(res, 400, 'Senha atual incorreta.');
  const e = validaSenha(nova);
  if (e) return erro(res, 400, e);
  if (nova !== confirmacao) return erro(res, 400, 'A confirmação de senha não confere.');
  run('UPDATE usuarios SET senha_hash = ?, trocar_senha = 0 WHERE id = ?', hashSenha(nova), req.usuario.id);
  res.json({ ok: true });
});

// Troca de senha obrigatória antes de qualquer outra rota
app.use('/api', (req, res, next) => {
  if (req.usuario?.trocar_senha) return erro(res, 403, 'Troque sua senha para continuar.');
  next();
});

/* ======================= Painel da plataforma (empresas) ======================= */

app.get('/api/plataforma/empresas', exigePlataforma, (req, res) => {
  res.json(all(`SELECT e.id, e.nome, e.cnpj, e.codigo, e.status, e.criado_em,
      s.usuario solicitante_usuario, s.nome solicitante_nome, s.email solicitante_email,
      (SELECT COUNT(*) FROM usuarios u WHERE u.empresa_id = e.id) usuarios,
      (SELECT COUNT(*) FROM usuarios u WHERE u.empresa_id = e.id AND u.nivel = 'admin' AND u.ativo = 1) admins,
      (SELECT COUNT(*) FROM projetos p WHERE p.empresa_id = e.id) projetos
    FROM empresas e LEFT JOIN usuarios s ON s.id = e.solicitante_id ORDER BY e.status = 'pendente' DESC, e.nome`));
});

app.post('/api/plataforma/empresas', exigePlataforma, (req, res) => {
  const b = req.body || {};
  if (!b.nome?.trim()) return erro(res, 400, 'Informe o nome da empresa.');
  const e = validaUsuario(b.admin_usuario) || validaSenha(b.admin_senha);
  if (e) return erro(res, 400, e);
  if (one('SELECT 1 FROM usuarios WHERE usuario = ?', b.admin_usuario)) return erro(res, 409, 'Este usuário já existe.');
  const id = tx(() => {
    const emp = Number(run(`INSERT INTO empresas (nome, cnpj, codigo, status) VALUES (?, ?, ?, 'ativa')`, b.nome.trim(), b.cnpj || null, novoCodigo()).lastInsertRowid);
    const u = Number(run(`INSERT INTO usuarios (empresa_id, usuario, nome, email, senha_hash, nivel, trocar_senha) VALUES (?, ?, ?, ?, ?, 'admin', 1)`,
      emp, b.admin_usuario, b.admin_nome || b.admin_usuario, b.admin_email || null, hashSenha(b.admin_senha)).lastInsertRowid);
    run('INSERT INTO pessoas (empresa_id, nome, email, usuario_id) VALUES (?, ?, ?, ?)', emp, b.admin_nome || b.admin_usuario, b.admin_email || null, u);
    logAdmin(emp, req.usuario.id, u, 'criar_empresa', b.nome.trim());
    return emp;
  });
  res.json({ id });
});

app.put('/api/plataforma/empresas/:id', exigePlataforma, (req, res) => {
  const emp = one('SELECT * FROM empresas WHERE id = ?', req.params.id);
  if (!emp) return erro(res, 404, 'Empresa não encontrada.');
  const { status, nome } = req.body || {};
  if (status && !['ativa', 'suspensa', 'pendente'].includes(status)) return erro(res, 400, 'Status inválido.');
  tx(() => {
    if (nome?.trim()) run('UPDATE empresas SET nome = ? WHERE id = ?', nome.trim(), emp.id);
    if (status && status !== emp.status) {
      run('UPDATE empresas SET status = ? WHERE id = ?', status, emp.id);
      // Aprovação: o solicitante vira administrador da empresa (se ainda não houver admin)
      if (status === 'ativa' && emp.solicitante_id && contarAdminsAtivos(emp.id) === 0) {
        run(`UPDATE usuarios SET nivel = 'admin' WHERE id = ? AND empresa_id = ?`, emp.solicitante_id, emp.id);
        logAdmin(emp.id, req.usuario.id, emp.solicitante_id, 'aprovar_empresa', 'solicitante promovido a administrador');
      } else logAdmin(emp.id, req.usuario.id, null, 'status_empresa', `${emp.status} → ${status}`);
      if (status === 'suspensa') run('DELETE FROM sessoes WHERE usuario_id IN (SELECT id FROM usuarios WHERE empresa_id = ?)', emp.id);
    }
  });
  res.json({ ok: true });
});

app.get('/api/plataforma/empresas/:id/usuarios', exigePlataforma, (req, res) => res.json(listarUsuarios(Number(req.params.id))));

app.post('/api/plataforma/usuarios/:id', exigePlataforma, (req, res) => {
  const alvo = one('SELECT * FROM usuarios WHERE id = ? AND plataforma = 0', req.params.id);
  if (!alvo) return erro(res, 404, 'Usuário não encontrado.');
  const { senha, nivel } = req.body || {};
  if (senha !== undefined) {
    const e = validaSenha(senha);
    if (e) return erro(res, 400, e);
    run('UPDATE usuarios SET senha_hash = ?, trocar_senha = 1, falhas = 0, bloqueado_ate = NULL WHERE id = ?', hashSenha(senha), alvo.id);
    run('DELETE FROM sessoes WHERE usuario_id = ?', alvo.id);
    logAdmin(alvo.empresa_id, req.usuario.id, alvo.id, 'redefinir_senha', 'pela plataforma');
  }
  if (nivel !== undefined) {
    if (!NIVEIS.includes(nivel)) return erro(res, 400, 'Nível inválido.');
    if (alvo.nivel === 'admin' && nivel !== 'admin' && contarAdminsAtivos(alvo.empresa_id) <= 1) return erro(res, 400, 'Não é possível rebaixar o último administrador da empresa.');
    run('UPDATE usuarios SET nivel = ? WHERE id = ?', nivel, alvo.id);
    logAdmin(alvo.empresa_id, req.usuario.id, alvo.id, 'mudar_nivel', `${alvo.nivel} → ${nivel} (pela plataforma)`);
  }
  res.json({ ok: true });
});

// Daqui em diante: rotas de dados da empresa. Exigem login, empresa ativa e não são para o admin da plataforma.
app.use('/api', (req, res, next) => {
  if (req.path.startsWith('/auth/') || req.path.startsWith('/plataforma/')) return next();
  if (!req.usuario) return erro(res, 401, 'Faça login para continuar.');
  if (req.usuario.plataforma) return erro(res, 403, 'O administrador da plataforma gerencia empresas, não os dados delas.');
  if (req.usuario.empresa_status === 'pendente') return erro(res, 403, 'Sua empresa está aguardando aprovação.');
  if (req.usuario.empresa_status !== 'ativa') return erro(res, 403, 'O acesso da sua empresa está suspenso.');
  next();
});

/* ======================= Administração da empresa ======================= */

app.get('/api/admin/usuarios', exigeNivel('admin'), (req, res) => res.json(listarUsuarios(E(req))));

app.put('/api/admin/usuarios/:id', exigeNivel('admin'), (req, res) => {
  const alvo = daEmpresa('usuarios', req.params.id, E(req));
  if (!alvo) return erro(res, 404, 'Usuário não encontrado.');
  const { nivel, ativo } = req.body || {};
  const ultimoAdmin = alvo.nivel === 'admin' && alvo.ativo && contarAdminsAtivos(E(req)) <= 1;
  if (nivel !== undefined) {
    if (!NIVEIS.includes(nivel)) return erro(res, 400, 'Nível inválido.');
    if (ultimoAdmin && nivel !== 'admin') return erro(res, 400, 'Não é possível rebaixar o último administrador.');
    if (nivel !== alvo.nivel) {
      run('UPDATE usuarios SET nivel = ? WHERE id = ?', nivel, alvo.id);
      logAdmin(E(req), req.usuario.id, alvo.id, 'mudar_nivel', `${alvo.nivel} → ${nivel}`);
    }
  }
  if (ativo !== undefined) {
    const v = ativo ? 1 : 0;
    if (ultimoAdmin && !v) return erro(res, 400, 'Não é possível desativar o último administrador.');
    if (v !== alvo.ativo) {
      run('UPDATE usuarios SET ativo = ? WHERE id = ?', v, alvo.id);
      if (!v) run('DELETE FROM sessoes WHERE usuario_id = ?', alvo.id);
      logAdmin(E(req), req.usuario.id, alvo.id, v ? 'ativar' : 'desativar', alvo.usuario);
    }
  }
  res.json({ ok: true });
});

app.post('/api/admin/usuarios', exigeNivel('admin'), (req, res) => {
  const b = req.body || {};
  const e = validaUsuario(b.usuario) || validaSenha(b.senha);
  if (e) return erro(res, 400, e);
  if (!NIVEIS.includes(b.nivel || 'usuario')) return erro(res, 400, 'Nível inválido.');
  if (one('SELECT 1 FROM usuarios WHERE usuario = ?', b.usuario)) return erro(res, 409, 'Este usuário já existe.');
  const id = tx(() => {
    const u = Number(run(`INSERT INTO usuarios (empresa_id, usuario, nome, email, senha_hash, nivel, trocar_senha) VALUES (?, ?, ?, ?, ?, ?, 1)`,
      E(req), b.usuario, b.nome || b.usuario, b.email || null, hashSenha(b.senha), b.nivel || 'usuario').lastInsertRowid);
    const p = b.email ? one('SELECT id FROM pessoas WHERE empresa_id = ? AND lower(email) = lower(?) AND usuario_id IS NULL', E(req), b.email) : null;
    if (p) run('UPDATE pessoas SET usuario_id = ? WHERE id = ?', u, p.id);
    else run('INSERT INTO pessoas (empresa_id, nome, email, usuario_id) VALUES (?, ?, ?, ?)', E(req), b.nome || b.usuario, b.email || null, u);
    logAdmin(E(req), req.usuario.id, u, 'criar_usuario', `${b.usuario} (${b.nivel || 'usuario'})`);
    return u;
  });
  res.json({ id });
});

app.post('/api/admin/usuarios/:id/senha', exigeNivel('admin'), (req, res) => {
  const alvo = daEmpresa('usuarios', req.params.id, E(req));
  if (!alvo) return erro(res, 404, 'Usuário não encontrado.');
  const { senha, trocar } = req.body || {};
  const e = validaSenha(senha);
  if (e) return erro(res, 400, e);
  run('UPDATE usuarios SET senha_hash = ?, trocar_senha = ?, falhas = 0, bloqueado_ate = NULL WHERE id = ?', hashSenha(senha), trocar ? 1 : 0, alvo.id);
  run('DELETE FROM sessoes WHERE usuario_id = ?', alvo.id);
  logAdmin(E(req), req.usuario.id, alvo.id, 'redefinir_senha', trocar ? 'com troca obrigatória' : null);
  res.json({ ok: true });
});

app.get('/api/admin/log', exigeNivel('admin'), (req, res) => {
  res.json(all(`SELECT l.*, a.usuario admin, b.usuario alvo FROM log_admin l
    LEFT JOIN usuarios a ON a.id = l.admin_id LEFT JOIN usuarios b ON b.id = l.alvo_id WHERE l.empresa_id = ? ORDER BY l.id DESC LIMIT 200`, E(req)));
});

/** Configurações da empresa: gerente altera regras de prazos; administrador altera também regras de usuários e o código. */
app.get('/api/empresa', exigeNivel('gerente'), (req, res) => {
  const emp = one('SELECT id, nome, cnpj, codigo, status, criado_em FROM empresas WHERE id = ?', E(req));
  if (!temNivel(req.usuario, 'admin')) delete emp.codigo;
  res.json({ ...emp, config: configEmpresa(E(req)) });
});

app.put('/api/empresa', exigeNivel('gerente'), (req, res) => {
  const admin = temNivel(req.usuario, 'admin');
  const atual = configEmpresa(E(req));
  const mudancas = normalizarConfig(req.body?.config || {}, admin ? [...CHAVES_PRAZO, ...CHAVES_USUARIOS] : CHAVES_PRAZO);
  const nova = { ...atual, ...mudancas };
  tx(() => {
    run('UPDATE empresas SET config = ? WHERE id = ?', JSON.stringify(nova), E(req));
    if (admin && req.body?.nome?.trim()) run('UPDATE empresas SET nome = ?, cnpj = ? WHERE id = ?', req.body.nome.trim(), req.body.cnpj || null, E(req));
    const diff = Object.keys(mudancas).filter((k) => mudancas[k] !== atual[k]).map((k) => `${k}: ${atual[k]} → ${mudancas[k]}`).join('; ');
    if (diff) logAdmin(E(req), req.usuario.id, null, 'config_empresa', diff);
  });
  res.json({ ok: true, config: nova });
});

app.post('/api/empresa/codigo', exigeNivel('admin'), (req, res) => {
  const codigo = novoCodigo();
  run('UPDATE empresas SET codigo = ? WHERE id = ?', codigo, E(req));
  logAdmin(E(req), req.usuario.id, null, 'novo_codigo_empresa', null);
  res.json({ codigo });
});

app.get('/api/usuarios-basico', exigeNivel('lider'), (req, res) => {
  res.json(all(`SELECT id, usuario, nome, nivel FROM usuarios WHERE ativo = 1 AND empresa_id = ? ORDER BY coalesce(nome, usuario)`, E(req)));
});

/* ======================= Responsáveis (pessoas) ======================= */

app.get('/api/pessoas', exigeLogin, (req, res) => {
  const ver = temNivel(req.usuario, 'lider');
  res.json(all(`SELECT p.id, p.nome, ${ver ? 'p.email,' : ''} p.area, p.ativo, p.usuario_id, u.usuario,
      (SELECT COUNT(*) FROM tarefas t WHERE t.pessoa_id = p.id AND t.status IN ('pendente','andamento')) abertas,
      (SELECT COUNT(*) FROM tarefas t WHERE t.pessoa_id = p.id AND t.status IN ('pendente','andamento') AND t.prazo <> '' AND t.prazo < date('now')) atrasadas
    FROM pessoas p LEFT JOIN usuarios u ON u.id = p.usuario_id WHERE p.empresa_id = ? ORDER BY p.ativo DESC, p.nome`, E(req)));
});

function usuarioDaEmpresaOuNulo(id, empresaId) {
  if (!id) return null;
  return daEmpresa('usuarios', id, empresaId) ? Number(id) : null;
}

app.post('/api/pessoas', exigeNivel('lider'), (req, res) => {
  const { nome, email, area, usuario_id } = req.body || {};
  if (!nome?.trim()) return erro(res, 400, 'Informe o nome.');
  const uid = temNivel(req.usuario, 'gerente') ? usuarioDaEmpresaOuNulo(usuario_id, E(req)) : null;
  const id = run('INSERT INTO pessoas (empresa_id, nome, email, area, usuario_id) VALUES (?, ?, ?, ?, ?)', E(req), nome.trim(), email || null, area || null, uid).lastInsertRowid;
  res.json({ id: Number(id) });
});

app.put('/api/pessoas/:id', exigeNivel('lider'), (req, res) => {
  const p = daEmpresa('pessoas', req.params.id, E(req));
  if (!p) return erro(res, 404, 'Responsável não encontrado.');
  const b = { ...p, ...req.body };
  b.usuario_id = temNivel(req.usuario, 'gerente') ? usuarioDaEmpresaOuNulo(b.usuario_id, E(req)) : p.usuario_id;
  run('UPDATE pessoas SET nome = ?, email = ?, area = ?, usuario_id = ?, ativo = ? WHERE id = ?',
    b.nome, b.email || null, b.area || null, b.usuario_id, b.ativo ? 1 : 0, p.id);
  res.json({ ok: true });
});

/* ======================= Projetos ======================= */

const SQL_RESUMO_PROJETO = `
  SELECT p.*, u.nome lider_nome, u.usuario lider_usuario,
    (SELECT COUNT(*) FROM reunioes r WHERE r.projeto_id = p.id) reunioes,
    (SELECT COUNT(*) FROM tarefas t WHERE t.projeto_id = p.id) tarefas_total,
    (SELECT COUNT(*) FROM tarefas t WHERE t.projeto_id = p.id AND t.status = 'concluida') tarefas_concluidas,
    (SELECT COUNT(*) FROM tarefas t WHERE t.projeto_id = p.id AND t.status IN ('pendente','andamento')) tarefas_abertas,
    (SELECT COUNT(*) FROM tarefas t WHERE t.projeto_id = p.id AND t.status IN ('pendente','andamento') AND t.prazo <> '' AND t.prazo < date('now')) tarefas_atrasadas,
    (SELECT MIN(t.prazo) FROM tarefas t WHERE t.projeto_id = p.id AND t.status IN ('pendente','andamento') AND t.prazo <> '') proximo_prazo
  FROM projetos p LEFT JOIN usuarios u ON u.id = p.lider_id`;

app.get('/api/projetos', exigeLogin, (req, res) => {
  const f = filtroProjeto(req.usuario);
  const cfg = configEmpresa(E(req));
  const deslocaNivel = temNivel(req.usuario, 'lider') && temNivel(req.usuario, cfg.nivel_alterar_datas);
  res.json(all(`${SQL_RESUMO_PROJETO} WHERE ${f.sql} ORDER BY p.status = 'ativo' DESC, p.nome`, ...f.params)
    .map((p) => { const pe = podeGerirProjeto(req.usuario, p.id); return { ...p, pode_editar: pe, pode_deslocar: pe && deslocaNivel }; }));
});

app.get('/api/projetos/:id', exigeLogin, (req, res) => {
  const id = Number(req.params.id);
  const f = filtroProjeto(req.usuario);
  const p = one(`${SQL_RESUMO_PROJETO} WHERE p.id = ? AND ${f.sql}`, id, ...f.params);
  if (!p) return erro(res, 404, 'Projeto não encontrado.');
  const ft = filtroTarefa(req.usuario);
  const fr = filtroReuniao(req.usuario);
  p.pode_editar = podeGerirProjeto(req.usuario, id);
  p.reunioes_lista = all(`SELECT r.id, r.titulo, r.data, r.plataforma, r.status, r.resumo FROM reunioes r WHERE r.projeto_id = ? AND ${fr.sql} ORDER BY r.data DESC, r.id DESC`, id, ...fr.params);
  p.tarefas_lista = all(`SELECT t.*, pe.nome pessoa_nome, r.titulo reuniao_titulo FROM tarefas t
    LEFT JOIN pessoas pe ON pe.id = t.pessoa_id LEFT JOIN reunioes r ON r.id = t.reuniao_id
    WHERE t.projeto_id = ? AND ${ft.sql} ORDER BY t.status IN ('concluida','cancelada'), coalesce(nullif(t.prazo,''),'9999')`, id, ...ft.params);
  const cfg = configEmpresa(E(req));
  p.tarefas_lista = p.tarefas_lista.map((t) => ({ ...t, pode_mudar_datas: podeMudarDatas(req.usuario, t, cfg) }));
  p.pode_deslocar = p.pode_editar && temNivel(req.usuario, 'lider') && temNivel(req.usuario, cfg.nivel_alterar_datas);
  p.decisoes = all(`SELECT d.texto, r.id reuniao_id, r.titulo, r.data FROM decisoes d JOIN reunioes r ON r.id = d.reuniao_id
    WHERE r.projeto_id = ? AND ${fr.sql} ORDER BY r.data DESC, d.id`, id, ...fr.params);
  p.responsaveis = all(`SELECT pe.nome, COUNT(*) total, SUM(t.status IN ('pendente','andamento')) abertas,
      SUM(t.status IN ('pendente','andamento') AND t.prazo <> '' AND t.prazo < date('now')) atrasadas
    FROM tarefas t JOIN pessoas pe ON pe.id = t.pessoa_id WHERE t.projeto_id = ? AND t.empresa_id = ? GROUP BY pe.id ORDER BY abertas DESC`, id, E(req));
  res.json(p);
});

app.post('/api/projetos', exigeNivel('lider'), (req, res) => {
  const { nome, descricao, prazo, lider_id } = req.body || {};
  if (!nome?.trim()) return erro(res, 400, 'Informe o nome do projeto.');
  if (!dataValida(prazo)) return erro(res, 400, 'Data inválida.');
  const lider = temNivel(req.usuario, 'gerente') && lider_id ? usuarioDaEmpresaOuNulo(lider_id, E(req)) : req.usuario.id;
  const id = run('INSERT INTO projetos (empresa_id, nome, descricao, prazo, lider_id) VALUES (?, ?, ?, ?, ?)', E(req), nome.trim(), descricao || null, prazo || null, lider).lastInsertRowid;
  res.json({ id: Number(id) });
});

app.put('/api/projetos/:id', exigeLogin, (req, res) => {
  const id = Number(req.params.id);
  if (!podeGerirProjeto(req.usuario, id)) return erro(res, 403, 'Você não pode editar este projeto.');
  const p = daEmpresa('projetos', id, E(req));
  const b = { ...p, ...req.body };
  b.lider_id = temNivel(req.usuario, 'gerente') ? usuarioDaEmpresaOuNulo(b.lider_id, E(req)) : p.lider_id;
  if (!['ativo', 'pausado', 'concluido'].includes(b.status)) return erro(res, 400, 'Status inválido.');
  if (!dataValida(b.prazo)) return erro(res, 400, 'Data inválida.');
  run('UPDATE projetos SET nome = ?, descricao = ?, status = ?, prazo = ?, lider_id = ? WHERE id = ?', b.nome, b.descricao, b.status, b.prazo || null, b.lider_id, id);
  res.json({ ok: true });
});

/** Arrastar o projeto inteiro no Gantt: desloca as tarefas em aberto (e o prazo do projeto) em N dias. */
app.post('/api/projetos/:id/deslocar', exigeLogin, asyncH(async (req, res) => {
  const id = Number(req.params.id);
  const cfg = configEmpresa(E(req));
  if (!podeGerirProjeto(req.usuario, id) || !temNivel(req.usuario, 'lider') || !temNivel(req.usuario, cfg.nivel_alterar_datas))
    return erro(res, 403, 'Você não pode alterar as datas deste projeto.');
  const dias = Math.round(Number(req.body?.dias));
  const motivo = String(req.body?.motivo || '').trim().slice(0, 500);
  if (!dias || Math.abs(dias) > 3650) return erro(res, 400, 'Deslocamento inválido.');
  if (cfg.exigir_motivo && !motivo) return erro(res, 400, 'Informe o motivo da mudança de datas.');
  const tarefas = all(`SELECT * FROM tarefas WHERE projeto_id = ? AND empresa_id = ? AND status IN ('pendente','andamento')`, id, E(req));
  const mudancas = tx(() => {
    const ms = [];
    for (const t of tarefas) {
      let inicio = t.inicio ? somaDias(t.inicio, dias) : null, prazo = t.prazo ? somaDias(t.prazo, dias) : null;
      if (cfg.dias_uteis) { inicio = ajustarDiaUtil(inicio, 'inicio'); prazo = ajustarDiaUtil(prazo, 'prazo'); }
      if (inicio && prazo && inicio > prazo) inicio = prazo;
      run('UPDATE tarefas SET inicio = ?, prazo = ?, ultimo_lembrete = NULL WHERE id = ?', inicio, prazo, t.id);
      run(`INSERT INTO tarefa_historico (empresa_id, tarefa_id, usuario_id, inicio_de, inicio_para, prazo_de, prazo_para, motivo) VALUES (?,?,?,?,?,?,?,?)`,
        E(req), t.id, req.usuario.id, t.inicio, inicio, t.prazo, prazo, motivo || `Projeto deslocado ${dias > 0 ? '+' : ''}${dias} dia(s)`);
      ms.push({ tarefaId: t.id, de: { inicio: t.inicio, prazo: t.prazo }, para: { inicio, prazo } });
    }
    const p = daEmpresa('projetos', id, E(req));
    if (p.prazo) run('UPDATE projetos SET prazo = ? WHERE id = ?', somaDias(p.prazo, dias), id);
    return ms;
  });
  const avisados = mudancas.length ? await avisarMudancaDatas(E(req), mudancas, req.usuario, motivo) : [];
  res.json({ ok: true, tarefas: mudancas.length, avisados });
}));

/* ======================= Reuniões e atas ======================= */

function casarResponsavel(nome, pessoas) {
  if (!nome) return null;
  const n = nome.toLowerCase().trim();
  const exato = pessoas.find((p) => p.nome.toLowerCase() === n);
  if (exato) return exato.id;
  const primeiro = n.split(/\s+/)[0];
  const cand = pessoas.filter((p) => p.nome.toLowerCase().split(/\s+/)[0] === primeiro);
  return cand.length === 1 ? cand[0].id : null;
}

async function processarReuniao(id, arquivo, nomeArquivo, textoColado) {
  try {
    const transcricao = textoColado?.trim() ? textoColado.trim() : await lerTranscricao(arquivo, nomeArquivo);
    if (!transcricao || transcricao.length < 30) throw Object.assign(new Error('A transcrição está vazia ou muito curta.'), { publico: true });
    run('UPDATE reunioes SET transcricao = ? WHERE id = ?', transcricao, id);
    const r = one('SELECT * FROM reunioes WHERE id = ?', id);
    const pessoas = all('SELECT id, nome FROM pessoas WHERE ativo = 1 AND empresa_id = ?', r.empresa_id);
    const { ata, modo } = await gerarAta(transcricao, {
      dataReuniao: r.data || hoje(),
      titulo: r.titulo,
      participantesConhecidos: pessoas.map((p) => p.nome),
    });
    ata.tarefas = ata.tarefas.map((t) => ({ ...t, pessoa_id: casarResponsavel(t.responsavel, pessoas) }));
    run(`UPDATE reunioes SET status = 'rascunho', ata_json = ?, resumo = ?, participantes = ?, palavras_chave = ?, modo_extracao = ?,
         titulo = CASE WHEN titulo = '' THEN ? ELSE titulo END WHERE id = ?`,
      JSON.stringify(ata), ata.resumo, ata.participantes.join(', '), ata.palavras_chave.join(', '), modo, ata.titulo || 'Reunião', id);
  } catch (e) {
    console.error('[reuniao]', id, e);
    run(`UPDATE reunioes SET status = 'erro', erro = ? WHERE id = ?`, e.publico ? e.message : `Falha ao processar: ${e.message}`, id);
  } finally {
    if (arquivo) fs.rm(arquivo, { force: true }, () => {});
  }
}

app.post('/api/reunioes', exigeNivel('lider'), upload.single('arquivo'), (req, res) => {
  const { titulo, data, plataforma, projeto_id, texto } = req.body || {};
  const descartar = () => req.file && fs.rm(req.file.path, { force: true }, () => {});
  if (!req.file && !texto?.trim()) return erro(res, 400, 'Envie o arquivo da gravação/transcrição ou cole o texto.');
  const pid = projeto_id ? Number(projeto_id) : null;
  if (pid && !podeGerirProjeto(req.usuario, pid)) { descartar(); return erro(res, 403, 'Você não pode registrar reuniões neste projeto.'); }
  if (!dataValida(data)) { descartar(); return erro(res, 400, 'Data inválida.'); }
  if (req.file) {
    const ext = path.extname(req.file.originalname).toLowerCase();
    if (![...EXT_TEXTO, ...EXT_MIDIA].includes(ext)) { descartar(); return erro(res, 400, `Formato ${ext} não suportado.`); }
  }
  const id = Number(run(`INSERT INTO reunioes (empresa_id, projeto_id, titulo, data, plataforma, arquivo_nome, status, criado_por) VALUES (?, ?, ?, ?, ?, ?, 'processando', ?)`,
    E(req), pid, titulo?.trim() || '', data || hoje(), plataforma || null, req.file?.originalname || 'texto colado', req.usuario.id).lastInsertRowid);
  processarReuniao(id, req.file?.path, req.file?.originalname, texto);
  res.json({ id });
});

app.get('/api/reunioes', exigeLogin, (req, res) => {
  const f = filtroReuniao(req.usuario);
  res.json(all(`SELECT r.id, r.titulo, r.data, r.plataforma, r.status, r.resumo, r.palavras_chave, r.projeto_id, p.nome projeto,
      (SELECT COUNT(*) FROM tarefas t WHERE t.reuniao_id = r.id) tarefas
    FROM reunioes r LEFT JOIN projetos p ON p.id = r.projeto_id WHERE ${f.sql} ORDER BY r.data DESC, r.id DESC`, ...f.params));
});

app.get('/api/reunioes/:id', exigeLogin, (req, res) => {
  const id = Number(req.params.id);
  if (!podeVerReuniao(req.usuario, id)) return erro(res, 404, 'Reunião não encontrada.');
  const r = one(`SELECT r.*, p.nome projeto, u.nome criado_por_nome FROM reunioes r LEFT JOIN projetos p ON p.id = r.projeto_id
    LEFT JOIN usuarios u ON u.id = r.criado_por WHERE r.id = ?`, id);
  r.ata = r.ata_json ? JSON.parse(r.ata_json) : null;
  delete r.ata_json;
  r.decisoes = all('SELECT id, texto FROM decisoes WHERE reuniao_id = ? ORDER BY id', id);
  r.tarefas = all(`SELECT t.*, pe.nome pessoa_nome FROM tarefas t LEFT JOIN pessoas pe ON pe.id = t.pessoa_id WHERE t.reuniao_id = ? ORDER BY t.prazo`, id);
  r.pode_editar = podeGerirReuniao(req.usuario, r);
  res.json(r);
});

app.put('/api/reunioes/:id', exigeNivel('lider'), (req, res) => {
  const r = daEmpresa('reunioes', req.params.id, E(req));
  if (!podeGerirReuniao(req.usuario, r)) return erro(res, 404, 'Reunião não encontrada.');
  const { titulo, data, projeto_id, ata } = req.body || {};
  if (projeto_id && Number(projeto_id) !== r.projeto_id && !podeGerirProjeto(req.usuario, Number(projeto_id))) return erro(res, 403, 'Projeto não permitido.');
  if (!dataValida(data)) return erro(res, 400, 'Data inválida.');
  run(`UPDATE reunioes SET titulo = ?, data = ?, projeto_id = ?, ata_json = coalesce(?, ata_json), resumo = coalesce(?, resumo),
       palavras_chave = coalesce(?, palavras_chave), participantes = coalesce(?, participantes) WHERE id = ?`,
    titulo ?? r.titulo, data ?? r.data, projeto_id === undefined ? r.projeto_id : projeto_id || null,
    ata ? JSON.stringify(ata) : null, ata?.resumo ?? null, ata?.palavras_chave?.join(', ') ?? null, ata?.participantes?.join(', ') ?? null, r.id);
  res.json({ ok: true });
});

/** Confirma a ata: grava definições e tarefas e dispara para os responsáveis. */
app.post('/api/reunioes/:id/confirmar', exigeNivel('lider'), asyncH(async (req, res) => {
  const r = daEmpresa('reunioes', req.params.id, E(req));
  if (!podeGerirReuniao(req.usuario, r)) return erro(res, 404, 'Reunião não encontrada.');
  if (r.status === 'confirmada') return erro(res, 400, 'Esta ata já foi confirmada.');
  const { ata, disparar = true } = req.body || {};
  if (!ata) return erro(res, 400, 'Ata ausente.');
  const cfg = configEmpresa(E(req));
  tx(() => {
    for (const d of ata.decisoes || []) if (String(d).trim()) run('INSERT INTO decisoes (reuniao_id, texto) VALUES (?, ?)', r.id, String(d).trim());
    for (const t of ata.tarefas || []) {
      if (!t.titulo?.trim()) continue;
      let pessoaId = t.pessoa_id && daEmpresa('pessoas', t.pessoa_id, E(req)) ? Number(t.pessoa_id) : null;
      if (!pessoaId && t.responsavel?.trim() && t.criar_pessoa) {
        pessoaId = Number(run('INSERT INTO pessoas (empresa_id, nome, email) VALUES (?, ?, ?)', E(req), t.responsavel.trim(), t.email || null).lastInsertRowid);
      }
      let inicio = r.data || hoje();
      let prazo = dataValida(t.prazo) && t.prazo ? t.prazo : cfg.prazo_padrao_dias > 0 ? somaDias(inicio, cfg.prazo_padrao_dias) : null;
      if (cfg.dias_uteis) { inicio = ajustarDiaUtil(inicio, 'inicio'); prazo = ajustarDiaUtil(prazo, 'prazo'); }
      if (prazo && inicio > prazo) inicio = prazo;
      run(`INSERT INTO tarefas (empresa_id, projeto_id, reuniao_id, titulo, descricao, pessoa_id, inicio, prazo, prioridade) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        E(req), r.projeto_id, r.id, t.titulo.trim(), t.descricao || null, pessoaId, inicio, prazo,
        ['baixa', 'media', 'alta'].includes(t.prioridade) ? t.prioridade : 'media');
    }
    run(`UPDATE reunioes SET status = 'confirmada', ata_json = ?, resumo = ?, palavras_chave = ?, participantes = ? WHERE id = ?`,
      JSON.stringify(ata), ata.resumo || r.resumo, (ata.palavras_chave || []).join(', '), (ata.participantes || []).join(', '), r.id);
  });
  const envios = disparar ? await dispararTarefasDaReuniao(E(req), r.id) : [];
  res.json({ ok: true, envios });
}));

app.post('/api/reunioes/:id/reprocessar', exigeNivel('lider'), (req, res) => {
  const r = daEmpresa('reunioes', req.params.id, E(req));
  if (!podeGerirReuniao(req.usuario, r)) return erro(res, 404, 'Reunião não encontrada.');
  if (r.status === 'confirmada') return erro(res, 400, 'Ata já confirmada.');
  if (!r.transcricao) return erro(res, 400, 'Não há transcrição salva; envie o arquivo novamente.');
  run(`UPDATE reunioes SET status = 'processando', erro = NULL WHERE id = ?`, r.id);
  processarReuniao(r.id, null, null, r.transcricao);
  res.json({ ok: true });
});

app.delete('/api/reunioes/:id', exigeNivel('lider'), (req, res) => {
  const r = daEmpresa('reunioes', req.params.id, E(req));
  if (!podeGerirReuniao(req.usuario, r)) return erro(res, 404, 'Reunião não encontrada.');
  if (r.status === 'confirmada' && !temNivel(req.usuario, 'gerente')) return erro(res, 403, 'Só gerentes podem excluir atas confirmadas.');
  run('DELETE FROM reunioes WHERE id = ?', r.id);
  res.json({ ok: true });
});

/* ======================= Tarefas ======================= */

app.get('/api/tarefas', exigeLogin, (req, res) => {
  const f = filtroTarefa(req.usuario);
  const w = [f.sql], p = [...f.params];
  const { projeto_id, pessoa_id, status, situacao, minhas } = req.query;
  if (projeto_id) { w.push('t.projeto_id = ?'); p.push(Number(projeto_id)); }
  if (pessoa_id) { w.push('t.pessoa_id = ?'); p.push(Number(pessoa_id)); }
  if (minhas === '1') { w.push('t.pessoa_id = ?'); p.push(pessoaDoUsuario(req.usuario)); }
  if (status) { w.push('t.status = ?'); p.push(status); }
  if (situacao === 'abertas') w.push(`t.status IN ('pendente','andamento')`);
  if (situacao === 'atrasadas') w.push(`t.status IN ('pendente','andamento') AND t.prazo <> '' AND t.prazo < date('now')`);
  if (situacao === 'semana') w.push(`t.status IN ('pendente','andamento') AND t.prazo <> '' AND t.prazo BETWEEN date('now') AND date('now','+7 days')`);
  const cfg = configEmpresa(E(req));
  const lista = all(`SELECT t.*, pe.nome pessoa_nome, pr.nome projeto, r.titulo reuniao_titulo FROM tarefas t
    LEFT JOIN pessoas pe ON pe.id = t.pessoa_id LEFT JOIN projetos pr ON pr.id = t.projeto_id LEFT JOIN reunioes r ON r.id = t.reuniao_id
    WHERE ${w.join(' AND ')} ORDER BY t.status IN ('concluida','cancelada'), coalesce(nullif(t.prazo,''),'9999'), t.id`, ...p);
  res.json(lista.map((t) => ({ ...t, pode_mudar_datas: podeMudarDatas(req.usuario, t, cfg) })));
});

app.get('/api/tarefas/:id/historico', exigeLogin, (req, res) => {
  const f = filtroTarefa(req.usuario);
  if (!one(`SELECT 1 FROM tarefas t WHERE t.id = ? AND ${f.sql}`, Number(req.params.id), ...f.params)) return erro(res, 404, 'Tarefa não encontrada.');
  res.json(all(`SELECT h.*, u.nome usuario_nome, u.usuario FROM tarefa_historico h LEFT JOIN usuarios u ON u.id = h.usuario_id
    WHERE h.tarefa_id = ? AND h.empresa_id = ? ORDER BY h.id DESC LIMIT 50`, Number(req.params.id), E(req)));
});

app.post('/api/tarefas', exigeNivel('lider'), asyncH(async (req, res) => {
  const { titulo, descricao, projeto_id, pessoa_id, prioridade, notificar } = req.body || {};
  const cfg = configEmpresa(E(req));
  let inicio = req.body?.inicio || hoje(), prazo = req.body?.prazo || null;
  if (!titulo?.trim()) return erro(res, 400, 'Informe o título.');
  if (!dataValida(inicio) || !dataValida(prazo)) return erro(res, 400, 'Data inválida.');
  if (cfg.dias_uteis) { inicio = ajustarDiaUtil(inicio, 'inicio'); prazo = ajustarDiaUtil(prazo, 'prazo'); }
  if (prazo && inicio > prazo) return erro(res, 400, 'A data de início não pode ser depois do prazo.');
  if (projeto_id && !podeGerirProjeto(req.usuario, Number(projeto_id))) return erro(res, 403, 'Projeto não permitido.');
  const pid = pessoa_id && daEmpresa('pessoas', pessoa_id, E(req)) ? Number(pessoa_id) : null;
  const id = Number(run(`INSERT INTO tarefas (empresa_id, titulo, descricao, projeto_id, pessoa_id, inicio, prazo, prioridade) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    E(req), titulo.trim(), descricao || null, projeto_id || null, pid, inicio, prazo, ['baixa', 'media', 'alta'].includes(prioridade) ? prioridade : 'media').lastInsertRowid);
  if (notificar !== false && pid) await notificarTarefa(E(req), id);
  res.json({ id });
}));

app.put('/api/tarefas/:id', exigeLogin, asyncH(async (req, res) => {
  const f = filtroTarefa(req.usuario);
  const t = one(`SELECT t.* FROM tarefas t WHERE t.id = ? AND ${f.sql}`, Number(req.params.id), ...f.params);
  if (!t) return erro(res, 404, 'Tarefa não encontrada.');
  const cfg = configEmpresa(E(req));
  const gerir = temNivel(req.usuario, 'lider') && podeGerirProjeto(req.usuario, t.projeto_id);
  const b = { ...(req.body || {}) };
  const motivo = String(b.motivo || '').trim().slice(0, 500);
  delete b.motivo;
  const camposDatas = ['inicio', 'prazo'];
  const mudaDatas = camposDatas.some((k) => k in b && (b[k] || null) !== (t[k] || null));
  const outrosCampos = Object.keys(b).filter((k) => k !== 'status' && !camposDatas.includes(k));

  if (b.status && !['pendente', 'andamento', 'concluida', 'cancelada'].includes(b.status)) return erro(res, 400, 'Status inválido.');
  if (!gerir && outrosCampos.length) return erro(res, 403, 'Você só pode alterar o status das suas tarefas.');
  if (mudaDatas && !podeMudarDatas(req.usuario, t, cfg)) return erro(res, 403, 'Pelas regras da sua empresa, você não pode alterar as datas desta tarefa.');
  if (mudaDatas && cfg.exigir_motivo && !motivo) return erro(res, 400, 'Informe o motivo da mudança de datas.');

  const n = { ...t, ...b };
  if (!dataValida(n.inicio) || !dataValida(n.prazo)) return erro(res, 400, 'Data inválida.');
  n.inicio = n.inicio || null; n.prazo = n.prazo || null;
  if (mudaDatas && cfg.dias_uteis) { n.inicio = ajustarDiaUtil(n.inicio, 'inicio'); n.prazo = ajustarDiaUtil(n.prazo, 'prazo'); }
  if (n.inicio && n.prazo && n.inicio > n.prazo) return erro(res, 400, 'A data de início não pode ser depois do prazo.');
  if (b.projeto_id && Number(b.projeto_id) !== t.projeto_id && !podeGerirProjeto(req.usuario, Number(b.projeto_id))) return erro(res, 403, 'Projeto não permitido.');
  if ('pessoa_id' in b) n.pessoa_id = b.pessoa_id && daEmpresa('pessoas', b.pessoa_id, E(req)) ? Number(b.pessoa_id) : null;

  tx(() => {
    run(`UPDATE tarefas SET inicio = ?, titulo = ?, descricao = ?, projeto_id = ?, pessoa_id = ?, prazo = ?, prioridade = ?, status = ?,
         concluida_em = CASE WHEN ? = 'concluida' AND status <> 'concluida' THEN datetime('now') WHEN ? <> 'concluida' THEN NULL ELSE concluida_em END,
         ultimo_lembrete = CASE WHEN ? IS NOT prazo THEN NULL ELSE ultimo_lembrete END WHERE id = ?`,
      n.inicio, n.titulo, n.descricao, n.projeto_id || null, n.pessoa_id, n.prazo, n.prioridade, n.status, n.status, n.status, n.prazo, t.id);
    if (mudaDatas) run(`INSERT INTO tarefa_historico (empresa_id, tarefa_id, usuario_id, inicio_de, inicio_para, prazo_de, prazo_para, motivo) VALUES (?,?,?,?,?,?,?,?)`,
      E(req), t.id, req.usuario.id, t.inicio, n.inicio, t.prazo, n.prazo, motivo || null);
  });
  let avisados = [];
  if (mudaDatas) avisados = await avisarMudancaDatas(E(req), [{ tarefaId: t.id, de: { inicio: t.inicio, prazo: t.prazo }, para: { inicio: n.inicio, prazo: n.prazo } }], req.usuario, motivo);
  if (gerir && n.pessoa_id && n.pessoa_id !== t.pessoa_id) await notificarTarefa(E(req), t.id);
  res.json({ ok: true, inicio: n.inicio, prazo: n.prazo, avisados });
}));

app.post('/api/tarefas/:id/notificar', exigeNivel('lider'), asyncH(async (req, res) => {
  const t = daEmpresa('tarefas', req.params.id, E(req));
  if (!t || !podeGerirProjeto(req.usuario, t.projeto_id)) return erro(res, 404, 'Tarefa não encontrada.');
  if (!t.pessoa_id) return erro(res, 400, 'A tarefa não tem responsável.');
  const status = await notificarTarefa(E(req), t.id, t.prazo && t.prazo <= hoje() ? 'lembrete' : 'atribuicao');
  res.json({ ok: true, status });
}));

app.delete('/api/tarefas/:id', exigeNivel('lider'), (req, res) => {
  const t = daEmpresa('tarefas', req.params.id, E(req));
  if (!t || !podeGerirProjeto(req.usuario, t.projeto_id)) return erro(res, 404, 'Tarefa não encontrada.');
  run('DELETE FROM tarefas WHERE id = ?', t.id);
  res.json({ ok: true });
});

/* ======================= Painel, pesquisa e notificações ======================= */

app.get('/api/painel', exigeLogin, (req, res) => {
  const ft = filtroTarefa(req.usuario);
  const fp = filtroProjeto(req.usuario);
  const fr = filtroReuniao(req.usuario);
  const c = (extra) => one(`SELECT COUNT(*) n FROM tarefas t WHERE ${ft.sql} AND ${extra}`, ...ft.params).n;
  res.json({
    projetos_ativos: one(`SELECT COUNT(*) n FROM projetos p WHERE p.status = 'ativo' AND ${fp.sql}`, ...fp.params).n,
    abertas: c(`t.status IN ('pendente','andamento')`),
    atrasadas: c(`t.status IN ('pendente','andamento') AND t.prazo <> '' AND t.prazo < date('now')`),
    semana: c(`t.status IN ('pendente','andamento') AND t.prazo <> '' AND t.prazo BETWEEN date('now') AND date('now','+7 days')`),
    concluidas_30d: c(`t.status = 'concluida' AND t.concluida_em >= datetime('now','-30 days')`),
    atas_rascunho: one(`SELECT COUNT(*) n FROM reunioes r WHERE r.status IN ('rascunho','processando') AND ${fr.sql}`, ...fr.params).n,
    proximas: all(`SELECT t.id, t.titulo, t.prazo, t.status, t.prioridade, pe.nome pessoa_nome, pr.nome projeto, t.projeto_id FROM tarefas t
      LEFT JOIN pessoas pe ON pe.id = t.pessoa_id LEFT JOIN projetos pr ON pr.id = t.projeto_id
      WHERE ${ft.sql} AND t.status IN ('pendente','andamento') ORDER BY coalesce(nullif(t.prazo,''),'9999') LIMIT 10`, ...ft.params),
    por_responsavel: all(`SELECT pe.nome, SUM(t.status IN ('pendente','andamento')) abertas,
        SUM(t.status IN ('pendente','andamento') AND t.prazo <> '' AND t.prazo < date('now')) atrasadas,
        SUM(t.status = 'concluida') concluidas
      FROM tarefas t JOIN pessoas pe ON pe.id = t.pessoa_id WHERE ${ft.sql} GROUP BY pe.id ORDER BY abertas DESC LIMIT 12`, ...ft.params),
    reunioes_recentes: all(`SELECT r.id, r.titulo, r.data, r.status, p.nome projeto FROM reunioes r LEFT JOIN projetos p ON p.id = r.projeto_id
      WHERE ${fr.sql} ORDER BY r.data DESC, r.id DESC LIMIT 5`, ...fr.params),
  });
});

function trecho(texto, termo) {
  if (!texto) return '';
  const i = texto.toLowerCase().indexOf(termo.toLowerCase());
  if (i < 0) return texto.slice(0, 160);
  const ini = Math.max(0, i - 70);
  return (ini > 0 ? '…' : '') + texto.slice(ini, i + termo.length + 90) + '…';
}

app.get('/api/pesquisa', exigeLogin, (req, res) => {
  const q = String(req.query.q || '').trim();
  if (q.length < 2) return res.json({ projetos: [], reunioes: [], decisoes: [], tarefas: [] });
  const like = `%${q.replace(/[%_\\]/g, (c) => '\\' + c)}%`;
  const L = (col) => `${col} LIKE ? ESCAPE '\\'`;
  const fp = filtroProjeto(req.usuario);
  const fr = filtroReuniao(req.usuario);
  const ft = filtroTarefa(req.usuario);
  const ql = q.toLowerCase();
  const reunioes = all(`SELECT r.id, r.titulo, r.data, r.resumo, r.palavras_chave, r.transcricao, p.nome projeto FROM reunioes r
    LEFT JOIN projetos p ON p.id = r.projeto_id
    WHERE ${fr.sql} AND (${L('r.titulo')} OR ${L('r.resumo')} OR ${L('r.palavras_chave')} OR ${L('r.participantes')} OR ${L('r.transcricao')})
    ORDER BY r.data DESC LIMIT 30`, ...fr.params, like, like, like, like, like)
    .map(({ transcricao, ...r }) => {
      const noResumo = [r.titulo, r.resumo, r.palavras_chave].some((x) => x?.toLowerCase().includes(ql));
      return { ...r, trecho: noResumo ? trecho(r.resumo, q) : trecho(transcricao, q), na_transcricao: !noResumo };
    });
  res.json({
    projetos: all(`SELECT p.id, p.nome, p.descricao, p.status FROM projetos p WHERE ${fp.sql} AND (${L('p.nome')} OR ${L('p.descricao')}) LIMIT 20`, ...fp.params, like, like),
    reunioes,
    decisoes: all(`SELECT d.texto, r.id reuniao_id, r.titulo, r.data, p.nome projeto FROM decisoes d JOIN reunioes r ON r.id = d.reuniao_id
      LEFT JOIN projetos p ON p.id = r.projeto_id WHERE ${fr.sql} AND ${L('d.texto')} ORDER BY r.data DESC LIMIT 30`, ...fr.params, like),
    tarefas: all(`SELECT t.id, t.titulo, t.descricao, t.prazo, t.status, pe.nome pessoa_nome, pr.nome projeto, t.projeto_id FROM tarefas t
      LEFT JOIN pessoas pe ON pe.id = t.pessoa_id LEFT JOIN projetos pr ON pr.id = t.projeto_id
      WHERE ${ft.sql} AND (${L('t.titulo')} OR ${L('t.descricao')} OR ${L('pe.nome')}) ORDER BY t.prazo LIMIT 30`, ...ft.params, like, like, like),
  });
});

app.get('/api/notificacoes', exigeLogin, (req, res) => {
  const todas = temNivel(req.usuario, 'gerente');
  const pid = pessoaDoUsuario(req.usuario);
  res.json(all(`SELECT n.id, n.tipo, n.nome, n.destino, n.assunto, n.corpo, n.status, n.erro, n.criado_em FROM notificacoes n
    WHERE n.empresa_id = ? ${todas ? '' : 'AND (n.pessoa_id = ? OR n.usuario_id = ?)'} ORDER BY n.id DESC LIMIT 200`,
  E(req), ...(todas ? [] : [pid, req.usuario.id])));
});

app.post('/api/lembretes/executar', exigeNivel('gerente'), asyncH(async (req, res) => {
  res.json({ enviados: await verificarLembretes(E(req)) });
}));

app.use('/api', (req, res) => erro(res, 404, 'Rota não encontrada.'));
app.use((err, req, res, _next) => {
  console.error(err);
  erro(res, 500, 'Erro interno. Tente novamente.');
});

bootstrapAdmin();
iniciarAgendador();
const servidor = app.listen(PORT, () => console.log(`Atas de Reunião rodando em http://localhost:${PORT}`));

// Desligamento seguro: a hospedagem envia SIGTERM a cada nova versão; fecha conexões e o banco.
for (const sinal of ['SIGTERM', 'SIGINT']) {
  process.on(sinal, () => {
    console.log(`[servidor] ${sinal} recebido, encerrando…`);
    servidor.close(() => { try { db.close(); } catch {} process.exit(0); });
    setTimeout(() => process.exit(0), 8000).unref();
  });
}
