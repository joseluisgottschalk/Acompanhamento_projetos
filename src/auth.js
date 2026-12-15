import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { one, run, all, configEmpresa } from './db.js';

export const NIVEIS = ['usuario', 'lider', 'gerente', 'admin'];
export const NOMES_NIVEIS = { usuario: 'Usuário', lider: 'Líder', gerente: 'Gerente', admin: 'Administrador' };

const SESSAO_MAX_HORAS = 72;
const MAX_FALHAS = 5;
const BLOQUEIO_MIN = 15;
const COOKIE = 'sid';
const HASH_FICTICIO = bcrypt.hashSync(crypto.randomBytes(16).toString('hex'), 12);

/** Função única de checagem de nível (hierarquia cumulativa, dentro da empresa do usuário). */
export function temNivel(usuario, minimo) {
  if (!usuario) return false;
  return NIVEIS.indexOf(usuario.nivel) >= NIVEIS.indexOf(minimo);
}

export const hashSenha = (s) => bcrypt.hashSync(s, 12);
export const confereSenha = (s, h) => bcrypt.compareSync(s, h);

export function validaSenha(s) {
  if (typeof s !== 'string' || s.length < 8) return 'A senha deve ter no mínimo 8 caracteres.';
  return null;
}

export function validaUsuario(u) {
  if (typeof u !== 'string' || !/^[a-zA-Z0-9._-]{3,40}$/.test(u))
    return 'Usuário deve ter de 3 a 40 caracteres (letras, números, ponto, hífen ou sublinhado).';
  return null;
}

function lerCookie(req, nome) {
  const h = req.headers.cookie || '';
  for (const parte of h.split(';')) {
    const [k, ...v] = parte.trim().split('=');
    if (k === nome) return decodeURIComponent(v.join('='));
  }
  return null;
}

function setCookie(res, valor, maxAgeSeg) {
  const seguro = process.env.COOKIE_SECURE === 'true' ? '; Secure' : '';
  res.setHeader('Set-Cookie', `${COOKIE}=${encodeURIComponent(valor)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAgeSeg}${seguro}`);
}

export function criarSessao(res, usuarioId) {
  const token = crypto.randomBytes(32).toString('hex');
  run('INSERT INTO sessoes (token, usuario_id) VALUES (?, ?)', token, usuarioId);
  setCookie(res, token, SESSAO_MAX_HORAS * 3600);
}

export function encerrarSessao(req, res) {
  const t = lerCookie(req, COOKIE);
  if (t) run('DELETE FROM sessoes WHERE token = ?', t);
  setCookie(res, '', 0);
}

/** Carrega usuário e empresa da sessão; expira por inatividade conforme a configuração da empresa. */
export function carregarUsuario(req, res, next) {
  req.usuario = null;
  const t = lerCookie(req, COOKIE);
  if (t) {
    const s = one(
      `SELECT s.token, s.ultimo_uso, u.id, u.usuario, u.nome, u.email, u.nivel, u.ativo, u.trocar_senha, u.plataforma, u.empresa_id,
              e.nome empresa_nome, e.status empresa_status
       FROM sessoes s JOIN usuarios u ON u.id = s.usuario_id LEFT JOIN empresas e ON e.id = u.empresa_id
       WHERE s.token = ?`, t
    );
    const horas = s?.empresa_id ? configEmpresa(s.empresa_id).sessao_horas : 8;
    const valida = s && s.ativo && new Date(s.ultimo_uso + 'Z') > new Date(Date.now() - horas * 3600_000);
    if (valida) {
      run(`UPDATE sessoes SET ultimo_uso = datetime('now') WHERE token = ?`, t);
      req.usuario = {
        id: s.id, usuario: s.usuario, nome: s.nome, email: s.email, nivel: s.nivel, trocar_senha: !!s.trocar_senha,
        plataforma: !!s.plataforma, empresa_id: s.empresa_id, empresa_nome: s.empresa_nome, empresa_status: s.empresa_status,
      };
    } else if (s) {
      run('DELETE FROM sessoes WHERE token = ?', t);
    }
  }
  next();
}

export const exigeLogin = (req, res, next) =>
  req.usuario ? next() : res.status(401).json({ erro: 'Faça login para continuar.' });

export const exigeNivel = (nivel) => (req, res, next) => {
  if (!req.usuario) return res.status(401).json({ erro: 'Faça login para continuar.' });
  if (!temNivel(req.usuario, nivel)) return res.status(403).json({ erro: 'Você não tem permissão para esta ação.' });
  next();
};

