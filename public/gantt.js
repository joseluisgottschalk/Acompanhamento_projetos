/* Gráfico de Gantt (HTML + CSS, sem dependências).
 * linhas: [{ tipo: 'projeto'|'tarefa', id, grupo, rotulo, sub, inicio, fim, status, progresso, link, dados }]
 * status da tarefa: pendente | andamento | concluida | atrasada | cancelada
 */
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const DIA = 864e5;
const PX_DIA = { dia: 30, semana: 14, mes: 4 };
const MESES = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
export const NOME_STATUS = { pendente: 'Pendente', andamento: 'Em andamento', concluida: 'Concluída', atrasada: 'Atrasada', cancelada: 'Cancelada' };
const ICONE = { concluida: '✓', atrasada: '⚠' };

const toD = (iso) => new Date(iso + 'T00:00:00Z');
const toISO = (d) => d.toISOString().slice(0, 10);
const br = (iso) => (iso ? iso.split('-').reverse().join('/') : '—');
const hoje = () => toISO(new Date(Date.now() - new Date().getTimezoneOffset() * 60000));

/** Status efetivo de uma tarefa para o Gantt. */
export function statusGantt(t) {
  if (t.status === 'concluida' || t.status === 'cancelada') return t.status;
  if (t.prazo && t.prazo < hoje()) return 'atrasada';
  return t.status;
}

export function legendaGantt(comProjeto) {
  return `<div class="gantt-legend">
    ${['pendente', 'andamento', 'concluida', 'atrasada'].map((s) => `<span><i class="gb-${s}"></i>${NOME_STATUS[s]}${ICONE[s] ? ' ' + ICONE[s] : ''}</span>`).join('')}
    <span><i class="gm-diamond"></i>Sem prazo</span>
    ${comProjeto ? '<span><i class="gb-projeto"><b style="width:55%"></b></i>Projeto (% concluído)</span>' : ''}
    <span><i class="g-hoje-sw"></i>Hoje</span></div>`;
}

const somaDias = (iso, n) => toISO(new Date(toD(iso).getTime() + n * DIA));

