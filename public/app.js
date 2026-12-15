import { gantt, legendaGantt, statusGantt } from './gantt.js';

/* ================= Utilidades ================= */
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const NIVEIS = ['usuario', 'lider', 'gerente', 'admin'];
const NOME_NIVEL = { usuario: 'Usuário', lider: 'Líder', gerente: 'Gerente', admin: 'Administrador' };
const temNivel = (min) => S.usuario && NIVEIS.indexOf(S.usuario.nivel) >= NIVEIS.indexOf(min);
const hojeISO = () => new Date().toISOString().slice(0, 10);
const dataBR = (d) => (d ? String(d).slice(0, 10).split('-').reverse().join('/') : '—');
const S = { usuario: null, email: false, empresa: null };

async function api(url, opts = {}) {
  const o = { headers: {}, ...opts };
  if (o.body && !(o.body instanceof FormData)) { o.headers['Content-Type'] = 'application/json'; o.body = JSON.stringify(o.body); }
  const r = await fetch(url, o);
  const j = await r.json().catch(() => ({}));
  if (r.status === 401 && !url.startsWith('/api/auth')) { S.usuario = null; render(); throw new Error(j.erro || 'Sessão expirada'); }
  if (!r.ok) throw new Error(j.erro || `Erro ${r.status}`);
  return j;
}

function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.hidden = false;
  clearTimeout(toast.t); toast.t = setTimeout(() => (t.hidden = true), 4000);
}

function modal(html, onMount) {
  $('#modal-box').innerHTML = html; $('#modal').hidden = false;
  onMount?.($('#modal-box'));
}
const fecharModal = () => ($('#modal').hidden = true);
$('#modal').addEventListener('click', (e) => { if (e.target.id === 'modal' || e.target.dataset.fechar !== undefined) fecharModal(); });

const statusTarefa = { pendente: 'Pendente', andamento: 'Em andamento', concluida: 'Concluída', cancelada: 'Cancelada' };
function badgePrazo(t) {
  if (!t.prazo) return '<span class="muted">sem prazo</span>';
  if (['concluida', 'cancelada'].includes(t.status)) return dataBR(t.prazo);
  const dias = Math.round((new Date(t.prazo + 'T12:00') - new Date(hojeISO() + 'T12:00')) / 864e5);
  if (dias < 0) return `${dataBR(t.prazo)} <span class="b bad">atrasada ${-dias}d</span>`;
  if (dias <= 2) return `${dataBR(t.prazo)} <span class="b warn">${dias === 0 ? 'hoje' : `em ${dias}d`}</span>`;
  return dataBR(t.prazo);
}
const badgePri = (p) => `<span class="b ${p === 'alta' ? 'bad' : p === 'baixa' ? '' : 'pri'}">${p === 'media' ? 'média' : p}</span>`;
const badgeStatusReuniao = (s) => ({ processando: '<span class="b pri">processando</span>', rascunho: '<span class="b warn">rascunho</span>', confirmada: '<span class="b ok">confirmada</span>', erro: '<span class="b bad">erro</span>' })[s] || s;

/* ================= Autenticação ================= */
function telaLogin(modo = 'login', msg = '') {
  const cad = modo === 'cadastro', emp = modo === 'empresa', novo = cad || emp;
  const camposPessoa = `<label>Seu nome completo</label><input name="nome" required autocomplete="name">
    <label>Seu e-mail${emp ? '' : ' (para receber tarefas)'}</label><input name="email" type="email" autocomplete="email" ${emp ? 'required' : ''}>`;
  $('#app').innerHTML = `
  <div class="auth"><form class="card" id="f" style="max-width:${emp ? 440 : 380}px">
    <h1>Atas & Tarefas</h1>
    <p class="muted">${emp ? 'Cadastre sua empresa' : cad ? 'Crie sua conta na sua empresa' : 'Entre para continuar'}</p>
    ${emp ? `<div class="info">Sua empresa fica aguardando aprovação do administrador da plataforma. Depois de aprovada, você vira o administrador dela e pode convidar sua equipe.</div>
      <label>Nome da empresa</label><input name="empresa_nome" required>
      <label>CNPJ (opcional)</label><input name="cnpj" inputmode="numeric">` : ''}
    ${cad ? `<label>Código da empresa</label><input name="codigo_empresa" required placeholder="Fornecido pelo administrador da sua empresa" style="text-transform:uppercase">` : ''}
    ${novo ? camposPessoa : ''}
    <label>Usuário</label><input name="usuario" required autocomplete="username" ${novo ? '' : 'autofocus'}>
    <label>Senha</label><input name="senha" type="password" required autocomplete="${novo ? 'new-password' : 'current-password'}" minlength="${novo ? 8 : 1}">
    ${novo ? `<label>Confirmar senha</label><input name="confirmacao" type="password" required minlength="8" autocomplete="new-password">` : ''}
    <div id="erro">${msg ? `<div class="err">${esc(msg)}</div>` : ''}</div>
    <button class="btn" style="width:100%;margin-top:16px">${emp ? 'Solicitar cadastro da empresa' : cad ? 'Cadastrar' : 'Entrar'}</button>
    <p class="small muted" style="text-align:center;margin-top:14px;line-height:1.9">
      ${novo ? '<a href="#" data-modo="login">Já tenho conta · Entrar</a>' : '<a href="#" data-modo="cadastro">Criar conta na minha empresa</a>'}<br>
      ${emp ? '' : '<a href="#" data-modo="empresa">Cadastrar uma nova empresa</a>'}</p>
  </form></div>`;
  $$('[data-modo]').forEach((a) => (a.onclick = (e) => { e.preventDefault(); telaLogin(a.dataset.modo); }));
  $('#f').onsubmit = async (e) => {
    e.preventDefault();
    const d = Object.fromEntries(new FormData(e.target));
    try {
      await api(emp ? '/api/auth/cadastro-empresa' : cad ? '/api/auth/cadastro' : '/api/auth/login', { method: 'POST', body: d });
      await iniciar();
    } catch (err) { $('#erro').innerHTML = `<div class="err">${esc(err.message)}</div>`; }
  };
}

function telaEmpresaPendente() {
  $('#app').innerHTML = `<div class="auth"><div class="card" style="max-width:440px">
    <h1>Quase lá!</h1>
    <p>A empresa <b>${esc(S.empresa?.nome)}</b> foi cadastrada e está <b>aguardando aprovação</b> do administrador da plataforma.</p>
    <p class="muted">Quando ela for aprovada, você passa a ser o administrador da empresa. Entre de novo mais tarde.</p>
    <div class="row" style="margin-top:16px"><button class="btn sec" id="atualizar">Verificar de novo</button><button class="btn sec" id="sair2">Sair</button></div>
  </div></div>`;
  $('#atualizar').onclick = iniciar;
  $('#sair2').onclick = sair;
}

function formSenha(obrigatoria) {
  return `<form id="fsenha" class="card" style="max-width:420px">
    <h2>${obrigatoria ? 'Defina uma nova senha para continuar' : 'Alterar minha senha'}</h2>
    <label>Senha atual</label><input name="atual" type="password" required autocomplete="current-password">
    <label>Nova senha (mín. 8 caracteres)</label><input name="nova" type="password" minlength="8" required autocomplete="new-password">
    <label>Confirmar nova senha</label><input name="confirmacao" type="password" minlength="8" required autocomplete="new-password">
    <div id="erro"></div>
    <div class="row" style="margin-top:14px"><button class="btn">Salvar senha</button>${obrigatoria ? '<button type="button" class="btn sec" id="sair2">Sair</button>' : ''}</div>
  </form>`;
}
function ligarFormSenha(obrigatoria) {
  $('#fsenha').onsubmit = async (e) => {
    e.preventDefault();
    try {
      await api('/api/auth/senha', { method: 'POST', body: Object.fromEntries(new FormData(e.target)) });
      toast('Senha alterada.');
      if (obrigatoria) await iniciar(); else e.target.reset();
    } catch (err) { $('#erro').innerHTML = `<div class="err">${esc(err.message)}</div>`; }
  };
  $('#sair2')?.addEventListener('click', sair);
}

async function sair() { await api('/api/auth/logout', { method: 'POST' }).catch(() => {}); S.usuario = null; location.hash = ''; render(); }

/* ================= Shell / roteador ================= */
const MENU = [
  ['painel', 'Painel', 'usuario'],
  ['reunioes', 'Reuniões e atas', 'usuario'],
  ['projetos', 'Projetos', 'usuario'],
  ['cronograma', 'Cronograma (Gantt)', 'usuario'],
  ['tarefas', 'Tarefas e prazos', 'usuario'],
  ['responsaveis', 'Responsáveis', 'usuario'],
  ['notificacoes', 'Notificações', 'usuario'],
];

function shell(rota) {
  const plat = S.usuario.plataforma;
  const menu = plat ? `<a href="#/plataforma" class="${rota === 'plataforma' ? 'on' : ''}">Empresas</a>`
    : MENU.filter((m) => temNivel(m[2])).map(([r, n]) => `<a href="#/${r}" class="${rota === r ? 'on' : ''}">${n}</a>`).join('');
  return `<div class="shell">
    <nav class="side">
      <div class="brand">📋 Atas & Tarefas${plat ? '<div class="small" style="font-weight:400;color:#9aa3b8">Administração da plataforma</div>' : `<div class="small" style="font-weight:400;color:#9aa3b8">${esc(S.empresa?.nome || '')}</div>`}</div>
      ${menu}
      <div class="sep"></div>
      <a href="#/conta" class="${rota === 'conta' ? 'on' : ''}">Minha senha</a>
      ${!plat && temNivel('gerente') ? `<a href="#/empresa" class="${rota === 'empresa' ? 'on' : ''}">${temNivel('admin') ? 'Configurações da empresa' : 'Regras de prazos'}</a>` : ''}
      ${!plat && temNivel('admin') ? `<a href="#/admin" class="${rota === 'admin' ? 'on' : ''}">Admin · Usuários</a>` : ''}
      <a href="#" id="sair">Sair</a>
      <div class="who"><b>${esc(S.usuario.nome || S.usuario.usuario)}</b>${plat ? 'Administrador da plataforma' : NOME_NIVEL[S.usuario.nivel]}</div>
    </nav>
    <main class="main">
      ${plat ? '' : `<div class="topbar"><form id="busca"><input name="q" placeholder="Pesquisar por palavra-chave em atas, definições, tarefas e projetos…" value="${esc(rota === 'pesquisa' ? decodeURIComponent(location.hash.split('q=')[1] || '') : '')}"></form></div>`}
      <div id="view"><div class="spinner"></div></div>
    </main></div>`;
}

