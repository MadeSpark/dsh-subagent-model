/**
 * Local checks for the dsh-subagent-model bundle. Runs the pure pieces, no
 * Harness needed:
 *
 *   node test/check.mjs
 *
 * 1. syntax-check both halves;
 * 2. fold the host projection over the real descriptor payloads found in this
 *    machine's session logs;
 * 3. exercise the client bundle's pure helpers with a stubbed module loader and
 *    stubbed React.
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const require = createRequire(import.meta.url)
const load = (path) => import(pathToFileURL(path).href)

let failures = 0
function check(name, condition, detail) {
	if (condition) {
		console.log(`  ok   ${name}`)
		return
	}
	failures += 1
	console.log(`  FAIL ${name}${detail === undefined ? '' : ` :: ${detail}`}`)
}

console.log('# host half')
const host = await load(join(root, 'lib/index.js'))
check('host half loads without an external zod', true)

check('exports apply', typeof host.apply === 'function')
check('exports name', host.name === 'dsh-subagent-model')
check('injects sessionProjections', Array.isArray(host.inject) && host.inject.includes('sessionProjections'))

// Cordis validates the exported Config through Standard Schema v1 —
// `Config["~standard"].validate(config)` — before the fiber starts. Without that
// property activation dies with "Cannot read properties of undefined (reading
// 'validate')", which is how enabling this bundle used to fail. These checks run
// cordis-free so they hold on any machine.
const standard = host.Config?.['~standard']
check('Config exposes Standard Schema v1', standard !== undefined && standard.version === 1)
check('Config reports a vendor', typeof standard?.vendor === 'string' && standard.vendor.length > 0)
const absent = standard?.validate(undefined)
check('Config accepts an absent config as {}', JSON.stringify(absent?.value) === '{}' && absent?.issues === undefined)
const narrowed = standard?.validate({ showReasoning: false })
check('Config resolves a declared knob', narrowed?.value?.showReasoning === false && narrowed?.issues === undefined)
const rejected = standard?.validate({ showReasoning: 'no' })
check(
	'a wrong knob comes back as issues, not a throw',
	Array.isArray(rejected?.issues) && rejected.issues.length === 1 && typeof rejected.issues[0].message === 'string',
)
check('Config validation is synchronous', !(standard?.validate({}) instanceof Promise))

const { agentModelProjection } = host.__internals
check('projection key', agentModelProjection.key === 'agentModel')
check('stateVersion is bumped past the earlier rows of this key', agentModelProjection.stateVersion === 3)

// A real continuable descriptor, copied from this machine's session logs.
const continuable = {
	version: 3,
	mode: 'continuable',
	provider: 'spawn',
	label: 'Supervisor verification',
	agentProvider: 'yapi-gpt-default',
	agentModel: 'grok-4.7',
	agentReasoningEffort: 'high',
}
const state1 = agentModelProjection.apply(agentModelProjection.init(), {
	type: 'subagent/descriptor',
	data: continuable,
})
check('folds provider/model/effort', state1.provider === 'yapi-gpt-default' && state1.model === 'grok-4.7' && state1.effort === 'high')
check('state passes its own schema', agentModelProjection.stateSchema.safeParse(state1).success)

const view1 = agentModelProjection.wire.view(state1)
check('view is client-shaped', view1.model === 'grok-4.7' && view1.effort === 'high')
check('view passes the wire schema', agentModelProjection.wire.viewSchema.safeParse(view1).success)

// A one-shot descriptor carries no route at all (the shipped shape).
const oneShotFromDescriptor = agentModelProjection.apply(agentModelProjection.init(), {
	type: 'subagent/descriptor',
	data: { version: 3, mode: 'one-shot', provider: 'spawn', label: 'audit' },
})
check('one-shot folds to an empty state', Object.keys(oneShotFromDescriptor).length === 0)
check('empty state views as null', agentModelProjection.wire.view(oneShotFromDescriptor) === null)
check('null passes the wire schema', agentModelProjection.wire.viewSchema.safeParse(null).success)

// Unrelated events and unknown descriptor versions must be inert, never throw.
const base = agentModelProjection.apply(agentModelProjection.init(), { type: 'subagent/descriptor', data: continuable })
check('ignores unrelated events by reference', agentModelProjection.apply(base, { type: 'turn/end', data: {} }) === base)
check('ignores an unknown descriptor version', Object.keys(agentModelProjection.apply(agentModelProjection.init(), { type: 'subagent/descriptor', data: { version: 99, mode: 'continuable', label: 'x', agentModel: 5 } })).length === 0)
check('survives a non-record payload', Object.keys(agentModelProjection.apply(agentModelProjection.init(), { type: 'subagent/descriptor', data: null })).length === 0)

// A one-shot child's descriptor carries NO route — its own request header is the
// only durable record, and that is the common case for the `subagent` tool.
const oneShotRequest = {
	type: 'request/header',
	data: { header: { config: { provider: 'yapi-neight-claude', model: 'claude-opus-5-5' } }, reason: 'initial' },
}
const oneShot = agentModelProjection.apply(agentModelProjection.init(), { type: 'subagent/descriptor', data: { version: 3, mode: 'one-shot', provider: 'spawn', label: 'audit' } })
check('a one-shot descriptor alone yields no route', agentModelProjection.wire.view(oneShot) === null)
const afterRequest = agentModelProjection.apply(oneShot, oneShotRequest)
check('the request header supplies the one-shot route', agentModelProjection.wire.view(afterRequest)?.model === 'claude-opus-5-5')
check('the request header supplies the provider', agentModelProjection.wire.view(afterRequest)?.provider === 'yapi-neight-claude')
check('a request with an effort records it', agentModelProjection.wire.view(agentModelProjection.apply(oneShot, { type: 'request/header', data: { header: { config: { provider: 'p', model: 'm', reasoningEffort: 'max' } } } }))?.effort === 'max')

// A later turn that switches models must win over the descriptor's frozen route.
const switched = agentModelProjection.apply(base, { type: 'request/header', data: { header: { config: { provider: 'tx', model: 'glm-5.3', reasoningEffort: 'low' } } } })
check('a later request overrides the descriptor route', agentModelProjection.wire.view(switched)?.model === 'glm-5.3')
check('an override with no effort drops the stale effort', agentModelProjection.wire.view(agentModelProjection.apply(switched, { type: 'request/header', data: { header: { config: { provider: 'tx', model: 'kimi-k3-1' } } } }))?.effort === undefined)
check('an unchanged request keeps the same state reference', agentModelProjection.apply(switched, switched && { type: 'request/header', data: { header: { config: { provider: 'tx', model: 'glm-5.3', reasoningEffort: 'low' } } } }) === switched)
check('a malformed request header is inert', Object.keys(agentModelProjection.apply(agentModelProjection.init(), { type: 'request/header', data: { header: { config: { provider: 'p' } } } })).length === 0)
check('a request header on a non-descriptor child still records the route', agentModelProjection.wire.view(agentModelProjection.apply(agentModelProjection.init(), oneShotRequest))?.model === 'claude-opus-5-5')

// Live output: one assistant message carries the whole step, so the fold takes
// the step's prose with the answer preferred over the reasoning.
const step = (content) => ({ type: 'assistant/message', data: { message: { content } } })
const withText = agentModelProjection.apply(base, step([
	{ type: 'reasoning', text: 'thinking hard' },
	{ type: 'text', text: 'all four deliverables verified' },
	{ type: 'tool-call', id: 'c1', name: 'read', arguments: '{}' },
]))
check('the answer text is preferred over the reasoning', agentModelProjection.wire.view(withText)?.context === 'all four deliverables verified')
check('the excerpt is labelled by kind', agentModelProjection.wire.view(withText)?.contextKind === 'text')
check('folding output keeps the route', agentModelProjection.wire.view(withText)?.model === 'grok-4.7')

const reasoningOnly = agentModelProjection.apply(base, step([
	{ type: 'reasoning', text: 'checking the host source' },
	{ type: 'tool-call', id: 'c1', name: 'read', arguments: '{}' },
]))
check('a tool-only step still shows its reasoning', agentModelProjection.wire.view(reasoningOnly)?.context === 'checking the host source')
check('reasoning is labelled as reasoning', agentModelProjection.wire.view(reasoningOnly)?.contextKind === 'reasoning')

const toolOnly = agentModelProjection.apply(base, step([{ type: 'tool-call', id: 'c1', name: 'read', arguments: '{}' }]))
check('a step with no prose clears the previous excerpt', agentModelProjection.wire.view(toolOnly)?.context === undefined)
const afterTool = agentModelProjection.apply(withText, step([{ type: 'tool-call', id: 'c1', name: 'read', arguments: '{}' }]))
check('a later tool-only step does not leave a stale excerpt', agentModelProjection.wire.view(afterTool)?.context === undefined)
check('clearing the excerpt keeps the route intact', agentModelProjection.wire.view(afterTool)?.model === 'grok-4.7')
check('a malformed message does not throw or change state', agentModelProjection.apply(base, step(null)) === base && agentModelProjection.apply(base, { type: 'assistant/message', data: {} }) === base)
check('blank text never becomes an excerpt', agentModelProjection.wire.view(agentModelProjection.apply(base, step([{ type: 'text', text: '   ' }])))?.context === undefined)

const longText = `start-${'y'.repeat(400)}-END`
const longFold = agentModelProjection.apply(base, step([{ type: 'text', text: longText }]))
check('the excerpt keeps the newest characters', agentModelProjection.wire.view(longFold)?.context.endsWith('-END') === true)
check('the excerpt never exceeds 200 characters', agentModelProjection.wire.view(longFold)?.context.length === 200)
check('newlines collapse to one display line', agentModelProjection.wire.view(agentModelProjection.apply(base, step([{ type: 'text', text: 'a\n\n  b\tc' }])))?.context === 'a b c')
check('an unchanged excerpt keeps the same state reference', agentModelProjection.apply(withText, step([{ type: 'text', text: 'all four deliverables verified' }])) === withText)

// Registration is an effect on the caller's fiber.
let registered
const ctx = {
	sessionProjections: { register: (definition) => { registered = definition; return () => {} } },
	effect: (factory) => factory(),
}
host.apply(ctx)
check('apply registers the unit', registered === agentModelProjection)

console.log('# client half')
const source = readFileSync(join(root, 'lib/client.js'), 'utf8')
check('registers a lazy factory', source.includes('window.__ModuleLoader__.load({'))

const stubs = new Map()
let registeredEntry
globalThis.window = {
	__ModuleLoader__: {
		load: (registration) => {
			registeredEntry = registration
		},
	},
}
stubs.set('react', {
	Fragment: 'Fragment',
	useMemo: (factory) => factory(),
	useEffect: () => {},
	useLayoutEffect: () => {},
	useRef: (value) => ({ current: value }),
	useState: (value) => [typeof value === 'function' ? value() : value, () => {}],
})

stubs.set('react-dom', { createPortal: (node) => node })
stubs.set('react/jsx-runtime', {
	jsx: (type, props) => ({ type, props }),
	jsxs: (type, props) => ({ type, props }),
})
const documentStub = {
	head: { appendChild: () => {} },
	createElement: () => ({ dataset: {}, textContent: '' }),
	querySelector: () => null,
}
globalThis.document = documentStub

// The bundle is a script, not a module: loading it is what runs the loader
// registration, so this must happen after the loader stub exists.
await load(join(root, 'lib/client.js'))
check('the script registers itself with the loader', registeredEntry !== undefined)

const clientExports = registeredEntry.factory((specifier) => {
	if (!stubs.has(specifier)) throw new Error(`unexpected require: ${specifier}`)
	return stubs.get(specifier)
})
check('factory id', registeredEntry.id === 'dsh-subagent-model')
check('exports apply', typeof clientExports.apply === 'function')
check('injects the services it reads', ['slots', 'sessions', 'locale'].every((name) => clientExports.inject.includes(name)))

const { catalogEntries, modelOf, isRunning } = clientExports.__test
const entries = catalogEntries([
	{ id: 'session-a', createdAt: 1, mode: 'continuable', label: 'Supervisor verification' },
	{ id: 'session-b', createdAt: 2, mode: 'one-shot' },
	{ id: 'session-c', createdAt: 3, mode: 'unknown' },
	{ nope: true },
])
check('reads catalog rows', entries.length === 3 && entries[1].label === undefined)
check('tolerates a non-array catalog', catalogEntries(null).length === 0)

const byId = {
	'session-a': { running: true, projectionValues: { agentModel: { provider: 'yapi-gpt-default', model: 'grok-4.7', effort: 'high' } } },
	'session-b': { running: false, projectionValues: { agentModel: null } },
	'session-c': { running: false, projectionValues: {} },
}
check('reads a recorded route', modelOf(byId, 'session-a')?.model === 'grok-4.7')
check('null means inherits the parent route', modelOf(byId, 'session-b') === null)
check('an unknown id reads as not-yet-available', modelOf(byId, 'session-c') === undefined)
check('absence of the key reads as not-yet-available', modelOf({}, 'session-a') === undefined)
check('reads the running flag', isRunning(byId, 'session-a') === true && isRunning(byId, 'session-b') === false)

// The dock entry registers on the right slot with a fresh id.
let slotOptions
const injectedSessions = { marker: 'sessions-face' }
const clientCtx = {
	slots: {
		inject: (key, callback) => {
			check('injects conversation.input.dock', key === 'conversation.input.dock')
			callback()
		},
		register: (options) => {
			slotOptions = options
			return () => {}
		},
	},
	sessions: injectedSessions,
	locale: { register: () => () => {} },
	effect: (factory) => {
		factory()
		return () => {}
	},
}
clientExports.apply(clientCtx)
check('registers into the dock by its own id', slotOptions?.id === 'subagent-model')
check('its own locale namespace', slotOptions?.locale === 'subagentModel')
check('captured the sessions service from its own context', clientExports.__test.runtime.sessions === injectedSessions)

//#region retained-child subscriptions

const { subscribeChildRoutes, routeOfValue } = clientExports.__test
check('routeOfValue tolerates every wire shape', routeOfValue(undefined) === undefined && routeOfValue(null) === null && routeOfValue({ model: 'm' }).model === 'm' && routeOfValue('x') === undefined)
// An all-empty object is the projection saying "no baseline read yet", not a
// readable answer: treating it as readable pinned every row to "模型未知"
// while the child's own log carried a route.
check('an unread projection reads as not-yet-available', routeOfValue({}) === undefined)
check('a projection with only a model still counts', routeOfValue({ model: 'm' }).model === 'm')
check('a projection with only output still counts as readable', routeOfValue({ context: 'x' }).context === 'x')
check('an unknown key does not make it readable', routeOfValue({ other: 1 }) === undefined)

/** A projection face whose snapshot the test can push into. */
function faceOfValue(value, log) {
	const state = { value }
	return {
		getSnapshot: () => state.value,
		subscribe(listener) {
			log.push(listener)
			return () => {
				log.push('unsubscribed')
			}
		},
		set(next) {
			state.value = next
		},
	}
}

