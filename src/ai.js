import Anthropic from '@anthropic-ai/sdk';

const MODELO = process.env.CLAUDE_MODEL || 'claude-opus-5-5';

const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['titulo', 'resumo', 'participantes', 'decisoes', 'tarefas', 'palavras_chave'],
  properties: {
    titulo: { type: 'string', description: 'Título curto da reunião' },
    resumo: { type: 'string', description: 'Resumo sucinto (3 a 6 frases) do que foi discutido e definido' },
    participantes: { type: 'array', items: { type: 'string' } },
    decisoes: { type: 'array', items: { type: 'string' }, description: 'Cada definição/decisão tomada, uma frase objetiva' },
    tarefas: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['titulo', 'descricao', 'responsavel', 'prazo', 'prioridade'],
        properties: {
          titulo: { type: 'string' },
          descricao: { type: 'string' },
          responsavel: { type: 'string', description: 'Nome do responsável como citado na reunião; vazio se não definido' },
          prazo: { type: 'string', description: 'Data no formato AAAA-MM-DD; vazio se não definido' },
          prioridade: { type: 'string', enum: ['baixa', 'media', 'alta'] },
        },
      },
    },
    palavras_chave: { type: 'array', items: { type: 'string' } },
  },
};

const SISTEMA = `Você é um secretário executivo que redige atas de reunião em português do Brasil.
Recebe a transcrição de uma reunião gravada no Google Meet ou Microsoft Teams e produz uma ata objetiva.

Regras:
- Registre apenas o que foi efetivamente DEFINIDO ou ACORDADO; ignore conversa paralela, cumprimentos e ideias descartadas.
- "decisoes": cada definição em uma frase curta e autoexplicativa.
- "tarefas": toda ação com dono e/ou prazo combinados. Use o nome do responsável exatamente como aparece na transcrição.
- Converta prazos relativos ("até sexta", "semana que vem", "dia 20") em datas AAAA-MM-DD usando a data da reunião informada. Se não houver prazo, deixe vazio — não invente.
- Se o responsável não foi definido, deixe vazio.
- "resumo": sucinto, de 3 a 6 frases.
- "palavras_chave": de 3 a 8 termos úteis para busca (temas, sistemas, clientes, produtos).`;

export function iaDisponivel() {
  return process.env.IA_MODO !== 'basico';
}

async function extrairComClaude(transcricao, { dataReuniao, titulo, participantesConhecidos }) {
  const client = new Anthropic();
  const contexto =
    `Data da reunião: ${dataReuniao}\n` +
    (titulo ? `Título informado: ${titulo}\n` : '') +
    (participantesConhecidos?.length ? `Pessoas cadastradas no sistema (use estes nomes quando corresponderem): ${participantesConhecidos.join(', ')}\n` : '');

  const stream = client.beta.messages.stream({
    model: MODELO,
    max_tokens: 32000,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    output_config: { effort: 'medium', format: { type: 'json_schema', schema: SCHEMA } },
    system: SISTEMA,
    messages: [
      {
        role: 'user',
        content: `${contexto}\n<transcricao>\n${transcricao}\n</transcricao>\n\nGere a ata conforme o esquema.`,
      },
    ],
  });
  const msg = await stream.finalMessage();

  if (msg.stop_reason === 'refusal') throw new Error('O modelo recusou processar esta transcrição.');
  if (msg.stop_reason === 'max_tokens') throw new Error('A resposta do modelo foi cortada (transcrição muito longa).');
  const texto = msg.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
  const ata = JSON.parse(texto);
  return normalizar(ata);
}

function normalizar(a) {
  const dataOk = (d) => (/^\d{4}-\d{2}-\d{2}$/.test(d || '') ? d : '');
  return {
    titulo: String(a.titulo || '').trim(),
    resumo: String(a.resumo || '').trim(),
    participantes: (a.participantes || []).map(String).filter(Boolean),
    decisoes: (a.decisoes || []).map(String).filter(Boolean),
    tarefas: (a.tarefas || []).map((t) => ({
      titulo: String(t.titulo || '').trim(),
      descricao: String(t.descricao || '').trim(),
      responsavel: String(t.responsavel || '').trim(),
      prazo: dataOk(t.prazo),
      prioridade: ['baixa', 'media', 'alta'].includes(t.prioridade) ? t.prioridade : 'media',
    })).filter((t) => t.titulo),
    palavras_chave: (a.palavras_chave || []).map(String).filter(Boolean),
  };
}

/* ---------- Modo básico (sem IA): regras simples sobre a transcrição ---------- */

const DIAS_SEMANA = { domingo: 0, segunda: 1, terça: 2, terca: 2, quarta: 3, quinta: 4, sexta: 5, sábado: 6, sabado: 6 };

