/**
 * dsh-subagent-model — host half.
 *
 * Why this exists: every session-backed subagent appends one durable
 * `subagent/descriptor` event to its OWN session log, and that payload already
 * carries the resolved route the child was created with
 * (`agentProvider` / `agentModel` / `agentReasoningEffort`, descriptor version 3).
 * The shipped `subagent` identity projection folds only `mode` / `label` / `seq`,
 * so the browser never receives the model — every subagent list in the UI shows
 * a task title and a token count but not which model actually ran it.
 *
 * This plugin registers one additional client-visible session projection,
 * `agentModel`, that folds exactly those three fields out of the descriptor. It
 * adds no session event type, writes nothing durable of its own, and is inert
 * for every session without a descriptor (a plain fork or a normal session
 * reads as `null`).
 *
 * @module dsh-subagent-model
 */

import { z } from './schema.js'

/** Display/registration name of this plugin. */
export const name = 'dsh-subagent-model'

/** The host service this plugin needs; it activates only where projections exist. */
export const inject = ['sessionProjections']

/**
 * Row value. Tunable from the profile's `cordis.patch.yml`, so the user's patch
 * layer survives upgrades.
 */
export const Config = z.object({
	/**
	 * Whether a step that produced no answer text still contributes its reasoning
	 * to the row's scrolling output. Off = answers only, which keeps rows quiet.
	 */
	showReasoning: z.boolean().optional(),
})

/**
 * Live config for the fold. A projection unit's `apply` is pure and has no
 * config parameter, so the resolved value is held here and read by the fold.
 */
const options = { showReasoning: true }

/** Apply one config value. @param config - the row's config, or undefined. */
function configure(config) {
	if (config !== null && typeof config === 'object' && typeof config.showReasoning === 'boolean') {
		options.showReasoning = config.showReasoning
	}
}

/**
 * `subagent/descriptor` — only the three route fields are read, so an unknown
 * future descriptor version simply fails the parse and folds to "no value"
 * instead of throwing inside the projection drive.
 *
 * INVARIANT: only `mode: "continuable"` descriptors carry these fields. A
 * one-shot child records nothing but `provider` (the subagent provider name,
 * not the LLM route), so its model is only knowable from its own request
 * configuration below.
 */
const descriptorSchema = z.object({
	agentProvider: z.string().min(1).optional(),
	agentModel: z.string().min(1).optional(),
	agentReasoningEffort: z.string().min(1).optional(),
})
/**
 * One resolved model route. Shared by both event shapes so "provider and model
 * are both present and non-empty" is stated once.
 */
const routeSchema = z.object({
	provider: z.string().min(1),
	model: z.string().min(1),
	reasoningEffort: z.string().min(1).optional(),
})

/**
 * `request/header` — the route a turn actually asked the provider for. This is
 * the authoritative record for every child, and the ONLY record for a one-shot
 * child, whose descriptor never captured one. Read first, so a resumed child
 * that switches models reports what it is really running.
 */
const requestHeaderSchema = z.object({
	header: z.object({ config: routeSchema }),
})

/**
 * Merge a partial observation over the current state.
 *
 * Every source fills only the keys it actually claims — a request header knows
 * the route but not the output, an assistant message knows the output but not
 * the route — so a partial update must NOT drop the keys it does not mention.
 * Returns the input reference when nothing moved, which is what keeps the
 * projection drive from publishing a fresh view on every unrelated event.
 *
 * @param state - current state.
 * @param patch - the keys this observation claims, each `undefined` to clear.
 * @returns the merged state, or `state` when it is unchanged.
 */
function merge(state, patch) {
	let changed = false
	for (const key of ['provider', 'model', 'effort', 'context', 'contextKind']) {
		if (!Object.prototype.hasOwnProperty.call(patch, key)) continue
		if (state[key] === patch[key]) continue
		changed = true
	}
	if (!changed) return state
	const next = { ...state }
	for (const key of ['provider', 'model', 'effort', 'context', 'contextKind']) {
		if (!Object.prototype.hasOwnProperty.call(patch, key)) continue
		if (patch[key] === undefined) delete next[key]
		else next[key] = patch[key]
	}
	return next
}

/**
 * The row shows the newest 200 characters of output; trimming here keeps the
 * projection wire small instead of shipping a whole step's prose to the browser.
 */
const CONTEXT_LIMIT = 200

/**
 * Pick the child's most recent self-authored output.
 *
 * One `assistant/message` carries the whole step: reasoning blocks, then the
 * visible answer blocks, then tool calls. A tool-calling step usually has no
 * answer text at all, so with text-only folding the row would sit empty for most
 * of a run — the reasoning that actually occupies the time would be invisible.
 * Hence: the step's own tail, reasoning included, with the answer preferred
 * whenever the step produced one.
 *
 * Both keys are always stated, `undefined` included, so a step that produced no
 * prose clears the previous excerpt instead of leaving a stale one on the row.
 *
 * @param data - one `assistant/message` payload.
 * @returns the patch this step claims.
 */