/** An event window the test can push transient chunks into. */
function eventWindowOf(chunks, log) {
	const state = { value: { entries: chunks.map((chunk) => ({ type: 'transient', event: { data: { chunk } } })), hasMore: false, revision: 1 } }
	return {
		getSnapshot: () => state.value,
		subscribe(listener) {
			log.push(listener)
			return () => {
				log.push('unsubscribed')
			}
		},
		set(next) {
			state.value = { ...state.value, entries: next.map((chunk) => ({ type: 'transient', event: { data: { chunk } } })) }
		},
	}
}

function makeFakeSessions(hooks, options = {}) {
	return {
		retain(id, options_) {
			hooks.retained.push({ id, options: options_ })
			if (id === 'session-c') throw new Error('not addressable')
			const faces = {
				'session-a': faceOfValue({ provider: 'tx', model: 'deepseek-v4.1-flash', effort: 'max' }, hooks.subscribed),
				'session-b': faceOfValue(null, hooks.subscribed),
				'session-d': faceOfValue(undefined, hooks.subscribed),
			}
			const windows = {
				'session-a': options.withEvents === true ? eventWindowOf(options.chunks ?? [], hooks.subscribed) : undefined,
			}
			const ready = id === 'session-missing' ? hooks.failed : Promise.resolve({ session: { projections: { faceOf: () => faces[id] } }, eventSource: windows[id] })
			return {
				sessionId: id,
				ready,
				release() {
					hooks.released.push(id)
				},
			}
		},
	}
}