function resolverPrazo(frase, base) {
  const b = new Date(base + 'T12:00:00');
  const iso = (d) => d.toISOString().slice(0, 10);
  let m = frase.match(/(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?/);
  if (m) {
    let ano = m[3] ? Number(m[3].length === 2 ? '20' + m[3] : m[3]) : b.getFullYear();
    const d = new Date(Date.UTC(ano, Number(m[2]) - 1, Number(m[1]), 12));
    if (!m[3] && d < b) d.setUTCFullYear(ano + 1);
    return iso(d);
  }
  m = frase.match(/dia (\d{1,2})\b/i);
  if (m) {
    const d = new Date(b);
    d.setDate(Number(m[1]));
    if (d < b) d.setMonth(d.getMonth() + 1);
    return iso(d);
  }
  m = frase.match(/em (\d+) dias?/i);
  if (m) { const d = new Date(b); d.setDate(d.getDate() + Number(m[1])); return iso(d); }
  if (/amanh[ãa]/i.test(frase)) { const d = new Date(b); d.setDate(d.getDate() + 1); return iso(d); }
  if (/semana que vem|pr[óo]xima semana/i.test(frase)) { const d = new Date(b); d.setDate(d.getDate() + 7); return iso(d); }
  m = frase.toLowerCase().match(/(domingo|segunda|ter[çc]a|quarta|quinta|sexta|s[áa]bado)/);
  if (m) {
    const alvo = DIAS_SEMANA[m[1]];
    const d = new Date(b);
    let delta = (alvo - d.getDay() + 7) % 7 || 7;
    d.setDate(d.getDate() + delta);
    return iso(d);
  }
  return '';
}

function extrairBasico(transcricao, { dataReuniao, titulo, participantesConhecidos }) {
  const linhas = transcricao.split('\n').map((l) => l.trim()).filter(Boolean);
  const participantes = new Set();
  const decisoes = [];
  const tarefas = [];
  const nomes = (participantesConhecidos || []).map((n) => ({ n, primeiro: n.split(' ')[0].toLowerCase() }));

  for (const linha of linhas) {
    const m = linha.match(/^([A-ZÁÉÍÓÚÂÊÔÃÕÇ][\wÀ-ÿ.' -]{1,40}):\s*(.+)$/);
    const falante = m ? m[1].trim() : null;
    const fala = m ? m[2] : linha;
    if (falante) participantes.add(falante);

    for (const frase of fala.split(/(?<=[.!?])\s+/)) {
      const f = frase.trim();
      if (/\b(fica definido|ficou definido|definimos|decidimos|ficou decidido|ficou acordado|est[áa] aprovad|aprovamos|vamos seguir com)\b/i.test(f)) {
        decisoes.push(f);
      }
      const resp = f.match(/\b([A-ZÁÉÍÓÚ][a-zà-ÿ]+(?: [A-ZÁÉÍÓÚ][a-zà-ÿ]+)?)\s+(?:fica respons[áa]vel|vai ficar respons[áa]vel|ficar[áa] com|vai cuidar|se compromete)\b/);
      const eu = /\b(eu fico com|eu me comprometo|fico respons[áa]vel|eu vou (preparar|enviar|fazer|levantar|montar|revisar|entregar))\b/i.test(f);
      const temPrazo = /\b(at[ée]|prazo|entregar|dia \d|\d{1,2}\/\d{1,2}|segunda|ter[çc]a|quarta|quinta|sexta|semana que vem|amanh[ãa])\b/i.test(f);
      if (resp || (eu && falante) || (/\bprazo\b/i.test(f) && temPrazo)) {
        let responsavel = resp ? resp[1] : eu ? falante : '';
        const primeiro = responsavel.split(' ')[0].toLowerCase();
        const conhecido = responsavel && (nomes.find((x) => x.primeiro === primeiro)?.n ||
          [...participantes].find((p) => p.split(' ')[0].toLowerCase() === primeiro));
        if (conhecido) responsavel = conhecido;
        tarefas.push({
          titulo: f.replace(/^(então|ok|beleza|certo),?\s*/i, '').slice(0, 120),
          descricao: f,
          responsavel,
          prazo: resolverPrazo(f, dataReuniao),
          prioridade: /urgente|prioridade|cr[íi]tico/i.test(f) ? 'alta' : 'media',
        });
      }
    }
  }

  const palavras = {};
  const pare = new Set('para com que uma isso esse essa como mais pela pelo sobre está vamos então gente aqui tudo também fazer porque ainda muito quando onde'.split(' '));
  for (const p of participantes) for (const n of p.toLowerCase().split(/\s+/)) pare.add(n);
  for (const w of transcricao.toLowerCase().match(/[a-zà-ÿ]{5,}/g) || []) if (!pare.has(w)) palavras[w] = (palavras[w] || 0) + 1;
  const chave = Object.entries(palavras).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([w]) => w);

  return {
    titulo: titulo || 'Reunião de ' + dataReuniao.split('-').reverse().join('/'),
    resumo:
      `Ata gerada em modo básico (sem IA) a partir de ${linhas.length} trechos da transcrição. ` +
      `Foram identificadas ${decisoes.length} definição(ões) e ${tarefas.length} tarefa(s). Revise antes de confirmar.`,
    participantes: [...participantes],
    decisoes,
    tarefas,
    palavras_chave: chave,
  };
}

/** Gera a ata. Usa Claude quando disponível; cai para o modo básico em caso de falha. */
export async function gerarAta(transcricao, opcoes) {
  if (iaDisponivel()) {
    try {
      return { ata: await extrairComClaude(transcricao, opcoes), modo: `claude (${MODELO})` };
    } catch (e) {
      let motivo = e.message;
      if (e instanceof Anthropic.AuthenticationError) motivo = 'credencial da API Anthropic inválida';
      else if (e instanceof Anthropic.RateLimitError) motivo = 'limite de uso da API atingido';
      else if (e instanceof Anthropic.APIError) motivo = `erro da API (${e.status ?? 'sem status'})`;
      else if (/authentication method/i.test(motivo)) motivo = 'nenhuma credencial da API Anthropic configurada';
      console.warn('[ia] Falha ao usar Claude, usando modo básico:', motivo);
      return { ata: extrairBasico(transcricao, opcoes), modo: `básico (IA indisponível: ${motivo})` };
    }
  }
  return { ata: extrairBasico(transcricao, opcoes), modo: 'básico' };
}
