/**
 * Parity check: this bundle's schema shim vs the real zod the Harness profile
 * ships. The shim only has to agree on the shapes this plugin declares, and the
 * projection drive only calls `parse` / `safeParse` — but a disagreement here
 * would mean a state the drive accepts and the browser never sees, so it is
 * worth proving rather than assuming.
 *
 *   node test/zod-parity.mjs [path-to-zod]
 */
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const zodEntry =
	process.argv[2] ?? join(process.env.USERPROFILE ?? '', '.dsh', 'profiles', 'desktop', 'node_modules', 'zod', 'index.js')

const real = (await import(pathToFileURL(zodEntry).href)).z
const shim = (await import(pathToFileURL(join(root, 'lib', 'schema.js')).href)).z

let failures = 0
function agree(name, build, values) {
	const mine = build(shim)
	const theirs = build(real)
	for (const value of values) {
		const a = mine.safeParse(value)
		const b = theirs.safeParse(value)
		const sameOk = a.success === b.success
		const sameValue = !a.success || JSON.stringify(a.data) === JSON.stringify(b.data)
		if (sameOk && sameValue) {
			console.log(`  ok   ${name} :: ${JSON.stringify(value)}`)
			continue
		}
		failures += 1
		console.log(
			`  FAIL ${name} :: ${JSON.stringify(value)} -> shim ${JSON.stringify(a)} vs zod ${JSON.stringify(b)}`,
		)
	}
	// `parse` must throw for both on an invalid value.
	const bad = values.find((value) => !theirs.safeParse(value).success)
	if (bad !== undefined) {
		const throws = (schema) => {
			try {
				schema.parse(bad)
				return false
			} catch {
				return true
			}
		}
		const both = throws(mine) && throws(theirs)
		if (both) console.log(`  ok   ${name} :: parse throws on ${JSON.stringify(bad)}`)
		else {
			failures += 1
			console.log(`  FAIL ${name} :: parse-throw disagreement on ${JSON.stringify(bad)}`)
		}
	}
}

console.log(`# comparing against ${zodEntry}`)

agree(
	'descriptor schema',
	(z) => z.object({ agentProvider: z.string().min(1).optional(), agentModel: z.string().min(1).optional(), agentReasoningEffort: z.string().min(1).optional() }),
	[
		{},
		{ agentProvider: 'tx', agentModel: 'deepseek-v4.1-flash', agentReasoningEffort: 'high' },
		{ agentModel: 'grok-4.7' },
		{ agentModel: '' },
		{ agentModel: 5 },
		null,
		[],
		'x',
	],
)

agree(
	'state schema',
	(z) => z.object({ provider: z.string().min(1).optional(), model: z.string().min(1).optional(), effort: z.string().min(1).optional() }).strict(),
	[{}, { provider: 'tx', model: 'm', effort: 'max' }, { model: 'm', extra: true }, { model: '' }, { model: 1 }, null, []],
)

// zod v4 has no `.nullable()` on a strict object, so the nullable arm is built
// the way this bundle must build it against the real library: wrap the object.
agree(
	'view schema',
	(z) => z.object({ provider: z.string().min(1).optional(), model: z.string().min(1).optional(), effort: z.string().min(1).optional() }).nullable(),
	[null, {}, { model: 'grok-4.7' }, { model: 7 }, { provider: 'p', model: 'm', effort: 'low' }, undefined, 'x'],
)

// Required-key handling is where a hand-written shim silently diverges: a
// missing non-optional field must fail, exactly as zod fails it.
agree(
	'required keys',
	(z) => z.object({ provider: z.string().min(1), model: z.string().min(1), effort: z.string().min(1).optional() }),
	[
		{ provider: 'p', model: 'm' },
		{ provider: 'p', model: 'm', effort: 'high' },
		{ provider: 'p' },
		{ model: 'm' },
		{},
		{ provider: undefined, model: 'm' },
		{ provider: 'p', model: 'm', effort: undefined },
		null,
		'x',
	],
)

// The nested request/header shape this plugin actually parses.
agree(
	'request header',
	(z) => z.object({ header: z.object({ config: z.object({ provider: z.string().min(1), model: z.string().min(1), reasoningEffort: z.string().min(1).optional() }) }) }),
	[
		{ header: { config: { provider: 'tx', model: 'glm-5.3' } } },
		{ header: { config: { provider: 'tx', model: 'glm-5.3', reasoningEffort: 'max' } } },
		{ header: { config: { provider: 'tx' } } },
		{ header: { config: {} } },
		{ header: {} },
		{},
		{ header: { config: null } },
		{ header: null },
	],
)

console.log(failures === 0 ? '\nshim agrees with zod on every case' : `\n${failures} disagreement(s)`)
process.exit(failures === 0 ? 0 : 1)