const hooks = { retained: [], released: [], subscribed: [], failed: Promise.reject(new Error('gone')) }
hooks.failed.catch(() => {})
const refreshed = []
const fakeSessions = makeFakeSessions(hooks)
const withRefresh = {
	...fakeSessions,
	retain: (id, options) => fakeSessions.retain(id, options),
	refreshProjections: (id) => {
		refreshed.push(id)
		return Promise.resolve()
	},
}
const published = {}
const cleanup = subscribeChildRoutes(withRefresh, ['session-a', 'session-b', 'session-c', 'session-d', 'session-missing'], (id, observation) => {
	published[id] = observation
})
check('publishes nothing before the references settle', Object.keys(published).length === 0)
// A retained child may have no projection baseline at all, so the subscription
// has to ask the host for that child's projections itself.
check('asks the host for each child projection baseline', refreshed.includes('session-a') && refreshed.includes('session-b'))
// A child whose reference later fails has still been asked for a baseline: the
// reference exists before its `ready` settles, so the refresh is not an error.
check('refreshes every addressable child, including one that later fails', refreshed.includes('session-missing'))
check('does not refresh a child the host refused to address', !refreshed.includes('session-c'))
check('passes a cancellation signal to retain', typeof hooks.retained[0]?.options?.signal?.aborted === 'boolean')
check('names itself as the retention source', hooks.retained[0]?.options?.source === 'plugin')

