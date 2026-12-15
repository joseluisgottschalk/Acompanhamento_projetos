import nodemailer from 'nodemailer';
import { all, one, run, configEmpresa } from './db.js';

const APP_URL = process.env.APP_URL || `http://localhost:${process.env.PORT || 3000}`;

let transporte = null;
if (process.env.SMTP_HOST) {
  transporte = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT || 587),
    secure: process.env.SMTP_SECURE === 'true',
    auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } : undefined,
  });
}

export const emailConfigurado = () => !!transporte;

const fmt = (d) => (d ? d.split('-').reverse().join('/') : 'sem prazo');
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const hoje = () => new Date().toISOString().slice(0, 10);

/** Envia (ou registra) uma notificação para um destinatário: { nome, email, pessoa_id?, usuario_id? }. */
async function enviar(empresaId, dest, { tarefaId, tipo, assunto, texto, html }) {
  let status = 'registrada', erro = null;
  if (dest.email && transporte) {
    try {
      const empresa = one('SELECT nome FROM empresas WHERE id = ?', empresaId)?.nome;
      await transporte.sendMail({
        from: process.env.SMTP_FROM || process.env.SMTP_USER, to: dest.email,
        subject: empresa ? `[${empresa}] ${assunto}` : assunto, text: texto, html,
      });
      status = 'enviada';
    } catch (e) { status = 'erro'; erro = e.message; }
  } else if (!dest.email) {
    erro = 'Destinatário sem e-mail cadastrado';
  }
  run(`INSERT INTO notificacoes (empresa_id, pessoa_id, usuario_id, tarefa_id, tipo, nome, destino, assunto, corpo, status, erro) VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    empresaId, dest.pessoa_id ?? null, dest.usuario_id ?? null, tarefaId ?? null, tipo, dest.nome, dest.email || null, assunto, texto, status, erro);
  return status;
}

const pessoaDest = (p) => ({ chave: `p${p.id}`, nome: p.nome, email: p.email, pessoa_id: p.id, usuario_id: p.usuario_id ?? null });
function usuarioDest(u) {
  const p = one('SELECT id, email FROM pessoas WHERE usuario_id = ?', u.id);
  return { chave: p ? `p${p.id}` : `u${u.id}`, nome: u.nome || u.usuario, email: u.email || p?.email, pessoa_id: p?.id ?? null, usuario_id: u.id };
}

/** Dispara para cada responsável a lista das suas tarefas e prazos definidos numa reunião. */
export async function dispararTarefasDaReuniao(empresaId, reuniaoId) {
  const r = one(`SELECT r.*, p.nome projeto FROM reunioes r LEFT JOIN projetos p ON p.id = r.projeto_id WHERE r.id = ? AND r.empresa_id = ?`, reuniaoId, empresaId);
  const tarefas = all(`SELECT t.*, pe.nome pessoa_nome, pe.email pessoa_email, pe.usuario_id pessoa_usuario FROM tarefas t JOIN pessoas pe ON pe.id = t.pessoa_id
     WHERE t.reuniao_id = ? AND t.empresa_id = ? ORDER BY t.pessoa_id, t.prazo`, reuniaoId, empresaId);
  const porPessoa = new Map();
  for (const t of tarefas) {
    if (!porPessoa.has(t.pessoa_id)) porPessoa.set(t.pessoa_id, { dest: pessoaDest({ id: t.pessoa_id, nome: t.pessoa_nome, email: t.pessoa_email, usuario_id: t.pessoa_usuario }), itens: [] });
    porPessoa.get(t.pessoa_id).itens.push(t);
  }
  const resultado = [];
  for (const { dest, itens } of porPessoa.values()) {
    const assunto = `[Ata] ${r.titulo} — ${itens.length} tarefa(s) para você`;
    const texto =
      `Olá, ${dest.nome}.\n\nNa reunião "${r.titulo}" (${fmt(r.data)})${r.projeto ? `, projeto ${r.projeto}` : ''}, ficaram sob sua responsabilidade:\n\n` +
      itens.map((t) => `• ${t.titulo} — prazo: ${fmt(t.prazo)} (prioridade ${t.prioridade})`).join('\n') +
      `\n\nResumo da reunião:\n${r.resumo || ''}\n\nAcompanhe em: ${APP_URL}/#/tarefas`;
    const html =
      `<p>Olá, ${esc(dest.nome)}.</p><p>Na reunião <b>${esc(r.titulo)}</b> (${fmt(r.data)})${r.projeto ? `, projeto <b>${esc(r.projeto)}</b>` : ''}, ficaram sob sua responsabilidade:</p>` +
      `<table cellpadding="6" style="border-collapse:collapse;border:1px solid #ddd"><tr style="background:#f3f4f6"><th align="left">Tarefa</th><th>Prazo</th><th>Prioridade</th></tr>` +
      itens.map((t) => `<tr><td>${esc(t.titulo)}</td><td>${fmt(t.prazo)}</td><td>${t.prioridade}</td></tr>`).join('') +
      `</table><p><b>Resumo:</b> ${esc(r.resumo)}</p><p><a href="${APP_URL}/#/tarefas">Abrir minhas tarefas</a></p>`;
    resultado.push({ pessoa: dest.nome, status: await enviar(empresaId, dest, { tipo: 'atribuicao', assunto, texto, html }) });
  }
  return resultado;
}

