// src/ から公開用のページと CSS を作る。使い方: node tools/generate.cjs（--check は、作り直しが必要かどうかだけを調べる）
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const SITE = 'https://www.shinkukodo.com';
const read = file => fs.readFileSync(path.join(ROOT, file), 'utf8');
const i18n = JSON.parse(read('src/i18n.json'));
const LANGS = Object.keys(i18n);
const urlOf = lang => `${SITE}/${lang === 'ja' ? '' : `${lang}/`}`;
const hreflang = lang => lang === 'zh' ? 'zh-Hans' : lang;

// 検索エンジンに、同じ内容のほかの言語のページを伝える
const alternates = [...LANGS.map(l => [hreflang(l), urlOf(l)]), ['x-default', urlOf('en')]];

const out = {};
const template = read('src/index.html');
for (const lang of LANGS) {
  const values = {
    ...i18n[lang],
    'html-lang': lang,
    'html-dir': lang === 'ar' ? 'rtl' : 'ltr',
    'lang-label': lang.toUpperCase(),
    'page-url': urlOf(lang),
    alternates: [`<link rel="canonical" href="${urlOf(lang)}">`,
      ...alternates.map(([l, href]) => `<link rel="alternate" hreflang="${l}" href="${href}">`)].join('\n    '),
  };
  out[lang === 'ja' ? 'index.html' : `${lang}/index.html`] = template.replace(/\{\{([\w-]+)\}\}/g, (_, key) => {
    if (!values[key]) throw new Error(`src/i18n.json の ${lang} に ${key} がない`);
    return values[key];
  });
}

out['sitemap.xml'] = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">
${LANGS.map(lang => `  <url>
    <loc>${urlOf(lang)}</loc>
${alternates.map(([l, href]) => `    <xhtml:link rel="alternate" hreflang="${l}" href="${href}"/>`).join('\n')}
  </url>`).join('\n')}
  <url>
    <loc>${SITE}/privacy.html</loc>
  </url>
</urlset>
`;

// Tailwind は、使っているクラスの分だけを CSS にする
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'shinkukodo-css-'));
try {
  execFileSync('npx', ['--yes', 'tailwindcss@3.4.17', '-c', 'src/tailwind.config.cjs', '-i', 'src/styles.css', '-o', path.join(tmp, 'styles.css'), '--minify'], { cwd: ROOT, stdio: 'pipe' });
  out['styles.css'] = fs.readFileSync(path.join(tmp, 'styles.css'), 'utf8');
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

const stale = Object.keys(out).filter(file => !fs.existsSync(path.join(ROOT, file)) || read(file) !== out[file]);
if (process.argv.includes('--check')) {
  if (stale.length) console.log(`作り直しが必要: ${stale.join(', ')}`);
  process.exit(stale.length ? 1 : 0);
}
for (const file of stale) {
  fs.mkdirSync(path.dirname(path.join(ROOT, file)), { recursive: true });
  fs.writeFileSync(path.join(ROOT, file), out[file]);
}
console.log(stale.length ? `更新: ${stale.join(', ')}` : '変更はありません');
