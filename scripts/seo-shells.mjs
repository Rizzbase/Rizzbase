// Build-time SEO shells for /compare, /docs/overview and /pricing.
// Copies the built root dist/index.html for each route and changes only
// the document head (title, description, canonical and social tags) plus
// the plain summary inside #root. The homepage file is left unchanged,
// and the React app replaces the summary when it mounts.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const rootDir = join(dirname(fileURLToPath(import.meta.url)), '..')
const distDir = join(rootDir, 'dist')
const builtRoot = readFileSync(join(distDir, 'index.html'), 'utf8')

const shells = [
  {
    route: 'compare',
    title: 'Rizzbase Compared With SQLite and SQLCipher',
    description:
      'Rizzbase compared with SQLite and SQLCipher: an honest side-by-side of encryption, data model, query language and fit. Choose by the shape of your app, not by a slogan.',
    canonical: 'https://www.rizzbase.tech/compare',
    heading: 'Rizzbase compared with SQLite and SQLCipher.',
    summary: [
      'Rizzbase does not beat SQLite or SQLCipher at everything, and this page will not pretend otherwise. SQLite is the mature local SQL database. SQLCipher adds strong encryption to that mature foundation.',
      'Rizzbase is a local encrypted document database. It stores collections of JSON documents in one encrypted file in V1, while V2 preview uses an encrypted project directory. Local use needs no account and no server.',
    ],
  },
  {
    route: 'docs/overview',
    title: 'Rizzbase Docs and Overview',
    description:
      'Rizzbase Docs overview: thirteen short guides covering the engine, the SDKs, Studio, the CLI and the storage formats for a local encrypted document database you keep.',
    canonical: 'https://www.rizzbase.tech/docs/overview',
    heading: 'Overview',
    summary: [
      'Guides for a database you keep. Thirteen short guides covering the engine, the SDKs, Studio, the CLI and the storage formats. Everything here describes local software running on your own machine.',
      'Rizzbase is a local encrypted document database. A project lives on your device, in storage you control. V1 is one encrypted .rizz file per project; V2 preview uses encrypted pages inside a local directory.',
    ],
  },
  {
    route: 'pricing',
    title: 'Rizzbase Pricing',
    description:
      'Rizzbase pricing: free to run and yours to keep. Local use has no hosted plans, no accounts and no subscriptions because there is no Rizzbase server in the loop.',
    canonical: 'https://www.rizzbase.tech/pricing',
    heading: 'Free to run. Yours to keep.',
    summary: [
      'Local use has no hosted plans, no accounts and no subscriptions, because there is no Rizzbase server in the loop to pay for. The software is free and open source. The only costs are the ones that were always yours.',
      'The full local database ships in every install. The engine and SDKs are free and open source under the MIT License, and the repository is public.',
    ],
  },
]

function setMetaContent(html, predicate, content) {
  let found = false
  const next = html.replace(/<meta\b[^>]*>/gi, (tag) => {
    if (!predicate(tag)) return tag
    found = true
    if (/content="[^"]*"/.test(tag)) {
      return tag.replace(/content="[^"]*"/, 'content="' + content + '"')
    }
    return tag.replace(/\/?>$/, ' content="' + content + '">')
  })
  return { html: next, found }
}

function buildShell(shell) {
  let html = builtRoot
  html = html.replace(/<title>[\s\S]*?<\/title>/i, '<title>' + shell.title + '</title>')

  const metaRules = [
    [(tag) => /name="description"/i.test(tag), shell.description],
    [(tag) => /property="og:title"/i.test(tag), shell.title],
    [(tag) => /property="og:description"/i.test(tag), shell.description],
    [(tag) => /property="og:url"/i.test(tag), shell.canonical],
    [(tag) => /name="twitter:title"/i.test(tag), shell.title],
    [(tag) => /name="twitter:description"/i.test(tag), shell.description],
  ]
  for (const [predicate, content] of metaRules) {
    const result = setMetaContent(html, predicate, content)
    html = result.html
    if (!result.found) {
      throw new Error('seo-shells: missing meta tag for ' + shell.route)
    }
  }

  let canonicalFound = false
  html = html.replace(/<link\b[^>]*rel="canonical"[^>]*>/gi, (tag) => {
    canonicalFound = true
    return tag.replace(/href="[^"]*"/, 'href="' + shell.canonical + '"')
  })
  if (!canonicalFound) {
    throw new Error('seo-shells: missing canonical link for ' + shell.route)
  }

  const paragraphs = shell.summary.map((text) => '<p>' + text + '</p>').join('')
  const summaryHtml =
    '<main style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;' +
    'max-width:720px;margin:40px auto;padding:0 20px;line-height:1.6">' +
    '<h1>' + shell.heading + '</h1>' + paragraphs + '</main>'
  if (/<main style="font-family:system-ui[\s\S]*?<\/main>/.test(html)) {
    html = html.replace(/<main style="font-family:system-ui[\s\S]*?<\/main>/, summaryHtml)
  } else if (html.includes('<div id="root">')) {
    html = html.replace('<div id="root">', '<div id="root">' + summaryHtml)
  } else {
    throw new Error('seo-shells: missing #root fallback for ' + shell.route)
  }
  return html
}

for (const shell of shells) {
  const outPath = join(distDir, shell.route, 'index.html')
  mkdirSync(dirname(outPath), { recursive: true })
  writeFileSync(outPath, buildShell(shell))
  console.log('seo-shells: wrote ' + shell.route + '/index.html')
}