export const exigePlataforma = (req, res, next) => {
  if (!req.usuario) return res.status(401).json({ erro: 'Faça login para continuar.' });
  if (!req.usuario.plataforma) return res.status(403).json({ erro: 'Acesso restrito ao administrador da plataforma.' });
  next();
};

/** Login com limite de tentativas e mensagem genérica. */
export function tentarLogin(usuario, senha) {
  const generico = { ok: false, erro: 'Usuário ou senha inválidos.' };
  const u = one(`SELECT u.*, e.status empresa_status FROM usuarios u LEFT JOIN empresas e ON e.id = u.empresa_id WHERE u.usuario = ?`, String(usuario || ''));
  if (!u) {
    bcrypt.compareSync(String(senha || ''), HASH_FICTICIO);
    return generico;
  }
  if (u.bloqueado_ate && new Date(u.bloqueado_ate + 'Z') > new Date())
    return { ok: false, erro: `Muitas tentativas. Tente novamente em até ${BLOQUEIO_MIN} minutos.` };
  if (!confereSenha(String(senha || ''), u.senha_hash) || !u.ativo) {
    const falhas = u.falhas + 1;
    if (falhas >= MAX_FALHAS) run(`UPDATE usuarios SET falhas = 0, bloqueado_ate = datetime('now', ?) WHERE id = ?`, `+${BLOQUEIO_MIN} minutes`, u.id);
    else run('UPDATE usuarios SET falhas = ? WHERE id = ?', falhas, u.id);
    return generico;
  }
  if (u.empresa_status === 'suspensa') return { ok: false, erro: 'O acesso da sua empresa está suspenso. Fale com o administrador da plataforma.' };
  run(`UPDATE usuarios SET falhas = 0, bloqueado_ate = NULL, ultimo_acesso = datetime('now') WHERE id = ?`, u.id);
  return { ok: true, usuario: u };
}

export function logAdmin(empresaId, adminId, alvoId, acao, detalhe) {
  run('INSERT INTO log_admin (empresa_id, admin_id, alvo_id, acao, detalhe) VALUES (?, ?, ?, ?, ?)', empresaId ?? null, adminId ?? null, alvoId ?? null, acao, detalhe || null);
}

export function contarAdminsAtivos(empresaId) {
  return one(`SELECT COUNT(*) n FROM usuarios WHERE nivel = 'admin' AND ativo = 1 AND empresa_id = ?`, empresaId).n;
}

/** Bootstrap: cria o administrador da PLATAFORMA (gerencia empresas) a partir de ADMIN_USER / ADMIN_PASSWORD. */
export function bootstrapAdmin() {
  if (one('SELECT 1 FROM usuarios WHERE plataforma = 1 AND ativo = 1')) return;
  const u = process.env.ADMIN_USER, s = process.env.ADMIN_PASSWORD;
  if (!u || !s) {
    console.warn('[auth] Nenhum administrador da plataforma. Defina ADMIN_USER e ADMIN_PASSWORD no .env ou rode "npm run criar-admin".');
    return;
  }
  if (validaUsuario(u) || validaSenha(s)) {
    console.warn('[auth] ADMIN_USER/ADMIN_PASSWORD inválidos (senha mínima de 8 caracteres).');
    return;
  }
  if (/troque|change-?me|^senha|^password|^12345678/i.test(s) || (process.env.NODE_ENV === 'production' && s.length < 12)) {
    console.warn('[auth] ADMIN_PASSWORD fraca ou ainda com o valor de exemplo; o administrador NÃO foi criado. Use uma senha aleatória (12+ caracteres em produção).');
    return;
  }
  if (one('SELECT 1 FROM usuarios WHERE usuario = ?', u)) {
    console.warn(`[auth] O usuário "${u}" já existe numa empresa; escolha outro ADMIN_USER para a plataforma.`);
    return;
  }
  run(`INSERT INTO usuarios (usuario, nome, senha_hash, nivel, plataforma, trocar_senha) VALUES (?, ?, ?, 'admin', 1, 1)`, u, 'Administrador da plataforma', hashSenha(s));
  console.log(`[auth] Administrador da plataforma "${u}" criado a partir do .env (troca de senha exigida no primeiro login).`);
}

export function listarUsuarios(empresaId) {
  return all(`SELECT id, usuario, nome, email, nivel, ativo, trocar_senha, criado_em, ultimo_acesso FROM usuarios WHERE empresa_id = ? ORDER BY usuario`, empresaId);
}
