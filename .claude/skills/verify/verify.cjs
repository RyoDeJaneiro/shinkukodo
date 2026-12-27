// shinkukodo.com の動作確認。使い方は SKILL.md を参照。
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { execFileSync } = require('child_process');
const { chromium } = require('playwright');

const ROOT = path.resolve(__dirname, '../../..');
const OUT = path.resolve(process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'shinkukodo-verify-')));
const LANGS = ['ja', 'en', 'zh', 'ar'];
const WIDTHS = { 375: 812, 768: 1024, 1440: 900 };
const TAILWIND = 'https://cdn.tailwindcss.com/';

let failures = 0;
const check = (ok, name, detail = '') => {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? `\n      ${detail}` : ''}`);
};

const MIME = { '.html': 'text/html; charset=utf-8', '.jpg': 'image/jpeg', '.png': 'image/png', '.gif': 'image/gif' };
const server = http.createServer((req, res) => {
  const name = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  const file = path.join(ROOT, name === '/' ? 'index.html' : name);
  if (!file.startsWith(ROOT + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    return res.writeHead(404).end();
  }
  res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});

// CDN に届かないとき用に、ページ内の設定を使って同じ Tailwind v3 で CSS を作る。
let fallback;
function tailwindFallback() {
  if (fallback) return fallback;
  console.log('INFO  Tailwind の CDN に届かないため、npm の tailwindcss@3 で代用します');
  const dir = path.join(os.tmpdir(), 'shinkukodo-verify-tailwind');
  fs.mkdirSync(dir, { recursive: true });
  if (!fs.existsSync(path.join(dir, 'node_modules/tailwindcss'))) {
    fs.writeFileSync(path.join(dir, 'package.json'), '{"private":true}');
    execFileSync('npm', ['install', '--no-audit', '--no-fund', 'tailwindcss@3'], { cwd: dir, stdio: 'pipe' });
  }
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const source = html.match(/<script>\s*(tailwind\.config\s*=[\s\S]*?)<\/script>/)[1];
  const sandbox = { tailwind: {} };
  vm.runInNewContext(source, sandbox);
  const config = { ...sandbox.tailwind.config, content: [path.join(ROOT, 'index.html')] };
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify(config));
  fs.writeFileSync(path.join(dir, 'in.css'), '@tailwind base;@tailwind components;@tailwind utilities;');
  execFileSync(process.execPath, ['node_modules/tailwindcss/lib/cli.js', '-c', 'config.json', '-i', 'in.css', '-o', 'out.css'], { cwd: dir, stdio: 'pipe' });
  const css = fs.readFileSync(path.join(dir, 'out.css'), 'utf8');
  // CDN 版と同じく head の最後に入れる。
  fallback = `window.tailwind = {};