function tarefaCompleta(empresaId, tarefaId) {
  return one(`SELECT t.*, pe.nome pessoa_nome, pe.email pessoa_email, pe.usuario_id pessoa_usuario, p.nome projeto, p.lider_id
    FROM tarefas t LEFT JOIN pessoas pe ON pe.id = t.pessoa_id LEFT JOIN projetos p ON p.id = t.projeto_id
    WHERE t.id = ? AND t.empresa_id = ?`, tarefaId, empresaId);
}

export async function notificarTarefa(empresaId, tarefaId, tipo = 'atribuicao') {
  const t = tarefaCompleta(empresaId, tarefaId);
  if (!t || !t.pessoa_id) return null;
  const atrasada = t.prazo && t.prazo < hoje();
  const assunto = tipo === 'lembrete'
    ? `${atrasada ? '[ATRASADA]' : '[Lembrete]'} ${t.titulo} — prazo ${fmt(t.prazo)}`
    : `[Nova tarefa] ${t.titulo} — prazo ${fmt(t.prazo)}`;
  const texto =
    `Olá, ${t.pessoa_nome}.\n\n${tipo === 'lembrete' ? (atrasada ? 'Esta tarefa está atrasada:' : 'Lembrete de prazo próximo:') : 'Uma tarefa foi atribuída a você:'}\n\n` +
    `• ${t.titulo}\n  Projeto: ${t.projeto || '—'}\n  Início: ${fmt(t.inicio)}\n  Prazo: ${fmt(t.prazo)}\n  Prioridade: ${t.prioridade}\n${t.descricao ? `  Detalhes: ${t.descricao}\n` : ''}` +
    `\nAtualize o status em: ${APP_URL}/#/tarefas`;
  return enviar(empresaId, pessoaDest({ id: t.pessoa_id, nome: t.pessoa_nome, email: t.pessoa_email, usuario_id: t.pessoa_usuario }), { tarefaId, tipo, assunto, texto });
}

/**
 * Avisa os envolvidos quando datas mudam (arraste no Gantt, edição ou deslocamento do projeto).
 * mudancas: [{ tarefaId, de: { inicio, prazo }, para: { inicio, prazo } }]
 * Destinatários conforme a configuração da empresa: responsável, líder do projeto e gerentes/administradores.
 * Quem fez a alteração não recebe o próprio aviso. Cada pessoa recebe uma única mensagem com todas as mudanças.
 */