const rotas = {};
async function render() {
  if (!S.usuario) return telaLogin();
  if (S.usuario.trocar_senha) {
    $('#app').innerHTML = `<div class="auth">${formSenha(true)}</div>`;
    return ligarFormSenha(true);
  }
  if (!S.usuario.plataforma && S.empresa?.status === 'pendente') return telaEmpresaPendente();
  const [caminho] = (location.hash.slice(2) || (S.usuario.plataforma ? 'plataforma' : 'painel')).split('?');
  let [rota, id] = caminho.split('/');
  if (S.usuario.plataforma && !['plataforma', 'conta'].includes(rota)) rota = 'plataforma';
  $('#app').innerHTML = shell(rota);
  $('#sair').onclick = (e) => { e.preventDefault(); sair(); };
  $('#busca')?.addEventListener('submit', (e) => { e.preventDefault(); location.hash = `#/pesquisa?q=${encodeURIComponent(e.target.q.value.trim())}`; });
  const fn = rotas[rota] || rotas.painel;
  try { await fn($('#view'), id); } catch (err) { $('#view').innerHTML = `<div class="err">${esc(err.message)}</div>`; }
}
window.addEventListener('hashchange', render);

async function iniciar() {
  const r = await api('/api/auth/me');
  S.usuario = r.usuario; S.email = r.email_configurado; S.empresa = r.empresa;
  render();
}
const cfg = () => S.empresa?.config || {};

/* ================= Painel ================= */
rotas.painel = async (v) => {
  const d = await api('/api/painel');
  v.innerHTML = `
  <div class="head"><div><h1>Olá, ${esc((S.usuario.nome || S.usuario.usuario).split(' ')[0])}</h1><div class="muted">Visão geral de prazos e tarefas ${temNivel('gerente') ? 'de todos os projetos' : temNivel('lider') ? 'dos seus projetos' : 'sob sua responsabilidade'}</div></div>
  ${temNivel('lider') ? '<a class="btn" href="#/reunioes?nova=1">+ Nova ata de reunião</a>' : ''}</div>
  <div class="kpis">
    <div class="kpi"><div class="n">${d.projetos_ativos}</div><div class="l">Projetos ativos</div></div>
    <div class="kpi"><div class="n">${d.abertas}</div><div class="l">Tarefas abertas</div></div>
    <div class="kpi bad"><div class="n">${d.atrasadas}</div><div class="l">Atrasadas</div></div>
    <div class="kpi warn"><div class="n">${d.semana}</div><div class="l">Vencem em 7 dias</div></div>
    <div class="kpi ok"><div class="n">${d.concluidas_30d}</div><div class="l">Concluídas (30 dias)</div></div>
    ${temNivel('lider') ? `<div class="kpi"><div class="n">${d.atas_rascunho}</div><div class="l">Atas a revisar</div></div>` : ''}
  </div>
  <div class="grid g2">
    <div class="card"><h2>Próximos prazos</h2>${tabelaTarefas(d.proximas, { compacta: true })}</div>
    <div>
      <div class="card"><h2>Por responsável</h2>
        ${d.por_responsavel.length ? `<table><tr><th>Responsável</th><th>Abertas</th><th>Atrasadas</th><th>Concluídas</th></tr>
        ${d.por_responsavel.map((p) => `<tr><td>${esc(p.nome)}</td><td>${p.abertas}</td><td>${p.atrasadas ? `<span class="b bad">${p.atrasadas}</span>` : 0}</td><td>${p.concluidas}</td></tr>`).join('')}</table>` : '<div class="empty">Sem tarefas ainda.</div>'}
      </div>
      <div class="card"><h2>Reuniões recentes</h2>
        ${d.reunioes_recentes.map((r) => `<div class="result"><a href="#/reunioes/${r.id}">${esc(r.titulo || 'Sem título')}</a> ${badgeStatusReuniao(r.status)}<div class="small muted">${dataBR(r.data)} · ${esc(r.projeto || 'sem projeto')}</div></div>`).join('') || '<div class="empty">Nenhuma reunião registrada.</div>'}
      </div>
    </div>
  </div>`;
  ligarTabelaTarefas(v, () => rotas.painel(v));
};

/* ================= Tarefas ================= */
function tabelaTarefas(lista, { compacta = false, mostrarProjeto = true } = {}) {
  if (!lista.length) return '<div class="empty">Nenhuma tarefa encontrada.</div>';
  return `<table><tr><th>Tarefa</th>${compacta ? '' : '<th>Responsável</th>'}${mostrarProjeto ? '<th>Projeto</th>' : ''}<th>Prazo</th>${compacta ? '' : '<th>Prioridade</th>'}<th>Status</th>${compacta ? '' : '<th></th>'}</tr>
  ${lista.map((t) => `<tr class="${['concluida', 'cancelada'].includes(t.status) ? 'done' : ''}">
    <td><div class="tt">${esc(t.titulo)}</div>${compacta ? `<div class="small muted">${esc(t.pessoa_nome || 'sem responsável')}</div>` : t.reuniao_titulo ? `<div class="small muted">Ata: <a href="#/reunioes/${t.reuniao_id}">${esc(t.reuniao_titulo)}</a></div>` : ''}</td>
    ${compacta ? '' : `<td>${esc(t.pessoa_nome || '—')}</td>`}
    ${mostrarProjeto ? `<td>${t.projeto_id ? `<a href="#/projetos/${t.projeto_id}">${esc(t.projeto || '')}</a>` : '<span class="muted">—</span>'}</td>` : ''}
    <td>${badgePrazo(t)}</td>
    ${compacta ? '' : `<td>${badgePri(t.prioridade)}</td>`}
    <td><select class="inline-select" data-status="${t.id}">${Object.entries(statusTarefa).map(([k, n]) => `<option value="${k}" ${k === t.status ? 'selected' : ''}>${n}</option>`).join('')}</select></td>
    ${compacta ? '' : `<td style="white-space:nowrap">${temNivel('lider') ? `<button class="btn sec sm" data-editar="${t.id}">Editar</button> <button class="btn sec sm" data-notificar="${t.id}" title="Reenviar tarefa/lembrete ao responsável">Notificar</button>` : ''}</td>`}
  </tr>`).join('')}</table>`;
}

function ligarTabelaTarefas(el, recarregar, lista) {
  $$('[data-status]', el).forEach((s) => (s.onchange = async () => {
    try { await api(`/api/tarefas/${s.dataset.status}`, { method: 'PUT', body: { status: s.value } }); toast('Status atualizado.'); recarregar(); }
    catch (e) { toast(e.message); }
  }));
  $$('[data-notificar]', el).forEach((b) => (b.onclick = async () => {
    try { const r = await api(`/api/tarefas/${b.dataset.notificar}/notificar`, { method: 'POST' }); toast(r.status === 'enviada' ? 'E-mail enviado ao responsável.' : 'Notificação registrada (veja Notificações).'); }
    catch (e) { toast(e.message); }
  }));
  $$('[data-editar]', el).forEach((b) => (b.onclick = () => editarTarefa(lista?.find((t) => t.id == b.dataset.editar), recarregar)));
}

async function editarTarefa(t, recarregar, padrao = {}) {
  const [projetos, pessoas] = await Promise.all([api('/api/projetos'), api('/api/pessoas')]);
  t = t || { titulo: '', descricao: '', inicio: hojeISO(), prazo: '', prioridade: 'media', status: 'pendente', ...padrao };
  modal(`<h2>${t.id ? 'Editar tarefa' : 'Nova tarefa'}</h2><form id="ft">
    <label>Título</label><input name="titulo" required value="${esc(t.titulo)}">
    <label>Descrição</label><textarea name="descricao">${esc(t.descricao || '')}</textarea>
    <div class="row">
      <div><label>Projeto</label><select name="projeto_id"><option value="">—</option>${projetos.map((p) => `<option value="${p.id}" ${p.id == t.projeto_id ? 'selected' : ''}>${esc(p.nome)}</option>`).join('')}</select></div>
      <div><label>Responsável</label><select name="pessoa_id"><option value="">—</option>${pessoas.filter((p) => p.ativo).map((p) => `<option value="${p.id}" ${p.id == t.pessoa_id ? 'selected' : ''}>${esc(p.nome)}</option>`).join('')}</select></div>
    </div>
    <div class="row">
      <div><label>Início</label><input type="date" name="inicio" value="${esc(t.inicio || '')}"></div>
      <div><label>Prazo</label><input type="date" name="prazo" value="${esc(t.prazo || '')}"></div>
      <div><label>Prioridade</label><select name="prioridade">${['baixa', 'media', 'alta'].map((p) => `<option ${p === t.prioridade ? 'selected' : ''} value="${p}">${p === 'media' ? 'média' : p}</option>`).join('')}</select></div>
      ${t.id ? `<div><label>Status</label><select name="status">${Object.entries(statusTarefa).map(([k, n]) => `<option value="${k}" ${k === t.status ? 'selected' : ''}>${n}</option>`).join('')}</select></div>` : ''}
    </div>
    ${t.id && t.pode_mudar_datas === false ? '<div class="small muted">Pelas regras da empresa, você não pode alterar as datas desta tarefa.</div>' : ''}
    ${t.id ? `<div id="motivo-box" hidden><label>Motivo da mudança de datas ${cfg().exigir_motivo ? '(obrigatório)' : '(opcional — vai no aviso aos envolvidos)'}</label><input name="motivo" maxlength="500"></div>` : ''}
    ${t.id ? '' : '<label style="display:flex;gap:6px;align-items:center;font-weight:400"><input type="checkbox" name="notificar" checked style="width:auto"> Disparar a tarefa para o responsável</label>'}
    ${t.id ? '<div id="historico"></div>' : ''}
    <div id="erro"></div>
    <div class="modal-actions">${t.id ? '<button type="button" class="btn danger" id="excluir">Excluir</button>' : ''}<button type="button" class="btn sec" data-fechar>Cancelar</button><button class="btn">Salvar</button></div>
  </form>`, (m) => {
    if (t.id && t.pode_mudar_datas === false) $$('[name=inicio],[name=prazo]', m).forEach((i) => (i.disabled = true));
    const datasMudaram = () => t.id && ($('[name=inicio]', m).value !== (t.inicio || '') || $('[name=prazo]', m).value !== (t.prazo || ''));
    $$('[name=inicio],[name=prazo]', m).forEach((i) => i.addEventListener('change', () => {
      const box = $('#motivo-box', m);
      if (box) { box.hidden = !datasMudaram(); $('[name=motivo]', m).required = datasMudaram() && !!cfg().exigir_motivo; }
    }));
    if (t.id) api(`/api/tarefas/${t.id}/historico`).then((h) => {
      if (!h.length) return;
      $('#historico', m).innerHTML = `<details style="margin-top:12px"><summary class="small"><b>Histórico de datas (${h.length})</b></summary>
        <table style="margin-top:6px">${h.map((x) => `<tr><td class="small">${esc(x.criado_em)}<br><span class="muted">${esc(x.usuario_nome || x.usuario || '')}</span></td>
          <td class="small">Início ${dataBR(x.inicio_de)} → ${dataBR(x.inicio_para)}<br>Prazo ${dataBR(x.prazo_de)} → ${dataBR(x.prazo_para)}${x.motivo ? `<br><i>${esc(x.motivo)}</i>` : ''}</td></tr>`).join('')}</table></details>`;
    }).catch(() => {});
    $('#ft', m).onsubmit = async (e) => {
      e.preventDefault();
      const d = Object.fromEntries(new FormData(e.target));
      d.notificar = !!d.notificar;
      if (!datasMudaram()) { delete d.motivo; if (t.id) { delete d.inicio; delete d.prazo; } }
      try {
        const r = await api(t.id ? `/api/tarefas/${t.id}` : '/api/tarefas', { method: t.id ? 'PUT' : 'POST', body: d });
        fecharModal(); toast('Tarefa salva.' + (r.avisados ? listaAvisados(r.avisados) : '')); recarregar();
      } catch (err) { $('#erro', m).innerHTML = `<div class="err">${esc(err.message)}</div>`; }
    };
    $('#excluir', m)?.addEventListener('click', async () => {
      if (!confirm('Excluir esta tarefa?')) return;
      await api(`/api/tarefas/${t.id}`, { method: 'DELETE' }); fecharModal(); recarregar();
    });
  });
}

