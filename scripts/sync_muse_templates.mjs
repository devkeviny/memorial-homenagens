#!/usr/bin/env node
/**
 * SYNC dos 6 templates de vinheta da Muse (SPEC 008) — pacote fechado.
 *
 * Lê o pacote `memorial-templates.zip` (arte da Muse, aprovada pelo Estúdio em
 * 01/01/2027), confere o SHA-256, e copia para o repositório SEM ALTERAR a arte:
 *   - overlay.png / foto-placeholder*.jpg -> public/assets/vinheta-templates/<id>/
 *   - fontes (woff2 base64 de dentro do index.html) -> public/fonts/vinheta/
 *   - template.json (fonte da verdade, verbatim) -> specs/008-templates-vinheta/templates/<id>/
 *   - src/data/vinhetaTemplates.json = array dos 6 template.json (verbatim)
 *
 * Uso: node scripts/sync_muse_templates.mjs [caminho-do-zip]
 * Idempotente: rodar de novo só reescreve os mesmos bytes.
 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync, copyFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ZIP = process.argv[2] ?? '/opt/data/memorial-templates.zip';
const ZIP_SHA256 = 'a6b80ed473f9bd346a2f0a26ec71fd602dfc39b4ed50c031dcf231173d56657e';
const ROOT = process.cwd();

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

const zipBytes = readFileSync(ZIP);
const zipSha = sha256(zipBytes);
if (zipSha !== ZIP_SHA256) {
  console.error(`SHA-256 do zip diferente do combinado.\n  esperado ${ZIP_SHA256}\n  medido   ${zipSha}`);
  process.exit(1);
}
console.log(`zip ok: ${ZIP} sha256=${zipSha}`);

// `unzip` não existe nesta imagem: descompacta com o zipfile do Python (stdlib).
const work = mkdtempSync(join(tmpdir(), 'muse-templates-'));
execFileSync('python3', ['-c', `import zipfile,sys; zipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])`, ZIP, work]);
const base = join(work, 'memorial-templates', 'templates');
const ids = readdirSync(base).filter((d) => existsSync(join(base, d, 'template.json'))).sort();
if (ids.length !== 6) { console.error(`esperava 6 templates, achei ${ids.length}`); process.exit(1); }

const OUT_ASSETS = join(ROOT, 'public', 'assets', 'vinheta-templates');
const OUT_FONTS = join(ROOT, 'public', 'fonts', 'vinheta');
const OUT_SPECS = join(ROOT, 'specs', '008-templates-vinheta', 'templates');
const OUT_DATA = join(ROOT, 'src', 'data', 'vinhetaTemplates.json');
mkdirSync(OUT_ASSETS, { recursive: true });
mkdirSync(OUT_FONTS, { recursive: true });
mkdirSync(OUT_SPECS, { recursive: true });

const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
const fontFiles = new Map();   // sha -> nome do arquivo
const templateJson = [];
const arte = {};

for (const id of ids) {
  const src = join(base, id);
  const html = readFileSync(join(src, 'index.html'), 'utf8');
  const directions = join(OUT_ASSETS, id);
  mkdirSync(directions, { recursive: true });

  // 1) arte do pacote: overlay + provas + placeholders (bytes idênticos aos da Muse)
  const png = readFileSync(join(src, 'overlay.png'));
  writeFileSync(join(directions, 'overlay.png'), png);
  arte[id] = { overlay_sha256: sha256(png) };
  // prova.png: a prova oficial do modelo (1080×1920) usada na galeria do site
  // (TemplatesArtesScreen renderiza vinhetaAssetUrl(id, 'prova')) — r2 do parecer.
  const prova = join(src, 'prova.png');
  if (existsSync(prova)) {
    const bytes = readFileSync(prova);
    writeFileSync(join(directions, 'prova.png'), bytes);
    arte[id]['prova.png'] = { sha256: sha256(bytes), bytes: bytes.length };
  }
  for (const file of readdirSync(src)) {
    if (/^foto-placeholder.*\.jpg$/.test(file)) {
      const bytes = readFileSync(join(src, file));
      writeFileSync(join(directions, file), bytes);
      arte[id][file] = { sha256: sha256(bytes), bytes: bytes.length };
    }
  }

  // 2) fontes embutidas no index.html (OFL) -> woff2 próprio, uma vez cada
  const faces = [...html.matchAll(
    /@font-face\{font-family:'([^']+)';font-style:(\w+);font-weight:(\d+);src:url\(data:font\/woff2;base64,([A-Za-z0-9+/=]+)\)/g,
  )];
  if (faces.length === 0) { console.error(`${id}: nenhuma @font-face extraída`); process.exit(1); }
  for (const [, family, style, weight, b64] of faces) {
    const bytes = Buffer.from(b64, 'base64');
    const hash = sha256(bytes);
    const name = `${slug(family)}-${style}-${weight}.woff2`;
    if (!fontFiles.has(hash)) {
      writeFileSync(join(OUT_FONTS, name), bytes);
      fontFiles.set(hash, name);
    }
  }

  // 3) template.json = fonte da verdade (verbatim, exceto a normalização
  //    documentada de `tamanho`: o pacote da Muse traz
  //    "112px (encolhe p/ caber na zona)" no estilo6-lirio-lateral, que fazia
  //    parseFonte virar NaN e o modelo não desenhar texto nenhum (parecer r2,
  //    item 2). O valor numérico extraído é o mesmo do pacote.)
  const tplText = normalizarTamanhos(readFileSync(join(src, 'template.json'), 'utf8'), id);
  mkdirSync(join(OUT_SPECS, id), { recursive: true });
  writeFileSync(join(OUT_SPECS, id, 'template.json'), tplText);
  templateJson.push(JSON.parse(tplText));
}

/** Mantém `tamanho` em "Npx"/número; extrai o 1º número de valores com nota. */
function normalizarTamanhos(tplText, id) {
  const tpl = JSON.parse(tplText);
  let mudou = false;
  for (const grupo of [tpl.textos ?? [], tpl.texto ?? []]) {
    for (const campo of grupo) {
      if (campo && typeof campo.tamanho === 'string' && !/^\d+(\.\d+)?(px)?$/.test(campo.tamanho.trim())) {
        const numero = String(campo.tamanho).match(/\d+(?:\.\d+)?/)?.[0];
        if (numero) {
          console.log(`normalizado ${id} ${campo.campo}.tamanho: ${JSON.stringify(campo.tamanho)} → ${numero}px`);
          campo.tamanho = `${numero}px`;
          mudou = true;
        }
      }
    }
  }
  return mudou ? JSON.stringify(tpl, null, 2) + '\n' : tplText;
}

// 4) JSON único que o site e a API leem (array dos 6 template.json, verbatim)
const payload = { versao: '008', fonte: 'specs/008-templates-vinheta/templates/*/template.json', templates: templateJson };
mkdirSync(join(ROOT, 'src', 'data'), { recursive: true });
writeFileSync(OUT_DATA, JSON.stringify(payload, null, 2) + '\n');

writeFileSync(join(OUT_SPECS, '..', 'arte-sha256.json'), JSON.stringify(arte, null, 2) + '\n');
console.log(`templates: ${ids.join(', ')}`);
console.log(`fontes gravadas: ${[...new Set(fontFiles.values())].join(', ')}`);
rmSync(work, { recursive: true, force: true });
console.log('sync concluído');