export async function avisarMudancaDatas(empresaId, mudancas, autor, motivo) {
  const cfg = configEmpresa(empresaId);
  const destinos = new Map();
  const add = (d, linha) => {
    if (!d || d.usuario_id === autor.id) return;
    if (!destinos.has(d.chave)) destinos.set(d.chave, { dest: d, linhas: [] });
    const item = destinos.get(d.chave);
    if (!item.linhas.includes(linha)) item.linhas.push(linha);
  };
  const gerentes = cfg.notificar_gerentes
    ? all(`SELECT id, usuario, nome, email FROM usuarios WHERE empresa_id = ? AND ativo = 1 AND nivel IN ('gerente','admin')`, empresaId).map(usuarioDest)
    : [];

  for (const m of mudancas) {
    const t = tarefaCompleta(empresaId, m.tarefaId);
    if (!t) continue;
    const linha = `• ${t.titulo}${t.projeto ? ` (${t.projeto})` : ''}\n  Início: ${fmt(m.de.inicio)} → ${fmt(m.para.inicio)}\n  Prazo: ${fmt(m.de.prazo)} → ${fmt(m.para.prazo)}\n  Responsável: ${t.pessoa_nome || '—'}`;
    if (cfg.notificar_responsavel && t.pessoa_id)
      add(pessoaDest({ id: t.pessoa_id, nome: t.pessoa_nome, email: t.pessoa_email, usuario_id: t.pessoa_usuario }), linha);
    if (cfg.notificar_lider && t.lider_id) {
      const lider = one('SELECT id, usuario, nome, email FROM usuarios WHERE id = ? AND empresa_id = ? AND ativo = 1', t.lider_id, empresaId);
      if (lider) add(usuarioDest(lider), linha);
    }
    for (const g of gerentes) add(g, linha);
  }

  const quem = autor.nome || autor.usuario;
  const avisados = [];
  for (const { dest, linhas } of destinos.values()) {
    const assunto = linhas.length === 1 ? `Prazo alterado: ${linhas[0].split('\n')[0].slice(2)}` : `${linhas.length} prazos alterados`;
    const texto = `Olá, ${dest.nome}.\n\n${quem} alterou ${linhas.length === 1 ? 'as datas de uma tarefa' : 'as datas destas tarefas'}:\n\n${linhas.join('\n\n')}\n` +
      (motivo ? `\nMotivo: ${motivo}\n` : '') + `\nVeja o cronograma em: ${APP_URL}/#/cronograma`;
    await enviar(empresaId, dest, { tarefaId: mudancas.length === 1 ? mudancas[0].tarefaId : null, tipo: 'mudanca_prazo', assunto, texto });
    avisados.push(dest.nome);
  }
  return avisados;
}

/** Lembretes por empresa, conforme a configuração de prazos de cada uma. */
export async function verificarLembretes(empresaId = null) {
  const empresas = empresaId ? [{ id: empresaId }] : all(`SELECT id FROM empresas WHERE status = 'ativa'`);
  let total = 0;
  for (const { id } of empresas) {
    const cfg = configEmpresa(id);
    if (!cfg.lembretes_ativos) continue;
    const condAtrasada = cfg.lembrete_atrasadas === 'nunca' ? `prazo >= date('now')`
      : cfg.lembrete_atrasadas === 'uma_vez' ? `(prazo >= date('now') OR ultimo_lembrete IS NULL OR ultimo_lembrete < prazo)` : '1=1';
    const tarefas = all(
      `SELECT id FROM tarefas
       WHERE empresa_id = ? AND status IN ('pendente','andamento') AND pessoa_id IS NOT NULL AND prazo IS NOT NULL AND prazo <> ''
         AND prazo <= date('now', ?) AND ${condAtrasada}
         AND (ultimo_lembrete IS NULL OR ultimo_lembrete < date('now'))`, id, `+${cfg.lembrete_dias_antes} days`
    );
    for (const t of tarefas) {
      await notificarTarefa(id, t.id, 'lembrete');
      run(`UPDATE tarefas SET ultimo_lembrete = date('now') WHERE id = ?`, t.id);
    }
    total += tarefas.length;
  }
  if (total) console.log(`[lembretes] ${total} lembrete(s) disparado(s).`);
  return total;
}

export function iniciarAgendador() {
  const horas = Number(process.env.REMINDER_INTERVAL_HOURS || 1);
  setTimeout(() => verificarLembretes().catch(console.error), 10_000);
  setInterval(() => verificarLembretes().catch(console.error), horas * 3600_000);
}