export function gantt(el, linhas, { zoom = 'semana', aoClicar, aoAlternar, aoMover, podeArrastar = () => false, recolhidos = new Set() } = {}) {
  if (!linhas.length) { el.innerHTML = '<div class="empty">Nenhuma tarefa com datas para exibir no cronograma.</div>'; return; }
  const ppd = PX_DIA[zoom];
  const datas = linhas.flatMap((l) => [l.inicio, l.fim]).filter(Boolean).concat(hoje()).sort();
  let ini = new Date(toD(datas[0]).getTime() - 3 * DIA);
  let fim = new Date(toD(datas[datas.length - 1]).getTime() + 10 * DIA);
  if (zoom === 'mes') { ini = new Date(Date.UTC(ini.getUTCFullYear(), ini.getUTCMonth(), 1)); fim = new Date(Date.UTC(fim.getUTCFullYear(), fim.getUTCMonth() + 1, 0)); }
  if (zoom === 'semana') ini = new Date(ini.getTime() - ((ini.getUTCDay() + 6) % 7) * DIA); // começa na segunda
  const nDias = Math.round((fim - ini) / DIA) + 1;
  const W = nDias * ppd;
  const x = (iso) => Math.round((toD(iso) - ini) / DIA) * ppd;

  // Cabeçalho: meses + marcações (dias ou semanas)
  let meses = '', marcas = '', grade = '';
  for (let d = new Date(ini); d <= fim; d = new Date(d.getTime() + DIA)) {
    const iso = toISO(d), dia = d.getUTCDate(), dow = d.getUTCDay(), px = x(iso);
    if (dia === 1 || iso === toISO(ini)) {
      const ultimo = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0));
      const w = Math.min(Math.round((ultimo - d) / DIA) + 1, nDias - px / ppd) * ppd;
      meses += `<div class="gh-mes" style="left:${px}px;width:${w}px">${w > 40 ? `${MESES[d.getUTCMonth()]} ${d.getUTCFullYear()}` : ''}</div>`;
      if (zoom === 'mes') grade += `<div class="gg" style="left:${px}px"></div>`;
    }
    if (zoom === 'dia') {
      marcas += `<div class="gh-dia ${dow === 0 || dow === 6 ? 'fds' : ''}" style="left:${px}px;width:${ppd}px">${dia}</div>`;
      if (dow === 0 || dow === 6) grade += `<div class="gg-fds" style="left:${px}px;width:${ppd}px"></div>`;
      else grade += `<div class="gg" style="left:${px}px"></div>`;
    } else if (zoom === 'semana' && dow === 1) {
      marcas += `<div class="gh-sem" style="left:${px}px">${String(dia).padStart(2, '0')}/${String(d.getUTCMonth() + 1).padStart(2, '0')}</div>`;
      grade += `<div class="gg" style="left:${px}px"></div>`;
    }
  }
  const hojeX = x(hoje()) + Math.round(ppd / 2);

  const visiveis = linhas.filter((l) => l.tipo === 'projeto' || !recolhidos.has(l.grupo));
  const linhaHtml = (l, i) => {
    const s = l.status;
    const arr = aoMover && podeArrastar(l) ? ' arrastavel' : '';
    const alcas = arr && l.tipo === 'tarefa' ? '<span class="galca galca-i" data-alca="inicio"></span><span class="galca galca-f" data-alca="fim"></span>' : '';
    let barra = '';
    if (l.tipo === 'projeto') {
      if (l.inicio && l.fim) {
        const left = x(l.inicio), w = Math.max(x(l.fim) - left + ppd, 6);
        barra = `<div class="gbar gb-projeto${arr}" style="left:${left}px;width:${w}px" data-i="${i}"><b style="width:${Math.round((l.progresso || 0) * 100)}%"></b></div>
          <span class="glabel" style="left:${left + w + 6}px">${Math.round((l.progresso || 0) * 100)}%</span>`;
      }
    } else if (!l.fim) {
      barra = `<div class="gm-diamond gm-${s}${arr}" style="left:${x(l.inicio) + ppd / 2 - 6}px" data-i="${i}"></div>
        <span class="glabel" style="left:${x(l.inicio) + ppd / 2 + 10}px">sem prazo${l.sub ? ' · ' + esc(l.sub.split(' ')[0]) : ''}</span>`;
    } else {
      const left = x(l.inicio), w = Math.max(x(l.fim) - left + ppd, 8);
      barra = `<div class="gbar gb-${s}${arr}" style="left:${left}px;width:${w}px" data-i="${i}">${alcas}${ICONE[s] && w >= 18 ? `<em>${ICONE[s]}</em>` : ''}</div>
        ${l.sub ? `<span class="glabel" style="left:${left + w + 6}px">${esc(l.sub.split(' ')[0])}</span>` : ''}`;
    }
    const rec = recolhidos.has(l.grupo);
    const rotulo = l.tipo === 'projeto'
      ? `<button class="gtoggle" data-alt="${esc(l.grupo)}" title="${rec ? 'Expandir' : 'Recolher'}">${rec ? '▸' : '▾'}</button>
         <div class="gl-txt"><a href="${esc(l.link)}" class="gl-proj">${esc(l.rotulo)}</a><div class="small muted">${esc(l.sub || '')}</div></div>`
      : `<div class="gl-txt ${l.indent ? 'gl-ind' : ''}"><span class="gl-t" title="${esc(l.rotulo)}">${esc(l.rotulo)}</span>
         <div class="small muted">${esc(l.sub || 'sem responsável')} · ${NOME_STATUS[s]}</div></div>`;
    return `<div class="grow ${l.tipo === 'projeto' ? 'grow-proj' : ''}"><div class="gleft">${rotulo}</div>
      <div class="gtrack" style="width:${W}px">${barra}</div></div>`;
  };

  el.innerHTML = `<div class="gantt"><div class="gscroll">
    <div class="grow ghead"><div class="gleft"><b>${linhas.some((l) => l.tipo === 'projeto') ? 'Projeto / tarefa' : 'Tarefa'}</b></div>
      <div class="gtrack" style="width:${W}px"><div class="gh-meses">${meses}</div><div class="gh-marcas">${marcas}</div>
      <div class="g-hoje-lbl" style="left:${hojeX}px">hoje</div></div></div>
    <div class="gbody"><div class="ggrid" style="width:${W}px">${grade}<div class="g-hoje" style="left:${hojeX}px"></div></div>
      ${visiveis.map((l) => linhaHtml(l, linhas.indexOf(l))).join('')}</div>
  </div><div class="gtip" hidden></div></div>`;

  // Rola até perto de hoje
  const sc = el.querySelector('.gscroll');
  sc.scrollLeft = Math.max(0, hojeX - sc.clientWidth / 2 + 140);

  // Tooltip por marca (alvo = a própria barra, com área de toque ampliada via CSS)
  const tip = el.querySelector('.gtip');
  const raiz = el.querySelector('.gantt');
  const posicionarTip = (e) => {
    const r = raiz.getBoundingClientRect();
    let left = e.clientX - r.left + 14, top = e.clientY - r.top + 14;
    if (left + 260 > r.width) left = e.clientX - r.left - 270;
    tip.style.left = left + 'px'; tip.style.top = top + 'px'; tip.hidden = false;
  };
  const textoTip = (l, ini, fim, extra = '') => {
    const dur = ini && fim ? Math.round((toD(fim) - toD(ini)) / DIA) + 1 : null;
    const atraso = l.status === 'atrasada' ? Math.round((toD(hoje()) - toD(l.fim)) / DIA) : 0;
    return `<b>${esc(l.rotulo)}</b>${l.projeto ? `<div>${esc(l.projeto)}</div>` : ''}
      <div>${br(ini)} → ${fim ? br(fim) : 'sem prazo'}${dur ? ` · ${dur} dia(s)` : ''}</div>
      ${extra || (l.tipo === 'projeto' ? `<div>${Math.round((l.progresso || 0) * 100)}% concluído · ${esc(l.sub || '')}</div>`
        : `<div>${esc(l.sub || 'Sem responsável')} · ${NOME_STATUS[l.status]}${atraso ? ` há ${atraso} dia(s)` : ''}</div>`)}
      ${podeArrastar(l) && aoMover && !extra ? `<div class="gtip-dica">${l.tipo === 'projeto' ? 'Arraste para deslocar todas as tarefas em aberto' : 'Arraste para mover · puxe as pontas para mudar início/prazo'}</div>` : ''}`;
  };

  el.querySelectorAll('[data-i]').forEach((b) => {
    const l = linhas[b.dataset.i];
    let arraste = null;
    b.addEventListener('mousemove', (e) => {
      if (arraste) return;
      tip.innerHTML = textoTip(l, l.inicio, l.fim);
      posicionarTip(e);
    });
    b.addEventListener('mouseleave', () => { if (!arraste) tip.hidden = true; });

    if (!b.classList.contains('arrastavel')) {
      if (aoClicar) b.addEventListener('click', () => aoClicar(l));
      return;
    }
    // Arrastar: mover (barra inteira), "inicio"/"fim" (alças nas pontas). Encaixa em dias inteiros.
    b.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      const modo = e.target.dataset?.alca || 'mover';
      arraste = { modo, x0: e.clientX, left0: b.offsetLeft, w0: b.offsetWidth, dias: 0, moveu: false, label: b.parentElement.querySelector('.glabel') };
      arraste.labelLeft0 = arraste.label ? arraste.label.offsetLeft : 0;
      b.setPointerCapture(e.pointerId);
      b.classList.add('arrastando');
    });
    b.addEventListener('pointermove', (e) => {
      if (!arraste) return;
      const dx = e.clientX - arraste.x0;
      if (Math.abs(dx) > 3) arraste.moveu = true;
      const dias = Math.round(dx / ppd);
      const duracao = l.fim ? Math.round((toD(l.fim) - toD(l.inicio)) / DIA) : 0;
      let d = dias;
      if (arraste.modo === 'inicio') d = Math.min(dias, duracao); // início não passa do prazo
      if (arraste.modo === 'fim') d = Math.max(dias, -duracao); // prazo não fica antes do início
      arraste.dias = d;
      const px = d * ppd;
      if (arraste.modo === 'mover') { b.style.left = arraste.left0 + px + 'px'; if (arraste.label) arraste.label.style.left = arraste.labelLeft0 + px + 'px'; }
      else if (arraste.modo === 'inicio') { b.style.left = arraste.left0 + px + 'px'; b.style.width = arraste.w0 - px + 'px'; }
      else { b.style.width = arraste.w0 + px + 'px'; if (arraste.label) arraste.label.style.left = arraste.labelLeft0 + px + 'px'; }
      const ini = l.inicio && arraste.modo !== 'fim' ? somaDias(l.inicio, d) : l.inicio;
      const fim = l.fim && arraste.modo !== 'inicio' ? somaDias(l.fim, d) : l.fim;
      const sinal = d > 0 ? `+${d}` : `${d}`;
      tip.innerHTML = textoTip(l, ini, fim, `<div class="gtip-dica">${d === 0 ? 'Sem alteração' : `${sinal} dia(s) · solte para salvar`}</div>`);
      posicionarTip(e);
    });
    const terminar = async (e, cancelado) => {
      if (!arraste) return;
      const a = arraste;
      arraste = null;
      b.classList.remove('arrastando');
      tip.hidden = true;
      if (!a.moveu || cancelado || a.dias === 0) {
        b.style.left = a.left0 + 'px'; b.style.width = a.w0 + 'px';
        if (a.label) a.label.style.left = a.labelLeft0 + 'px';
        if (!a.moveu && !cancelado && aoClicar) aoClicar(l);
        return;
      }
      const novo = l.tipo === 'projeto'
        ? { dias: a.dias }
        : { inicio: a.modo === 'fim' ? l.inicio : somaDias(l.inicio, a.dias), fim: l.fim ? (a.modo === 'inicio' ? l.fim : somaDias(l.fim, a.dias)) : null };
      const ok = await aoMover(l, novo);
      if (ok === false) { // cancelado ou recusado: volta para a posição original
        b.style.left = a.left0 + 'px'; b.style.width = a.w0 + 'px';
        if (a.label) a.label.style.left = a.labelLeft0 + 'px';
      }
    };
    b.addEventListener('pointerup', (e) => terminar(e, false));
    b.addEventListener('pointercancel', (e) => terminar(e, true));
  });
  el.querySelectorAll('[data-alt]').forEach((b) => b.addEventListener('click', () => aoAlternar?.(b.dataset.alt)));
}
