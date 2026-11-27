/**
 * End-to-end rehearsal over this machine's real session logs.
 *
 *   node test/rehearse.mjs
 *
 * Reads every stored session log, rebuilds the same picture the plugin's two
 * halves build at runtime — host: fold each session's own `subagent/descriptor`
 * into the `agentModel` unit; client: list a parent's direct children from its
 * `subagent/catalog` events and pair each child with that model — and prints the
 * dock row the plugin would render.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { zstdDecompressSync } from 'node:zlib'
import { dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const sessionsRoot = process.argv[2] ?? join(process.env.USERPROFILE ?? '', '.dsh', 'sessions')

const { agentModelProjection } = (await import(pathToFileURL(join(root, 'lib/index.js')).href)).__internals

/** Concatenated zstd frames: split on the frame magic before decompressing. */
function decode(file) {
	const buf = readFileSync(file)
	const magic = [0x28, 0xb5, 0x2f, 0xfd]
	const starts = []
	for (let i = 0; i <= buf.length - 4; i += 1) {
		if (buf[i] === magic[0] && buf[i + 1] === magic[1] && buf[i + 2] === magic[2] && buf[i + 3] === magic[3]) starts.push(i)
	}
	const parts = []
	for (let k = 0; k < starts.length; k += 1) {
		const end = k + 1 < starts.length ? starts[k + 1] : buf.length
		try {
			parts.push(zstdDecompressSync(buf.subarray(starts[k], end)))
		} catch {
			/* torn frame: skip */
		}
	}
	return Buffer.concat(parts).toString('utf8')
}

const sessions = new Map()
for (const ws of readdirSync(sessionsRoot)) {
	const wsDir = join(sessionsRoot, ws)
	let st
	try {
		st = statSync(wsDir)
	} catch {
		continue
	}
	if (!st.isDirectory()) continue
	for (const sid of readdirSync(wsDir)) {
		const log = join(wsDir, sid, 'session.v4.jsonl.zstd')
		let text
		try {
			text = decode(log)
		} catch {
			continue
		}
		const events = []
		for (const line of text.split('\n')) {
			if (line === '') continue
			try {
				events.push(JSON.parse(line))
			} catch {
				/* partial tail */
			}
		}
		if (events.length > 0) sessions.set(sid, events)
	}
}

/** Fold one session's own log through the plugin's projection unit. */
function describeOfSession(events) {
	let state = agentModelProjection.init({}, 0)
	for (const event of events) state = agentModelProjection.apply(state, event)
	return agentModelProjection.wire.view(state)
}

/** Direct children recorded by one parent's durable catalog events. */
function childrenOf(events) {
	const out = []
	for (const event of events) {
		if (event.type !== 'subagent/catalog') continue
		const data = event.data ?? {}
		if (typeof data.childId !== 'string') continue
		out.push({ id: data.childId, mode: data.mode, label: typeof data.label === 'string' ? data.label : undefined })
	}
	return out
}

console.log(`# ${sessions.size} stored sessions under ${sessionsRoot}\n`)
let totalChildren = 0
let withModel = 0
let withOutput = 0
for (const [parentId, events] of sessions) {
	const children = childrenOf(events)
	if (children.length === 0) continue
	console.log(`## parent ${parentId.slice(0, 26)}…  (${children.length} subagents)`)
	for (const child of children) {
		const childEvents = sessions.get(child.id)
		const model = childEvents === undefined ? undefined : describeOfSession(childEvents)
		totalChildren += 1
		if (model !== null && model !== undefined) withModel += 1
		if (model?.context !== undefined) withOutput += 1
		const name = child.label ?? child.id
		const badge = model === undefined ? '模型未知' : model === null ? '沿用父会话' : model.model
		const kind = model?.contextKind === 'text' ? '输出' : '思考'
		console.log(`    ● ${name}  →  ${badge}${model === null || model === undefined || model.provider === undefined ? '' : `  (provider ${model.provider}${model.effort === undefined ? '' : `, 思考 ${model.effort}`})`}`)
		// The row's second line: the newest output the child produced.
		if (model?.context !== undefined) {
			const tail = model.context.length > 200 ? model.context.slice(-200) : model.context
			console.log(`        ${kind}: ${tail.slice(0, 110)}${tail.length > 110 ? '…' : ''}`)
		}
	}
	console.log('')
}
console.log(`subagents seen: ${totalChildren}; with a recorded model: ${withModel}; with an output excerpt: ${withOutput}`)
