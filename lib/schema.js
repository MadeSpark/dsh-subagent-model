/**
 * dsh-subagent-model — schema shim.
 *
 * TWO consumers, two protocols, and they are NOT the same one:
 *
 * 1. The projection channel (`stateSchema`, `wire.viewSchema`) is a zod-shaped
 *    boundary that calls only `parse` / `safeParse`. Rather than pin the zod
 *    major version of whatever profile installs this bundle, this file provides
 *    exactly that subset with the Harness's validation temperament: a failed
 *    parse THROWS (loud, like zod), and `safeParse` returns the
 *    `{ success, data }` / `{ success, error }` result the unit's own `apply`
 *    uses.
 * 2. Cordis itself validates the exported `Config` BEFORE the plugin fiber
 *    starts, through one exact call:
 *
 *        runtime.Config["~standard"].validate(config)   // index.js resolveConfig
 *
 *    That is Standard Schema v1, not zod's `parse`. A schema that only has
 *    `parse`/`safeParse` has no `"~standard"`, so `undefined.validate(...)`
 *    throws `TypeError: Cannot read properties of undefined (reading
 *    'validate')` and the loader reports the entry as "did not activate" —
 *    exactly how enabling this bundle failed. Every schema built here therefore
 *    also carries the `~standard` interface, and an object schema stands in
 *    `{}` for an absent config the way schemastery's `Schema.object` does
 *    (cordis passes `undefined` when the loader entry has no `config:` key).
 *
 * Supported builder surface (all this bundle needs):
 *   z.object(shape) -> { optional(), strict(), nullable(), parse, safeParse, "~standard" }
 *   z.string()      -> { min(n), optional() }
 *
 * `strict()` marks the object so unknown keys reject — the projection drive must
 * never persist a field the state schema did not declare. Builder methods return
 * new schema objects, so `strict()`/`optional()` never mutate a shared instance.
 */

/** Standard Schema v1 `vendor` string reported by every schema in this file. */
const VENDOR = 'dsh-subagent-model'

/** Sentinel: this schema has no stand-in for an absent (`undefined`) value. */
const NO_ABSENT = Symbol('no absent value')

/** Validation failure carrying the same reason text shape a zod issue has. */
class SchemaError extends Error {
	constructor(message) {
		super(message)
		this.name = 'SchemaError'
		this.issues = [{ code: 'custom', message }]
	}
}

/**
 * Wrap a validator function into the minimal schema object protocol.
 *
 * @param validate - `(value) => { ok, value } | { ok: false, message }`.
 * @param label - namespace for error text (`object`, `string.min(1)`, …).
 * @param absent - what to validate in place of an absent (`undefined`) value on
 *   the Standard Schema boundary only; `NO_ABSENT` (the default) passes
 *   `undefined` through, so `parse`/`safeParse` keep zod's strictness.
 */
function makeSchema(validate, label, absent = NO_ABSENT) {
	const schema = {
		/** Whether an object may omit this key entirely; zod's `.optional()`. */
		optional: false,
		parse(value) {
			const result = validate(value)
			if (result.ok) return result.value
			throw new SchemaError(`${label}: ${result.message}`)
		},
		safeParse(value) {
			const result = validate(value)
			return result.ok
				? { success: true, data: result.value }
				: { success: false, error: new SchemaError(`${label}: ${result.message}`) }
		},
		optional() {
			const optional = makeSchema(
				(value) => (value === undefined ? { ok: true, value: undefined } : validate(value)),
				label,
			)
			optional.optional = true
			return optional
		},
	}
	/**
	 * Standard Schema v1 — the ONLY interface cordis reads a plugin's `Config`
	 * through. Declared enumerable so it also survives inspection and any future
	 * spread; the builders below attach their methods in place regardless.
	 * `validate` must stay synchronous: cordis rejects a thenable result with
	 * "Async config validation is not supported".
	 */
	Object.defineProperty(schema, '~standard', {
		enumerable: true,
		get() {
			return {
				version: 1,
				vendor: VENDOR,
				validate(value) {
					const result = validate(value === undefined && absent !== NO_ABSENT ? absent : value)
					if (result.ok) return { value: result.value }
					return { issues: [{ message: `${label}: ${result.message}` }] }
				},
			}
		},
	})
	return schema
}

/** Whether a value is a plain record (never an array or null). */
function isRecord(value) {
	return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function stringSchema() {
	const schema = makeSchema((value) => {
		if (typeof value !== 'string') return { ok: false, message: 'expected a string' }
		return { ok: true, value }
	}, 'string')
	// Attached in place: spreading into a fresh object literal would drop the
	// non-data `~standard` accessor defined by makeSchema.
	schema.min = (length) =>
		makeSchema((value) => {
			if (typeof value !== 'string') return { ok: false, message: 'expected a string' }
			if (value.length < length) return { ok: false, message: `expected at least ${length} character(s)` }
			return { ok: true, value }
		}, `string.min(${length})`)
	return schema
}

function booleanSchema() {
	return makeSchema((value) => {
		if (typeof value !== 'boolean') return { ok: false, message: 'expected a boolean' }
		return { ok: true, value }
	}, 'boolean')
}

function objectSchema(shape) {
	// `absent = {}`: cordis validates a plugin's `Config` with `undefined` when
	// the loader entry declares no config, and schemastery's object schema
	// resolves that to an empty record rather than failing. `parse`/`safeParse`
	// keep rejecting `undefined`, exactly as zod does.
	const build = (strict) =>
		makeSchema((value) => {
			if (!isRecord(value)) return { ok: false, message: 'expected an object' }
			if (strict) {
				for (const key of Object.keys(value)) {
					if (!Object.prototype.hasOwnProperty.call(shape, key)) {
						return { ok: false, message: `unrecognized key "${key}"` }
					}
				}
			}
			const out = {}
			for (const key of Object.keys(shape)) {
				const field = shape[key]
				const present = Object.prototype.hasOwnProperty.call(value, key) && value[key] !== undefined
				if (!present) {
					if (field.optional === true) continue
					return { ok: false, message: `missing required key "${key}"` }
				}
				const result = field.safeParse(value[key])
				if (!result.success) return { ok: false, message: `${key} — ${result.error.message}` }
				out[key] = result.data
			}
			return { ok: true, value: out }
		}, 'object', {})
	const schema = build(false)
	// Attached in place so the `~standard` accessor survives (see stringSchema).
	schema.strict = () => build(true)
	schema.nullable = () =>
		makeSchema(
			(value) => (value === null ? { ok: true, value: null } : parseInto(schema, value)),
			'object.nullable',
		)
	return schema
}

/** Run one schema's validator and normalize to a result object. */
function parseInto(schema, value) {
	const result = schema.safeParse(value)
	return result.success ? { ok: true, value: result.data } : { ok: false, message: result.error.message }
}

export const z = {
	object: objectSchema,
	string: stringSchema,
	boolean: booleanSchema,
}

export { SchemaError }