document.addEventListener('DOMContentLoaded', () => {
  const s = document.createElement('style');
  s.textContent = ${JSON.stringify(css)};
  document.head.appendChild(s);
});`;
  return fallback;
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}/`;
  const browser = await chromium.launch();

  const open = async (options = {}) => {
    const context = await browser.newContext({ locale: 'ja-JP', viewport: { width: 1440, height: 900 }, ...options });
    await context.route(url => url.href.startsWith(TAILWIND), async route => {
      if (!fallback) {
        try {
          const response = await route.fetch({ timeout: 15000 });
          if (response.ok()) return await route.fulfill({ response });
        } catch { /* 下で代用する */ }
      }
      await route.fulfill({ contentType: 'text/javascript', body: tailwindFallback() });
    });
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    page.errors = [];
    page.on('pageerror', e => page.errors.push(e.message));
    await page.goto(base, { timeout: 30000 });
    await page.waitForSelector('#splash-screen', { state: 'detached' });
    return page;
  };
  const setLang = (page, lang) => page.evaluate(l => updateLanguage(l), lang);

  // 読み込みと翻訳
  let page = await open();
  check(true, 'ページが開き、スプラッシュ画面が消える');
  const i18n = await page.evaluate(() => i18nData);
  const used = await page.$$eval('[data-i18n]', els => [...new Set(els.map(e => e.dataset.i18n))]);
  for (const lang of LANGS) {
    const missing = used.filter(k => !i18n[lang]?.[k]);
    const unused = Object.keys(i18n[lang] || {}).filter(k => !used.includes(k));
    check(!missing.length && !unused.length, `翻訳キーに過不足がない: ${lang}`, `不足: ${missing} / 未使用: ${unused}`);
  }
  const stale = await page.evaluate(async () => {
    const doc = new DOMParser().parseFromString(await (await fetch('/')).text(), 'text/html');
    const norm = html => { const d = document.createElement('div'); d.innerHTML = html; return d.innerHTML.replace(/\s+/g, ' ').trim(); };
    return [...doc.querySelectorAll('[data-i18n]')]
      .filter(e => norm(e.innerHTML) !== norm(i18nData.ja[e.dataset.i18n] || '')).map(e => e.dataset.i18n);
  });
  check(!stale.length, 'HTML に書かれた日本語が i18nData.ja と一致する', stale.join(', '));
  const broken = await page.$$eval('img', async imgs => {
    await Promise.all(imgs.map(i => i.decode().catch(() => {})));
    return imgs.filter(i => !i.naturalWidth).map(i => i.getAttribute('src'));
  });
  check(!broken.length, '画像がすべて読み込める', broken.join(', '));
  check(!page.errors.length, '読み込み時に JavaScript エラーがない', page.errors.join(' / '));

  // ページ内リンク
  const anchors = page.locator('a[href^="#"]');
  const badLinks = [];
  for (let i = 0; i < await anchors.count(); i++) {
    const link = anchors.nth(i);
    if (!await link.isVisible()) continue;
    page.errors.length = 0;
    const label = `${await link.getAttribute('href')} (${(await link.innerText()).replace(/\s+/g, ' ')})`;
    await link.evaluate(e => e.click());
    await page.waitForTimeout(50);
    if (page.errors.length) badLinks.push(`${label}: ${page.errors[0]}`);
  }
  await page.evaluate(() => window.scrollTo({ top: 900, behavior: 'instant' }));
  await page.locator('header a[href="#"]').evaluate(e => e.click());
  const atTop = await page.waitForFunction(() => window.scrollY === 0).then(() => true, () => false);
  check(atTop, 'ロゴを押すとページの先頭に戻る');
  check(!badLinks.length, 'ページ内リンクをクリックしてもエラーにならない', badLinks.join('\n      '));

  // ダークモード
  const isDark = p => p.evaluate(() => document.documentElement.classList.contains('dark'));
  const before = await isDark(page);
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
  await page.click('#theme-toggle');
  const after = await isDark(page);
  await page.reload();
  check(before !== after && await isDark(page) === after, 'ダークモードを切り替えられ、再読み込み後も保たれる');
  const external = await page.$$eval('a[href^="http"]', els => [...new Set(els.map(e => e.href))]);
  await page.context().close();

  // ブラウザの言語による自動選択
  for (const [locale, expected] of [['ja-JP', 'ja'], ['en-US', 'en'], ['zh-CN', 'zh'], ['ar-EG', 'ar'], ['de-DE', 'en']]) {
    page = await open({ locale });
    const actual = await page.evaluate(() => document.documentElement.lang);
    check(actual === expected, `ブラウザの言語 ${locale} で ${expected} が選ばれる`, `実際: ${actual}`);
    await page.context().close();
  }

  // 画面幅 × 言語
  await Promise.all(Object.entries(WIDTHS).map(async ([w, height]) => {
    const width = Number(w);
    const page = await open({ viewport: { width, height }, hasTouch: width < 1024 });

    // 言語の切り替え。ヘッダーにメニューがない幅では、スマホメニューの中から選ぶ。
    let switched = false;
    try {
      if (await page.isVisible('#lang-menu-button')) {
        await page.hover('#lang-menu-button');
        await page.click('#main-header .group .lang-btn[data-lang="en"]');
      } else {
        await page.click('#mobile-menu-button');
        await page.screenshot({ path: path.join(OUT, `${width}-menu.png`) });
        await page.click('#mobile-menu .lang-btn[data-lang="en"]');
      }
      await page.reload();
      switched = await page.evaluate(() => document.documentElement.lang === 'en');
    } catch { /* 下で FAIL にする */ }
    check(switched, `幅 ${width}: 画面から言語を切り替えられ、再読み込み後も保たれる`);
    await page.waitForSelector('#splash-screen', { state: 'detached' });
    await page.mouse.move(0, height - 1);

    if (await page.isVisible('#mobile-menu-button')) {
      await page.click('#mobile-menu-button');
      const opened = await page.isVisible('#mobile-menu');
      await page.click('.mobile-link[href="#about"]');
      check(opened && !await page.isVisible('#mobile-menu'), `幅 ${width}: スマホメニューが開き、リンクを押すと閉じる`);
    }

    await page.addStyleTag({ content: '.fade-in-section{opacity:1!important;transform:none!important;transition:none!important}' });
    for (const lang of LANGS) {
      await setLang(page, lang);
      await page.evaluate(async () => { await document.fonts.ready; window.scrollTo({ top: 0, behavior: 'instant' }); });
      await page.waitForTimeout(400);
      const state = await page.evaluate(() => {
        const vw = document.documentElement.clientWidth;
        const overflow = [];
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        const range = document.createRange();
        const add = (el, r, label) => {
          if (r.width && r.height && getComputedStyle(el).visibility !== 'hidden' && (r.left < -1 || r.right > vw + 1)) overflow.push(label);
        };
        while (walker.nextNode()) {
          const node = walker.currentNode;
          if (!node.data.trim() || node.parentElement.closest('script,style')) continue;
          range.selectNodeContents(node);
          add(node.parentElement, range.getBoundingClientRect(), node.data.trim().slice(0, 40));
        }
        document.querySelectorAll('a,button,img').forEach(e => add(e, e.getBoundingClientRect(), `<${e.tagName.toLowerCase()}> ${e.innerText || e.alt || e.id}`.slice(0, 40)));
        return { lang: document.documentElement.lang, dir: document.documentElement.dir, overflow };
      });
      check(state.lang === lang && state.dir === (lang === 'ar' ? 'rtl' : 'ltr') && !state.overflow.length,
        `幅 ${width} / ${lang}: はみ出しがなく、lang と dir が正しい`, JSON.stringify(state));
      await page.screenshot({ path: path.join(OUT, `${width}-${lang}.png`), fullPage: true });
    }
    await setLang(page, 'ja');
    await page.click('#theme-toggle');
    await page.waitForTimeout(1200);
    await page.screenshot({ path: path.join(OUT, `${width}-ja-dark.png`), fullPage: true });
    check(!page.errors.length, `幅 ${width}: 操作中に JavaScript エラーがない`, page.errors.join(' / '));
    await page.context().close();
  }));

  // プライバシーポリシー。4言語の本文が1つずつ表示され、項目の数がそろっているか
  await Promise.all([375, 1440].map(async width => {
    const page = await open({ viewport: { width, height: 900 } });
    await page.click('footer a[href="privacy.html"]');
    await page.waitForSelector('#lang-switch');
    const counts = new Set();
    for (const lang of LANGS) {
      await page.click(`#lang-switch button[data-lang="${lang}"]`);
      await page.waitForTimeout(300);
      const state = await page.evaluate(() => {
        const shown = [...document.querySelectorAll('[data-lang-block]')].filter(e => e.offsetHeight);
        return { shown: shown.map(e => e.dataset.langBlock).join(), sections: shown[0]?.querySelectorAll('section').length,
          lang: document.documentElement.lang, dir: document.documentElement.dir, overflow: document.documentElement.scrollWidth > window.innerWidth };
      });
      counts.add(state.sections);
      check(state.shown === lang && state.lang === lang && state.dir === (lang === 'ar' ? 'rtl' : 'ltr') && !state.overflow,
        `プライバシーポリシー 幅 ${width} / ${lang}: その言語だけが表示され、はみ出しがない`, JSON.stringify(state));
      await page.screenshot({ path: path.join(OUT, `privacy-${width}-${lang}.png`), fullPage: true });
    }
    check(counts.size === 1 && !page.errors.length, `プライバシーポリシー 幅 ${width}: 項目の数が4言語でそろい、JavaScript エラーがない`, page.errors.join(' / '));
    await page.context().close();
  }));

  // 外部リンク
  const context = await browser.newContext();
  for (const url of external) {
    const tab = await context.newPage();
    try {
      const status = (await tab.goto(url, { timeout: 20000, waitUntil: 'commit' })).status();
      if (status === 404 || status === 410) check(false, `外部リンク ${url}`, `HTTP ${status}`);
      else console.log(`${status < 400 ? 'PASS' : 'WARN'}  外部リンク ${url} (HTTP ${status})`);
    } catch (e) {
      console.log(`WARN  外部リンク ${url} を確認できない (${e.message.split('\n')[0]})`);
    }
    await tab.close();
  }

  await browser.close();
  server.close();
  console.log(`\nスクリーンショット: ${OUT}\n${failures ? `FAIL が ${failures} 件あります` : 'FAIL はありません'}`);
  process.exitCode = failures ? 1 : 0;
})().catch(e => { console.error(e); process.exit(1); });
