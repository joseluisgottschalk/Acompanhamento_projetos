// Verifica a sintaxe de todos os arquivos JavaScript do projeto (usado no CI).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const pastas = ['src', 'scripts', 'public', 'test'];
const arquivos = pastas.flatMap((p) => (fs.existsSync(p) ? fs.readdirSync(p) : [])
  .filter((f) => /\.(m?js)$/.test(f)).map((f) => path.join(p, f)));

let falhas = 0;
for (const f of arquivos) {
  try { execFileSync(process.execPath, ['--check', f], { stdio: 'pipe' }); console.log('ok   ' + f); }
  catch (e) { falhas++; console.error('ERRO ' + f + '\n' + e.stderr); }
}
process.exit(falhas ? 1 : 0);
