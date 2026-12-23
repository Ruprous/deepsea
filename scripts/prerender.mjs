// vite build のあとに実行し、dist/index.html を雛形に URL ごとの HTML と sitemap.xml を書き出す。
// sitemap.xml には、詳細ページに載るサイト内の画像も入れる（Google の画像サイトマップ拡張）。
//   /            -> dist/index.html          /work       -> dist/work.html       /work/<id> -> dist/work/<id>.html
//   /lab, /about, /origin, /contact も同じ（/lab/<id> は dist/lab/<id>.html）
// src/data/redirects.json（旧id → 新id）は、旧URLに転送ページ dist/<kind>/<旧id>.html を書き出す（OGP は新URLと同じ）。
// 各 HTML は <title>・description・canonical・OGP を差し替え、#root に静的な本文を入れる。
// 本文は React の createRoot が描画時に置き換える。見た目は変えない。
// OGP 画像は dist/images/_gen/ogp/ に JPEG を作る（横長は幅1200px以下、縦長などは 1200x630 に収める）。
import { readFile, writeFile, mkdir, copyFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const dist = path.join(root, 'dist')
const publicDir = path.join(root, 'public')
const SITE = 'https://ruprous.me'
const OGP_WIDTH = 1200
const OGP_HEIGHT = 630
const OGP_RATIO_MIN = 1.4
const OGP_RATIO_MAX = 2.1
const DEFAULT_OGP = { url: `${SITE}/og-image.png?v=2`, width: 1200, height: 630 }
const MARK = '<!--ssg-->'

const readJson = async file => JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, ''))
const seo = await readJson(path.join(root, 'src', 'data', 'seo.json'))
const byDateDesc = (a, b) => (!a.date ? 1 : !b.date ? -1 : b.date.localeCompare(a.date))
const works = (await readJson(path.join(root, 'src', 'data', 'works.json'))).sort(byDateDesc)
const lab = (await readJson(path.join(root, 'src', 'data', 'lab.json'))).sort(byDateDesc)
for (const e of [...works, ...lab]) {
  if (!/^[A-Za-z0-9_-]+$/.test(e.id)) throw new Error(`id が URL・ファイル名に向かない: ${e.id}`)
}

const template = await readFile(path.join(dist, 'index.html'), 'utf8')
if (template.includes(MARK)) throw new Error('dist/index.html は処理済み。npm run build からやり直す')

// ── 文字列 ────────────────────────────────────────────────
const escText = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const escAttr = s => escText(s).replace(/"/g, '&quot;')
const multiline = s => escText(s).replace(/\r?\n/g, '<br />')
const overview = e => (e.sections?.find(s => s.heading === '概要') ?? e.sections?.[0])?.body ?? ''
function describe(e, limit = 120) {
  const t = overview(e).replace(/\s+/g, ' ').trim()
  return t.length > limit ? `${t.slice(0, limit - 1)}…` : t
}
/** サイトの utils/formatDate.ts と同じ：月・日を2桁にそろえる */
function fmtDate(date) {
  const sep = date.includes('.') ? '.' : '-'
  return date.split(sep).map((p, i) => (i === 0 ? p : p.padStart(2, '0'))).join(sep)
}
/** サイトの utils/img.ts の fullSrc と同じ */
const fullSrc = src =>
  src.startsWith('/images/') && /\.(jpe?g|png)$/i.test(src)
    ? src.replace('/images/', '/images/_gen/full/').replace(/\.[^./]+$/, '.webp')
    : src

/** 詳細ページに載るサイト内の画像（メイン → ギャラリーの順）。YouTube など外部の画像は含めない */
const pageImages = e => [e.thumbnail, ...(e.images ?? [])].filter(src => src?.startsWith('/')).map(fullSrc)

// ── OGP 画像 ──────────────────────────────────────────────
async function youtubeThumb(id) {
  for (const name of ['maxresdefault', 'mqdefault']) {
    const url = `https://img.youtube.com/vi/${id}/${name}.jpg`
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(10000) })
      if (!res.ok) continue
      const { width, height } = await sharp(Buffer.from(await res.arrayBuffer())).metadata()
      if (width > 120) return { url, width, height } // maxresdefault が無い時は 120x90 の代替画像が返る
    } catch { /* 次の候補へ */ }
  }
  return { url: `https://img.youtube.com/vi/${id}/mqdefault.jpg`, width: 320, height: 180 }
}

