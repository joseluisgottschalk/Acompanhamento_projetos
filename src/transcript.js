import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import mammoth from 'mammoth';

export const EXT_TEXTO = ['.vtt', '.srt', '.sbv', '.txt', '.md', '.docx'];
export const EXT_MIDIA = ['.mp3', '.mp4', '.m4a', '.wav', '.webm', '.ogg', '.mkv', '.mov'];

/** Transcrição do Teams (.vtt com <v Nome>) ou Meet/YouTube (.sbv/.srt) → texto "Nome: fala". */
function legendasParaTexto(bruto) {
  const linhas = bruto.replace(/\r/g, '').split('\n');
  const saida = [];
  let ultimo = null;
  for (let l of linhas) {
    l = l.trim();
    if (!l || l === 'WEBVTT' || /^NOTE\b/.test(l) || /^\d+$/.test(l)) continue;
    if (/-->/.test(l) || /^\d{1,2}:\d{2}(:\d{2})?[.,]\d{3},\d{1,2}:\d{2}/.test(l)) continue; // timestamps vtt/srt/sbv
    if (/^[0-9a-f-]{36}(\/\d+-\d+)?$/i.test(l)) continue; // ids de cue do Teams
    let falante = null;
    const v = l.match(/^<v\s+([^>]+)>(.*?)(<\/v>)?$/);
    if (v) { falante = v[1].trim(); l = v[2]; }
    l = l.replace(/<[^>]+>/g, '').trim();
    if (!l) continue;
    if (falante && falante === ultimo?.falante) ultimo.texto += ' ' + l;
    else {
      ultimo = { falante, texto: l };
      saida.push(ultimo);
    }
  }
  return saida.map((s) => (s.falante ? `${s.falante}: ${s.texto}` : s.texto)).join('\n');
}

/** Transcrição exportada do Google Meet (Google Docs/.txt) costuma vir com horários soltos; removemos. */
function limparTexto(t) {
  return t
    .replace(/\r/g, '')
    .split('\n')
    .filter((l) => !/^\s*\d{1,2}:\d{2}(:\d{2})?\s*$/.test(l))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Áudio/vídeo: usa um comando de transcrição local configurado em TRANSCRIBE_CMD (ex.: whisper). */
function transcreverMidia(arquivo) {
  const modelo = process.env.TRANSCRIBE_CMD;
  if (!modelo) {
    const e = new Error(
      'Arquivos de áudio/vídeo precisam de um transcritor configurado (TRANSCRIBE_CMD no .env). ' +
      'Alternativa simples: baixe a transcrição que o Teams (.vtt/.docx) ou o Google Meet (Google Docs → .docx/.txt) gera automaticamente e envie esse arquivo.'
    );
    e.publico = true;
    throw e;
  }
  const saidaDir = fs.mkdtempSync(path.join(os.tmpdir(), 'transc-'));
  const cmd = modelo.replaceAll('{input}', `"${arquivo}"`).replaceAll('{outdir}', `"${saidaDir}"`);
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, { shell: true });
    let err = '';
    p.stderr.on('data', (d) => (err += d));
    p.on('close', async (code) => {
      try {
        if (code !== 0) throw new Error(`Transcritor saiu com código ${code}: ${err.slice(-500)}`);
        const gerado = fs.readdirSync(saidaDir).find((f) => /\.(vtt|srt|txt)$/i.test(f));
        if (!gerado) throw new Error('O transcritor não gerou arquivo .vtt/.srt/.txt em {outdir}.');
        resolve(await lerTranscricao(path.join(saidaDir, gerado), gerado));
      } catch (e) {
        reject(e);
      } finally {
        fs.rmSync(saidaDir, { recursive: true, force: true });
      }
    });
  });
}

export async function lerTranscricao(arquivo, nomeOriginal) {
  const ext = path.extname(nomeOriginal || arquivo).toLowerCase();
  if (EXT_MIDIA.includes(ext)) return transcreverMidia(arquivo);
  if (ext === '.docx') {
    const { value } = await mammoth.extractRawText({ path: arquivo });
    return limparTexto(value);
  }
  const bruto = fs.readFileSync(arquivo, 'utf8').replace(/^﻿/, '');
  if (['.vtt', '.srt', '.sbv'].includes(ext) || bruto.startsWith('WEBVTT')) return legendasParaTexto(bruto);
  if (EXT_TEXTO.includes(ext)) return limparTexto(bruto);
  const e = new Error(`Formato ${ext || 'desconhecido'} não suportado. Use ${[...EXT_TEXTO, ...EXT_MIDIA].join(', ')}.`);
  e.publico = true;
  throw e;
}
