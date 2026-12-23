// Controle du paquet fabrique (dist/win-unpacked) : chaque dependance, et les dependances des dependances, est dans app.asar.
// La 0.4.21 est partie sans 15 d'entre elles (« Cannot find module 'fs-extra' ») : plus jamais. Lance par « npm run package ».
const path = require('node:path')
const asar = require('@electron/asar')
const { version, dependencies } = require('../package.json')
const file = path.join(__dirname, '..', 'dist', 'win-unpacked', 'resources', 'app.asar')
const has = new Set(asar.listPackage(file, { isPack: false }).map((p) => p.replace(/\\/g, '/').replace(/^\//, '')))
const read = (p) => JSON.parse(asar.extractFile(file, path.normalize(p)).toString())
const missing = new Set(), seen = new Set()
// comme Node : cherche le module a cote de celui qui le demande, puis en remontant
const find = (name, from) => {
  for (let dir = from; ; dir = dir.includes('/node_modules/') ? dir.slice(0, dir.lastIndexOf('/node_modules/')) : '') {
    const at = (dir ? dir + '/' : '') + 'node_modules/' + name
    if (has.has(at + '/package.json')) return at
    if (!dir) return null
  }
}
const walk = (deps, from, who) => {
  for (const name of Object.keys(deps ?? {})) {
    const at = find(name, from)
    if (!at) { missing.add(`${name} (demande par ${who})`); continue }
    if (seen.has(at)) continue
    seen.add(at)
    walk(read(at + '/package.json').dependencies, at, name)
  }
}
walk(dependencies, '', 'le launcher')
if (read('package.json').version !== version) missing.add(`version ${read('package.json').version} au lieu de ${version}`)
if (missing.size) { console.error('PAQUET INCOMPLET, NE PAS PUBLIER :\n- ' + [...missing].join('\n- ')); process.exit(1) }
console.log(`Paquet ${version} complet : ${seen.size} modules presents.`)