function contextOf(data) {
	const content = data?.message?.content
	if (!Array.isArray(content)) return undefined
	let reasoning
	let text
	for (const block of content) {
		if (block?.type === 'text' && typeof block.text === 'string' && block.text.trim() !== '') text = block.text
		if (block?.type === 'reasoning' && typeof block.text === 'string' && block.text.trim() !== '') reasoning = block.text
	}
	const chosen = text ?? (options.showReasoning ? reasoning : undefined)
	if (chosen === undefined) return { context: undefined, contextKind: undefined }
	const collapsed = collapse(chosen)
	return {
		context: collapsed.length <= CONTEXT_LIMIT ? collapsed : collapsed.slice(-CONTEXT_LIMIT),
		contextKind: text === undefined ? 'reasoning' : 'text',
	}
}

/** Collapse one prose block to a single display line. */
function collapse(value) {
	return value.replace(/\s+/gu, ' ').trim()
}

/** Projection unit state: plain JSON, one entry per descriptor-bearing session. */
const stateSchema = z
	.object({
		provider: z.string().min(1).optional(),
		model: z.string().min(1).optional(),
		effort: z.string().min(1).optional(),
		context: z.string().optional(),
		contextKind: z.string().min(1).optional(),
	})
	.strict()

/**
 * What the browser receives. `null` is the deliberate "no route recorded"
 * sentinel — the same no-value encoding the shipped `subagent` identity
 * projection uses, so a JSON push frame replaces an earlier value instead of
 * leaving a stale one behind.
 */
const viewSchema = z
	.object({
		provider: z.string().min(1).optional(),
		model: z.string().min(1).optional(),
		effort: z.string().min(1).optional(),
		context: z.string().optional(),
		contextKind: z.string().min(1).optional(),
	})
	.nullable()

/** @type {{ key: string, stateSchema: unknown, init: () => object, apply: (state: object, event: unknown) => object, wire: { viewSchema: unknown, view: (state: object) => object | null }, stateVersion: number }} */
const agentModelProjection = {
	key: 'agentModel',
	stateSchema,
	init: () => ({}),
	apply: (state, event) => {
		if (event?.type === 'request/header') {
			const parsed = requestHeaderSchema.safeParse(event.data)
			if (!parsed.success) return state
			const { provider, model, reasoningEffort } = parsed.data.header.config
			// `effort` is stated even when absent: a later request without an explicit
			// effort means the model's own default applies, so the earlier one is stale.
			return merge(state, { provider, model, effort: reasoningEffort })
		}
		if (event?.type === 'assistant/message') {
			const next = contextOf(event.data)
			if (next === undefined) return state
			return merge(state, next)
		}
		if (event?.type !== 'subagent/descriptor') return state
		const parsed = descriptorSchema.safeParse(event.data)
		if (!parsed.success) return state
		const { agentProvider, agentModel, agentReasoningEffort } = parsed.data
		// The descriptor is prepended before the first request, so it fills the gap
		// for a child that has not been asked for anything yet; a request always wins.
		return merge(state, {
			...(agentProvider === undefined ? {} : { provider: agentProvider }),
			...(agentModel === undefined ? {} : { model: agentModel }),
			...(agentReasoningEffort === undefined ? {} : { effort: agentReasoningEffort }),
		})
	},
	wire: {
		viewSchema,
		view: (state) => {
			const hasRoute = state.provider !== undefined || state.model !== undefined || state.effort !== undefined
			if (!hasRoute && state.context === undefined) return null
			return {
				...(state.provider === undefined ? {} : { provider: state.provider }),
				...(state.model === undefined ? {} : { model: state.model }),
				...(state.effort === undefined ? {} : { effort: state.effort }),
				...(state.context === undefined ? {} : { context: state.context }),
				...(state.contextKind === undefined ? {} : { contextKind: state.contextKind }),
			}
		},
	},
	// Bumped for the `context` / `contextKind` fields: an older cached row must
	// refold instead of serving a route with no output text.
	stateVersion: 3,
}

/**
 * Register the projection unit; the fiber owns it, so unloading the plugin
 * removes the key and its cached cells from later snapshots.
 * @param ctx - host context carrying `sessionProjections`.
 * @param config - this row's config, resolved from the profile patch layer.
 */
export function apply(ctx, config) {
	configure(config)
	ctx.effect(() => ctx.sessionProjections.register(agentModelProjection), 'dsh-subagent-model: agentModel projection')
}

/** Pure helpers, exposed for the bundle's own checks. */
export const __internals = { agentModelProjection, descriptorSchema, requestHeaderSchema, routeSchema, viewSchema, merge, options, configure, contextOf }
