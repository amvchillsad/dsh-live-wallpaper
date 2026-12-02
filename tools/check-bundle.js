/**
 * Offline self-check for the dsh-live-wallpaper bundle.
 *
 * Verifies the manifest, patch, locale resources, icon bytes and JavaScript
 * syntax without installing anything. Run through the Electron node helper so
 * that reads inside app.asar also work:
 *
 *   powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\asar-run.ps1 `
 *     -Script .\tools\check-bundle.js
 */
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

// The bundle sits next to this tools directory in a working copy, and at the
// repository root in a published repo; both layouts are accepted.
const bundleDir = fs.existsSync(path.resolve(__dirname, '..', 'dsh-live-wallpaper', 'client.js'))
  ? path.resolve(__dirname, '..', 'dsh-live-wallpaper')
  : path.resolve(__dirname, '..')
const problems = []
const notes = []

function check(condition, message) {
  if (!condition) problems.push(message)
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch (error) {
    problems.push(`${path.relative(bundleDir, file)}: invalid JSON (${error.message})`)
    return null
  }
}

/* Manifest ---------------------------------------------------------------- */
const manifest = readJson(path.join(bundleDir, 'package.json'))
const packageName = manifest.name
check(typeof packageName === 'string' && packageName.length > 0, 'package.json: missing name')
check(manifest.type === 'module', 'package.json: "type" must be "module"')
check(typeof manifest.dsh?.bundle?.patch === 'string', 'package.json: missing dsh.bundle.patch')

const clientManifest = manifest.dsh?.client ?? {}
check(clientManifest.platform === 'web', 'package.json: dsh.client.platform must be "web"')
check(clientManifest.immediately === true, 'package.json: dsh.client.immediately should be true')
check(Array.isArray(clientManifest.inject), 'package.json: dsh.client.inject must be an array')

const exportsMap = manifest.exports ?? {}
check(exportsMap['.'] === './index.js', 'package.json: exports["."] must be "./index.js"')
check(exportsMap['./client'] === './client.js', 'package.json: exports["./client"] must be "./client.js"')
check(typeof exportsMap['./locale/*.json'] === 'string', 'package.json: missing "./locale/*.json" export')

/* Patch ------------------------------------------------------------------- */
const patchFile = path.join(bundleDir, 'cordis.patch.yml')
const patch = fs.readFileSync(patchFile, 'utf8')
check(/-\s*insert:/.test(patch), 'cordis.patch.yml: expected an insert list')
check(patch.includes(`name: '${packageName}'`) || patch.includes(`name: "${packageName}"`),
  'cordis.patch.yml: inserted row name must equal the package name')
const rowId = patch.match(/id:\s*([a-z0-9-]+)/i)?.[1]
check(typeof rowId === 'string', 'cordis.patch.yml: inserted row needs an id')
notes.push(`plugin row id: ${rowId}`)

/* Files ------------------------------------------------------------------- */
const requiredFiles = [
  'index.js',
  'client.js',
  'cordis.patch.yml',
  'icon.svg',
  'README.md',
  'locale/en.json',
  'locale/ru.json',
]
for (const file of requiredFiles) {
  check(fs.existsSync(path.join(bundleDir, file)), `missing file: ${file}`)
}
const filesField = manifest.files ?? []
for (const entry of ['index.js', 'client.js', 'cordis.patch.yml', 'icon.svg', 'locale/*.json']) {
  check(filesField.includes(entry), `package.json: "files" must list ${entry}`)
}

/* Locales ----------------------------------------------------------------- */
let detailDeclared = false
for (const locale of ['en', 'ru']) {
  const dictionary = readJson(path.join(bundleDir, 'locale', `${locale}.json`))
  check(typeof dictionary?.meta?.title === 'string' && dictionary.meta.title.length > 3,
    `locale/${locale}.json: missing meta.title`)
  check(typeof dictionary?.meta?.description === 'string' && dictionary.meta.description.length > 20,
    `locale/${locale}.json: missing meta.description`)
  if (typeof dictionary?.meta?.detail === 'string') {
    detailDeclared = true
    const detailPath = path.join(bundleDir, dictionary.meta.detail)
    check(fs.existsSync(detailPath),
      `locale/${locale}.json: meta.detail points to a missing file`)
    if (fs.existsSync(detailPath)) {
      check(fs.statSync(detailPath).size <= 1024 * 1024, `locale/${locale}.json: meta.detail exceeds 1 MiB`)
    }
  }
}
// A declared detail document must ship, otherwise a packed install shows the
// failure state on the plugin page instead of falling back to the README.
if (detailDeclared) {
  check(filesField.includes('docs'), 'package.json: "files" must list "docs" when a locale declares meta.detail')
}

/* Icon -------------------------------------------------------------------- */
const iconPath = path.join(bundleDir, 'icon.svg')
if (fs.existsSync(iconPath)) {
  const icon = fs.readFileSync(iconPath, 'utf8')
  check(icon.length <= 256 * 1024, 'icon.svg: larger than the 256 KiB limit')
  check(/^<svg[\s>]/.test(icon.trim()) || icon.includes('<svg'), 'icon.svg: not an SVG document')
  for (const forbidden of ['<text', '<image', '<script', '<style', 'foreignObject', 'onload=']) {
    check(!icon.includes(forbidden), `icon.svg: must not contain ${forbidden}`)
  }
  check(/viewBox="0 0 36 36"/.test(icon), 'icon.svg: expected viewBox="0 0 36 36"')
}