rotas.tarefas = async (v) => {
  const p = new URLSearchParams(location.hash.split('?')[1] || '');
  const [projetos, pessoas] = await Promise.all([api('/api/projetos'), api('/api/pessoas')]);
  const filtros = { situacao: p.get('situacao') ?? 'abertas', projeto_id: p.get('projeto_id') || '', pessoa_id: p.get('pessoa_id') || '', minhas: p.get('minhas') || '' };
  const lista = await api('/api/tarefas?' + new URLSearchParams(Object.entries(filtros).filter(([, x]) => x)));
  v.innerHTML = `<div class="head"><div><h1>Tarefas e prazos</h1><div class="muted">${lista.length} tarefa(s)</div></div>
    ${temNivel('lider') ? '<button class="btn" id="nova">+ Nova tarefa</button>' : ''}</div>
    <div class="filters" id="filtros">
      <select name="situacao"><option value="">Todas</option><option value="abertas">Abertas</option><option value="atrasadas">Atrasadas</option><option value="semana">Vencem em 7 dias</option></select>
      <select name="projeto_id"><option value="">Todos os projetos</option>${projetos.map((x) => `<option value="${x.id}">${esc(x.nome)}</option>`).join('')}</select>
      ${temNivel('lider') ? `<select name="pessoa_id"><option value="">Todos os responsáveis</option>${pessoas.map((x) => `<option value="${x.id}">${esc(x.nome)}</option>`).join('')}</select>
      <select name="minhas"><option value="">De todos</option><option value="1">Só as minhas</option></select>` : ''}
    </div>
    <div class="card">${tabelaTarefas(lista)}</div>`;
  for (const [k, val] of Object.entries(filtros)) { const s = $(`#filtros [name=${k}]`); if (s) s.value = val; }
  $$('#filtros select').forEach((s) => (s.onchange = () => {
    const q = new URLSearchParams(); $$('#filtros select').forEach((x) => q.set(x.name, x.value));
    location.hash = '#/tarefas?' + q;
  }));
  $('#nova')?.addEventListener('click', () => editarTarefa(null, render));
  ligarTabelaTarefas(v, render, lista);
};

/* ================= Projetos ================= */
rotas.projetos = async (v, id) => {
  if (id) return verProjeto(v, Number(id));
  const lista = await api('/api/projetos');
  v.innerHTML = `<div class="head"><div><h1>Projetos</h1><div class="muted">${lista.length} projeto(s)</div></div>
    ${temNivel('lider') ? '<button class="btn" id="novo">+ Novo projeto</button>' : ''}</div>
    <div class="grid g3">${lista.map((p) => {
      const pct = p.tarefas_total ? Math.round((100 * p.tarefas_concluidas) / p.tarefas_total) : 0;
      return `<a class="card proj-card" href="#/projetos/${p.id}">
        <div style="display:flex;justify-content:space-between;gap:8px"><b>${esc(p.nome)}</b><span class="b ${p.status === 'ativo' ? 'ok' : p.status === 'pausado' ? 'warn' : ''}">${p.status}</span></div>
        <div class="small muted">${esc(p.descricao || '')}</div>
        <div class="bar"><i style="width:${pct}%"></i></div>
        <div class="small muted">${pct}% concluído · ${p.tarefas_abertas} aberta(s) ${p.tarefas_atrasadas ? `· <span class="b bad">${p.tarefas_atrasadas} atrasada(s)</span>` : ''}</div>
        <div class="small muted">Líder: ${esc(p.lider_nome || p.lider_usuario || '—')} · ${p.reunioes} reunião(ões) · Próximo prazo: ${dataBR(p.proximo_prazo)}</div>
      </a>`;
    }).join('') || '<div class="empty card">Nenhum projeto visível para você.</div>'}</div>`;
  $('#novo')?.addEventListener('click', () => editarProjeto(null));
};

async function editarProjeto(p) {
  const usuarios = temNivel('gerente') ? await api('/api/usuarios-basico') : [];
  p = p || { nome: '', descricao: '', prazo: '', status: 'ativo' };
  modal(`<h2>${p.id ? 'Editar projeto' : 'Novo projeto'}</h2><form id="fp">
    <label>Nome</label><input name="nome" required value="${esc(p.nome)}">
    <label>Descrição</label><textarea name="descricao">${esc(p.descricao || '')}</textarea>
    <div class="row"><div><label>Prazo final</label><input type="date" name="prazo" value="${esc(p.prazo || '')}"></div>
    ${p.id ? `<div><label>Status</label><select name="status">${['ativo', 'pausado', 'concluido'].map((s) => `<option ${s === p.status ? 'selected' : ''}>${s}</option>`).join('')}</select></div>` : ''}
    ${temNivel('gerente') ? `<div><label>Líder</label><select name="lider_id"><option value="">—</option>${usuarios.filter((u) => u.nivel !== 'usuario').map((u) => `<option value="${u.id}" ${u.id == p.lider_id ? 'selected' : ''}>${esc(u.nome || u.usuario)}</option>`).join('')}</select></div>` : ''}</div>
    <div id="erro"></div>
    <div class="modal-actions"><button type="button" class="btn sec" data-fechar>Cancelar</button><button class="btn">Salvar</button></div></form>`, (m) => {
    $('#fp', m).onsubmit = async (e) => {
      e.preventDefault();
      try {
        const r = await api(p.id ? `/api/projetos/${p.id}` : '/api/projetos', { method: p.id ? 'PUT' : 'POST', body: Object.fromEntries(new FormData(e.target)) });
        fecharModal(); toast('Projeto salvo.');
        if (!p.id) location.hash = `#/projetos/${r.id}`; else render();
      } catch (err) { $('#erro', m).innerHTML = `<div class="err">${esc(err.message)}</div>`; }
    };
  });
}

async function verProjeto(v, id) {
  const p = await api(`/api/projetos/${id}`);
  const pct = p.tarefas_total ? Math.round((100 * p.tarefas_concluidas) / p.tarefas_total) : 0;
  v.innerHTML = `<div class="head"><div><a href="#/projetos" class="small">← Projetos</a><h1>${esc(p.nome)} <span class="b ${p.status === 'ativo' ? 'ok' : 'warn'}">${p.status}</span></h1>
      <div class="muted">${esc(p.descricao || '')}</div><div class="small muted">Líder: ${esc(p.lider_nome || p.lider_usuario || '—')} · Prazo final: ${dataBR(p.prazo)}</div></div>
    <div class="row" style="flex:0">${p.pode_editar ? `<button class="btn sec" id="editar">Editar projeto</button><a class="btn sec" href="#/reunioes?nova=1&projeto=${p.id}">+ Ata</a><button class="btn" id="nova">+ Tarefa</button>` : ''}</div></div>
    <div class="kpis">
      <div class="kpi"><div class="n">${pct}%</div><div class="l">Concluído</div></div>
      <div class="kpi"><div class="n">${p.tarefas_abertas}</div><div class="l">Tarefas abertas</div></div>
      <div class="kpi bad"><div class="n">${p.tarefas_atrasadas}</div><div class="l">Atrasadas</div></div>
      <div class="kpi"><div class="n">${p.reunioes}</div><div class="l">Reuniões</div></div>
      <div class="kpi"><div class="n" style="font-size:18px;padding-top:6px">${dataBR(p.proximo_prazo)}</div><div class="l">Próximo prazo</div></div>
    </div>
    <div class="card"><div class="head" style="margin-bottom:8px"><h2 style="margin:0">Cronograma (Gantt)</h2>${barraGantt()}</div>
      ${legendaGantt(false)}<div id="gantt-proj"></div></div>
    <div class="card"><h2>Tarefas</h2>${tabelaTarefas(p.tarefas_lista, { mostrarProjeto: false })}</div>
    <div class="grid g2">
      <div class="card"><h2>Definições tomadas</h2>${p.decisoes.length ? `<ul class="list-dec">${p.decisoes.map((d) => `<li>${esc(d.texto)} <span class="small muted">— <a href="#/reunioes/${d.reuniao_id}">${esc(d.titulo)}</a>, ${dataBR(d.data)}</span></li>`).join('')}</ul>` : '<div class="empty">Nenhuma definição registrada.</div>'}</div>
      <div>
        <div class="card"><h2>Reuniões / atas</h2>${p.reunioes_lista.map((r) => `<div class="result"><a href="#/reunioes/${r.id}">${esc(r.titulo)}</a> ${badgeStatusReuniao(r.status)}<div class="small muted">${dataBR(r.data)} · ${esc(r.plataforma || '')}</div><div class="small">${esc((r.resumo || '').slice(0, 180))}</div></div>`).join('') || '<div class="empty">Nenhuma reunião.</div>'}</div>
        <div class="card"><h2>Responsáveis</h2>${p.responsaveis.length ? `<table><tr><th>Nome</th><th>Abertas</th><th>Atrasadas</th><th>Total</th></tr>${p.responsaveis.map((r) => `<tr><td>${esc(r.nome)}</td><td>${r.abertas}</td><td>${r.atrasadas ? `<span class="b bad">${r.atrasadas}</span>` : 0}</td><td>${r.total}</td></tr>`).join('')}</table>` : '<div class="empty">—</div>'}</div>
      </div>
    </div>`;
  $('#editar')?.addEventListener('click', () => editarProjeto(p));
  $('#nova')?.addEventListener('click', () => editarTarefa(null, render, { projeto_id: p.id }));
  const desenhar = () => gantt($('#gantt-proj'), linhasTarefas(p.tarefas_lista), {
    zoom: G.zoom, aoClicar: (l) => (p.pode_editar ? editarTarefa(l.dados, render) : null),
    podeArrastar: (l) => !!l.dados?.pode_mudar_datas,
    aoMover: (l, novo) => moverNoGantt(l, novo, render),
  });
  ligarBarraGantt(v, desenhar);
  desenhar();
  ligarTabelaTarefas(v, render, p.tarefas_lista);
}