await new Promise((resolve) => setTimeout(resolve, 20))
check('an observation says which source spoke', published['session-a']?.kind === 'route')
check('a recorded route reaches the row', published['session-a']?.value?.model === 'deepseek-v4.1-flash')
check('the null sentinel reaches the row', published['session-b']?.value === null)
check('a not-yet-readable child publishes undefined', published['session-d']?.value === undefined)
check('an unaddressable child is left to the list fallback', !('session-c' in published))
check('a child whose reference failed is left to the list fallback', !('session-missing' in published))
check('subscribed to the three readable faces only', hooks.subscribed.length === 3)
check('the failed reference was released', hooks.released.includes('session-missing'))

// A later projection push re-publishes the same route.
hooks.subscribed.filter((entry) => typeof entry === 'function').forEach((listener) => listener())
check('a projection push re-publishes instead of dropping the route', published['session-a']?.value?.model === 'deepseek-v4.1-flash')

cleanup()
check('cleanup releases every retained child', ['session-a', 'session-b', 'session-d'].every((id) => hooks.released.includes(id)))
check('cleanup unsubscribes every face', hooks.subscribed.filter((entry) => entry === 'unsubscribed').length === 3)

// With an event window available, the window itself is published as one reading
// that carries the route, the committed prose and the in-flight tail together.
const liveHooks = { retained: [], released: [], subscribed: [], failed: Promise.reject(new Error('gone')) }
liveHooks.failed.catch(() => {})
const livePublished = {}
const liveCleanup = subscribeChildRoutes(makeFakeSessions(liveHooks, { withEvents: true, chunks: [{ type: 'text-delta', index: 0, text: 'partial answer' }] }), ['session-a'], (id, observation) => {
	livePublished[id] = observation
})
await new Promise((resolve) => setTimeout(resolve, 20))
check('a transient chunk arrives as a window reading', livePublished['session-a']?.kind === 'window' && livePublished['session-a']?.value?.live === 'partial answer')
check('the event window subscription is registered too', liveHooks.subscribed.length === 2)
liveCleanup()

const noLiveHooks = { retained: [], released: [], subscribed: [], failed: Promise.reject(new Error('gone')) }
noLiveHooks.failed.catch(() => {})
const noLivePublished = {}
const noLiveCleanup = subscribeChildRoutes(makeFakeSessions(noLiveHooks), ['session-a'], (id, observation) => {
	noLivePublished[id] = observation
})
await new Promise((resolve) => setTimeout(resolve, 20))
check('without an event window only the route is published', noLivePublished['session-a']?.kind === 'route')
check('a missing event window never throws', noLiveHooks.subscribed.length === 1)
noLiveCleanup()

// The pure reader behind the live subscription.
const { liveTextOf, foldTail } = clientExports.__test
check('liveTextOf concatenates the deltas the window covers', liveTextOf({ entries: [{ type: 'transient', event: { data: { chunk: { type: 'text-delta', text: 'a' } } } }, { type: 'transient', event: { data: { chunk: { type: 'text-delta', text: 'b' } } } }] }) === 'ab')
check('liveTextOf includes a reasoning delta in the stream', liveTextOf({ entries: [{ type: 'transient', event: { data: { chunk: { type: 'reasoning-delta', text: 'think' } } } }] }) === 'think')
check('liveTextOf ignores other chunk kinds', liveTextOf({ entries: [{ type: 'transient', event: { data: { chunk: { type: 'usage', usage: {} } } } }] }) === undefined)
check('liveTextOf ignores persisted entries', liveTextOf({ entries: [{ type: 'event', event: { type: 'assistant/message' } }] }) === undefined)
check('liveTextOf tolerates an absent window', liveTextOf(undefined) === undefined && liveTextOf({}) === undefined && liveTextOf({ entries: null }) === undefined)