/* JavaScript -------------------------------------------------------------- */
const moduleRequires = []
for (const file of ['index.js', 'client.js']) {
  const full = path.join(bundleDir, file)
  const source = fs.readFileSync(full, 'utf8')
  // index.js is an ES module; the client half is a classic script. Compile the
  // client half as-is and strip the module keywords for the host half, which
  // catches syntax errors in both without needing module support from the VM.
  const candidate = file === 'index.js' ? source.replace(/^\s*export\s+/gm, '') : source
  try {
    new vm.Script(candidate, { filename: file })
  } catch (error) {
    problems.push(`${file}: syntax error (${error.message})`)
  }
}

const clientSource = fs.readFileSync(path.join(bundleDir, 'client.js'), 'utf8')
const clientId = clientSource.match(/__ModuleLoader__\.load\(\{\s*\n\s*id:\s*'([^']+)'/)?.[1]
check(clientId === packageName, `client.js: module loader id must equal the package name (found ${clientId})`)
for (const match of clientSource.matchAll(/require\(\s*'([^']+)'\s*\)/g)) moduleRequires.push(match[1])
const allowedRequires = ['react']
for (const request of moduleRequires) {
  check(allowedRequires.includes(request), `client.js: unsupported require('${request}')`)
}
check(/ctx\.slots\.inject\('settings\.section'/.test(clientSource), 'client.js: must register a settings section')
check(clientSource.includes("role: 'switch'"), 'client.js: toggles should expose role="switch"')

/* Shell class suffixes used by the transparency rules --------------------- */
const usedSuffixes = [...new Set([...clientSource.matchAll(/\[class\*="_([A-Za-z]+)_?"\]/g)].map((m) => m[1]))]
notes.push(`shell class suffixes used: ${usedSuffixes.join(', ')}`)

// Installed packages resolve from the running Harness; without it (a plain Node
// run on someone else's machine) the shell-resource checks are skipped.
const installRoot = process.env.DSH_INSTALL_DIR === undefined
  ? ''
  : path.join(process.env.DSH_INSTALL_DIR, '..')
const cssOwners = {
  frame: ['dsh-client-ui-layout'],
  centerCol: ['dsh-client-ui-layout'],
  rightbarCol: ['dsh-client-ui-layout'],
  bottomRow: ['dsh-client-ui-layout'],
  sidebarCol: ['dsh-client-ui-layout'],
  root: ['dsh-client-ui-sidebar', 'dsh-client-ui-conversation'],
  scrollFade: ['dsh-client-ui-sidebar'],
  tabHost: ['dsh-web-frontend'],
  card: ['dsh-client-ui-conversation', 'dsh-client-ui-attachment', 'dsh-client-ui-tool'],
  fileCard: ['dsh-client-ui-chat'],
  ioCard: ['dsh-client-ui-tool'],
  composerSeat: ['dsh-client-ui-conversation'],
  bubble: ['dsh-web-frontend', 'dsh-client-ui-goal'],
  markdown: ['dsh-web-frontend'],
  pageBar: ['dsh-client-ui-plugin-manager'],
}
for (const suffix of usedSuffixes) {
  if (installRoot === '') break
  const owners = cssOwners[suffix] ?? []
  let found = false
  for (const owner of owners) {
    const candidates = ['lib/client.js']
    let assetNames = []
    try {
      assetNames = fs.readdirSync(path.join(installRoot, owner, 'dist', 'assets'))
        .filter((name) => name.endsWith('.css'))
    } catch {
      // a package without built assets has only its client module
    }
    for (const relative of candidates.concat(assetNames.map((name) => `dist/assets/${name}`))) {
      const file = path.join(installRoot, owner, relative)
      try {
        if (!fs.existsSync(file)) continue
        if (fs.readFileSync(file, 'utf8').includes(`_${suffix}`)) { found = true; break }
      } catch { /* unreadable candidate */ }
    }
    if (found) break
  }
  check(found, `shell class suffix "_${suffix}" was not found in the installed shell stylesheets`)
}

/* Shell data attributes used as selectors -------------------------------- */
const attributeOwners = installRoot === '' ? {} : {
  'data-phase': [path.join(installRoot, 'dsh-client-ui-conversation', 'lib', 'client.js')],
  'data-home-whale': [path.join(installRoot, 'dsh-client-ui-brand-official', 'lib', 'client.js')],
  'data-ds-dark-theme': [path.join(installRoot, 'dsh-client-ui-theme', 'lib', 'client.js')],
  'data-windows-titlebar': [
    path.join(installRoot, 'dsh-client-ui-layout', 'lib', 'client.js'),
    path.join(installRoot, 'dsh-client-ui-sidebar', 'lib', 'client.js'),
  ],
  'data-natural': [path.join(installRoot, 'dsh-client-ui-plugin-manager', 'lib', 'client.js')],
}
const usedAttributes = [...new Set([...clientSource.matchAll(/\[(data-[a-z-]+)/g)].map((m) => m[1]))]
  .filter((attribute) => attributeOwners[attribute] !== undefined)
notes.push(`shell data attributes used: ${usedAttributes.join(', ')}`)
for (const attribute of usedAttributes) {
  let found = false
  for (const file of attributeOwners[attribute]) {
    try {
      if (fs.readFileSync(file, 'utf8').includes(attribute)) {
        found = true
        break
      }
    } catch {
      // unreadable candidate
    }
  }
  check(found, `shell attribute "${attribute}" was not found in the installed shell sources`)
}

/* Report ------------------------------------------------------------------ */
for (const note of notes) console.log('note: ' + note)
if (problems.length === 0) {
  console.log('CHECK PASSED: bundle is consistent and parses')
  process.exitCode = 0
} else {
  for (const problem of problems) console.log('FAIL: ' + problem)
  process.exitCode = 1
}