/* ================= Gantt ================= */
const G = { zoom: localStorage.getItem('gantt-zoom') || 'semana', concluidas: localStorage.getItem('gantt-concl') !== '0', recolhidos: new Set() };

function barraGantt() {
  return `<div class="gtoolbar">
    <div class="seg">${[['dia', 'Dias'], ['semana', 'Semanas'], ['mes', 'Meses']].map(([z, n]) => `<button data-zoom="${z}" class="${G.zoom === z ? 'on' : ''}">${n}</button>`).join('')}</div>
    <label style="display:flex;gap:6px;align-items:center;font-weight:400;margin:0;color:var(--text)"><input type="checkbox" id="g-concl" ${G.concluidas ? 'checked' : ''} style="width:auto"> Mostrar concluídas</label></div>`;
}
function ligarBarraGantt(el, desenhar) {
  $$('[data-zoom]', el).forEach((b) => (b.onclick = () => {
    G.zoom = b.dataset.zoom; localStorage.setItem('gantt-zoom', G.zoom);
    $$('[data-zoom]', el).forEach((x) => x.classList.toggle('on', x === b)); desenhar();
  }));
  $('#g-concl', el).onchange = (e) => { G.concluidas = e.target.checked; localStorage.setItem('gantt-concl', G.concluidas ? '1' : '0'); desenhar(); };
}

/** Pede (e valida) o motivo de uma mudança de datas. Resolve com o texto, ou null se cancelado. */
function pedirMotivo(titulo, descricao, obrigatorio) {
  return new Promise((resolve) => {
    let respondeu = false;
    const fim = (v) => { if (respondeu) return; respondeu = true; fecharModal(); resolve(v); };
    modal(`<h2>${esc(titulo)}</h2><p>${descricao}</p><form id="fm">
      <label>Motivo da mudança ${obrigatorio ? '(obrigatório pela regra da empresa)' : '(opcional — vai no aviso aos envolvidos)'}</label>
      <textarea name="motivo" ${obrigatorio ? 'required' : ''} maxlength="500" placeholder="Ex.: fornecedor atrasou a entrega"></textarea>
      <div class="modal-actions"><button type="button" class="btn sec" id="mc">Cancelar</button><button class="btn">Confirmar</button></div></form>`, (m) => {
      $('#fm', m).onsubmit = (e) => { e.preventDefault(); fim(e.target.motivo.value.trim()); };
      $('#mc', m).onclick = () => fim(null);
      $('textarea', m).focus();
    });
    const obs = new MutationObserver(() => { if ($('#modal').hidden) { obs.disconnect(); fim(null); } });
    obs.observe($('#modal'), { attributes: true, attributeFilter: ['hidden'] });
  });
}

const listaAvisados = (a) => (a?.length ? ` Avisados: ${a.join(', ')}.` : ' Ninguém precisou ser avisado.');

/** Salva o resultado de um arraste no Gantt. Retorna false para a barra voltar à posição original. */
async function moverNoGantt(l, novo, recarregar) {
  try {
    if (l.tipo === 'projeto') {
      const sinal = novo.dias > 0 ? `${novo.dias} dia(s) para frente` : `${-novo.dias} dia(s) para trás`;
      const motivo = await pedirMotivo(`Deslocar “${l.rotulo}”`, `Todas as tarefas em aberto deste projeto (e o prazo final) serão movidas <b>${sinal}</b>. Os envolvidos serão avisados.`, !!cfg().exigir_motivo);
      if (motivo === null) return false;
      const r = await api(`/api/projetos/${l.id}/deslocar`, { method: 'POST', body: { dias: novo.dias, motivo } });
      toast(`${r.tarefas} tarefa(s) deslocada(s).${listaAvisados(r.avisados)}`);
    } else {
      let motivo = '';
      if (cfg().exigir_motivo) {
        motivo = await pedirMotivo(`Alterar datas de “${l.rotulo}”`, `Início ${dataBR(l.inicio)} → <b>${dataBR(novo.inicio)}</b> · Prazo ${dataBR(l.fim)} → <b>${dataBR(novo.fim)}</b>`, true);
        if (motivo === null) return false;
      }
      const r = await api(`/api/tarefas/${l.id}`, { method: 'PUT', body: { inicio: novo.inicio, ...(l.fim ? { prazo: novo.fim } : {}), motivo } });
      const ajustado = (r.prazo && r.prazo !== novo.fim) || r.inicio !== novo.inicio ? ' (ajustado para dia útil)' : '';
      toast(`Datas salvas: ${dataBR(r.inicio)} → ${dataBR(r.prazo)}${ajustado}.${listaAvisados(r.avisados)}`);
    }
    recarregar();
    return true;
  } catch (e) {
    toast(e.message);
    return false;
  }
}

const inicioTarefa = (t) => t.inicio || (t.criado_em || '').slice(0, 10) || hojeISO();
function linhasTarefas(lista, { indent = false, grupo = null } = {}) {
  return lista
    .filter((t) => G.concluidas || !['concluida', 'cancelada'].includes(t.status))
    .slice().sort((a, b) => inicioTarefa(a).localeCompare(inicioTarefa(b)) || (a.prazo || '9').localeCompare(b.prazo || '9'))
    .map((t) => ({
      tipo: 'tarefa', id: t.id, grupo, indent, rotulo: t.titulo, sub: t.pessoa_nome || '', projeto: t.projeto || '',
      inicio: t.prazo && inicioTarefa(t) > t.prazo ? t.prazo : inicioTarefa(t), fim: t.prazo || null, status: statusGantt(t), dados: t,
    }));
}

rotas.cronograma = async (v) => {
  const [projetos, tarefas, pessoas] = await Promise.all([api('/api/projetos'), api('/api/tarefas'), api('/api/pessoas')]);
  v.innerHTML = `<div class="head"><div><h1>Cronograma (Gantt)</h1><div class="muted">Acompanhamento de prazos de todos os projetos que você pode ver</div></div></div>
    <div class="card">
      <div class="head" style="margin-bottom:8px">
        <div class="filters" style="margin:0">
          <select id="g-status"><option value="ativo">Projetos ativos</option><option value="">Todos os projetos</option><option value="concluido">Concluídos</option><option value="pausado">Pausados</option></select>
          ${projetos.some((p) => p.pode_deslocar) || tarefas.some((t) => t.pode_mudar_datas) ? '<span class="small muted">Arraste as barras para mudar datas</span>' : ''}
          <select id="g-pessoa"><option value="">Todos os responsáveis</option>${pessoas.map((p) => `<option value="${p.id}">${esc(p.nome)}</option>`).join('')}</select>
          <button class="btn sec sm" id="g-exp">Expandir tudo</button><button class="btn sec sm" id="g-rec">Recolher tudo</button>
        </div>${barraGantt()}</div>
      ${legendaGantt(true)}<div id="gantt-geral"></div></div>`;

  const desenhar = () => {
    const st = $('#g-status').value, pes = $('#g-pessoa').value;
    const linhas = [];
    const grupos = projetos.filter((p) => !st || p.status === st).map((p) => ({ p, ts: tarefas.filter((t) => t.projeto_id === p.id) }));
    const soltas = tarefas.filter((t) => !t.projeto_id);
    if (soltas.length && !st) grupos.push({ p: { id: 0, nome: 'Sem projeto', lider_nome: '' }, ts: soltas });
    for (const { p, ts } of grupos) {
      const filtradas = pes ? ts.filter((t) => String(t.pessoa_id) === pes) : ts;
      if (pes && !filtradas.length) continue;
      const validas = ts.filter((t) => t.status !== 'cancelada');
      const ini = [...validas.map(inicioTarefa), p.criado_em?.slice(0, 10)].filter(Boolean).sort()[0];
      const fim = [...validas.map((t) => t.prazo), p.prazo].filter(Boolean).sort().pop();
      const atrasadas = validas.filter((t) => statusGantt(t) === 'atrasada').length;
      linhas.push({
        tipo: 'projeto', id: p.id, grupo: 'p' + p.id, rotulo: p.nome, link: p.id ? `#/projetos/${p.id}` : '#/tarefas',
        sub: `${validas.length} tarefa(s)${atrasadas ? ` · ${atrasadas} atrasada(s)` : ''}${p.prazo ? ` · prazo ${dataBR(p.prazo)}` : ''}`,
        inicio: ini, fim: fim || null, progresso: validas.length ? validas.filter((t) => t.status === 'concluida').length / validas.length : 0,
      });
      linhas.push(...linhasTarefas(filtradas, { indent: true, grupo: 'p' + p.id }));
    }
    gantt($('#gantt-geral'), linhas, {
      zoom: G.zoom, recolhidos: G.recolhidos,
      aoAlternar: (g) => { G.recolhidos.has(g) ? G.recolhidos.delete(g) : G.recolhidos.add(g); desenhar(); },
      aoClicar: (l) => {
        if (l.tipo === 'projeto') location.hash = l.link;
        else if (temNivel('lider')) editarTarefa(l.dados, render);
      },
      podeArrastar: (l) => (l.tipo === 'projeto' ? !!projetos.find((p) => p.id === l.id)?.pode_deslocar : !!l.dados?.pode_mudar_datas),
      aoMover: (l, novo) => moverNoGantt(l, novo, render),
    });
  };
  ligarBarraGantt(v, desenhar);
  $('#g-status').value = G.fStatus ?? 'ativo'; $('#g-pessoa').value = G.fPessoa ?? '';
  $('#g-status').onchange = () => { G.fStatus = $('#g-status').value; desenhar(); };
  $('#g-pessoa').onchange = () => { G.fPessoa = $('#g-pessoa').value; desenhar(); };
  $('#g-exp').onclick = () => { G.recolhidos.clear(); desenhar(); };
  $('#g-rec').onclick = () => { projetos.forEach((p) => G.recolhidos.add('p' + p.id)); G.recolhidos.add('p0'); desenhar(); };
  desenhar();
};

