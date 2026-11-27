/**
 * Verify every theme token this plugin references actually exists in the shipped
 * Harness CSS. A token that is invented fails silently — `var(--nope)` simply
 * resolves to nothing and the element loses its color — so this is a
 * correctness check, not a lint.
 *
 *   node test/tokens.mjs [path-to-app.asar]
 *
 * Reads the app bundle directly (plain `node:fs` + `node:zlib`, no asar
 * dependency), so it needs neither a checkout nor the extraction cache.
 */
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { join } from 'node:path'

const require = createRequire(import.meta.url)

/** Default app bundle location for this machine's install. */
const DEFAULT_ASAR = process.env.DSH_ASAR ?? 'D:\\Ides\\DSH\\resources\\app.asar'

/** Parse one asar archive into a `{ path -> Buffer }` reader using only node APIs. */
function openAsar(archive) {
	const fs = require('node:fs')
	const fd = fs.openSync(archive, 'r')
	const header = Buffer.alloc(16)
	fs.readSync(fd, header, 0, 16, 0)
	const headerSize = header.readUInt32LE(4)
	const jsonLength = header.readUInt32LE(12)
	const json = Buffer.alloc(jsonLength)
	fs.readSync(fd, json, 0, jsonLength, 16)
	const tree = JSON.parse(json.toString('utf8'))
	const base = 16 + headerSize
	const files = []
	;(function walk(node, prefix) {
		for (const name of Object.keys(node.files ?? {})) {
			const child = node.files[name]
			const path = `${prefix}/${name}`
			if (child.files) walk(child, path)
			else files.push({ path, size: child.size ?? 0, offset: Number(child.offset) })
		}
	})(tree, '')
	return {
		files,
		read(file) {
			const buffer = Buffer.alloc(file.size)
			fs.readSync(fd, buffer, 0, file.size, base + file.offset)
			return buffer
		},
	}
}

const archive = openAsar(process.argv[2] ?? DEFAULT_ASAR)
const corpus = []
for (const file of archive.files) {
	if (file.size > 8 * 1024 * 1024) continue
	// Standalone CSS files matter: StateDot's spinner colors live in a real
	// `.module.css`, not inside the JS bundle.
	if (!/\.(js|mjs|cjs|css)$/.test(file.path)) continue
	let text
	try {
		text = archive.read(file).toString('utf8')
	} catch {
		continue
	}
	if (text.includes('--dsw-') || text.includes('--dsh-')) corpus.push(text)
}

const known = new Set()
for (const text of corpus) for (const match of text.matchAll(/--d(?:sw|sh)-[a-z0-9-]+/g)) known.add(match[0])

// The tokens the plugin's own CSS consumes — every one must resolve.
const REQUIRED = [
	'--dsh-composer-side-clearance',
	'--dsh-composer-dock-inset',
	'--dsh-composer-card-max-width',
	'--dsw-radius-sm',
	'--dsw-radius-md',
	'--dsw-radius-lg',
	'--dsw-elevation-panel',
	'--dsw-elevation-prominent',
	'--dsw-specific-menu',
	'--dsw-menu-backdrop-filter',
	'--dsw-alias-border-l1',
	'--dsw-alias-border-l2',
	'--dsw-alias-fill-l2',
	'--dsw-alias-label-primary',
	'--dsw-alias-label-primary-dimmed',
	'--dsw-alias-label-secondary',
	'--dsw-alias-label-tertiary',
	'--dsw-alias-label-caption',
	'--dsw-alias-interactive-bg-hover',
	'--dsw-alias-interactive-bg-hover-danger',
	'--dsw-alias-state-business-primary',
	'--dsw-alias-state-error-primary',
	'--dsw-alias-state-idle-primary',
	'--dsw-alias-state-success-primary',
	'--dsw-focus-ring-width',
	'--dsw-focus-ring-color',
	'--dsw-alias-scrollbar-bg-l2',
	'--dsw-alias-scrollbar-hover-l2',
]

let failures = 0
console.log(`# read ${corpus.length} CSS-bearing modules from ${process.argv[2] ?? DEFAULT_ASAR}`)
console.log(`# ${known.size} distinct theme tokens declared

`)
for (const token of REQUIRED) {
	if (known.has(token)) {
		console.log(`  ok   ${token}`)
		continue
	}
	failures += 1
	console.log(`  MISSING ${token}`)
}

// Whatever the shipped client bundle references at runtime must also resolve.
const client = require('node:fs').readFileSync(join(import.meta.dirname, '..', 'lib', 'client.js'), 'utf8')
const css = client.slice(client.indexOf('const CSS = `'), client.indexOf('const STYLE_TAG_ID'))
const referenced = new Set()
for (const match of css.matchAll(/var\((--d(?:sw|sh)-[a-z0-9-]+)/g)) referenced.add(match[1])
console.log(`\n# tokens referenced by lib/client.js: ${referenced.size}`)
for (const token of referenced) {
	if (known.has(token)) continue
	failures += 1
	console.log(`  MISSING ${token}`)
}

console.log(failures === 0 ? '\nevery referenced token exists in the shipped CSS' : `\n${failures} unknown token(s)`)
process.exit(failures === 0 ? 0 : 1)