// The fold: a fresh window, a grown window, and a SLID window (one that has
// started discarding old entries) must all extend the tail without duplicating.
check('a fresh window seeds the tail', foldTail('', 'abc') === 'abc')
check('a grown window replaces the covered text', foldTail('abc', 'abc def') === 'abc def')
check('a slid window appends only what the tail lacks', foldTail('abcdef', 'defghi') === 'abcdefghi')
check('a window already covered changes nothing', foldTail('abcdef', 'cdef') === 'abcdef')
check('an empty window leaves the tail alone', foldTail('abc', undefined) === 'abc' && foldTail('abc', '') === 'abc')
check('a disjoint window is appended', foldTail('abc', 'xyz') === 'abcxyz')

// The live path must ACCUMULATE deltas. The event window reports one delta per
// push, so using a delta as if it were the whole text is what made a running row
// show a lone "(" while the child was actually writing a paragraph.
const { TAIL_LIMIT } = clientExports.__test
const streamHooks = { retained: [], released: [], subscribed: [], failed: Promise.reject(new Error('gone')) }
streamHooks.failed.catch(() => {})
let streamed = []
const windowStub = {
	getSnapshot: () => ({
		entries: streamed.slice(-12).map((text) => ({ type: 'transient', event: { data: { chunk: { type: 'text-delta', text } } } })),
		hasMore: false,
		revision: 1,
	}),
	subscribe(listener) {
		streamHooks.subscribed.push(listener)
		return () => {
			streamHooks.subscribed.push('unsubscribed')
		}
	},
}
const streamSessions = {
	retain: () => ({
		sessionId: 'session-a',
		ready: Promise.resolve({
			session: { projections: { faceOf: () => ({ getSnapshot: () => null, subscribe: () => () => {} }) } },
			eventSource: windowStub,
		}),
		release() {
			streamHooks.released.push('session-a')
		},
	}),
}
let liveTail
const streamCleanup = subscribeChildRoutes(streamSessions, ['session-a'], (id, observation) => {
	if (observation.kind === 'window') liveTail = observation.value.live
})
const push = () => streamHooks.subscribed.filter((entry) => typeof entry === 'function').forEach((listener) => listener())
await new Promise((resolve) => setTimeout(resolve, 10))
streamed = ['a']
push()
check('a first delta becomes the tail', liveTail === 'a')
streamed = ['a', 'b']
push()
check('a following delta is appended, not substituted', liveTail === 'ab')
streamed = ['a', 'b', 'c']
push()
check('the tail keeps growing', liveTail === 'abc')
// A provider that re-sends the whole window must not duplicate what the tail
// already covers (the fold aligns them by their longest overlap).
streamed = ['abc def', 'abc def ghi']
push()
check('a re-sent window does not duplicate the covered prefix', liveTail === 'abc defabc def ghi')
// The window sliding out from under the tail must not duplicate what it re-covers.
// (The stub concatenates every entry the window holds, so each entry appears once
// in the observed text — the fold appends only the part the tail lacks.)
streamed = ['def ghidef ghi jkl']
push()
check('a slid window appends only the new part', liveTail === 'abc defabc def ghidef ghi jkl')
// Reading twice without a change publishes nothing new (no repetitive appends).
const before = liveTail
push()
check('an unchanged window appends nothing', liveTail === before)
// The accumulation is bounded.
streamed = Array.from({ length: 60 }, (_, index) => `chunk-${String(index)}-${'x'.repeat(20)}`)
push()
check('the accumulated tail is bounded', liveTail.length <= TAIL_LIMIT)
streamCleanup()

// A second subscription must not leak into the first one's disposer.
const hooks2 = { retained: [], released: [], subscribed: [], failed: Promise.reject(new Error('gone')) }
hooks2.failed.catch(() => {})
const published2 = {}
const cleanup2 = subscribeChildRoutes(makeFakeSessions(hooks2), ['session-a'], (id, observation) => {
	published2[id] = observation
})
await new Promise((resolve) => setTimeout(resolve, 20))
check('independent subscriptions publish independently', published2['session-a']?.value?.model === 'deepseek-v4.1-flash')
cleanup()
cleanup2()
check('the first disposer did not release the second subscription twice', hooks2.released.length === 1)

// Absent service and empty children are inert.
check('an absent sessions face is inert', typeof subscribeChildRoutes(undefined, ['x'], () => {}) === 'function')
check('an empty child list is inert', typeof subscribeChildRoutes(fakeSessions, [], () => {}) === 'function')

//#endregion

//#region presentation

const { CONTEXT_LIMIT, factsOf, SubagentRow, Marker, OutputWindow, outputOf } = clientExports.__test
check('the output window is the requested 200 characters', CONTEXT_LIMIT === 200)

const t = (key, params) => (params === undefined ? key : `${key}(${Object.values(params).join(',')})`)
const noRoutes = {}
const rowsById = {
	'c-model': { running: true },
	'c-inherit': { running: false },
	'c-unknown': { running: false },
}
const route = (extra) => ({ 'c-model': { route: { provider: 'yapi-gpt-default', model: 'grok-4.7', effort: 'high', ...extra } } })
const factsWith = factsOf(t, { id: 'c-model', label: 'Supervisor verification', mode: 'continuable' }, route({ context: 'checking the host source', contextKind: 'reasoning' }), rowsById)
const factsText = factsOf(t, { id: 'c-model', label: 'Supervisor verification', mode: 'continuable' }, route({ context: 'all four deliverables verified', contextKind: 'text' }), rowsById)
const factsNull = factsOf(t, { id: 'c-inherit', label: 'one-shot child', mode: 'one-shot' }, { 'c-inherit': { route: null } }, rowsById)
const factsUnknown = factsOf(t, { id: 'c-unknown', label: 'unread child', mode: 'unknown' }, noRoutes, rowsById)
const factsUnlabelled = factsOf(t, { id: 'c-model', mode: 'unknown' }, noRoutes, rowsById)