/* ================= Reuniões / atas ================= */
rotas.reunioes = async (v, id) => {
  if (id) return verReuniao(v, Number(id));
  const q = new URLSearchParams(location.hash.split('?')[1] || '');
  const [lista, projetos] = await Promise.all([api('/api/reunioes'), api('/api/projetos')]);
  v.innerHTML = `<div class="head"><div><h1>Reuniões e atas</h1><div class="muted">${lista.length} reunião(ões)</div></div>
    ${temNivel('lider') ? '<button class="btn" id="nova">+ Nova ata a partir de gravação</button>' : ''}</div>
    <div class="card">${lista.length ? `<table><tr><th>Data</th><th>Reunião</th><th>Projeto</th><th>Tarefas</th><th>Status</th></tr>
      ${lista.map((r) => `<tr><td>${dataBR(r.data)}</td><td><a href="#/reunioes/${r.id}">${esc(r.titulo || 'Processando…')}</a><div class="small muted">${esc(r.palavras_chave || '')}</div></td><td>${esc(r.projeto || '—')}</td><td>${r.tarefas}</td><td>${badgeStatusReuniao(r.status)}</td></tr>`).join('')}</table>` : '<div class="empty">Nenhuma reunião registrada ainda.</div>'}</div>`;
  const abrir = () => novaReuniao(projetos.filter((p) => temNivel('gerente') || p.lider_id === S.usuario.id), q.get('projeto'));
  $('#nova')?.addEventListener('click', abrir);
  if (q.get('nova') && temNivel('lider')) abrir();
};

function novaReuniao(projetos, projetoPadrao) {
  modal(`<h2>Nova ata de reunião</h2>
    <div class="info">Envie a <b>transcrição</b> que o Teams (.vtt/.docx) ou o Google Meet (Google Docs → .docx/.txt) gera junto com a gravação. Arquivos de áudio/vídeo (.mp4, .m4a, .webm…) também são aceitos quando o transcritor estiver configurado no servidor.</div>
    <form id="fr">
      <label>Arquivo da reunião</label><input type="file" name="arquivo" accept=".vtt,.srt,.sbv,.txt,.md,.docx,.mp3,.mp4,.m4a,.wav,.webm,.ogg,.mkv,.mov">
      <label>…ou cole a transcrição</label><textarea name="texto" rows="4" placeholder="Nome: fala…"></textarea>
      <div class="row">
        <div><label>Título (opcional)</label><input name="titulo" placeholder="Gerado automaticamente"></div>
        <div><label>Data da reunião</label><input type="date" name="data" value="${hojeISO()}" required></div>
      </div>
      <div class="row">
        <div><label>Plataforma</label><select name="plataforma"><option>Microsoft Teams</option><option>Google Meet</option><option>Presencial</option><option>Outra</option></select></div>
        <div><label>Projeto</label><select name="projeto_id"><option value="">— sem projeto —</option>${projetos.map((p) => `<option value="${p.id}" ${p.id == projetoPadrao ? 'selected' : ''}>${esc(p.nome)}</option>`).join('')}</select></div>
      </div>
      <div id="erro"></div>
      <div class="modal-actions"><button type="button" class="btn sec" data-fechar>Cancelar</button><button class="btn" id="enviar">Gerar ata</button></div>
    </form>`, (m) => {
    $('#fr', m).onsubmit = async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      if (!fd.get('arquivo')?.size) fd.delete('arquivo');
      $('#enviar', m).disabled = true; $('#enviar', m).innerHTML = '<span class="spinner"></span> Enviando…';
      try { const r = await api('/api/reunioes', { method: 'POST', body: fd }); fecharModal(); location.hash = `#/reunioes/${r.id}`; }
      catch (err) { $('#erro', m).innerHTML = `<div class="err">${esc(err.message)}</div>`; $('#enviar', m).disabled = false; $('#enviar', m).textContent = 'Gerar ata'; }
    };
  });
}

async function verReuniao(v, id) {
  const r = await api(`/api/reunioes/${id}`);
  if (r.status === 'processando') {
    v.innerHTML = `<a href="#/reunioes" class="small">← Reuniões</a><div class="card" style="margin-top:12px"><span class="spinner"></span> Lendo a transcrição e montando a ata (definições, prazos e responsáveis)… isso pode levar alguns instantes.</div>`;
    setTimeout(() => { if (location.hash === `#/reunioes/${id}`) verReuniao(v, id); }, 3000);
    return;
  }
  const cab = `<a href="#/reunioes" class="small">← Reuniões</a>
    <div class="head"><div><h1>${esc(r.titulo || 'Reunião')}</h1>
      <div class="muted">${dataBR(r.data)} · ${esc(r.plataforma || '')} · ${r.projeto_id ? `<a href="#/projetos/${r.projeto_id}">${esc(r.projeto)}</a>` : 'sem projeto'} · ${badgeStatusReuniao(r.status)}</div>
      <div class="small muted">Arquivo: ${esc(r.arquivo_nome || '—')} ${r.modo_extracao ? `· Extração: ${esc(r.modo_extracao)}` : ''}</div></div>
      ${r.pode_editar && r.status !== 'confirmada' ? '<div class="row" style="flex:0"><button class="btn danger" id="excluir">Excluir</button></div>' : ''}</div>`;
  const transc = r.transcricao ? `<div class="card"><details><summary><b>Transcrição completa</b></summary><div class="transcricao" style="margin-top:10px">${esc(r.transcricao)}</div></details></div>` : '';

  if (r.status === 'erro') {
    v.innerHTML = cab + `<div class="err">${esc(r.erro)}</div>${r.transcricao && r.pode_editar ? '<button class="btn" id="repro" style="margin-top:12px">Tentar novamente</button>' : ''}` + transc;
  } else if (r.status === 'confirmada' || !r.pode_editar) {
    const a = r.ata || {};
    v.innerHTML = cab + `
      <div class="card"><h3>Resumo</h3><p>${esc(r.resumo || a.resumo || '')}</p>
        <div class="small muted">Participantes: ${esc(r.participantes || '—')}</div>
        <div class="chips" style="margin-top:8px">${(r.palavras_chave || '').split(',').filter((x) => x.trim()).map((k) => `<a class="b pri" href="#/pesquisa?q=${encodeURIComponent(k.trim())}">${esc(k.trim())}</a>`).join('')}</div></div>
      <div class="card"><h3>Definições</h3>${(r.decisoes.length ? r.decisoes.map((d) => d.texto) : a.decisoes || []).map((d) => `<li>${esc(d)}</li>`).join('') ? `<ul class="list-dec">${(r.decisoes.length ? r.decisoes.map((d) => d.texto) : a.decisoes || []).map((d) => `<li>${esc(d)}</li>`).join('')}</ul>` : '<div class="muted">Nenhuma.</div>'}</div>
      <div class="card"><h3>Tarefas, prazos e responsáveis</h3>${r.status === 'confirmada' ? tabelaTarefas(r.tarefas, { mostrarProjeto: false }) : '<div class="muted">A ata ainda está em revisão.</div>'}</div>
      ${r.status === 'confirmada' ? '<button class="btn sec" id="imprimir">Imprimir / salvar PDF</button>' : ''}` + transc;
    ligarTabelaTarefas(v, render, r.tarefas);
    $('#imprimir')?.addEventListener('click', () => imprimirAta(r));
  } else {
    await editorAta(v, r, cab, transc);
  }
  $('#excluir')?.addEventListener('click', async () => {
    if (!confirm('Excluir esta reunião e sua ata?')) return;
    await api(`/api/reunioes/${r.id}`, { method: 'DELETE' }); location.hash = '#/reunioes';
  });
  $('#repro')?.addEventListener('click', async () => { await api(`/api/reunioes/${r.id}/reprocessar`, { method: 'POST' }); render(); });
}

