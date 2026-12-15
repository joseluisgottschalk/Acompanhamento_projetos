// Uso:
//   npm run criar-admin -- <usuario> <senha>     cria um administrador da PLATAFORMA (aprova e gerencia empresas)
//   npm run promover-admin -- <usuario>          promove um usuário a administrador da empresa dele
import { one, run } from '../src/db.js';
import { hashSenha, validaSenha, validaUsuario, logAdmin } from '../src/auth.js';

const args = process.argv.slice(2);
const promover = args[0] === '--promover';
const [usuario, senha] = promover ? args.slice(1) : args;

if (!usuario) {
  console.error('Uso: npm run criar-admin -- <usuario> <senha>  |  npm run promover-admin -- <usuario>');
  process.exit(1);
}

const existe = one('SELECT id, empresa_id, plataforma FROM usuarios WHERE usuario = ?', usuario);

if (promover) {
  if (!existe) { console.error(`Usuário "${usuario}" não encontrado.`); process.exit(1); }
  if (existe.plataforma) { console.log(`"${usuario}" já é administrador da plataforma.`); process.exit(0); }
  run(`UPDATE usuarios SET nivel = 'admin', ativo = 1 WHERE id = ?`, existe.id);
  logAdmin(existe.empresa_id, null, existe.id, 'promover_admin_cli', usuario);
  console.log(`"${usuario}" agora é administrador da empresa dele.`);
  process.exit(0);
}

const e = validaUsuario(usuario) || validaSenha(senha);
if (e) { console.error(e); process.exit(1); }

if (existe && !existe.plataforma) {
  console.error(`"${usuario}" é usuário de uma empresa. Use outro nome para o administrador da plataforma.`);
  process.exit(1);
}
if (existe) {
  run(`UPDATE usuarios SET ativo = 1, senha_hash = ?, falhas = 0, bloqueado_ate = NULL WHERE id = ?`, hashSenha(senha), existe.id);
  logAdmin(null, null, existe.id, 'redefinir_admin_plataforma_cli', usuario);
  console.log(`Senha do administrador da plataforma "${usuario}" redefinida.`);
} else {
  const id = run(`INSERT INTO usuarios (usuario, nome, senha_hash, nivel, plataforma) VALUES (?, ?, ?, 'admin', 1)`, usuario, usuario, hashSenha(senha)).lastInsertRowid;
  logAdmin(null, null, Number(id), 'criar_admin_plataforma_cli', usuario);
  console.log(`Administrador da plataforma "${usuario}" criado.`);
}