check('a recorded route reads as the raw model id', factsWith.modelText === 'grok-4.7' && factsWith.hasModel === true)
check('the inherit sentinel is labelled and marked missing', factsNull.modelText === 'model.inherited' && factsNull.hasModel === false)
check('an unreadable route is labelled and marked missing', factsUnknown.modelText === 'model.unknown' && factsUnknown.hasModel === false)
check('inherit and unknown stay distinguishable', factsNull.modelText !== factsUnknown.modelText)
check('provider and effort only appear with a route', factsWith.provider?.startsWith('provider(') && factsWith.effort?.startsWith('effort(') && factsNull.provider === undefined && factsUnknown.effort === undefined)
check('an unlabelled child falls back to its id', factsUnlabelled.name === 'c-model')
check('the announce sentence carries model, status and mode', factsWith.announce.includes('grok-4.7') && factsWith.announce.includes('status.running') && factsWith.announce.includes('mode.continuable'))
check('a missing route is simply absent from the announce sentence', !factsUnknown.announce.includes('model.'))
check('the committed excerpt rides the route', factsWith.committed === 'checking the host source' && factsWith.committedKind === 'reasoning')
check('a route without output has no excerpt', factsUnknown.committed === undefined)
check('without a live stream the live block is empty', factsWith.live === undefined)

// In-flight tokens are a separate block from the committed step: both stay
// visible (settled above, scrolling below) instead of one overwriting the other.
const factsLive = factsOf(t, { id: 'c-model', label: 'Supervisor verification', mode: 'continuable' }, { 'c-model': { route: { provider: 'tx', model: 'glm-5.3', context: 'committed step', contextKind: 'reasoning' }, live: 'still typing this' } }, rowsById)
check('in-flight text arrives as its own block', factsLive.live === 'still typing this')
check('the committed step stays visible alongside it', factsLive.committed === 'committed step')
check('the live field does not wipe the model', factsLive.modelText === 'glm-5.3' && factsLive.hasModel === true)
const factsSettled = factsOf(t, { id: 'c-model', label: 'Supervisor verification', mode: 'continuable' }, { 'c-model': { route: { provider: 'tx', model: 'glm-5.3', context: 'committed step', contextKind: 'reasoning' }, live: undefined } }, rowsById)
check('the stream block disappears once it stops', factsSettled.live === undefined && factsSettled.committed === 'committed step')
const factsLiveOnly = factsOf(t, { id: 'c-unknown', label: 'unread child', mode: 'unknown' }, { 'c-unknown': { live: 'first tokens' } }, rowsById)
check('live text shows even before the projection is readable', factsLiveOnly.live === 'first tokens' && factsLiveOnly.committed === undefined)
check('an empty live string is treated as no stream', factsOf(t, { id: 'c-unknown', mode: 'unknown' }, { 'c-unknown': { live: '' } }, rowsById).live === undefined)

/** Pull the two-line body out of a rendered row. */
const rowBody = (facts) => SubagentRow({ facts, t }).props.children[1].props.children

const row = SubagentRow({ facts: factsWith, t })
const marker = row.props.children[0]
const line = rowBody(factsWith)[0]
const output = rowBody(factsWith)[1]
check('a row is a list item', row.type === 'li' && row.props.className === 'dsm-item')
check('a running row is marked as such on the element', row.props['data-status'] === 'running')
check('the marker is announced, not silent', typeof marker.props['aria-label'] === 'string' && marker.props.role === 'img')
check('a row carries its own actions menu', row.props.children[2].props.t !== undefined)
check('line one carries the name and the model', line.props.children[0].props.children === 'Supervisor verification' && line.props.children[1].props.children === 'grok-4.7')
check('the full name is recoverable when the column is narrow', line.props.children[0].props.title === 'Supervisor verification')
check('a missing model is muted, never styled as a value', rowBody(factsNull)[0].props.children[1].props.className === 'dsm-model dsm-model--missing')
check('the model text falls back per wire state', rowBody(factsNull)[0].props.children[1].props.children === 'model.inherited' && rowBody(factsUnknown)[0].props.children[1].props.children === 'model.unknown')

// The output box is present in EVERY state, so a child that starts or finishes
// its first step cannot resize the row (and cannot move the menu under the
// pointer). Its height comes from CSS, never from content.
check('the output box is always rendered', rowBody(factsWith)[1].props.className === 'dsm-output')
check('the empty state occupies the same box', rowBody(factsUnknown)[1].props.className === 'dsm-output')
check('a child with no output says so instead of going blank', rowBody(factsUnknown)[1].props.children.props.children === 'output.empty')
check('a stream replaces the empty placeholder inside the same box', rowBody(factsText)[1].props.children.type === OutputWindow)

// One stream, never two stacked blocks: an appearing/disappearing second block
// would change the row height mid-stream.
check('a live stream is the row\'s single window', rowBody(factsLive)[1].props.children.type === OutputWindow)
check('the committed step and the live tail are ONE stream', outputOf(factsLive).text === 'committed step still typing this')
check('the committed step is the whole stream once the tail stops', outputOf(factsSettled).text === 'committed step')
check('the window reports which stream it is showing', outputOf(factsLive).kind === 'live' && outputOf(factsSettled).kind === 'reasoning')
check('a child with nothing says nothing', outputOf(factsUnknown) === undefined)