async function editorAta(v, r, cab, transc) {
  const [pessoas, projetos] = await Promise.all([api('/api/pessoas'), api('/api/projetos')]);
  const a = r.ata || { titulo: r.titulo, resumo: '', participantes: [], decisoes: [], tarefas: [], palavras_chave: [] };
  const opPessoas = (sel, nome) => `<option value="">${nome ? `➕ Cadastrar "${esc(nome)}"` : '— sem responsável —'}</option>` +
    pessoas.filter((p) => p.ativo).map((p) => `<option value="${p.id}" ${p.id == sel ? 'selected' : ''}>${esc(p.nome)}</option>`).join('');
  const linhaTarefa = (t, i) => `<div class="ata-task" data-i="${i}">
      <div><input data-k="titulo" value="${esc(t.titulo)}" placeholder="Tarefa"><textarea data-k="descricao" placeholder="Detalhes" style="margin-top:6px">${esc(t.descricao)}</textarea></div>
      <div><select data-k="pessoa_id">${opPessoas(t.pessoa_id, t.responsavel)}</select><div class="small muted" style="margin-top:4px">${t.responsavel ? `Citado: ${esc(t.responsavel)}` : 'Responsável não citado'}</div></div>
      <input type="date" data-k="prazo" value="${esc(t.prazo)}">
      <select data-k="prioridade">${['baixa', 'media', 'alta'].map((p) => `<option value="${p}" ${p === t.prioridade ? 'selected' : ''}>${p === 'media' ? 'média' : p}</option>`).join('')}</select>
      <button class="btn danger sm" data-rm="${i}" title="Remover">✕</button></div>`;

  v.innerHTML = cab + `
    <div class="note">Revise a ata gerada. Ao confirmar, as definições e tarefas são gravadas e cada responsável recebe suas tarefas e prazos${S.email ? ' por e-mail' : ' (sem SMTP configurado, o disparo fica registrado em Notificações)'}.</div>
    <div class="card">
      <div class="row"><div><label>Título</label><input id="a-titulo" value="${esc(r.titulo || a.titulo)}"></div>
        <div><label>Data</label><input type="date" id="a-data" value="${esc(r.data)}"></div>
        <div><label>Projeto</label><select id="a-projeto"><option value="">— sem projeto —</option>${projetos.map((p) => `<option value="${p.id}" ${p.id == r.projeto_id ? 'selected' : ''}>${esc(p.nome)}</option>`).join('')}</select></div></div>
      <label>Resumo do que foi definido</label><textarea id="a-resumo" rows="4">${esc(a.resumo)}</textarea>
      <div class="row"><div><label>Participantes (separados por vírgula)</label><input id="a-part" value="${esc(a.participantes.join(', '))}"></div>
        <div><label>Palavras-chave</label><input id="a-kw" value="${esc(a.palavras_chave.join(', '))}"></div></div>
    </div>
    <div class="card"><h3>Definições</h3><div id="decs">${a.decisoes.map((d) => `<div class="decisao"><input value="${esc(d)}"><button class="btn danger sm" data-rmd>✕</button></div>`).join('')}</div>
      <button class="btn sec sm" id="add-dec">+ Definição</button></div>
    <div class="card"><h3>Tarefas, prazos e responsáveis</h3><div id="tars">${a.tarefas.map(linhaTarefa).join('')}</div>
      <button class="btn sec sm" id="add-tar">+ Tarefa</button></div>
    <div class="row" style="justify-content:flex-end">
      <label style="display:flex;gap:6px;align-items:center;font-weight:400;flex:0 0 auto;margin:0"><input type="checkbox" id="disparar" checked style="width:auto"> Disparar tarefas aos responsáveis</label>
      <button class="btn sec" id="salvar" style="flex:0">Salvar rascunho</button>
      <button class="btn sec" id="repro" style="flex:0">Gerar novamente</button>
      <button class="btn" id="confirmar" style="flex:0">Confirmar ata</button></div>` + transc;

  const coletar = () => ({
    titulo: $('#a-titulo').value, resumo: $('#a-resumo').value,
    participantes: $('#a-part').value.split(',').map((s) => s.trim()).filter(Boolean),
    palavras_chave: $('#a-kw').value.split(',').map((s) => s.trim()).filter(Boolean),
    decisoes: $$('#decs input').map((i) => i.value.trim()).filter(Boolean),
    tarefas: $$('#tars .ata-task').map((el) => {
      const orig = a.tarefas[el.dataset.i] || {};
      const g = (k) => $(`[data-k=${k}]`, el).value;
      const pessoa_id = g('pessoa_id') ? Number(g('pessoa_id')) : null;
      return { titulo: g('titulo'), descricao: g('descricao'), prazo: g('prazo'), prioridade: g('prioridade'), pessoa_id, responsavel: orig.responsavel || '', criar_pessoa: !pessoa_id && !!orig.responsavel };
    }).filter((t) => t.titulo.trim()),
  });
  const ligar = () => {
    $$('[data-rmd]').forEach((b) => (b.onclick = () => b.parentElement.remove()));
    $$('[data-rm]').forEach((b) => (b.onclick = () => b.closest('.ata-task').remove()));
  };
  ligar();
  $('#add-dec').onclick = () => { $('#decs').insertAdjacentHTML('beforeend', '<div class="decisao"><input placeholder="Nova definição"><button class="btn danger sm" data-rmd>✕</button></div>'); ligar(); };
  $('#add-tar').onclick = () => { const t = { titulo: '', descricao: '', responsavel: '', prazo: '', prioridade: 'media' }; a.tarefas.push(t); $('#tars').insertAdjacentHTML('beforeend', linhaTarefa(t, a.tarefas.length - 1)); ligar(); };
  const salvar = () => api(`/api/reunioes/${r.id}`, { method: 'PUT', body: { titulo: $('#a-titulo').value, data: $('#a-data').value, projeto_id: $('#a-projeto').value || null, ata: coletar() } });
  $('#salvar').onclick = async () => { try { await salvar(); toast('Rascunho salvo.'); } catch (e) { toast(e.message); } };
  $('#repro').onclick = async () => { if (confirm('Gerar a ata novamente a partir da transcrição? As edições serão perdidas.')) { await api(`/api/reunioes/${r.id}/reprocessar`, { method: 'POST' }); render(); } };
  $('#confirmar').onclick = async () => {
    const ata = coletar();
    const semResp = ata.tarefas.filter((t) => !t.pessoa_id && !t.criar_pessoa).length;
    const novos = ata.tarefas.filter((t) => t.criar_pessoa).map((t) => t.responsavel);
    const msg = `Confirmar a ata com ${ata.decisoes.length} definição(ões) e ${ata.tarefas.length} tarefa(s)?` +
      (novos.length ? `\n\nSerão cadastrados como responsáveis: ${[...new Set(novos)].join(', ')} (cadastre o e-mail depois em Responsáveis).` : '') +
      (semResp ? `\n\n${semResp} tarefa(s) ficarão sem responsável.` : '');
    if (!confirm(msg)) return;
    try {
      await salvar();
      const res = await api(`/api/reunioes/${r.id}/confirmar`, { method: 'POST', body: { ata, disparar: $('#disparar').checked } });
      const env = res.envios.map((e) => `${e.pessoa}: ${e.status}`).join(' · ');
      toast(`Ata confirmada. ${env ? 'Disparos → ' + env : ''}`);
      render();
    } catch (e) { toast(e.message); }
  };
}