/**
 * 横長（比率 OGP_RATIO_MIN〜MAX）の画像は 幅1200px 以下にそのまま縮める。
 * 縦長・正方形ぎみ・極端な横長は SNS で比率注意になるので、1200x630 に収める：
 * 作品は切らずに全体を載せ、余白には作品自身をぼかして敷く。
 */
async function makeOgp(src, out) {
  const open = () => sharp(src, { limitInputPixels: false }).rotate().flatten({ background: '#ffffff' })
  const m = await sharp(src, { limitInputPixels: false }).metadata()
  const [w, h] = (m.orientation ?? 1) >= 5 ? [m.height, m.width] : [m.width, m.height]
  const ratio = w / h
  const jpeg = { quality: 82, mozjpeg: true }

  if (ratio >= OGP_RATIO_MIN && ratio <= OGP_RATIO_MAX) {
    return open().resize({ width: OGP_WIDTH, withoutEnlargement: true }).jpeg(jpeg).toFile(out)
  }
  const pad = ratio > OGP_RATIO_MAX ? 30 : 0 // 極端な横長は上下左右に少し余白、縦長・正方形ぎみは高さいっぱい
  const fg = await open()
    .resize({ width: OGP_WIDTH - pad * 2, height: OGP_HEIGHT - pad * 2, fit: 'inside' })
    .png()
    .toBuffer()
  const bg = await open()
    .resize({ width: OGP_WIDTH, height: OGP_HEIGHT, fit: 'cover' })
    .blur(28)
    .linear(0.88, 255 * 0.12) // 少し白に寄せて、前の作品を目立たせる
    .png()
    .toBuffer()
  return sharp(bg).composite([{ input: fg, gravity: 'centre' }]).jpeg(jpeg).toFile(out)
}

async function ogpImage(kind, e) {
  if (e.thumbnail?.startsWith('/')) {
    const src = path.join(publicDir, e.thumbnail.split('?')[0])
    if (existsSync(src)) {
      const rel = `images/_gen/ogp/${kind}/${e.id}.jpg`
      await mkdir(path.join(dist, path.dirname(rel)), { recursive: true })
      const { width, height } = await makeOgp(src, path.join(dist, rel))
      return { url: `${SITE}/${rel}`, width, height }
    }
    console.warn(`[prerender] サムネイルが見つからない: ${e.id} ${e.thumbnail}`)
  } else if (e.thumbnail) {
    return { url: e.thumbnail } // 外部URL。大きさが分からないので width / height は出さない
  } else if (e.youtubeId) {
    return youtubeThumb(e.youtubeId)
  }
  return DEFAULT_OGP
}

async function mapLimit(list, limit, fn) {
  const out = new Array(list.length)
  let i = 0
  await Promise.all(Array.from({ length: limit }, async () => {
    while (i < list.length) { const n = i++; out[n] = await fn(list[n]) }
  }))
  return out
}

// ── 本文（#root に入れる静的な内容） ──────────────────────
const NAV = `<nav><a href="/">Home</a> / <a href="/work">Work</a> / <a href="/about">About</a> / <a href="/contact">Contact</a></nav>`
const wrap = inner =>
  `<main style="max-width:960px;margin:0 auto;padding:24px 16px">${NAV}${inner}</main>`

const FIXED_H1 = { '/': 'Ruprous', '/work': 'Work', '/lab': 'Lab', '/about': 'About', '/origin': 'Origin', '/contact': 'Contact' }

function fixedBody(url) {
  const extra = url === '/about'
    ? `<p><a href="/origin">Origin</a> / <a href="/lab">Lab</a></p>`
    : ''
  return wrap(`<h1>${escText(FIXED_H1[url])}</h1>${extra}`)
}