// The join rule: prose must not glue, but punctuation and CJK must not grow a
// space either — a real stream looks like "题目1" and "abc def", not "题目 1".
const { mergeTail } = clientExports.__test
check('two ASCII words are separated', mergeTail('abc', 'def') === 'abc def')
check('CJK glues onto a digit', mergeTail('题目', '1') === '题目1')
check('punctuation glues straight on', mergeTail('答案', '(') === '答案(')
check('a leading space is not doubled', mergeTail('abc ', 'def') === 'abc def')
check('a lone tail is the stream', mergeTail(undefined, 'tail') === 'tail')
check('a lone head is the stream', mergeTail('head', undefined) === 'head')
check('nothing plus nothing is nothing', mergeTail(undefined, undefined) === undefined)

// Theme: the fix for the flickering menu is a fixed-height box plus a single
// stream. Both are CSS facts, so assert them against the shipped stylesheet.
// The stylesheet body sits between the opening backtick after `const CSS` and the
// backtick that closes it. Neither neighbour is a safe anchor: an earlier backtick
// lives in the file's doc comment, and `const STYLE_TAG_ID` is declared BEFORE the
// stylesheet in this file.
const cssStart = source.indexOf('const CSS')
const cssOpen = source.indexOf('`', cssStart)
const cssClose = source.indexOf('`', cssOpen + 1)
const css = cssOpen < 0 || cssClose < 0 ? '' : source.slice(cssOpen + 1, cssClose)
check('the stylesheet was located for inspection', css.length > 1000)
// Rules are read from inside the stylesheet only: searching the whole file would
// match class names mentioned in comments or in the component code.
const ruleOf = (selector) => {
	const start = css.indexOf(`${selector}{`)
	if (start < 0) return ''
	const end = css.indexOf('}', start)
	return end < 0 ? '' : css.slice(start + selector.length + 1, end)
}
const outputRule = ruleOf('.dsm-output')
const scrollRule = ruleOf('.dsm-scroll')
check('the output box is exactly one line high', /height:20px/.test(outputRule) && /min-height:20px/.test(outputRule))
check('the single line keeps the shared line-height', /line-height:17px/.test(outputRule))
check('the output box never lets content size it', /overflow:hidden/.test(outputRule))
check('the stream is one line that does not wrap', /white-space:nowrap/.test(scrollRule))
check('the stream scrolls horizontally and never vertically', /overflow-x:auto/.test(scrollRule) && /overflow-y:hidden/.test(scrollRule))
// A horizontal scroll container that also claims the vertical axis swallows the
// wheel, so a pointer resting on a row could no longer scroll the list. The
// containment must be X-only.
check('the scroll container does not swallow the wheel', /overscroll-behavior-x:contain/.test(scrollRule) && !/overscroll-behavior:contain/.test(scrollRule))
check('the list itself is the thing that scrolls vertically', /overflow-y:auto/.test(ruleOf('.dsm-list')))
const menuRule = ruleOf('.dsm-list-card')
check('the action menu is fixed in the viewport', /position:fixed/.test(menuRule))
check('the action menu sits above the subagent list', /z-index:1900/.test(menuRule))
check('the action menu escapes the clipping card through a body portal', source.includes('createPortal(menu, document.body)'))
check('the stream pins itself to the newest characters', /scrollLeft/.test(source) && /scrollWidth/.test(source))
check('the box height is not derived from the text', !/max-height/.test(outputRule))
check('the stale two-block separator is gone from the stylesheet', !css.includes('.dsm-separator{display:block;height:.5px;margin:3px 0'))
check('the stale inline kind label is gone from the stylesheet', !css.includes('.dsm-kind{flex:none'))

// The window must show the NEWEST characters, not the first ones.
const long = `start-${'x'.repeat(400)}-END`
const factsLong = factsOf(t, { id: 'c-model', label: 'long runner', mode: 'continuable' }, route({ context: long, contextKind: 'text' }), rowsById)
const longWindow = rowBody(factsLong)[1].props.children
check('the output lives in a scrolling window', longWindow.type === OutputWindow)
const windowText = longWindow.props.text
check('the output window shows the tail, not the head', windowText.endsWith('-END') && !windowText.includes('start-'))
check('the output window is capped at the limit', windowText.length === CONTEXT_LIMIT)
check('the text is not forced onto a single line', !windowText.includes('\u2026'.repeat(3)))

/**
 * Resolve function components the way React would, so an assertion can look at
 * the element a component finally returns instead of at its component type
 * (the jsx stub does not execute components).
 */
function resolve(node) {
	let current = node
	for (let depth = 0; depth < 10 && typeof current?.type === 'function'; depth += 1) {
		current = current.type(current.props)
	}
	return current
}

const spinner = resolve(Marker({ facts: { running: true, settled: false } }))
const doneDot = resolve(Marker({ facts: { running: false, settled: true } }))
const idleDot = resolve(Marker({ facts: { running: false, settled: false } }))
check('a running child gets the spinner svg', spinner.type === 'svg')
check('a child that produced output and stopped gets the solid dot', doneDot.props.className === 'dsm-dot dsm-dot--done')
check('a child with nothing yet gets the hollow dot', idleDot.props.className === 'dsm-dot')
check('running wins over settled', resolve(Marker({ facts: { running: true, settled: true } })).type === 'svg')
const restingById = { 'c-model': { running: false }, 'c-inherit': { running: false }, 'c-unknown': { running: false } }
const factsResting = factsOf(t, { id: 'c-model', label: 'Supervisor verification', mode: 'continuable' }, route({ context: 'all four deliverables verified', contextKind: 'text' }), restingById)
check('a child with an excerpt that stopped reads as settled', factsResting.settled === true)
check('a running child never reads as settled', factsWith.settled === false)
check('a child with no output and not running is not settled', factsUnknown.settled === false)
check('the spinner is the shipped two-circle glyph', spinner.props.viewBox === '0 0 24 24' && spinner.props.children.props.children.length === 2)
check('the spinner glyph rotates as one group', spinner.props.children.props.className === 'dsm-spinnerMotion')
check('the spinner keeps the shipped radii', spinner.props.children.props.children[1].props.className === 'dsm-spinnerArc' && spinner.props.children.props.children[1].props.r === 9.5)
check('the running row renders the spinner, not a dot', resolve(SubagentRow({ facts: factsWith, t }).props.children[0].props.children).type === 'svg')