function imprimirAta(r) {
  const w = window.open('', '_blank');
  const linhas = r.tarefas.map((t) => `<tr><td>${esc(t.titulo)}</td><td>${esc(t.pessoa_nome || '—')}</td><td>${dataBR(t.prazo)}</td></tr>`).join('');
  w.document.write(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>Ata - ${esc(r.titulo)}</title>
    <style>body{font-family:system-ui;max-width:780px;margin:30px auto;color:#111}table{width:100%;border-collapse:collapse}td,th{border:1px solid #ccc;padding:6px;text-align:left}h1{font-size:20px}</style></head><body>
    <h1>Ata de reunião — ${esc(r.titulo)}</h1><p><b>Data:</b> ${dataBR(r.data)} · <b>Plataforma:</b> ${esc(r.plataforma || '')} · <b>Projeto:</b> ${esc(r.projeto || '—')}</p>
    <p><b>Participantes:</b> ${esc(r.participantes || '')}</p><h2>Resumo</h2><p>${esc(r.resumo)}</p>
    <h2>Definições</h2><ul>${r.decisoes.map((d) => `<li>${esc(d.texto)}</li>`).join('')}</ul>
    <h2>Tarefas, responsáveis e prazos</h2><table><tr><th>Tarefa</th><th>Responsável</th><th>Prazo</th></tr>${linhas}</table>
    <script>window.print()<\/script></body></html>`);
  w.document.close();
}

/* ================= Responsáveis ================= */
rotas.responsaveis = async (v) => {
  const [lista, usuarios] = await Promise.all([api('/api/pessoas'), temNivel('gerente') ? api('/api/usuarios-basico') : []]);
  v.innerHTML = `<div class="head"><div><h1>Responsáveis</h1><div class="muted">Pessoas que recebem tarefas e prazos</div></div>
    ${temNivel('lider') ? '<button class="btn" id="novo">+ Novo responsável</button>' : ''}</div>
    <div class="card"><table><tr><th>Nome</th>${temNivel('lider') ? '<th>E-mail</th>' : ''}<th>Área</th><th>Usuário vinculado</th><th>Abertas</th><th>Atrasadas</th><th></th></tr>
    ${lista.map((p) => `<tr class="${p.ativo ? '' : 'done'}"><td><a href="#/tarefas?situacao=&pessoa_id=${p.id}">${esc(p.nome)}</a></td>${temNivel('lider') ? `<td>${esc(p.email || '—')}${!p.email ? ' <span class="b warn">sem e-mail</span>' : ''}</td>` : ''}
      <td>${esc(p.area || '—')}</td><td>${esc(p.usuario || '—')}</td><td>${p.abertas}</td><td>${p.atrasadas ? `<span class="b bad">${p.atrasadas}</span>` : 0}</td>
      <td>${temNivel('lider') ? `<button class="btn sec sm" data-ed="${p.id}">Editar</button>` : ''}</td></tr>`).join('')}</table></div>`;
  const editar = (p) => {
    p = p || { nome: '', email: '', area: '', ativo: 1 };
    modal(`<h2>${p.id ? 'Editar' : 'Novo'} responsável</h2><form id="fpe">
      <label>Nome</label><input name="nome" required value="${esc(p.nome)}">
      <label>E-mail</label><input name="email" type="email" value="${esc(p.email || '')}">
      <label>Área / equipe</label><input name="area" value="${esc(p.area || '')}">
      ${temNivel('gerente') ? `<label>Usuário do sistema vinculado</label><select name="usuario_id"><option value="">—</option>${usuarios.map((u) => `<option value="${u.id}" ${u.id == p.usuario_id ? 'selected' : ''}>${esc(u.nome || u.usuario)} (${esc(u.usuario)})</option>`).join('')}</select>` : ''}
      ${p.id ? `<label style="display:flex;gap:6px;align-items:center;font-weight:400"><input type="checkbox" name="ativo" ${p.ativo ? 'checked' : ''} style="width:auto"> Ativo</label>` : ''}
      <div id="erro"></div><div class="modal-actions"><button type="button" class="btn sec" data-fechar>Cancelar</button><button class="btn">Salvar</button></div></form>`, (m) => {
      $('#fpe', m).onsubmit = async (e) => {
        e.preventDefault();
        const d = Object.fromEntries(new FormData(e.target)); d.ativo = p.id ? !!d.ativo : true;
        if (d.usuario_id === '') d.usuario_id = null;
        try { await api(p.id ? `/api/pessoas/${p.id}` : '/api/pessoas', { method: p.id ? 'PUT' : 'POST', body: d }); fecharModal(); render(); }
        catch (err) { $('#erro', m).innerHTML = `<div class="err">${esc(err.message)}</div>`; }
      };
    });
  };
  $('#novo')?.addEventListener('click', () => editar());
  $$('[data-ed]').forEach((b) => (b.onclick = () => editar(lista.find((p) => p.id == b.dataset.ed))));
};

/* ================= Pesquisa ================= */
rotas.pesquisa = async (v) => {
  const q = decodeURIComponent(location.hash.split('q=')[1] || '').trim();
  if (q.length < 2) { v.innerHTML = '<div class="empty card">Digite ao menos 2 caracteres na busca acima.</div>'; return; }
  const r = await api('/api/pesquisa?q=' + encodeURIComponent(q));
  const re = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
  const hl = (s) => esc(s).replace(re, (m) => `<mark>${m}</mark>`);
  const total = r.projetos.length + r.reunioes.length + r.decisoes.length + r.tarefas.length;
  v.innerHTML = `<div class="head"><div><h1>Pesquisa: “${esc(q)}”</h1><div class="muted">${total} resultado(s)</div></div></div>
    ${r.projetos.length ? `<div class="card"><h3>Projetos</h3>${r.projetos.map((p) => `<div class="result"><a href="#/projetos/${p.id}">${hl(p.nome)}</a> <span class="b">${p.status}</span><div class="small">${hl(p.descricao || '')}</div></div>`).join('')}</div>` : ''}
    ${r.decisoes.length ? `<div class="card"><h3>Definições</h3>${r.decisoes.map((d) => `<div class="result">${hl(d.texto)}<div class="small muted"><a href="#/reunioes/${d.reuniao_id}">${esc(d.titulo)}</a> · ${dataBR(d.data)} · ${esc(d.projeto || 'sem projeto')}</div></div>`).join('')}</div>` : ''}
    ${r.tarefas.length ? `<div class="card"><h3>Tarefas</h3>${r.tarefas.map((t) => `<div class="result">${hl(t.titulo)} <span class="b">${statusTarefa[t.status]}</span><div class="small muted">${hl(t.pessoa_nome || 'sem responsável')} · prazo ${badgePrazo(t)} · ${t.projeto_id ? `<a href="#/projetos/${t.projeto_id}">${esc(t.projeto)}</a>` : 'sem projeto'}</div></div>`).join('')}</div>` : ''}
    ${r.reunioes.length ? `<div class="card"><h3>Reuniões e atas</h3>${r.reunioes.map((x) => `<div class="result"><a href="#/reunioes/${x.id}">${hl(x.titulo)}</a> <span class="small muted">${dataBR(x.data)} · ${esc(x.projeto || 'sem projeto')}${x.na_transcricao ? ' · encontrado na transcrição' : ''}</span><div class="small">${hl(x.trecho)}</div></div>`).join('')}</div>` : ''}
    ${total ? '' : '<div class="empty card">Nada encontrado.</div>'}`;
};

/* ================= Notificações ================= */
rotas.notificacoes = async (v) => {
  const lista = await api('/api/notificacoes');
  v.innerHTML = `<div class="head"><div><h1>Notificações</h1><div class="muted">Disparos de tarefas e lembretes de prazo ${S.email ? '(enviados por e-mail)' : '— SMTP não configurado: os disparos ficam registrados aqui'}</div></div>
    ${temNivel('gerente') ? '<button class="btn sec" id="lembrar">Verificar prazos agora</button>' : ''}</div>
    <div class="card">${lista.length ? `<table><tr><th>Quando</th><th>Para</th><th>Assunto</th><th>Status</th></tr>
    ${lista.map((n) => `<tr><td class="small">${esc(n.criado_em)}</td><td>${esc(n.pessoa_nome || '')}<div class="small muted">${esc(n.destino || 'sem e-mail')}</div></td>
      <td><details><summary>${esc(n.assunto)}</summary><div class="transcricao" style="margin-top:6px">${esc(n.corpo)}</div></details></td>
      <td><span class="b ${n.status === 'enviada' ? 'ok' : n.status === 'erro' ? 'bad' : 'warn'}">${n.status}</span>${n.erro ? `<div class="small muted">${esc(n.erro)}</div>` : ''}</td></tr>`).join('')}</table>` : '<div class="empty">Nenhuma notificação.</div>'}</div>`;
  $('#lembrar')?.addEventListener('click', async () => { const r = await api('/api/lembretes/executar', { method: 'POST' }); toast(`${r.enviados} lembrete(s) disparado(s).`); render(); });
};

/* ================= Conta e Admin ================= */
rotas.conta = async (v) => { v.innerHTML = `<h1 style="margin-bottom:16px">Minha conta</h1>${formSenha(false)}`; ligarFormSenha(false); };

rotas.admin = async (v) => {
  if (!temNivel('admin')) { v.innerHTML = '<div class="err">Acesso restrito ao administrador.</div>'; return; }
  const [us, log] = await Promise.all([api('/api/admin/usuarios'), api('/api/admin/log')]);
  v.innerHTML = `<div class="head"><div><h1>Administração de usuários</h1><div class="muted">${esc(S.empresa?.nome)} · Níveis: Administrador › Gerente › Líder › Usuário</div></div>
      <div class="row" style="flex:0"><a class="btn sec" href="#/empresa">Código de convite e regras</a><button class="btn" id="novo-u">+ Novo usuário</button></div></div>
    <div class="card"><table><tr><th>Usuário</th><th>Nome</th><th>Nível</th><th>Status</th><th>Criado em</th><th>Último acesso</th><th></th></tr>
    ${us.map((u) => `<tr class="${u.ativo ? '' : 'done'}"><td><b>${esc(u.usuario)}</b>${u.trocar_senha ? ' <span class="b warn">trocar senha</span>' : ''}</td><td>${esc(u.nome || '')}<div class="small muted">${esc(u.email || '')}</div></td>
      <td><select class="inline-select" data-nivel="${u.id}">${NIVEIS.slice().reverse().map((n) => `<option value="${n}" ${n === u.nivel ? 'selected' : ''}>${NOME_NIVEL[n]}</option>`).join('')}</select></td>
      <td><span class="b ${u.ativo ? 'ok' : 'bad'}">${u.ativo ? 'ativo' : 'inativo'}</span></td>
      <td class="small">${esc(u.criado_em)}</td><td class="small">${esc(u.ultimo_acesso || '—')}</td>
      <td style="white-space:nowrap"><button class="btn sec sm" data-senha="${u.id}" data-nome="${esc(u.usuario)}">Redefinir senha</button>
        <button class="btn ${u.ativo ? 'danger' : 'sec'} sm" data-ativo="${u.id}" data-v="${u.ativo ? 0 : 1}">${u.ativo ? 'Desativar' : 'Ativar'}</button></td></tr>`).join('')}</table></div>
    <div class="card"><h2>Registro de ações administrativas</h2>${log.length ? `<table><tr><th>Quando</th><th>Admin</th><th>Ação</th><th>Alvo</th><th>Detalhe</th></tr>
      ${log.map((l) => `<tr><td class="small">${esc(l.criado_em)}</td><td>${esc(l.admin || 'linha de comando')}</td><td>${esc(l.acao)}</td><td>${esc(l.alvo || '')}</td><td>${esc(l.detalhe || '')}</td></tr>`).join('')}</table>` : '<div class="empty">Sem registros.</div>'}</div>`;
  const put = async (id, body) => { try { await api(`/api/admin/usuarios/${id}`, { method: 'PUT', body }); toast('Usuário atualizado.'); } catch (e) { toast(e.message); } render(); };
  $$('[data-nivel]').forEach((s) => (s.onchange = () => put(s.dataset.nivel, { nivel: s.value })));
  $$('[data-ativo]').forEach((b) => (b.onclick = () => put(b.dataset.ativo, { ativo: b.dataset.v === '1' })));
  $$('[data-senha]').forEach((b) => (b.onclick = () => modal(`<h2>Redefinir senha de ${b.dataset.nome}</h2><form id="fs">
      <label>Nova senha (mín. 8)</label><input name="senha" type="password" minlength="8" required autocomplete="new-password">
      <label style="display:flex;gap:6px;align-items:center;font-weight:400"><input type="checkbox" name="trocar" checked style="width:auto"> Exigir troca no próximo login</label>
      <div id="erro"></div><div class="modal-actions"><button type="button" class="btn sec" data-fechar>Cancelar</button><button class="btn">Redefinir</button></div></form>`, (m) => {
    $('#fs', m).onsubmit = async (e) => {
      e.preventDefault(); const d = Object.fromEntries(new FormData(e.target));
      try { await api(`/api/admin/usuarios/${b.dataset.senha}/senha`, { method: 'POST', body: { senha: d.senha, trocar: !!d.trocar } }); fecharModal(); toast('Senha redefinida.'); render(); }
      catch (err) { $('#erro', m).innerHTML = `<div class="err">${esc(err.message)}</div>`; }
    };
  })));
  $('#novo-u').onclick = () => modal(`<h2>Novo usuário em ${esc(S.empresa?.nome)}</h2><form id="fu">
      <div class="row"><div><label>Usuário</label><input name="usuario" required autocomplete="off"></div><div><label>Nível</label><select name="nivel">${NIVEIS.slice().reverse().map((n) => `<option value="${n}" ${n === 'usuario' ? 'selected' : ''}>${NOME_NIVEL[n]}</option>`).join('')}</select></div></div>
      <label>Nome</label><input name="nome" required>
      <label>E-mail</label><input name="email" type="email">
      <label>Senha provisória (mín. 8 — a pessoa troca no primeiro acesso)</label><input name="senha" type="password" minlength="8" required autocomplete="new-password">
      <div id="erro"></div><div class="modal-actions"><button type="button" class="btn sec" data-fechar>Cancelar</button><button class="btn">Criar</button></div></form>`, (m) => {
    $('#fu', m).onsubmit = async (e) => {
      e.preventDefault();
      try { await api('/api/admin/usuarios', { method: 'POST', body: Object.fromEntries(new FormData(e.target)) }); fecharModal(); toast('Usuário criado.'); render(); }
      catch (err) { $('#erro', m).innerHTML = `<div class="err">${esc(err.message)}</div>`; }
    };
  });
};

/* ================= Configurações da empresa ================= */
rotas.empresa = async (v) => {
  if (!temNivel('gerente')) { v.innerHTML = '<div class="err">Acesso restrito.</div>'; return; }
  const e = await api('/api/empresa');
  const c = e.config, admin = temNivel('admin');
  const chk = (k, txt) => `<label class="opt"><input type="checkbox" name="${k}" ${c[k] ? 'checked' : ''}> ${txt}</label>`;
  const sel = (k, ops) => `<select name="${k}">${ops.map(([val, txt]) => `<option value="${val}" ${String(c[k]) === String(val) ? 'selected' : ''}>${txt}</option>`).join('')}</select>`;
  v.innerHTML = `<div class="head"><div><h1>${admin ? 'Configurações da empresa' : 'Regras de prazos'}</h1><div class="muted">${esc(e.nome)} — estas regras valem só para a sua empresa</div></div></div>
  <form id="fcfg">
    ${admin ? `<div class="card"><h2>Empresa</h2>
      <div class="row"><div><label>Nome</label><input name="nome" value="${esc(e.nome)}" required></div><div><label>CNPJ</label><input name="cnpj" value="${esc(e.cnpj || '')}"></div></div>
      <label>Código de convite (a equipe usa em "Criar conta na minha empresa")</label>
      <div class="row"><div><input value="${esc(e.codigo)}" readonly id="codigo" style="font-family:monospace;font-size:16px;letter-spacing:2px"></div><div style="flex:0"><button type="button" class="btn sec" id="novo-codigo">Gerar novo código</button></div></div>
    </div>` : ''}
    <div class="card"><h2>Prazos e lembretes</h2>
      ${chk('lembretes_ativos', 'Enviar lembretes automáticos de prazo')}
      <div class="row">
        <div><label>Avisar quantos dias antes do prazo</label><input type="number" name="lembrete_dias_antes" min="0" max="90" value="${c.lembrete_dias_antes}"></div>
        <div><label>Tarefas atrasadas</label>${sel('lembrete_atrasadas', [['diario', 'Lembrar todo dia'], ['uma_vez', 'Lembrar uma vez'], ['nunca', 'Não lembrar']])}</div>
        <div><label>Prazo padrão para tarefa sem prazo (dias, 0 = sem prazo)</label><input type="number" name="prazo_padrao_dias" min="0" max="90" value="${c.prazo_padrao_dias}"></div>
      </div>
      ${chk('dias_uteis', 'Usar só dias úteis (início no fim de semana vai para segunda; prazo volta para sexta)')}
    </div>
    <div class="card"><h2>Mudança de datas (inclusive arrastando no Gantt)</h2>
      <div class="row"><div><label>Quem pode mudar datas</label>${sel('nivel_alterar_datas', [['usuario', 'Responsável pela tarefa e gestores do projeto'], ['lider', 'Líderes (dos seus projetos) e acima'], ['gerente', 'Somente gerentes e administradores'], ['admin', 'Somente administradores']])}</div></div>
      ${chk('exigir_motivo', 'Exigir motivo ao mudar datas (vai no aviso e fica no histórico)')}
      <label>Ao mudar datas, avisar:</label>
      ${chk('notificar_responsavel', 'O responsável pela tarefa')}
      ${chk('notificar_lider', 'O líder do projeto')}
      ${chk('notificar_gerentes', 'Gerentes e administradores da empresa')}
      <div class="small muted">Quem fez a mudança não recebe o próprio aviso.</div>
    </div>
    ${admin ? `<div class="card"><h2>Usuários e acesso</h2>
      ${chk('autocadastro', 'Permitir que a equipe crie a própria conta com o código de convite (sempre entra como Usuário)')}
      <div class="row">
        <div><label>Restringir autocadastro ao domínio de e-mail (vazio = qualquer)</label><input name="dominio_email" value="${esc(c.dominio_email)}" placeholder="suaempresa.com.br"></div>
        <div><label>Encerrar sessão após inatividade (horas)</label><input type="number" name="sessao_horas" min="1" max="72" value="${c.sessao_horas}"></div>
      </div></div>` : ''}
    <div id="erro"></div>
    <button class="btn">Salvar configurações</button>
  </form>`;
  $('#novo-codigo')?.addEventListener('click', async () => {
    if (!confirm('Gerar um novo código? O código atual deixa de funcionar para novos cadastros.')) return;
    const r = await api('/api/empresa/codigo', { method: 'POST' }); $('#codigo').value = r.codigo; toast('Novo código gerado.');
  });
  $('#fcfg').onsubmit = async (ev) => {
    ev.preventDefault();
    const f = ev.target, config = {};
    for (const k of Object.keys(c)) {
      const el = f.elements[k];
      if (!el) continue;
      config[k] = el.type === 'checkbox' ? el.checked : el.type === 'number' ? Number(el.value) : el.value;
    }
    try {
      await api('/api/empresa', { method: 'PUT', body: { config, nome: f.elements.nome?.value, cnpj: f.elements.cnpj?.value } });
      toast('Configurações salvas.');
      await iniciar();
    } catch (err) { $('#erro').innerHTML = `<div class="err">${esc(err.message)}</div>`; }
  };
};

/* ================= Plataforma: empresas ================= */
rotas.plataforma = async (v) => {
  if (!S.usuario.plataforma) { v.innerHTML = '<div class="err">Acesso restrito.</div>'; return; }
  const lista = await api('/api/plataforma/empresas');
  const st = { pendente: 'warn', ativa: 'ok', suspensa: 'bad' };
  v.innerHTML = `<div class="head"><div><h1>Empresas</h1><div class="muted">${lista.length} empresa(s) · ${lista.filter((e) => e.status === 'pendente').length} aguardando aprovação</div></div>
    <button class="btn" id="nova-emp">+ Cadastrar empresa</button></div>
    <div class="info">Cada empresa tem seus próprios usuários, projetos, atas, tarefas e regras. O administrador da plataforma não vê os dados das empresas — só gerencia o acesso delas.</div>
    <div class="card">${lista.length ? `<table><tr><th>Empresa</th><th>Status</th><th>Solicitante</th><th>Usuários</th><th>Projetos</th><th>Criada em</th><th></th></tr>
    ${lista.map((e) => `<tr><td><b>${esc(e.nome)}</b><div class="small muted">${esc(e.cnpj || '')} · código ${esc(e.codigo)}</div></td>
      <td><span class="b ${st[e.status]}">${e.status}</span></td>
      <td>${esc(e.solicitante_nome || '—')}<div class="small muted">${esc(e.solicitante_email || '')}</div></td>
      <td>${e.usuarios}${e.admins ? '' : ' <span class="b warn">sem admin</span>'}</td><td>${e.projetos}</td><td class="small">${esc(e.criado_em)}</td>
      <td style="white-space:nowrap">
        ${e.status !== 'ativa' ? `<button class="btn sm" data-st="ativa" data-id="${e.id}">${e.status === 'pendente' ? 'Aprovar' : 'Reativar'}</button>` : `<button class="btn danger sm" data-st="suspensa" data-id="${e.id}">Suspender</button>`}
        <button class="btn sec sm" data-us="${e.id}" data-nome="${esc(e.nome)}">Usuários</button></td></tr>`).join('')}</table>` : '<div class="empty">Nenhuma empresa cadastrada.</div>'}</div>`;
  $$('[data-st]').forEach((b) => (b.onclick = async () => {
    const msg = b.dataset.st === 'suspensa' ? 'Suspender a empresa? Todos os usuários dela perdem o acesso até ser reativada.' : 'Ativar esta empresa? Se for uma solicitação, o solicitante vira administrador dela.';
    if (!confirm(msg)) return;
    try { await api(`/api/plataforma/empresas/${b.dataset.id}`, { method: 'PUT', body: { status: b.dataset.st } }); toast('Empresa atualizada.'); render(); } catch (e) { toast(e.message); }
  }));
  $$('[data-us]').forEach((b) => (b.onclick = async () => {
    const us = await api(`/api/plataforma/empresas/${b.dataset.us}/usuarios`);
    modal(`<h2>Usuários de ${b.dataset.nome}</h2><table><tr><th>Usuário</th><th>Nível</th><th></th></tr>
      ${us.map((u) => `<tr class="${u.ativo ? '' : 'done'}"><td><b>${esc(u.usuario)}</b><div class="small muted">${esc(u.nome || '')}</div></td>
        <td><select class="inline-select" data-pn="${u.id}">${NIVEIS.slice().reverse().map((n) => `<option value="${n}" ${n === u.nivel ? 'selected' : ''}>${NOME_NIVEL[n]}</option>`).join('')}</select></td>
        <td><button class="btn sec sm" data-ps="${u.id}" data-nome="${esc(u.usuario)}">Redefinir senha</button></td></tr>`).join('')}</table>
      <div class="modal-actions"><button class="btn sec" data-fechar>Fechar</button></div>`, (m) => {
      $$('[data-pn]', m).forEach((s) => (s.onchange = async () => {
        try { await api(`/api/plataforma/usuarios/${s.dataset.pn}`, { method: 'POST', body: { nivel: s.value } }); toast('Nível alterado.'); } catch (e) { toast(e.message); }
      }));
      $$('[data-ps]', m).forEach((x) => (x.onclick = async () => {
        const senha = prompt(`Nova senha provisória para ${x.dataset.nome} (mín. 8 caracteres; troca obrigatória no próximo login):`);
        if (!senha) return;
        try { await api(`/api/plataforma/usuarios/${x.dataset.ps}`, { method: 'POST', body: { senha } }); toast('Senha redefinida.'); } catch (e) { toast(e.message); }
      }));
    });
  }));
  $('#nova-emp').onclick = () => modal(`<h2>Cadastrar empresa</h2><form id="fe">
      <div class="row"><div><label>Nome da empresa</label><input name="nome" required></div><div><label>CNPJ</label><input name="cnpj"></div></div>
      <h3 style="margin-top:16px">Administrador da empresa</h3>
      <div class="row"><div><label>Usuário</label><input name="admin_usuario" required autocomplete="off"></div><div><label>Nome</label><input name="admin_nome"></div></div>
      <label>E-mail</label><input name="admin_email" type="email">
      <label>Senha provisória (troca obrigatória no primeiro acesso)</label><input name="admin_senha" type="password" minlength="8" required autocomplete="new-password">
      <div id="erro"></div><div class="modal-actions"><button type="button" class="btn sec" data-fechar>Cancelar</button><button class="btn">Cadastrar</button></div></form>`, (m) => {
    $('#fe', m).onsubmit = async (e) => {
      e.preventDefault();
      try { await api('/api/plataforma/empresas', { method: 'POST', body: Object.fromEntries(new FormData(e.target)) }); fecharModal(); toast('Empresa cadastrada.'); render(); }
      catch (err) { $('#erro', m).innerHTML = `<div class="err">${esc(err.message)}</div>`; }
    };
  });
};

iniciar();
