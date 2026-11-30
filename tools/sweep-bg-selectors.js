const fs = require('node:fs')
const path = require('node:path')

const nm = 'C:\\Users\\pro10\\AppData\\Local\\Programs\\DeepSeek Harness\\resources\\app.asar\\dsh\\node_modules\\@deepseek-ai'
const pkgs = fs.readdirSync(nm).filter((n) => n.startsWith('dsh-client-ui-') || n === 'dsh-web-frontend' || n === 'dsh-web-app')
console.log('scanning', pkgs.length, 'packages')

const seen = new Map()

for (const pkg of pkgs) {
  const files = []
  const roots = [path.join(nm, pkg, 'lib'), path.join(nm, pkg, 'dist', 'assets'), path.join(nm, pkg)]
  for (const root of roots) {
    let entries
    try { entries = fs.readdirSync(root, { withFileTypes: true }) } catch { continue }
    for (const entry of entries) if (entry.isFile() && /\.(js|css)$/.test(entry.name)) files.push(path.join(root, entry.name))
  }
  for (const file of files) {
    let text
    try { text = fs.readFileSync(file, 'utf8') } catch { continue }
    if (!/--dsw-alias-bg-base|--dsw-specific-sidebar-fill/.test(text)) continue
    const rules = []
    let start = 0
    for (let index = 0; index < text.length; index += 1) {
      if (text[index] !== '}') continue
      const block = text.slice(start, index)
      start = index + 1
      const brace = block.indexOf('{')
      if (brace === -1) continue
      rules.push({ selector: block.slice(0, brace).trim(), decls: block.slice(brace + 1) })
    }
    for (const rule of rules) {
      const match = rule.decls.match(/background(?:-color)?\s*:\s*var\((--dsw-(?:alias-bg-base|specific-sidebar-fill))[^)]*\)/)
      if (match === null) continue
      const key = rule.selector + ' :: ' + match[1]
      if (seen.has(key)) continue
      seen.set(key, pkg)
    }
  }
}

for (const [key, pkg] of seen) console.log(pkg.padEnd(32) + ' | ' + key.slice(0, 150))
console.log('\ntotal', seen.size)
