/**
 * Activation check against the REAL cordis: does the exported `Config` survive
 * `resolveConfig`?
 *
 *   node test/cordis-config.mjs [path-to-cordis/lib/index.js]
 *
 * Cordis validates a plugin's `Config` with one exact call before the fiber
 * starts:
 *
 *     runtime.Config["~standard"].validate(config)
 *
 * This bundle's schema shim used to expose only `parse`/`safeParse`, so that
 * property was `undefined` and enabling the plugin died with
 * `TypeError: Cannot read properties of undefined (reading 'validate')` — the
 * entry then showed up as "did not activate". `parse`-level parity with zod
 * (test/zod-parity.mjs) cannot catch that: it is a different interface.
 *
 * So this script drives cordis itself, with the real host half and a stub
 * `sessionProjections` service, over every config shape a loader entry can
 * carry. It needs a DSH profile on this machine for `@deepseek-ai/cordis`; if
 * none is present it says so and exits 0.
 */
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const load = (path) => import(pathToFileURL(path).href)

const profileRoot = join(process.env.USERPROFILE ?? '', '.dsh', 'profiles')
const candidates = [
	process.argv[2],
	join(profileRoot, 'node_modules', '@deepseek-ai', 'cordis', 'lib', 'index.js'),
	join(profileRoot, 'desktop', 'node_modules', '@deepseek-ai', 'cordis', 'lib', 'index.js'),
].filter((path) => typeof path === 'string' && existsSync(path))

if (candidates.length === 0) {
	console.log('# no @deepseek-ai/cordis found under ~/.dsh/profiles — skipped')
	process.exit(0)
}

let failures = 0
function check(name, condition, detail) {
	if (condition) {
		console.log(`  ok   ${name}`)
		return
	}
	failures += 1
	console.log(`  FAIL ${name}${detail === undefined ? '' : ` :: ${detail}`}`)
}

const cordisPath = candidates[0]
const { Context } = await load(cordisPath)
const host = await load(join(root, 'lib', 'index.js'))

/** Boot one cordis app, plug the real host half in, report what happened. */
async function activate(raw) {
	const app = new Context()
	// `apply` registers a projection unit; the drive supplies the real service.
	// `effect` requires a disposer back, so the stub returns one.
	app.provide('sessionProjections', { register: () => () => {} })
	try {
		const fiber = app.plugin({ name: host.name, Config: host.Config, inject: host.inject, apply: host.apply }, raw)
		await fiber
		return { ok: true, config: fiber.config }
	} catch (error) {
		return { ok: false, kind: error?.constructor?.name, message: String(error?.message ?? error).split('\n')[0] }
	}
}

console.log(`# driving ${cordisPath}`)

const absent = await activate(undefined)
check('a loader entry with no config activates', absent.ok === true, JSON.stringify(absent))
check('an absent config resolves to {}', JSON.stringify(absent.config) === '{}', JSON.stringify(absent.config))

const empty = await activate({})
check('an empty config activates', empty.ok === true, JSON.stringify(empty))

const inherited = await activate({ showReasoning: true })
check('the default knob still activates', inherited.ok === true && host.__internals.options.showReasoning === true)

const off = await activate({ showReasoning: false })
check('showReasoning:false reaches the fold options', off.ok === true && host.__internals.options.showReasoning === false)

const wrong = await activate({ showReasoning: 'no' })
check('a wrong knob fails as a config error', wrong.ok === false && wrong.kind === 'ValidationError', JSON.stringify(wrong))
check(
	'… and never as a TypeError about "~standard"',
	!String(wrong.message).includes('undefined'),
	String(wrong.message),
)

const extra = await activate({ showReasoning: true, futureKnob: 1 })
check('an unknown key does not block activation', extra.ok === true, JSON.stringify(extra))

// Whatever the loader shape, a TypeError here means the shim lost Standard
// Schema again.
const shapes = [undefined, {}, { showReasoning: true }, { showReasoning: 0 }, { showReasoning: null }, 'x', null, 3]
let typeErrors = 0
for (const shape of shapes) {
	const outcome = await activate(shape)
	if (outcome.ok === false && outcome.kind === 'TypeError') {
		typeErrors += 1
		console.log(`    TypeError for ${JSON.stringify(shape)}: ${outcome.message}`)
	}
}
check('no config shape raises a TypeError', typeErrors === 0)

console.log(failures === 0 ? '\nconfig survives cordis resolveConfig on every shape' : `\n${failures} failure(s)`)
process.exit(failures === 0 ? 0 : 1)
