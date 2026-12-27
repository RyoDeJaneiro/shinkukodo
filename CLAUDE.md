# shinkukodo.com

真空工堂（Digital Studio Shinku-Kodo）の公式サイト。ソースは `src/` と `privacy.html`。

- `index.html`、`en/`、`zh/`、`ar/`、`styles.css`、`sitemap.xml` は `node tools/generate.cjs` が作る。直接直さず、`src/` を直してから作り直し、一緒にコミットする。Vercel 側のビルドはない。
- 文言を変える前に `docs/PRODUCT.md`、見た目を変える前に `docs/DESIGN.md` を読む。
- 文言は日本語、英語、中国語、アラビア語を同時に直す。文言は `src/i18n.json` にある。`privacy.html` だけは4言語の本文を直接書いている。
- `src/`、`privacy.html`、画像、`vercel.json` を変えたら、コミットする前に `verify` スキルで確認する。
- 方針と違う変更を頼まれたら、変更に合わせて `docs/` も更新する。
