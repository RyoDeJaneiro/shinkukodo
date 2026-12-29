// shinkukodo.com の動作確認。使い方は SKILL.md を参照。
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { chromium } = require('playwright');

const ROOT = path.resolve(__dirname, '../../..');
const OUT = path.resolve(process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'shinkukodo-verify-')));
const i18n = JSON.parse(fs.readFileSync(path.join(ROOT, 'src/i18n.json'), 'utf8'));
const LANGS = ['ja', 'en', 'zh', 'ar'];
const WIDTHS = { 375: 812, 768: 1024, 1440: 900 };

let failures = 0;
const check = (ok, name, detail = '') => {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? `\n      ${detail}` : ''}`);
};

const MIME = { '.html': 'text/html; charset=utf-8', '.jpg': 'image/jpeg', '.png': 'image/png', '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.css': 'text/css; charset=utf-8' };

// 本番と同じように、vercel.json のリダイレクトを再現する
const { redirects } = JSON.parse(fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'));
const redirectFor = req => {
  const url = new URL(req.url, 'http://x');
  const match = c => {
    const value = c.type === 'query' ? url.searchParams.get(c.key) : req.headers[c.key];
    return value != null && (!c.value || new RegExp(`^(?:${c.value})$`).test(value));
  };
  return redirects.find(r => r.source === url.pathname && (r.has || []).every(match) && !(r.missing || []).some(match))?.destination;
};
const server = http.createServer((req, res) => {
  const to = redirectFor(req);
  if (to) return res.writeHead(307, { location: to }).end();
  const name = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  const file = path.join(ROOT, name.endsWith('/') ? `${name}index.html` : name);
  if (!file.startsWith(ROOT + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    return res.writeHead(404).end();
  }
  res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}/`;
  const browser = await chromium.launch();

  const open = async (options = {}) => {
    const context = await browser.newContext({ locale: 'ja-JP', viewport: { width: 1440, height: 900 }, ...options });
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    page.errors = [];
    page.on('pageerror', e => page.errors.push(e.message));
    await page.goto(base, { timeout: 30000 });
    await page.waitForSelector('#splash-screen', { state: 'detached' });
    return page;
  };
  const setLang = async (page, lang) => {
    await page.goto(`${base}${lang === 'ja' ? '?lang=ja' : `${lang}/`}`);
    await page.waitForSelector('#splash-screen', { state: 'detached' });
  };

  // 読み込みと翻訳
  let page = await open();
  check(true, 'ページが開き、スプラッシュ画面が消える');
  const builtin = ['html-lang', 'html-dir', 'lang-label', 'page-url', 'alternates'];
  const used = [...new Set([...fs.readFileSync(path.join(ROOT, 'src/index.html'), 'utf8').matchAll(/\{\{([\w-]+)\}\}/g)].map(m => m[1]))].filter(k => !builtin.includes(k));
  for (const lang of LANGS) {
    const missing = used.filter(k => !i18n[lang]?.[k]);
    const unused = Object.keys(i18n[lang] || {}).filter(k => !used.includes(k));
    check(!missing.length && !unused.length, `翻訳キーに過不足がない: ${lang}`, `不足: ${missing} / 未使用: ${unused}`);
  }
  let stale = '';
  try { execFileSync(process.execPath, ['tools/generate.cjs', '--check'], { cwd: ROOT, stdio: 'pipe' }); } catch (e) { stale = `${e.stdout || ''}${e.stderr || ''}` || e.message; }
  check(!stale, '公開用のページと CSS が src/ と一致する（違うときは node tools/generate.cjs）', stale);
  const heads = {};
  for (const lang of LANGS) {
    const html = fs.readFileSync(path.join(ROOT, lang === 'ja' ? '' : lang, 'index.html'), 'utf8');
    heads[lang] = await page.evaluate(h => {
      const d = new DOMParser().parseFromString(h, 'text/html');
      return { lang: d.documentElement.lang, title: d.title, description: d.querySelector('meta[name=description]')?.content,
        canonical: d.querySelector('link[rel=canonical]')?.href, alternates: [...d.querySelectorAll('link[rel=alternate]')].map(l => l.hreflang + l.href).sort().join() };
    }, html);
    const h = heads[lang];
    check(h.lang === lang && h.title === i18n[lang]['meta-title'] && h.description === i18n[lang]['meta-description']
      && h.canonical === `https://www.shinkukodo.com/${lang === 'ja' ? '' : `${lang}/`}` && h.alternates === heads.ja.alternates && h.alternates.split(',').length === 5,
      `検索向けの情報が正しい: ${lang}`, JSON.stringify(h));
  }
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

  // 端末がダークモードで、以前の明暗の設定が残っていても、明るい表示のまま
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.evaluate(() => localStorage.setItem('color-theme', 'dark'));
  await page.reload();
  const light = await page.evaluate(() => ({ background: getComputedStyle(document.body).backgroundColor, saved: localStorage.getItem('color-theme'), toggle: !!document.getElementById('theme-toggle') }));
  check(light.background === 'rgb(250, 250, 250)' && !light.saved && !light.toggle, '端末がダークモードでも明るい表示のまま', JSON.stringify(light));
  await page.emulateMedia({ colorScheme: null });
  const external = await page.$$eval('a[href^="http"]', els => [...new Set(els.map(e => e.href))]);
  await page.context().close();

  // ブラウザの言語による自動選択
  for (const [locale, expected] of [['ja-JP', 'ja'], ['en-US', 'en'], ['zh-CN', 'zh'], ['ar-EG', 'ar'], ['de-DE', 'en']]) {
    page = await open({ locale });
    const actual = await page.evaluate(() => document.documentElement.lang);
    check(actual === expected, `ブラウザの言語 ${locale} で ${expected} が選ばれる`, `実際: ${actual}`);
    await page.context().close();
  }

  // 英語のブラウザで日本語を選んだときも、選んだ言語が保たれる
  page = await open({ locale: 'en-US' });
  await page.locator('#main-header .group .lang-btn[data-lang="ja"]').evaluate(e => e.click());
  await page.waitForURL('**/?lang=ja');
  await page.goto(base);
  await page.waitForURL('**/?lang=ja').catch(() => {});
  check(await page.evaluate(() => document.documentElement.lang) === 'ja', '英語のブラウザで日本語を選ぶと、トップページを開き直しても日本語になる', page.url());
  await page.goto(`${base}zh/`);
  check(await page.evaluate(() => document.documentElement.lang) === 'zh', '言語のページを直接開いたときは、その言語のまま表示する', page.url());
  await page.context().close();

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
      await page.waitForURL('**/en/');
      const noSplash = !await page.isVisible('#splash-screen');
      await page.goto(base);
      switched = noSplash && await page.evaluate(() => document.documentElement.lang === 'en');
    } catch { /* 下で FAIL にする */ }
    check(switched, `幅 ${width}: 画面から言語を切り替えられ、読み込み画面は出ず、トップページを開き直しても保たれる`);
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
    check(!page.errors.length, `幅 ${width}: 操作中に JavaScript エラーがない`, page.errors.join(' / '));
    await page.context().close();
  }));

  // プライバシーポリシー。4言語の本文が1つずつ表示され、項目の数がそろっているか
  await Promise.all([375, 1440].map(async width => {
    const page = await open({ viewport: { width, height: 900 } });
    await page.click('footer a[href^="/privacy.html"]');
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
