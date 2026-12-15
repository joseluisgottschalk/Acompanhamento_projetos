// Teste de ponta a ponta da API: sobe um servidor isolado (porta e banco temporários),
// cria duas empresas e verifica isolamento, níveis de acesso, regras de prazo e avisos.
// Uso: npm test
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PORTA = 3900 + Math.floor(Math.random() * 90);
const BASE = `http://localhost:${PORTA}`;
const DADOS = fs.mkdtempSync(path.join(os.tmpdir(), 'atas-teste-'));
const servidor = spawn(process.execPath, ['src/server.js'], {
  env: {
    PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP, TMP: process.env.TMP,
    PORT: String(PORTA), DATA_DIR: DADOS, IA_MODO: 'basico',
    ADMIN_USER: 'plataforma', ADMIN_PASSWORD: 'plat-Xk29-teste-2026', // credenciais só deste teste, banco descartável
  },
  stdio: ['ignore', 'pipe', 'inherit'],
});
const encerrar = (codigo) => {
  servidor.kill();
  setTimeout(() => { try { fs.rmSync(DADOS, { recursive: true, force: true }); } catch {} process.exit(codigo); }, 300);
};
process.on('uncaughtException', (e) => { console.error(e); encerrar(1); });
process.on('unhandledRejection', (e) => { console.error(e); encerrar(1); });
await new Promise((ok, falha) => {
  const t = setTimeout(() => falha(new Error('servidor não subiu em 15s')), 15000);
  servidor.stdout.on('data', (b) => { if (String(b).includes('rodando')) { clearTimeout(t); ok(); } });
  servidor.on('exit', (c) => falha(new Error('servidor saiu com código ' + c)));
});

