/**
 * dsh-subagent-model — browser half.
 *
 * Renders one dock entry above the composer (`conversation.input.dock`): the
 * current session's direct subagents as a list in the shipped TodoPanel's visual
 * language. Each row shows the task name, the model it was created with, the
 * newest output it is producing in a clipped scrolling window, and an actions
 * menu.
 *
 * Why the data lives where it does:
 *   - the child list comes from the shipped `subagentCatalog` projection — the
 *     same source the built-in subagent popover reads;
 *   - names and live status come from the session-list snapshot;
 *   - the model, the committed excerpt and the in-flight text come from each
 *     child's OWN retained face. The session list is not enough:
 *     `ctx.sessions.refreshProjections` loads one baseline per connection and
 *     reports `ready` afterwards, so a child whose baseline predates this plugin
 *     would never carry the new key.
 *
 * Hand-written bundle: it requires only platform baseline modules, so it needs
 * no build step.
 */
window.__ModuleLoader__.load({
	id: 'dsh-subagent-model',
	factory: (require) => {
		var module = { exports: {} }
		var exports = module.exports
		Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' })

		const react = require('react')
		const { createPortal } = require('react-dom')
		const jsx = require('react/jsx-runtime').jsx
		const jsxs = require('react/jsx-runtime').jsxs

		const PLUGIN = 'dsh-subagent-model'
		/** Dictionary namespace owned by this plugin. */
		const NS = 'subagentModel'
		/** Element key of this plugin's dock cell. */
		const DOCK_ID = 'subagent-model'
		/** Characters of newest output a row keeps (the host trims to the same tail). */
		const CONTEXT_LIMIT = 200
		/** Cap on the accumulated in-flight tail — a few windows, no unbounded growth. */
		const TAIL_LIMIT = 800
		/** How often a row with a running child re-renders to advance its window. */
		const TICK_MS = 1200
		/**
		 * Versioned so a reloaded bundle never inherits an older generation's
		 * rules: the previous stylesheet keeps its own id and stays in the head.
		 */
		const STYLE_TAG_ID = `${PLUGIN}/styles.v6.css`
		/** Host route of the optional true-delete plugin (absent install => no delete row). */
		const TRUE_DELETE_VERSION = '/dsh-true-delete/version'
		const TRUE_DELETE_DELETE = '/dsh-true-delete/delete'

		//#region dictionaries

		const zh = {
			title: '子智能体',
			progress: '{count} 个',
			running: '{count} 个运行中',
			'model.unknown': '模型未知',
			'model.inherited': '沿用父会话',
			'output.reasoning': '思考',
			'output.text': '输出',
			'output.empty': '等待输出…',
			'status.running': '运行中',
			'status.completed': '已完成',
			'status.inactive': '未运行',
			'mode.oneShot': '一次性',
			'mode.continuable': '可继续',
			'mode.unknown': '模式未知',
			effort: '思考档位 {effort}',
			provider: 'provider {provider}',
			'menu.aria': '{name} 的操作',
			'menu.open': '打开子会话',
			'menu.stop': '停止子会话',
			'menu.delete': '删除子会话',
			'menu.stopping': '正在停止…',
			'menu.deleting': '正在删除…',
			'menu.confirmStop': '再点一次确认停止并归档',
			'menu.confirmDelete': '再点一次确认删除本地文件',
			'menu.failed': '操作失败：{message}',
			'menu.noDelete': '未安装真删除插件',
			'toggle.runningOnly': '只看运行中',
			'empty.noneRunning': '没有正在运行的子智能体',
			aria: '子智能体列表',
		}

		const en = {
			title: 'Subagents',
			progress: '{count}',
			running: '{count} running',
			'model.unknown': 'model unknown',
			'model.inherited': 'inherits parent',
			'output.reasoning': 'thinking',
			'output.text': 'output',
			'output.empty': 'waiting for output…',
			'status.running': 'running',
			'status.completed': 'completed',
			'status.inactive': 'not running',
			'mode.oneShot': 'one-shot',
			'mode.continuable': 'continuable',
			'mode.unknown': 'unknown mode',
			effort: 'reasoning {effort}',
			provider: 'provider {provider}',
			'menu.aria': 'Actions for {name}',
			'menu.open': 'Open subagent session',
			'menu.stop': 'Stop subagent',
			'menu.delete': 'Delete subagent session',
			'menu.stopping': 'Stopping…',
			'menu.deleting': 'Deleting…',
			'menu.confirmStop': 'Click again to stop and archive',
			'menu.confirmDelete': 'Click again to delete local files',
			'menu.failed': 'Action failed: {message}',
			'menu.noDelete': 'true-delete plugin not installed',
			'toggle.runningOnly': 'Running only',
			'empty.noneRunning': 'No subagent is running',
			aria: 'Subagent list',
		}

		//#endregion
		//#region styles

		/**
		 * The card chrome is the shipped TodoPanel's (`.aSus8q_root`), line for
		 * line — including `background: var(--dsw-specific-menu)` on the element
		 * itself rather than on a pseudo-element, because a `z-index: -1` child
		 * paints behind the card's own background and swallows the translucent
		 * frosted surface the "任务" card shows (`--dsw-menu-surface-fill` is
		 * `#f8f9fa94` light / `#43454a73` dark). The status glyphs are the shipped
		 * `StateDot`'s. The scrolling output window and the row menu are this
		 * plugin's own, and reuse the shipped Menu card's chrome.
		 *
		 * Every token is verified against the shipped CSS by `test/tokens.mjs`.
		 */
		const CSS = `
.dsm-root{box-sizing:border-box;width:calc(100% - var(--dsh-composer-side-clearance) - var(--dsh-composer-side-clearance) - var(--dsh-composer-dock-inset) - var(--dsh-composer-dock-inset) - var(--dsh-composer-dock-inset) - var(--dsh-composer-dock-inset));max-width:calc(var(--dsh-composer-card-max-width) - 4 * var(--dsh-composer-dock-inset));--dsw-elevation-stroke-color:var(--dsw-alias-border-l1);border-radius:var(--dsw-radius-lg);background:var(--dsw-specific-menu);backdrop-filter:var(--dsw-menu-backdrop-filter);box-shadow:var(--dsw-elevation-panel);--dsh-scrollbar-thumb:var(--dsw-alias-scrollbar-bg-l2);--dsh-scrollbar-thumb-hover:var(--dsw-alias-scrollbar-hover-l2);border:0;flex:none;margin:0 auto;overflow:hidden}
.dsm-body{flex-direction:column;gap:6px;padding:5px 10px;display:flex}
/* The header is a div with role=button, not a button element: the running-only
   switch is an interactive control that sits inside it, and a nested button is
   invalid HTML — the browser hoists it out of the row (and pressing it then
   toggled the collapse as well). */
.dsm-header{box-sizing:border-box;text-align:left;cursor:pointer;background:0 0;border:none;align-items:center;gap:8px;width:100%;padding:0;display:flex;color:inherit;font:inherit}
.dsm-header:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color);outline-offset:2px;border-radius:var(--dsw-radius-sm)}
.dsm-lead{color:var(--dsw-alias-label-tertiary);flex:none;place-items:center;display:grid}
.dsm-title{color:var(--dsw-alias-label-primary);flex:none;font-size:13px;font-weight:500;line-height:24px;white-space:nowrap}
.dsm-progress{min-width:0;color:var(--dsw-alias-label-tertiary);text-overflow:ellipsis;white-space:nowrap;flex:auto;font-size:13px;font-weight:400;line-height:20px;overflow:hidden}
.dsm-chevron{color:var(--dsw-alias-label-tertiary);flex:none;place-items:center;display:grid;transition:transform .12s}
.dsm-chevron--open{transform:rotate(180deg)}
/* The running-only toggle is the shipped Switch, at its shipped metrics: a 36x20
   capsule whose state lives in aria-checked, so the visual can never disagree
   with what assistive tech reads. */
.dsm-switch{box-sizing:border-box;position:relative;flex:0 0 auto;width:36px;height:20px;padding:2px;border:0;border-radius:999px;background:var(--dsw-alias-border-l3);cursor:pointer}
.dsm-switch[aria-checked='true']{background:var(--dsw-alias-brand-primary)}
.dsm-switch:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color);outline-offset:2px}
.dsm-thumb{display:block;width:16px;height:16px;border-radius:50%;background:var(--dsw-alias-switch-thumb);transition:transform 120ms ease}
.dsm-switch[aria-checked='true'] .dsm-thumb{background:var(--dsw-alias-label-primary-foreground);transform:translateX(16px)}
.dsm-hint{padding:0 0 2px;color:var(--dsw-alias-label-caption);font-size:12px;line-height:17px}
.dsm-list{flex-direction:column;gap:6px;max-height:210px;margin:0;padding:0;list-style:none;display:flex;overflow-y:auto}
.dsm-item{min-width:0;padding:2px 0;color:var(--dsw-alias-label-secondary);align-items:flex-start;gap:8px;font-size:13px;line-height:20px;display:flex}
.dsm-glyph{flex:none;place-items:center;width:16px;height:16px;margin-top:2px;display:grid}
.dsm-main{display:flex;flex-direction:column;gap:0;min-width:0;flex:1 1 auto}
.dsm-line{display:flex;align-items:baseline;gap:8px;min-width:0}
.dsm-name{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-secondary)}
.dsm-model{flex:none;font-size:12px;line-height:18px;font-weight:500;font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-primary);white-space:nowrap}
.dsm-model--missing{font-weight:400;color:var(--dsw-alias-label-caption)}
/* The output row: a single line, fixed height, never sized by its text. This is
   what keeps a streaming child from resizing its row and shoving the action menu
   around. 20px = the 17px line plus a hair, so an empty row is compact. */
.dsm-output{display:block;height:20px;min-height:20px;overflow:hidden;font-size:12px;line-height:17px;color:var(--dsw-alias-label-tertiary);min-width:0}
.dsm-output--none{color:var(--dsw-alias-label-caption)}
/* The stream itself: ONE line that does not wrap. Text past the box keeps
   scrolling in from the right (pinned to the end on every render) and the left
   edge fades, so the tail is what is always readable; there is no vertical
   movement at all.
   overscroll-behavior-x: contain only stops the HORIZONTAL gesture from escaping
   — a blanket overscroll containment also claims the vertical axis, and a
   horizontal scroll container that claims the wheel swallows it, so a pointer
   resting on a row could no longer scroll the list itself. */
.dsm-scroll{display:block;height:100%;white-space:nowrap;overflow-x:auto;overflow-y:hidden;overscroll-behavior-x:contain;scrollbar-width:none;-webkit-mask-image:linear-gradient(90deg,transparent 0,#000 16px);mask-image:linear-gradient(90deg,transparent 0,#000 16px)}
.dsm-scroll::-webkit-scrollbar{display:none}
.dsm-sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
.dsm-spinner{flex:none;color:var(--dsw-alias-label-tertiary)}
.dsm-spinnerMotion{transform-origin:center;animation:dsm-state-dot-spin 1.5s linear infinite}
.dsm-spinnerTrack,.dsm-spinnerArc{fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round}
.dsm-spinnerTrack{opacity:.25}
.dsm-spinnerArc{stroke-dasharray:12 150;animation:dsm-state-dot-dash 1.5s ease-in-out infinite}
.dsm-dot{position:relative;display:inline-block;flex:none;width:10px;height:10px;color:var(--dsw-alias-state-idle-primary)}
.dsm-dot:after{content:"";position:absolute;inset:20%;border-radius:50%;background:currentColor}
.dsm-dot--done{color:var(--dsw-alias-state-success-primary)}
.dsm-menuWrap{position:relative;flex:none;display:inline-flex;align-items:center}
.dsm-menuBtn{display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;padding:0;border:0;border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-tertiary);cursor:pointer}
.dsm-menuBtn:hover,.dsm-menuBtn:focus-visible{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.dsm-menuBtn:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color);outline-offset:-2px}
.dsm-menuBtn--confirm{color:var(--dsw-alias-state-error-primary)}
.dsm-list-card{position:fixed;top:0;left:0;z-index:1900;box-sizing:border-box;display:flex;flex-direction:column;gap:0;width:min(240px,calc(100vw - 16px));max-height:calc(100vh - 16px);padding:4px;overflow-y:auto;overscroll-behavior:contain;border:0;border-radius:var(--dsw-radius-lg);--dsw-elevation-stroke-color:var(--dsw-alias-border-l1);box-shadow:var(--dsw-elevation-prominent);background:var(--dsw-specific-menu);backdrop-filter:var(--dsw-menu-backdrop-filter)}
.dsm-menuItem{display:flex;align-items:center;gap:6px;width:100%;min-height:34px;padding:6px 8px;border:none;border-radius:var(--dsw-radius-md);background:transparent;cursor:pointer;font-family:inherit;font-size:13px;line-height:20px;color:var(--dsw-alias-label-primary);text-align:left}
.dsm-menuItem:hover:not(:disabled),.dsm-menuItem:focus-visible:not(:disabled){background:var(--dsw-alias-interactive-bg-hover);outline:none}
.dsm-menuItem:disabled{opacity:.5;cursor:default}
.dsm-menuItem--danger{color:var(--dsw-alias-state-error-primary)}
.dsm-menuItem--danger:hover:not(:disabled),.dsm-menuItem--danger:focus-visible:not(:disabled){background:var(--dsw-alias-interactive-bg-hover-danger)}
.dsm-menuIcon{flex:none;display:inline-flex;color:currentColor}
.dsm-menuText{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsm-note{padding:4px 8px;color:var(--dsw-alias-label-caption);font-size:11px;line-height:15px}
@keyframes dsm-state-dot-spin{to{transform:rotate(360deg)}}
@keyframes dsm-state-dot-dash{0%{stroke-dasharray:12 150;stroke-dashoffset:0}50%{stroke-dasharray:24 150;stroke-dashoffset:-6}100%{stroke-dasharray:12 150;stroke-dashoffset:0}}
@media (prefers-reduced-motion:reduce){.dsm-spinnerMotion,.dsm-spinnerArc{animation:none}.dsm-spinnerArc{stroke-dasharray:18 150;stroke-dashoffset:-3}}
`

		function installStyles() {
			if (typeof document === 'undefined') return
			if (document.querySelector(`style[data-plugin-css="${STYLE_TAG_ID}"]`) !== null) return
			const tag = document.createElement('style')
			tag.dataset.plugin = PLUGIN
			tag.dataset.pluginCss = STYLE_TAG_ID
			tag.textContent = CSS
			document.head.appendChild(tag)
		}

		//#endregion
		//#region glyphs

		/**
		 * The shipped `StateDot` in its `ongoing` form: a quiet full ring behind a
		 * breathing arc, the whole glyph rotating — the spinner the "任务" card
		 * shows, at the same 14px.
		 */
		function Spinner() {
			return jsx('svg', {
				className: 'dsm-spinner',
				'data-state': 'ongoing',
				width: 14,
				height: 14,
				viewBox: '0 0 24 24',
				'aria-hidden': 'true',
				children: jsxs('g', {
					className: 'dsm-spinnerMotion',
					children: [
						jsx('circle', { className: 'dsm-spinnerTrack', cx: 12, cy: 12, r: 9.5 }),
						jsx('circle', { className: 'dsm-spinnerArc', cx: 12, cy: 12, r: 9.5 }),
					],
				}),
			})
		}

		/** The shipped `StateDot` in its 10px solid form. */
		function StatusDot(props) {
			return jsx('span', { className: props.done ? 'dsm-dot dsm-dot--done' : 'dsm-dot', 'aria-hidden': 'true' })
		}

		/** 14px line icons for the menu rows. */
		function Icon(props) {
			const paths = {
				open: 'M6.4 3.6H4.9A1.4 1.4 0 0 0 3.5 5v6.1a1.4 1.4 0 0 0 1.4 1.4h6.1a1.4 1.4 0 0 0 1.4-1.4V9.6M9.4 2.6h4v4M8.4 7.6 13.9 2.1',
				stop: 'M4.6 4.6h6.8v6.8H4.6z',
				delete: 'M3.2 5.2h9.6M6.6 5.2V3.7h2.8v1.5M4.9 5.2l.6 7h5l.6-7M6.9 7.3v3.2M9.1 7.3v3.2',
				more: 'M4.2 8h.01M8 8h.01M11.8 8h.01',
			}
			const paint =
				props.name === 'stop'
					? { fill: 'currentColor', stroke: 'none' }
					: { fill: 'none', stroke: 'currentColor', strokeWidth: 1.3, strokeLinecap: 'round', strokeLinejoin: 'round' }
			return jsx('svg', {
				width: 14,
				height: 14,
				viewBox: '0 0 16 16',
				'aria-hidden': 'true',
				children: jsx('path', { d: paths[props.name], ...paint }),
			})
		}

		/** The fork mark that names this section, sized to the dock's other icons. */
		function ForkGlyph() {
			return jsxs('svg', {
				width: 14,
				height: 14,
				viewBox: '0 0 14 14',
				fill: 'none',
				'aria-hidden': 'true',
				focusable: 'false',
				children: [
					jsx('path', {
						d: 'M4.4 6.55C6.4 6.55 7.1 3.4 9.2 3.4M4.4 7.45C6.4 7.45 7.1 10.6 9.2 10.6',
						stroke: 'currentColor',
						strokeWidth: 1.25,
						strokeLinecap: 'round',
					}),
					jsx('circle', { cx: 3.15, cy: 7, r: 1.15, fill: 'currentColor' }),
					jsx('circle', { cx: 10.7, cy: 3.4, r: 1.15, fill: 'currentColor' }),
					jsx('circle', { cx: 10.7, cy: 10.6, r: 1.15, fill: 'currentColor' }),
				],
			})
		}

		/**
		 * The running-only toggle, in the shipped `Switch`'s shape.
		 * @param props.checked - current state.
		 * @param props.label - accessible name.
		 * @param props.onChange - called with the next state.
		 */
		function Switch(props) {
			return jsx('button', {
				type: 'button',
				role: 'switch',
				className: 'dsm-switch',
				'aria-checked': props.checked,
				'aria-label': props.label,
				title: props.label,
				onClick: (event) => {
					event.stopPropagation()
					props.onChange(!props.checked)
				},
				children: jsx('span', { className: 'dsm-thumb' }),
			})
		}

		/** The disclosure chevron the todo header uses. */
		function Chevron(props) {
			return jsx('span', {
				className: props.open ? 'dsm-chevron dsm-chevron--open' : 'dsm-chevron',
				'aria-hidden': 'true',
				children: jsx('svg', {
					width: 16,
					height: 16,
					viewBox: '0 0 16 16',
					fill: 'none',
					children: jsx('path', {
						d: 'M4.5 6.5L8 10L11.5 6.5',
						stroke: 'currentColor',
						strokeWidth: 1.5,
						strokeLinecap: 'round',
						strokeLinejoin: 'round',
					}),
				}),
			})
		}

		//#endregion
		//#region data

		/** Narrow an unknown value to a plain record. */
		function asRecord(value) {
			return typeof value === 'object' && value !== null && !Array.isArray(value) ? value : null
		}

		/** Read one optional non-empty string field. */
		function str(value) {
			return typeof value === 'string' && value !== '' ? value : undefined
		}

		/** One catalog row out of the `subagentCatalog` projection value. */
		function catalogEntries(value) {
			if (!Array.isArray(value)) return []
			const out = []
			for (const raw of value) {
				const rec = asRecord(raw)
				const id = rec === null ? undefined : str(rec.id)
				if (id === undefined) continue
				out.push({ id, mode: str(rec.mode) ?? 'unknown', label: str(rec.label) })
			}
			return out
		}

		/**
		 * Normalize one `agentModel` projection value.
		 *
		 * An ALL-EMPTY object means "the projection has not been read for this
		 * session yet", not "this child has no route": the face exists as soon as the
		 * session is retained, and until its baseline arrives it reports `{}`. Treating
		 * that as a readable answer is what pinned every row to "模型未知" while the
		 * child's own log clearly carried a route — so it is folded to `undefined`,
		 * which lets a later push fill it in.
		 *
		 * @returns the route, `null` for the recorded "no route" sentinel, or
		 *   `undefined` when the value is not readable yet.
		 */
		function routeOfValue(value) {
			if (value === undefined) return undefined
			if (value === null) return null
			const rec = asRecord(value)
			if (rec === null) return undefined
			const route = {
				provider: str(rec.provider),
				model: str(rec.model),
				effort: str(rec.effort),
				context: str(rec.context),
				contextKind: str(rec.contextKind),
			}
			const empty =
				route.provider === undefined &&
				route.model === undefined &&
				route.effort === undefined &&
				route.context === undefined &&
				route.contextKind === undefined
			return empty ? undefined : route
		}

		/** The route this plugin's host projection records for a session-list row. */
		function modelOf(byId, id) {
			const row = asRecord(byId?.[id])
			const values = row === null ? null : asRecord(row.projectionValues)
			if (values === null) return undefined
			if (!Object.prototype.hasOwnProperty.call(values, 'agentModel')) return undefined
			return routeOfValue(values.agentModel)
		}

		/** Whether the session-list row reports this child as running right now. */
		function isRunning(byId, id) {
			return asRecord(byId?.[id])?.running === true
		}

		/**
		 * Read what one event-source window says about a child.
		 *
		 * This is the AUTHORITATIVE source, and the reason the row no longer depends
		 * on the projection arriving: the window carries the child's own committed
		 * events (`request/header` with the route, `assistant/message` with the prose)
		 * plus the in-flight `transient` deltas. A projection baseline is fetched by a
		 * separate request that a freshly catalogued child may never have had, and
		 * when it is missing the row used to sit on "模型未知 / 等待输出…" forever even
		 * though the child had already finished.
		 *
		 * The window holds recent entries, so:
		 *   - the route is the newest `request/header` config (falling back to the
		 *     `subagent/descriptor` route, which only continuable children carry);
		 *   - the committed prose is the newest `assistant/message` that has any;
		 *   - the in-flight text is every transient delta in the window, concatenated
		 *     in order (a delta is a fragment, never the whole text).
		 *
		 * @param window - the retained session's event-source snapshot.
		 * @returns `{ route, committed, committedKind, live }`; every field optional.
		 */
		function readWindow(window) {
			const entries = window?.entries
			if (!Array.isArray(entries)) return {}
			let route
			let committed
			let committedKind
			let live = ''
			for (const entry of entries) {
				if (entry?.type === 'transient') {
					const chunk = entry.event?.data?.chunk
					if (chunk === undefined || typeof chunk.text !== 'string') continue
					if (chunk.type !== 'text-delta' && chunk.type !== 'reasoning-delta') continue
					live += chunk.text
					continue
				}
				const event = entry?.event
				if (event?.type === 'request/header') {
					const config = asRecord(event.data?.header?.config)
					const provider = str(config?.provider)
					const model = str(config?.model)
					if (provider !== undefined && model !== undefined) {
						route = { provider, model, effort: str(config?.reasoningEffort) }
					}
					continue
				}
				if (event?.type === 'subagent/descriptor' && route === undefined) {
					const data = asRecord(event.data)
					const provider = str(data?.agentProvider)
					const model = str(data?.agentModel)
					if (provider !== undefined || model !== undefined) {
						route = { provider, model, effort: str(data?.agentReasoningEffort) }
					}
					continue
				}
				if (event?.type !== 'assistant/message') continue
				const prose = proseOf(event.data)
				if (prose === undefined) continue
				committed = prose.text
				committedKind = prose.kind
			}
			return {
				...(route === undefined ? {} : { route }),
				...(committed === undefined ? {} : { committed, committedKind }),
				...(live === '' ? {} : { live }),
			}
		}

		/**
		 * One assistant step's displayable prose: the visible answer when the step
		 * produced one, otherwise its reasoning (a tool-calling step has no answer).
		 * @param data - one `assistant/message` payload.
		 * @returns `{ text, kind }`, or `undefined` when the step has no prose.
		 */
		function proseOf(data) {
			const content = data?.message?.content
			if (!Array.isArray(content)) return undefined
			let reasoning
			let text
			for (const block of content) {
				if (block?.type === 'text' && typeof block.text === 'string' && block.text.trim() !== '') text = block.text
				if (block?.type === 'reasoning' && typeof block.text === 'string' && block.text.trim() !== '') reasoning = block.text
			}
			const chosen = text ?? reasoning
			if (chosen === undefined) return undefined
			return { text: collapse(chosen), kind: text === undefined ? 'reasoning' : 'text' }
		}

		/** Collapse one prose block to a single display line. */
		function collapse(value) {
			return value.replace(/\s+/gu, ' ').trim()
		}

		/**
		 * Newest in-flight assistant text in one event-source window.
		 *
		 * @param window - the retained session's event-source snapshot.
		 * @returns the concatenated deltas this window covers, or `undefined`.
		 */
		function liveTextOf(window) {
			const entries = window?.entries
			if (!Array.isArray(entries)) return undefined
			let text = ''
			for (const entry of entries) {
				if (entry?.type !== 'transient') continue
				const chunk = entry.event?.data?.chunk
				if (chunk === undefined || typeof chunk.text !== 'string') continue
				if (chunk.type !== 'text-delta' && chunk.type !== 'reasoning-delta') continue
				text += chunk.text
			}
			return text === '' ? undefined : text
		}

		/**
		 * Fold a freshly read window onto the tail already accumulated.
		 *
		 * The window slides: once it starts discarding old entries its text no longer
		 * begins where the tail does. So the two are aligned by their longest overlap
		 * and the remainder is appended — which handles a fresh window, a grown
		 * window, and a slid window without ever duplicating or dropping a chunk.
		 *
		 * @param tail - text accumulated so far.
		 * @param window - text the current window covers.
		 * @returns the extended tail.
		 */
		function foldTail(tail, window) {
			if (window === undefined || window === '') return tail
			if (tail === '' || tail === undefined) return window
			if (tail.endsWith(window)) return tail
			const max = Math.min(tail.length, window.length)
			for (let length = max; length > 0; length -= 1) {
				if (tail.endsWith(window.slice(0, length))) return tail + window.slice(length)
			}
			return tail + window
		}

		/**
		 * Subscribe to each child's own `agentModel` projection, plus its live event
		 * window when the harness exposes one.
		 *
		 * Two sources report on the same child and each claims a different field, so
		 * a publish is tagged: `{ kind: 'route', value }` and `{ kind: 'live', value }`.
		 *
		 * Kept free of React so the retention contract is directly testable.
		 *
		 * @param sessions - the client `sessions` service face.
		 * @param ids - direct-child session ids to read.
		 * @param publish - called with (id, observation) on every observed change.
		 * @returns disposer that unsubscribes and releases every retained child.
		 */
		function subscribeChildRoutes(sessions, ids, publish) {
			if (sessions === undefined || typeof sessions.retain !== 'function' || ids.length === 0) {
				return () => {}
			}
			const controller = new AbortController()
			const references = []
			const subscriptions = []
			let cancelled = false
			for (const id of ids) {
				let reference
				try {
					reference = sessions.retain(id, { source: 'plugin', signal: controller.signal })
				} catch {
					/* not addressable: the list-row fallback covers it */
					continue
				}
				references.push(reference)
				// A retained child does not necessarily have a projection baseline yet:
				// until one is read, its face reports `{}` and no value ever arrives. A
				// session-list row only carries the values that were cached when it was
				// built, so ask the host for this child's projections directly, once.
				if (typeof sessions.refreshProjections === 'function') {
					try {
						void Promise.resolve(sessions.refreshProjections(id)).catch(() => {})
					} catch {
						/* the subscription below still covers a later push */
					}
				}
				reference.ready
					.then((binding) => {
						if (cancelled) {
							reference.release()
							return
						}
						const face = binding?.session?.projections?.faceOf('agentModel')
						if (face !== undefined && typeof face.getSnapshot === 'function' && typeof face.subscribe === 'function') {
							const read = () => publish(id, { kind: 'route', value: routeOfValue(face.getSnapshot()) })
							read()
							subscriptions.push(face.subscribe(read))
						}
						const source = binding?.eventSource
						if (source !== undefined && typeof source.getSnapshot === 'function' && typeof source.subscribe === 'function') {
							// The window is the primary source: it carries the child's own
							// committed events (route + prose) and the in-flight deltas, so
							// the row renders even when no projection baseline was ever
							// fetched for this child.
							let windowTail = ''
							let windowSeen = false
							let lastText = ''
							const readWindowOnce = () => {
								const snapshot = source.getSnapshot()
								const read = readWindow(snapshot)
								const live = read.live
								if (live !== undefined) {
									windowTail = foldTail(windowTail, live)
									if (windowTail.length > TAIL_LIMIT) windowTail = windowTail.slice(-TAIL_LIMIT)
								}
								const text = liveTextOf(snapshot)
								if (text === lastText && windowSeen) return
								lastText = text ?? ''
								windowSeen = true
								publish(id, {
									kind: 'window',
									value: {
										route: read.route,
										committed: read.committed,
										committedKind: read.committedKind,
										live: windowTail === '' ? undefined : windowTail,
									},
								})
							}
							readWindowOnce()
							subscriptions.push(source.subscribe(readWindowOnce))
						}
					})
					.catch(() => {
						/* an unavailable child keeps its list-row fallback; drop the hold */
						reference.release()
					})
			}
			return () => {
				cancelled = true
				controller.abort()
				for (const unsubscribe of subscriptions) {
					try {
						unsubscribe()
					} catch {
						/* already disposed */
					}
				}
				for (const reference of references) {
					try {
						reference.release()
					} catch {
						/* already released */
					}
				}
			}
		}

		/**
		 * React seat for {@link subscribeChildRoutes}.
		 *
		 * Two observations arrive per child and they mean different things:
		 *   - `window` is the child's own event stream (authoritative for route,
		 *     committed prose and the in-flight tail) — it replaces all four fields,
		 *     `undefined` included, so a stopped stream clears the tail;
		 *   - `route` is the host projection, used only to fill a route the window
		 *     did not carry (a child whose `request/header` is not in the window yet).
		 *
		 * @param sessions - the client `sessions` service face.
		 * @param ids - direct-child session ids to read.
		 * @returns per-child `{ route, committed, committedKind, live }`.
		 */
		function useChildRoutes(sessions, ids) {
			const [state, setState] = react.useState({})
			react.useEffect(() => {
				const applied = {}
				return subscribeChildRoutes(sessions, ids, (id, observation) => {
					const previous = applied[id] ?? {}
					applied[id] =
						observation.kind === 'window'
							? { route: observation.value.route, committed: observation.value.committed, committedKind: observation.value.committedKind, live: observation.value.live }
							: { ...previous, route: observation.value }
					setState({ ...applied })
				})
				// eslint-disable-next-line react-hooks/exhaustive-deps -- `ids` identity is compared by its joined key
			}, [sessions, ids.join('\u0000')])
			return state
		}

		/** Re-render on a timer while any child runs, so the output window advances. */
		function useTick(active) {
			const [, bump] = react.useState(0)
			react.useEffect(() => {
				if (!active) return undefined
				const timer = setInterval(() => bump((value) => value + 1), TICK_MS)
				return () => clearInterval(timer)
			}, [active])
		}

		//#endregion
		//#region host actions

		/** Resolve one host route against the document so a base path still works. */
		function routePath(relative) {
			try {
				const url = new URL(relative, document.baseURI)
				return url.pathname + url.search
			} catch {
				return relative
			}
		}

		/** Call one host route; a non-JSON or `ok:false` answer becomes a readable Error. */
		async function callHost(relative, init) {
			const response = await fetch(routePath(relative), { credentials: 'same-origin', ...(init ?? {}) })
			let payload
			try {
				payload = await response.json()
			} catch {
				throw new Error(`HTTP ${String(response.status)}`)
			}
			if (payload === null || typeof payload !== 'object' || payload.ok !== true) {
				const message = payload?.error?.message
				throw new Error(typeof message === 'string' && message !== '' ? message : `HTTP ${String(response.status)}`)
			}
			return payload.value
		}

		/** Probe the optional true-delete plugin; absent install simply hides its row. */
		const deleteSupport = { probed: false, available: false, inflight: undefined }
		function ensureDeleteSupport() {
			if (deleteSupport.probed) return Promise.resolve(deleteSupport.available)
			deleteSupport.inflight ??= callHost(TRUE_DELETE_VERSION).then(
				(value) => {
					deleteSupport.probed = true
					deleteSupport.available = value !== null && typeof value === 'object'
					return deleteSupport.available
				},
				() => {
					deleteSupport.probed = true
					deleteSupport.available = false
					return false
				},
			)
			return deleteSupport.inflight
		}

		//#endregion
		//#region rows

		/**
		 * Resolve one child's display facts once, so its row is pure.
		 * @param t - translate function.
		 * @param entry - catalog row.
		 * @param observed - per-child `{ route, live }` from {@link useChildRoutes}.
		 * @param byId - session-list rows, used as the fallback source.
		 */
		function factsOf(t, entry, observed, byId) {
			const seen = observed?.[entry.id]
			// The window is authoritative for the route; the host projection only fills
			// a route the window does not carry yet, and the session-list row is the
			// last resort.
			const projected = Object.prototype.hasOwnProperty.call(seen ?? {}, 'route') ? seen.route : modelOf(byId, entry.id)
			const route = seen?.route ?? projected
			const live = typeof seen?.live === 'string' && seen.live !== '' ? seen.live : undefined
			const hasModel = route !== undefined && route !== null && route.model !== undefined
			const running = isRunning(byId, entry.id)
			const mode =
				entry.mode === 'one-shot' ? t('mode.oneShot') : entry.mode === 'continuable' ? t('mode.continuable') : t('mode.unknown')
			const status = running ? t('status.running') : t('status.inactive')
			const provider = hasModel && route.provider !== undefined ? t('provider', { provider: route.provider }) : undefined
			const effort = hasModel && route.effort !== undefined ? t('effort', { effort: route.effort }) : undefined
			const committed = seen?.committed ?? (route === undefined || route === null ? undefined : route.context)
			const committedKind = seen?.committedKind ?? (route === undefined || route === null ? undefined : route.contextKind)
			return {
				id: entry.id,
				name: entry.label ?? entry.id,
				hasModel,
				running,
				// "Produced something and is not running now" — the only honest
				// definition of settled this client-side data supports.
				settled: !running && (committed !== undefined || live !== undefined),
				modelText: hasModel ? route.model : route === null ? t('model.inherited') : t('model.unknown'),
				live,
				committed,
				committedKind,
				provider,
				effort,
				status,
				mode,
				announce: [entry.label ?? entry.id, hasModel ? route.model : '', mode, status, provider, effort]
					.filter((part) => part !== '' && part !== undefined)
					.join(' · '),
			}
		}

		/**
		 * Join the committed step and the in-flight tail into ONE stream.
		 *
		 * A space is inserted only between two ASCII word characters: prose must not
		 * glue ("abc" + "def"), but a token boundary, CJK, or punctuation must not
		 * grow one either ("题目" + "1" reads as "题目 1", while "(" or "，" glues
		 * straight on, which is what a stream actually looks like).
		 *
		 * @param head - the last committed step, if any.
		 * @param tail - the accumulated in-flight text, if any.
		 * @returns the single string a row renders, or `undefined` when both are empty.
		 */
		function mergeTail(head, tail) {
			if (head === undefined) return tail
			if (tail === undefined) return head
			const left = head.slice(-1)
			const right = tail.slice(0, 1)
			const needsSpace = /^[A-Za-z0-9]$/u.test(left) && /^[A-Za-z0-9]$/u.test(right)
			return needsSpace ? `${head} ${tail}` : `${head}${tail}`
		}

		/**
		 * Resolve the single stream a row shows: the last committed step followed by
		 * whatever the child is producing right now.
		 * @param facts - resolved child facts.
		 * @returns `{ text, kind }`, or `undefined` when the child has produced nothing.
		 */
		function outputOf(facts) {
			const text = mergeTail(facts.committed, facts.live)
			if (text === undefined) return undefined
			return { text: text.slice(-CONTEXT_LIMIT), kind: facts.live === undefined ? facts.committedKind : 'live' }
		}

		/**
		 * One row's output: a single-line box that scrolls horizontally.
		 *
		 * The line does not wrap, so text longer than the box keeps arriving from the
		 * right — the newest characters are always the ones in view, and each render
		 * pins the box to its end. Nothing here grows or moves the row: a streaming
		 * child cannot resize it, which is what keeps the action menu clickable.
		 *
		 * @param props.text - the newest slice of the stream.
		 */
		function OutputWindow(props) {
			const ref = react.useRef(undefined)
			react.useEffect(() => {
				const node = ref.current
				if (node !== undefined && node !== null) node.scrollLeft = node.scrollWidth
			})
			return jsx('span', { className: 'dsm-scroll', ref, children: props.text })
		}

		/**
		 * The status marker, in the same language the "任务" card uses.
		 * @param props.facts - the resolved child facts.
		 */
		function Marker(props) {
			if (props.facts.running) return jsx(Spinner, {})
			if (props.facts.settled) return jsx(StatusDot, { done: true })
			return jsx(StatusDot, { done: false })
		}

		/**
		 * One row: marker · (name + model) · the newest output, plus the row menu.
		 * @param props.facts - resolved child facts.
		 * @param props.t - the plugin's translate function.
		 * @param props.onOpen - open the child's own session.
		 * @param props.onStop - stop (archive) the child.
		 * @param props.onDelete - delete the child's local files.
		 */
		function SubagentRow(props) {
			const { facts, t } = props
			const output = outputOf(facts)
			return jsxs('li', {
				className: 'dsm-item',
				'data-status': facts.running ? 'running' : 'idle',
				children: [
					jsx('span', {
						className: 'dsm-glyph',
						role: 'img',
						'aria-label': facts.status,
						children: jsx(Marker, { facts }),
					}),
					jsxs('span', {
						className: 'dsm-main',
						children: [
							jsxs('span', {
								className: 'dsm-line',
								children: [
									jsx('span', { className: 'dsm-name', title: facts.name, children: facts.name }),
									jsx('span', {
										className: facts.hasModel ? 'dsm-model' : 'dsm-model dsm-model--missing',
										children: facts.modelText,
									}),
								],
							}),
							// The window occupies the same box whether or not there is text
							// yet, so a child starting or finishing its first step does not
							// resize the row (and therefore does not move the menu under the
							// pointer).
							jsx('span', {
								className: 'dsm-output',
								children:
									output === undefined
										? jsx('span', { className: 'dsm-output--none', children: t('output.empty') })
										: jsx(OutputWindow, { text: output.text }),
							}),
						],
					}),
					jsx(RowMenu, { facts, t, onOpen: props.onOpen, onStop: props.onStop, onDelete: props.onDelete }),
				],
			})
		}

		/**
		 * Fixed viewport coordinates for the action menu. It is portalled to <body>,
		 * so the subagent list's `overflow:auto` cannot clip it. Align its right edge
		 * to the trigger and flip above the row when the bottom of the viewport is
		 * too close; a 1900 stack keeps it above the dock card and other panels.
		 */
		function menuPosition(anchor, width, height, viewportWidth, viewportHeight) {
			const margin = 8
			const gap = 6
			const safeWidth = Math.min(width, Math.max(0, viewportWidth - margin * 2))
			const safeHeight = Math.min(height, Math.max(0, viewportHeight - margin * 2))
			const left = Math.min(Math.max(margin, anchor.right - safeWidth), Math.max(margin, viewportWidth - safeWidth - margin))
			let top = anchor.bottom + gap
			if (safeHeight > 0 && top + safeHeight > viewportHeight - margin) {
				const above = anchor.top - gap - safeHeight
				top = above >= margin ? above : Math.max(margin, viewportHeight - margin - safeHeight)
			}
			return { top, left }
		}

		/**
		 * The per-row action menu: open the child's session, stop its running work
		 * (archives it), or delete its local files through the optional true-delete
		 * plugin. Destructive items need a second click.
		 */
		function RowMenu(props) {
			const { facts, t } = props
			const [open, setOpen] = react.useState(false)
			const [confirm, setConfirm] = react.useState(undefined)
			const [busy, setBusy] = react.useState(undefined)
			const [error, setError] = react.useState(undefined)
			const [canDelete, setCanDelete] = react.useState(deleteSupport.available)
			const [menuPos, setMenuPos] = react.useState(undefined)
			const wrapRef = react.useRef(undefined)
			const triggerRef = react.useRef(undefined)
			const menuRef = react.useRef(undefined)

			react.useLayoutEffect(() => {
				if (!open) {
					setMenuPos(undefined)
					return undefined
				}
				const place = () => {
					const anchor = triggerRef.current?.getBoundingClientRect()
					if (anchor === undefined) return
					const width = menuRef.current?.offsetWidth ?? 240
					const height = menuRef.current?.offsetHeight ?? 0
					const next = menuPosition(anchor, width, height, window.innerWidth, window.innerHeight)
					setMenuPos((previous) => previous?.left === next.left && previous?.top === next.top ? previous : next)
				}
				place()
				const frame = requestAnimationFrame(place)
				window.addEventListener('resize', place)
				window.addEventListener('scroll', place, true)
				return () => {
					cancelAnimationFrame(frame)
					window.removeEventListener('resize', place)
					window.removeEventListener('scroll', place, true)
				}
			}, [open, canDelete, busy, confirm, error])

			react.useEffect(() => {
				if (!open) return undefined
				let live = true
				void ensureDeleteSupport().then((available) => {
					if (live) setCanDelete(available)
				})
				const onDown = (event) => {
					const trigger = wrapRef.current
					const menu = menuRef.current
					if (trigger?.contains(event.target) || menu?.contains(event.target)) return
					setOpen(false)
				}
				const onKey = (event) => {
					if (event.key === 'Escape') setOpen(false)
				}
				document.addEventListener('mousedown', onDown, true)
				document.addEventListener('keydown', onKey)
				return () => {
					live = false
					document.removeEventListener('mousedown', onDown, true)
					document.removeEventListener('keydown', onKey)
				}
			}, [open])

			const run = (verb, action) => async (event) => {
				event.preventDefault()
				event.stopPropagation()
				if (confirm !== verb) {
					setConfirm(verb)
					setError(undefined)
					return
				}
				setConfirm(undefined)
				setBusy(verb)
				setError(undefined)
				try {
					await action()
					setOpen(false)
				} catch (failure) {
					setError(failure instanceof Error ? failure.message : String(failure))
				} finally {
					setBusy(undefined)
				}
			}

			const openChild = (event) => {
				event.preventDefault()
				event.stopPropagation()
				setOpen(false)
				props.onOpen(facts.id)
			}

			const items = [
				{ verb: 'open', icon: 'open', label: t('menu.open'), onClick: openChild, disabled: false, danger: false },
				{
					verb: 'stop',
					icon: 'stop',
					label: busy === 'stop' ? t('menu.stopping') : confirm === 'stop' ? t('menu.confirmStop') : t('menu.stop'),
					onClick: run('stop', () => props.onStop(facts.id)),
					disabled: busy !== undefined || !facts.running,
					danger: false,
				},
			]
			if (canDelete) {
				items.push({
					verb: 'delete',
					icon: 'delete',
					label: busy === 'delete' ? t('menu.deleting') : confirm === 'delete' ? t('menu.confirmDelete') : t('menu.delete'),
					onClick: run('delete', () => props.onDelete(facts.id)),
					disabled: busy !== undefined,
					danger: true,
				})
			}

			const menu = !open
				? null
				: jsxs('div', {
						ref: menuRef,
						className: 'dsm-list-card',
						role: 'menu',
						style: menuPos === undefined ? { visibility: 'hidden' } : { left: menuPos.left, top: menuPos.top },
						children: [
							...items.map((item, index) =>
								jsxs(
									react.Fragment,
									{
										children: [
											items.length > 2 && index === items.length - 1 ? jsx('span', { className: 'dsm-separator' }, 'before-last') : null,
											jsxs(
												'button',
												{
													type: 'button',
													role: 'menuitem',
													className: item.danger ? 'dsm-menuItem dsm-menuItem--danger' : 'dsm-menuItem',
													disabled: item.disabled,
													onClick: item.onClick,
													children: [
														jsx('span', { className: 'dsm-menuIcon', children: jsx(Icon, { name: item.icon }) }),
														jsx('span', { className: 'dsm-menuText', children: item.label }),
													],
												},
												item.verb,
											),
										],
									},
									item.verb,
								),
							),
							error === undefined ? null : jsx('span', { className: 'dsm-note', children: t('menu.failed', { message: error }) }),
							canDelete ? null : jsx('span', { className: 'dsm-note', children: t('menu.noDelete') }),
						],
					})
			// The dock and its list both clip overflow. Portalling to <body> is what
			// lets the fixed menu escape that box and the 1900 layer stack.
			const menuNode = menu === null ? null : createPortal(menu, document.body)

			return jsxs('span', {
				className: 'dsm-menuWrap',
				ref: wrapRef,
				children: [
					jsx('button', {
						ref: triggerRef,
						type: 'button',
						className: confirm === undefined ? 'dsm-menuBtn' : 'dsm-menuBtn dsm-menuBtn--confirm',
						'aria-label': t('menu.aria', { name: facts.name }),
						'aria-haspopup': 'menu',
						'aria-expanded': open,
						onClick: (event) => {
							event.preventDefault()
							event.stopPropagation()
							setConfirm(undefined)
							setError(undefined)
							setMenuPos(undefined)
							setOpen((value) => !value)
						},
						children: jsx(Icon, { name: 'more' }),
					}),
					menuNode,
				],
			})
		}

		//#endregion
		//#region card

		/**
		 * The dock card: a collapsible header plus one row per direct subagent.
		 * @param props - slot props: `useProjection`, `useSessions`, `t`.
		 */
		function SubagentModelRow(props) {
			const t = props.t
			const catalogValue = props.useProjection('subagentCatalog')
			const byId = props.useSessions((state) => {
				const map = asRecord(state?.byId)
				if (map === null) return null
				const picked = {}
				for (const [id, row] of Object.entries(map)) {
					const rec = asRecord(row)
					if (rec === null) continue
					picked[id] = { running: rec.running === true }
				}
				return picked
			})

			const entries = react.useMemo(() => catalogEntries(catalogValue), [catalogValue])
			const childIds = react.useMemo(() => entries.map((entry) => entry.id), [entries])
			const observed = useChildRoutes(runtime.sessions, childIds)
			const [collapsed, setCollapsed] = react.useState(false)
			// Default ON: the list is a live view of what is working right now, so a
			// child that has settled drops out of it by itself. Turning the switch off
			// keeps finished children listed.
			const [runningOnly, setRunningOnly] = react.useState(true)
			const running = entries.some((entry) => isRunning(byId, entry.id))
			useTick(running)
			if (entries.length === 0) return null

			const facts = entries.map((entry) => factsOf(t, entry, observed, byId))
			const runningCount = facts.filter((item) => item.running).length
			const shown = runningOnly ? facts.filter((item) => item.running) : facts
			const summary = [t('progress', { count: facts.length }), ...(runningCount > 0 ? [t('running', { count: runningCount })] : [])].join(' · ')
			const onOpen = (sessionId) => {
				const workspace = runtime.uiWorkspace
				if (workspace !== undefined) workspace.openSession(sessionId)
			}
			const onStop = (sessionId) => {
				const workspace = runtime.uiWorkspace
				if (workspace === undefined) return Promise.resolve()
				return workspace.archiveSession(sessionId, { stopActivity: true })
			}
			const onDelete = (sessionId) =>
				callHost(TRUE_DELETE_DELETE, {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ sessionId, force: true }),
				}).then(() => {
					void runtime.sessions?.refresh?.()
				})
			const body = collapsed
				? null
				: shown.length === 0
					? jsx('div', { className: 'dsm-hint', children: t('empty.noneRunning') })
					: jsx('ul', {
							className: 'dsm-list',
							children: shown.map((item) => jsx(SubagentRow, { facts: item, t, onOpen, onStop, onDelete }, item.id)),
						})

			return jsx('section', {
				className: 'dsm-root',
				'aria-label': t('aria'),
				children: jsxs('div', {
					className: 'dsm-body',
					children: [
						jsxs('div', {
							className: 'dsm-header',
							role: 'button',
							tabIndex: 0,
							'aria-expanded': !collapsed,
							'aria-label': t('title'),
							onClick: () => setCollapsed((value) => !value),
							onKeyDown: (event) => {
								if (event.key !== 'Enter' && event.key !== ' ') return
								event.preventDefault()
								setCollapsed((value) => !value)
							},
							children: [
								jsx('span', { className: 'dsm-lead', 'aria-hidden': 'true', children: jsx(ForkGlyph, {}) }),
								jsx('span', { className: 'dsm-title', children: t('title') }),
								jsx('span', { className: 'dsm-progress', children: summary }),
								jsx(Switch, { checked: runningOnly, label: t('toggle.runningOnly'), onChange: setRunningOnly }),
								jsx(Chevron, { open: !collapsed }),
							],
						}),
						body,
						jsx('span', {
							className: 'dsm-sr',
							children: `${t('progress', { count: facts.length })}${runningCount > 0 ? ` ${t('running', { count: runningCount })}` : ''}`,
						}),
					],
				}),
			})
		}

		//#endregion
		//#region plugin

		/** Client services this plugin needs. */
		const inject = ['slots', 'sessions', 'locale', 'uiWorkspace']
		/**
		 * The plugin body's own context, captured for the dock component. The dock
		 * slot's standard props carry selectors (`useSessions`, `useProjection`) but
		 * no service face, so the retained-child subscriptions and the row verbs
		 * read their services through this closure — the way the shipped GoalBar
		 * reaches its mutations.
		 */
		const runtime = { sessions: undefined, uiWorkspace: undefined }

		/**
		 * Client plugin body: one dock entry above the composer.
		 * @param ctx - client root context.
		 */
		function apply(ctx) {
			installStyles()
			runtime.sessions = ctx.sessions
			runtime.uiWorkspace = ctx.uiWorkspace
			ctx.effect(() => ctx.locale.register(NS, { zh, en }), `${PLUGIN}: dictionaries`)
			ctx.slots.inject('conversation.input.dock', () =>
				ctx.slots.register(
					{
						name: 'conversation.input.dock',
						id: DOCK_ID,
						order: 30,
						locale: NS,
					},
					SubagentModelRow,
				),
			)
		}

		exports.name = PLUGIN
		exports.apply = apply
		exports.inject = inject
		/** Pure helpers, exposed for the bundle's own checks. */
		exports.__test = {
			catalogEntries,
			modelOf,
			routeOfValue,
			isRunning,
			factsOf,
			liveTextOf,
			foldTail,
			outputOf,
			mergeTail,
			OutputWindow,
			SubagentRow,
			RowMenu,
			menuPosition,
			Marker,
			Switch,
			subscribeChildRoutes,
			useChildRoutes,
			SubagentModelRow,
			runtime,
			deleteSupport,
			ensureDeleteSupport,
			CONTEXT_LIMIT,
			TAIL_LIMIT,
		}
		return module.exports

		//#endregion
	},
})