function listBody(kind, list) {
  const items = list.map(e => `<li><a href="/${kind}/${e.id}">${escText(e.title)}</a></li>`).join('')
  return wrap(`<h1>${kind === 'lab' ? 'Lab' : 'Work'}</h1><ul>${items}</ul>`)
}

function detailBody(e) {
  const link = (url, label) => `<a href="${escAttr(url)}" rel="noopener noreferrer">${escText(label)}</a>`
  const links = [
    ...(e.youtubeId ? [{ label: 'YouTubeで見る', url: `https://www.youtube.com/watch?v=${e.youtubeId}` }] : []),
    ...(e.links ?? []),
  ]
  const credits = (e.credit ?? []).map(c =>
    typeof c === 'string'
      ? `<li>${escText(c)}</li>`
      : `<li>${escText(c.role)}：${c.url ? link(c.url, c.name) : escText(c.name)}</li>`)
  return wrap([
    `<article><h1>${escText(e.title)}</h1>`,
    e.thumbnail ? `<p><img src="${escAttr(fullSrc(e.thumbnail))}" alt="${escAttr(e.title)}" style="max-width:100%;height:auto" /></p>` : '',
    ...(e.sections ?? []).map(s => `<section>${s.heading ? `<h2>${escText(s.heading)}</h2>` : ''}<p>${multiline(s.body)}</p></section>`),
    ...(e.images ?? []).map((src, i) =>
      `<p><img src="${escAttr(fullSrc(src))}" alt="${escAttr(`${e.title} - ${i + 1}`)}" loading="lazy" style="max-width:100%;height:auto" /></p>`),
    e.client?.length ? `<p>クライアント：${e.client.map(escText).join('、')}</p>` : '',
    credits.length ? `<h2>クレジット</h2><ul>${credits.join('')}</ul>` : '',
    e.date ? `<p>日付：${escText(fmtDate(e.date))}</p>` : '',
    links.length ? `<ul>${links.map(l => `<li>${link(l.url, l.label)}</li>`).join('')}</ul>` : '',
    '</article>',
  ].join(''))
}

// ── HTML の差し替え ───────────────────────────────────────
function setMeta(html, attr, key, content) {
  const re = new RegExp(`([ \\t]*)<meta\\s+${attr}="${key}"\\s+content="[^"]*"\\s*/>(\\r?\\n)?`)
  if (!re.test(html)) throw new Error(`雛形に <meta ${attr}="${key}"> が無い`)
  return html.replace(re, (_, indent, nl = '') => (content == null ? '' : `${indent}<meta ${attr}="${key}" content="${escAttr(content)}" />${nl}`))
}

function render({ url, title, description, image, imageAlt, body, redirectFrom }) {
  const canonical = url === '/' ? `${SITE}/` : `${SITE}${url}`
  let html = template
  if (!html.includes('<title>Ruprous</title>')) throw new Error('雛形に <title>Ruprous</title> が無い')
  // redirectFrom がある時は、旧URLに置く転送ページ。新URLのページと同じ内容・同じOGPで、開いた人だけ新URLへ飛ばす
  const jump = redirectFrom
    ? `\n    <meta http-equiv="refresh" content="0;url=${escAttr(url)}" />\n    <script>location.replace(${JSON.stringify(url)}+location.search+location.hash)</script>`
    : ''
  html = html.replace('<title>Ruprous</title>', () => `<title>${escText(title)}</title>${jump}`)
  html = setMeta(html, 'name', 'description', description)
  html = html.replace(/(<meta\s+name="description"[^>]*\/>)(\r?\n)([ \t]*)/, (_, tag, nl, indent) =>
    `${tag}${nl}${indent}<link rel="canonical" href="${escAttr(canonical)}" />${nl}${indent}`)
  html = setMeta(html, 'property', 'og:title', title)
  html = setMeta(html, 'property', 'og:description', description)
  html = setMeta(html, 'property', 'og:url', canonical)
  html = setMeta(html, 'property', 'og:image', image.url)
  html = setMeta(html, 'property', 'og:image:width', image.width ? String(image.width) : null)
  html = setMeta(html, 'property', 'og:image:height', image.height ? String(image.height) : null)
  if (imageAlt) html = setMeta(html, 'property', 'og:image:alt', imageAlt)
  html = setMeta(html, 'name', 'twitter:title', title)
  html = setMeta(html, 'name', 'twitter:description', description)
  html = setMeta(html, 'name', 'twitter:image', image.url)
  if (!html.includes('<div id="root"></div>')) throw new Error('雛形に <div id="root"></div> が無い')
  return html.replace('<div id="root"></div>', () => `<div id="root">${MARK}${body}</div>`)
}