function cliente() {
  let cookie = '';
  return async (path, method = 'GET', body) => {
    const r = await fetch(BASE + path, { method, headers: { cookie, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
    return { s: r.status, j: await r.json().catch(() => null) };
  };
}
let falhas = 0;
const ok = (c, m, extra) => { if (!c) falhas++; console.log((c ? 'PASS ' : 'FAIL ') + m + (c || extra === undefined ? '' : ' -> ' + JSON.stringify(extra))); };
const d = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
const PW = 'senha-teste-123';

// Plataforma
const plat = cliente();
let r = await plat('/api/auth/login', 'POST', { usuario: 'plataforma', senha: 'plat-Xk29-teste-2026' });
ok(r.s === 200, 'login admin da plataforma');
r = await plat('/api/plataforma/empresas');
ok(r.s === 403, 'plataforma precisa trocar a senha inicial');
r = await plat('/api/auth/senha', 'POST', { atual: 'plat-Xk29-teste-2026', nova: 'senha-plat-2027', confirmacao: 'senha-plat-2027' });
ok(r.s === 200, 'troca de senha da plataforma', r);
r = await plat('/api/projetos');
ok(r.s === 403, 'plataforma não acessa dados de empresas', r);
r = await plat('/api/plataforma/empresas', 'POST', { nome: 'Alfa Ltda', admin_usuario: 'adminA', admin_nome: 'Ana Admin', admin_email: 'ana@alfa.com', admin_senha: PW });
ok(r.s === 200, 'plataforma cadastra empresa Alfa com admin', r);

// Empresa Beta por solicitação pública
const solB = cliente();
r = await solB('/api/auth/cadastro-empresa', 'POST', { empresa_nome: 'Beta SA', nome: 'Bruno Beta', email: 'bruno@beta.com', usuario: 'adminB', senha: PW, confirmacao: PW, nivel: 'admin' });
ok(r.s === 200, 'solicitação de cadastro da empresa Beta', r);
r = await solB('/api/auth/me');
ok(r.j.usuario.nivel === 'usuario' && r.j.empresa.status === 'pendente', 'solicitante entra como usuario com empresa pendente', r.j);
r = await solB('/api/projetos');
ok(r.s === 403, 'empresa pendente não acessa dados', r);
const emps = (await plat('/api/plataforma/empresas')).j;
const beta = emps.find((e) => e.nome === 'Beta SA');
r = await plat(`/api/plataforma/empresas/${beta.id}`, 'PUT', { status: 'ativa' });
ok(r.s === 200, 'plataforma aprova Beta');
r = await solB('/api/auth/me');
ok(r.j.usuario.nivel === 'admin' && r.j.empresa.status === 'ativa', 'solicitante vira admin da Beta após aprovação', r.j);

// Alfa: admin troca senha obrigatória
const A = cliente();
await A('/api/auth/login', 'POST', { usuario: 'adminA', senha: PW });
r = await A('/api/projetos');
ok(r.s === 403, 'admin novo precisa trocar senha');
await A('/api/auth/senha', 'POST', { atual: PW, nova: PW + 'x', confirmacao: PW + 'x' });
const codigoA = (await A('/api/empresa')).j.codigo;
ok(!!codigoA, 'admin vê código de convite');
await A('/api/admin/usuarios', 'POST', { usuario: 'liderA', nome: 'Luis Lider', email: 'luis@alfa.com', senha: PW, nivel: 'lider' });
await A('/api/admin/usuarios', 'POST', { usuario: 'gerA', nome: 'Gina Gerente', email: 'gina@alfa.com', senha: PW, nivel: 'gerente' });

// Autocadastro com código
const uA = cliente();
r = await uA('/api/auth/cadastro', 'POST', { codigo_empresa: 'XXXX', usuario: 'userA', nome: 'Ugo User', email: 'ugo@alfa.com', senha: PW, confirmacao: PW });
ok(r.s === 400, 'autocadastro com código errado é recusado');
await A('/api/empresa', 'PUT', { config: { dominio_email: 'alfa.com' } });
r = await uA('/api/auth/cadastro', 'POST', { codigo_empresa: codigoA, usuario: 'userA', nome: 'Ugo User', email: 'ugo@gmail.com', senha: PW, confirmacao: PW });
ok(r.s === 400, 'domínio de e-mail fora do permitido é recusado');
r = await uA('/api/auth/cadastro', 'POST', { codigo_empresa: codigoA.toLowerCase(), usuario: 'userA', nome: 'Ugo User', email: 'ugo@alfa.com', senha: PW, confirmacao: PW, nivel: 'admin' });
ok(r.s === 200, 'autocadastro com código da empresa', r);
ok((await uA('/api/auth/me')).j.usuario.nivel === 'usuario', 'autocadastro entra como usuario');

// Dados da Alfa
const L = cliente(); await L('/api/auth/login', 'POST', { usuario: 'liderA', senha: PW }); await L('/api/auth/senha', 'POST', { atual: PW, nova: PW + 'x', confirmacao: PW + 'x' });
const pessoas = (await A('/api/pessoas')).j;
const ugo = pessoas.find((p) => p.nome === 'Ugo User');
const P = (await L('/api/projetos', 'POST', { nome: 'Projeto Alfa', prazo: d(30) })).j.id;
const T1 = (await L('/api/tarefas', 'POST', { titulo: 'Tarefa do Ugo', projeto_id: P, pessoa_id: ugo.id, inicio: d(0), prazo: d(5), notificar: false })).j.id;
const T2 = (await L('/api/tarefas', 'POST', { titulo: 'Outra tarefa', projeto_id: P, inicio: d(2), prazo: d(9), notificar: false })).j.id;
ok(T1 && T2, 'líder cria projeto e tarefas');

// Isolamento: Beta não vê nada da Alfa
const B = solB;
r = await B('/api/projetos'); ok(r.j.length === 0, 'Beta não lista projetos da Alfa', r.j);
r = await B(`/api/projetos/${P}`); ok(r.s === 404, 'Beta não abre projeto da Alfa');
r = await B(`/api/tarefas/${T1}`, 'PUT', { status: 'concluida' }); ok(r.s === 404, 'Beta não altera tarefa da Alfa');
r = await B(`/api/projetos/${P}/deslocar`, 'POST', { dias: 3 }); ok(r.s === 403, 'Beta não desloca projeto da Alfa');
r = await B('/api/pesquisa?q=Alfa'); ok(r.j.projetos.length + r.j.tarefas.length === 0, 'pesquisa da Beta não retorna dados da Alfa');
r = await B('/api/pessoas'); ok(!r.j.some((p) => p.nome === 'Ugo User'), 'Beta não vê responsáveis da Alfa');
r = await B('/api/tarefas', 'POST', { titulo: 'x', pessoa_id: ugo.id, notificar: false });
const tb = (await B('/api/tarefas')).j.find((t) => t.id === r.j.id);
ok(tb && tb.pessoa_id === null, 'Beta não consegue atribuir tarefa a pessoa da Alfa');
r = await B(`/api/tarefas/${T1}/historico`); ok(r.s === 404, 'Beta não lê histórico da Alfa');
r = await B('/api/admin/usuarios'); ok(!r.j.some((u) => u.usuario === 'adminA'), 'admin da Beta não vê usuários da Alfa');
const idLider = (await A('/api/admin/usuarios')).j.find((u) => u.usuario === 'liderA').id;
r = await B(`/api/admin/usuarios/${idLider}`, 'PUT', { nivel: 'usuario' }); ok(r.s === 404, 'admin da Beta não altera usuário da Alfa');

// Regras de datas da Alfa
await A('/api/empresa', 'PUT', { config: { exigir_motivo: true, notificar_responsavel: true, notificar_lider: true, notificar_gerentes: true, nivel_alterar_datas: 'lider' } });
r = await L(`/api/tarefas/${T1}`, 'PUT', { inicio: d(1), prazo: d(7) });
ok(r.s === 400, 'exige motivo para mudar datas');
r = await L(`/api/tarefas/${T1}`, 'PUT', { inicio: d(1), prazo: d(7), motivo: 'Cliente pediu' });
ok(r.s === 200 && r.j.avisados.includes('Ugo User') && r.j.avisados.includes('Gina Gerente') && !r.j.avisados.includes('Luis Lider'),
  'mudança de datas avisa responsável e gerentes (não o autor)', r.j);
r = await uA(`/api/tarefas/${T1}`, 'PUT', { prazo: d(10) });
ok(r.s === 403, 'responsável comum não muda datas quando a regra é "líder"');
await A('/api/empresa', 'PUT', { config: { nivel_alterar_datas: 'usuario', exigir_motivo: false } });
r = await uA(`/api/tarefas/${T1}`, 'PUT', { prazo: d(10) });
ok(r.s === 200 && r.j.avisados.includes('Luis Lider'), 'com regra "usuario", responsável muda as próprias datas e o líder é avisado', r.j);
r = await uA(`/api/tarefas/${T2}`, 'PUT', { prazo: d(12) });
ok(r.s === 404 || r.s === 403, 'responsável não muda datas de tarefa alheia');
await A('/api/empresa', 'PUT', { config: { nivel_alterar_datas: 'gerente' } });
r = await L(`/api/tarefas/${T2}`, 'PUT', { prazo: d(12) });
ok(r.s === 403, 'com regra "gerente", líder não muda datas');
r = await L(`/api/projetos/${P}/deslocar`, 'POST', { dias: 2 });
ok(r.s === 403, 'com regra "gerente", líder não desloca projeto');

// Dias úteis + deslocar projeto
await A('/api/empresa', 'PUT', { config: { nivel_alterar_datas: 'lider', dias_uteis: true } });
const sabado = (() => { const x = new Date(); let n = (6 - x.getUTCDay() + 7) % 7; if (n < 4) n += 7; x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); })();
r = await L(`/api/tarefas/${T2}`, 'PUT', { prazo: sabado });
ok(r.s === 200 && new Date(r.j.prazo + 'T12:00Z').getUTCDay() === 5, `prazo no sábado (${sabado}) vira sexta (${r.j.prazo})`, r.j);
await A('/api/empresa', 'PUT', { config: { dias_uteis: false } });
const antes = (await L(`/api/tarefas?projeto_id=${P}`)).j;
r = await L(`/api/projetos/${P}/deslocar`, 'POST', { dias: 3, motivo: 'Atraso do fornecedor' });
const depois = (await L(`/api/tarefas?projeto_id=${P}`)).j;
const t1a = antes.find((t) => t.id === T1), t1d = depois.find((t) => t.id === T1);
const dif = (a, b) => Math.round((new Date(b) - new Date(a)) / 864e5);
ok(r.s === 200 && r.j.tarefas === 2 && dif(t1a.prazo, t1d.prazo) === 3 && dif(t1a.inicio, t1d.inicio) === 3, 'deslocar projeto move tarefas em +3 dias', r.j);
r = await L(`/api/tarefas/${T1}/historico`);
ok(r.j.length >= 3 && r.j.some((h) => h.motivo === 'Atraso do fornecedor'), `histórico de datas registrado (${r.j.length})`);
r = await A('/api/notificacoes');
ok(r.j.filter((n) => n.tipo === 'mudanca_prazo').length >= 4, `avisos de mudança registrados (${r.j.filter((n) => n.tipo === 'mudanca_prazo').length})`);

// Gerente: só regras de prazo
const G = cliente(); await G('/api/auth/login', 'POST', { usuario: 'gerA', senha: PW }); await G('/api/auth/senha', 'POST', { atual: PW, nova: PW + 'x', confirmacao: PW + 'x' });
r = await G('/api/empresa', 'PUT', { config: { autocadastro: false, lembrete_dias_antes: 5 } });
ok(r.s === 200 && r.j.config.autocadastro === true && r.j.config.lembrete_dias_antes === 5, 'gerente altera prazos mas não regras de usuários', r.j.config);
r = await G('/api/admin/usuarios'); ok(r.s === 403, 'gerente não acessa painel de usuários');
r = await G('/api/empresa'); ok(r.s === 200 && !r.j.codigo, 'gerente não vê código de convite');

// Último admin e suspensão
const idA = (await A('/api/admin/usuarios')).j.find((u) => u.usuario === 'adminA').id;
r = await A(`/api/admin/usuarios/${idA}`, 'PUT', { nivel: 'gerente' }); ok(r.s === 400, 'não rebaixa o último admin da empresa');
r = await plat(`/api/plataforma/empresas/${beta.id}`, 'PUT', { status: 'suspensa' });
r = await B('/api/projetos'); ok(r.s === 401 || r.s === 403, 'empresa suspensa perde acesso');
const B2 = cliente(); r = await B2('/api/auth/login', 'POST', { usuario: 'adminB', senha: PW }); ok(r.s === 401 && /suspenso/.test(r.j.erro), 'login de empresa suspensa é bloqueado');

console.log(falhas ? `\n${falhas} FALHA(S)` : '\nTODOS OS TESTES PASSARAM');
servidor.removeAllListeners('exit');
encerrar(falhas ? 1 : 0);