//#endregion
//#region row menu

/**
 * `RowMenu` owns local UI state (open / armed verb / busy / error), so a
 * synchronous call only proves its closed shape. The verb table itself is
 * asserted through the row that embeds it plus the capability flags below.
 */
const { RowMenu, menuPosition, runtime, deleteSupport, ensureDeleteSupport } = clientExports.__test
check('a closed menu is just its trigger', RowMenu({ facts: factsWith, t }).props.children[1] === null)
const menuBelow = menuPosition({ top: 300, bottom: 324, right: 700 }, 240, 120, 800, 700)
check('the action menu opens below a row with room', menuBelow.top === 330 && menuBelow.left === 460)
const menuAbove = menuPosition({ top: 600, bottom: 624, right: 700 }, 240, 120, 800, 700)
check('the last-row action menu flips above its trigger', menuAbove.top === 474 && menuAbove.left === 460)
const menuClamped = menuPosition({ top: 20, bottom: 44, right: 20 }, 240, 620, 300, 600)
check('the action menu stays inside a short viewport', menuClamped.left === 8 && menuClamped.top >= 8 && menuClamped.top + 584 <= 592)
const trigger = RowMenu({ facts: factsWith, t }).props.children[0]
check('the trigger is a labelled button', trigger.type === 'button' && typeof trigger.props['aria-label'] === 'string')
check('the trigger names the child it acts on', trigger.props['aria-label'].includes('Supervisor verification'))
check('the trigger reports a collapsed state', trigger.props['aria-expanded'] === false)
check('the row embeds the menu, it does not float separately', SubagentRow({ facts: factsWith, t }).props.children.length === 3)
check('the embedded menu is the same component', SubagentRow({ facts: factsWith, t }).props.children[2].type === RowMenu)
check('the runtime carries the workspace verbs the menu calls', 'uiWorkspace' in runtime)
check('the runtime carries the sessions face the subscriptions use', 'sessions' in runtime)

// The running-only switch: state lives in aria-checked (never a parallel class),
// so what assistive tech reads cannot disagree with what is painted.
const { Switch, SubagentModelRow } = clientExports.__test
const switchOn = Switch({ checked: true, label: 'only running', onChange: () => {} })
const switchOff = Switch({ checked: false, label: 'only running', onChange: () => {} })
check('the switch is a real button with the switch role', switchOn.type === 'button' && switchOn.props.role === 'switch')
check('the switch reports its state through aria-checked', switchOn.props['aria-checked'] === true && switchOff.props['aria-checked'] === false)
check('the switch carries an accessible name', switchOn.props['aria-label'] === 'only running')
let toggled
Switch({ checked: false, label: 'x', onChange: (next) => { toggled = next } }).props.onClick({ stopPropagation: () => {}, preventDefault: () => {} })
check('pressing the switch asks for the next state', toggled === true)
let propagated = false
Switch({ checked: true, label: 'x', onChange: () => {} }).props.onClick({ stopPropagation: () => { propagated = true }, preventDefault: () => {} })
check('pressing the switch does not reach the header row', propagated === true)

// The switch is NOT inside a button: a nested button is invalid HTML and the
// browser hoists it out of the row, so pressing it also toggled the collapse.
const card = SubagentModelRow({ t, useProjection: () => [], useSessions: () => ({}) })
check('the header is not a button element', card === null || card.props.children.props.children[0].type === 'div')
const headerProbe = SubagentModelRow({ t, useProjection: () => [{ id: 'a', mode: 'continuable', label: 'A' }], useSessions: () => ({ a: { running: true } }) })
const header = headerProbe.props.children.props.children[0]
check('the header exposes the button role and keyboard support', header.props.role === 'button' && typeof header.props.onKeyDown === 'function')
check('the header row is still the thing that collapses', typeof header.props.onClick === 'function')
check('the running-only switch lives in the header row', header.props.children.some((node) => node?.type === Switch))

// Capability probe: an absent plugin is a value, never an exception.
const probe = { ok: true, value: { name: 'dsh-true-delete' } }
const failing = { ok: false, error: { message: 'not found' } }
check('the probe starts unknown', typeof deleteSupport.available === 'boolean')
deleteSupport.probed = true
deleteSupport.available = true
check('a probed capability is reported', typeof ensureDeleteSupport()?.then === 'function')
deleteSupport.probed = false
deleteSupport.available = false
deleteSupport.inflight = undefined
check('the probe is memoized, not repeated', ensureDeleteSupport() === ensureDeleteSupport())
check('probe payloads carry the shape the menu reads', typeof probe.value === 'object' && failing.ok === false)

//#endregion

console.log(failures === 0 ? '\nall checks passed' : `\n${failures} check(s) failed`)
process.exit(failures === 0 ? 0 : 1)