// ── ページ一覧 ────────────────────────────────────────────
const pages = []
for (const [url, p] of Object.entries(seo.pages)) {
  const body = url === '/work' ? listBody('work', works) : url === '/lab' ? listBody('lab', lab) : fixedBody(url)
  pages.push({ url, title: p.title, description: p.description, image: DEFAULT_OGP, body })
}
const details = [...works.map(e => ['work', e]), ...lab.map(e => ['lab', e])]
const images = await mapLimit(details, 6, ([kind, e]) => ogpImage(kind, e))
details.forEach(([kind, e], i) => pages.push({
  url: `/${kind}/${e.id}`,
  title: `${e.title}${seo.titleSuffix}`,
  description: describe(e) || seo.pages[`/${kind}`].description,
  image: images[i],
  imageAlt: images[i] === DEFAULT_OGP ? undefined : e.title, // 既定画像のときは雛形の alt（サイトの説明）のまま
  body: detailBody(e),
  images: pageImages(e),
}))

for (const p of pages) {
  const file = path.join(dist, p.url === '/' ? 'index.html' : `${p.url.slice(1)}.html`)
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, render(p), 'utf8')
}

// 旧id → 新id の転送ページ（SNS に貼った旧URLを生かすため）。sitemap には入れない
const redirects = await readJson(path.join(root, 'src', 'data', 'redirects.json'))
let redirectCount = 0
for (const [kind, map] of Object.entries(redirects)) {
  for (const [from, to] of Object.entries(map)) {
    if (!/^[A-Za-z0-9_-]+$/.test(from)) throw new Error(`転送元の id が URL に向かない: ${from}`)
    const target = pages.find(p => p.url === `/${kind}/${to}`)
    if (!target) throw new Error(`転送先が存在しない: /${kind}/${to}（転送元 ${from}）`)
    if (pages.some(p => p.url === `/${kind}/${from}`)) throw new Error(`転送元が実在の作品と重なっている: /${kind}/${from}`)
    await writeFile(path.join(dist, kind, `${from}.html`), render({ ...target, redirectFrom: `/${kind}/${from}` }), 'utf8')
    // 旧URLの時代に SNS などが覚えた OGP 画像のURLも、同じ画像で生かしておく
    const ogpNew = path.join(dist, 'images', '_gen', 'ogp', kind, `${to}.jpg`)
    if (existsSync(ogpNew)) await copyFile(ogpNew, path.join(dist, 'images', '_gen', 'ogp', kind, `${from}.jpg`))
    redirectCount++
  }
}

const sitemap = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">',
  ...pages.map(p => {
    const images = (p.images ?? []).map(src => `<image:image><image:loc>${escText(`${SITE}${encodeURI(src)}`)}</image:loc></image:image>`)
    return `  <url><loc>${SITE}${p.url}</loc>${images.join('')}</url>`
  }),
  '</urlset>',
  '',
].join('\n')
await writeFile(path.join(dist, 'sitemap.xml'), sitemap, 'utf8')

console.log(`[prerender] ${pages.length} pages (固定 ${Object.keys(seo.pages).length} / 作品 ${works.length} / Lab ${lab.length}) + sitemap.xml (画像 ${pages.reduce((n, p) => n + (p.images?.length ?? 0), 0)} 件) + 転送 ${redirectCount} 件`)
