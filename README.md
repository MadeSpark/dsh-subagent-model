# dsh-subagent-model

DSH 插件：**在界面上显示每个子智能体实际分配到的模型 id，以及它此刻在输出什么**，并给每行一个操作菜单。

装好以后，输入框上方（`conversation.input.dock`，就在「任务」卡片下面）会多出一张同款卡片：

```
⑃ 子智能体   6 个 · 2 个运行中                                        ⌄
  ◌  Audit force-node build chain                     deepseek-v4.1-flash     ⋯
     思考 结论是不会生效：模块与 DLL 侧链路完整，但唯一调用点只传 1 个实参…
  ●  Supervisor verification                          grok-4.7                ⋯
     输出 与失败行条数。- mbkit-trace-2808.log 中的 forced=1、LoadLibraryA(node)…
```

- 行的外观和「任务」卡片同一套：同一个圆角描边**霜化半透明**底、13px 行高、同样的 `StateDot` 状态点。
- **运行中的子智能体前面是官方那个旋转圆圈**（track 透明度 .25 的环 + `stroke-dasharray:12 150` 的呼吸弧，两条动画共用 1.5s 周期）；跑完有输出是绿色实心点，还没输出是中性空心点。三个 marker 都是从内置 `StateDot` 抄的，不是自己画的。
- 每行的输出是**单行跑马灯**（不换行、固定 20px 高、贴右），细节见下面「输出那一行怎么滚」。
- 卡片头可点开收起，默认展开；头部显示「几个 · 几个运行中」。
- 头部右侧有个**开关「只看运行中」，默认开着**：只列出正在执行的子智能体，完成任务的自动移出列表；关掉它就显示全部（含已完成的）。开关是内置 `Switch` 的形状（36×20 胶囊，状态走 `aria-checked`）。开着的时候如果没有一个在跑，列表位置给一行「没有正在运行的子智能体」。
- 没有子智能体时整张卡片不渲染。

## 模型信息从哪来（这是这个插件存在的唯一理由）

子智能体的模型有**两个**持久化来源，缺一不可：

| 来源 | 谁有 | 内容 |
|---|---|---|
| `subagent/descriptor` 事件 | 只有 `mode: "continuable"` 的子智能体 | `agentProvider` / `agentModel` / `agentReasoningEffort` |
| `request/header` 事件 | **每一个**子智能体（第一次请求时写入） | `header.config.provider` / `.model` / `.reasoningEffort` |

关键坑：**one-shot 子智能体的 descriptor 里根本没有模型**（只有 `provider: "spawn"` 这种子智能体 provider 名，
不是 LLM 路由）。而 one-shot 恰恰是默认 `subagent` 工具的常见形态 —— 只读 descriptor 的实现会对这类子智能体
全部显示"模型未知"。

所以本插件的投影**优先读 `request/header`**（权威：某一轮实际请求的路由，子智能体重启换模型后也准），
descriptor 只在"还没发过任何请求"时兜底填坑。

DSH 自带的 `subagent` 投影只把 `mode` / `label` / `seq` 送到浏览器，模型被丢在宿主侧，所以内置的
子智能体弹窗只能显示标题、token 数和耗时。

## 输出那一行怎么滚

**单行、不换行、横向滚动**（跑马灯）：

- `.dsm-output` 高度固定 `20px`（= `17px` 行高 + 一处余量），`overflow:hidden`。
- `.dsm-scroll` 是 `white-space:nowrap` + `overflow-x:auto` + `overflow-y:hidden`，每次渲染把 `scrollLeft` 顶到 `scrollWidth` —— 也就是**永远显示最新的那几个字**，新内容从右边滚进来，左边 16px 渐变淡出。
- 文本超宽就在这一行里滚，**不会换行、不会变高**。所以没有"滚了还空半行"这回事。

为什么高度必须固定、不能由内容决定：子智能体流式输出时行高一变，整行就上下窜动，右侧「⋯」菜单按钮跟着跑，根本点不中（这是报过的 bug，已修，别改回去）。

## 模型为什么会显示"未知"

投影值有**三种**状态，前两种都长得像"空"，但含义完全不同：

| 读到的值 | 含义 | 界面 |
|---|---|---|
| `null` | 宿主已经算过，这个子会话没有路由记录 | 沿用父会话 |
| `{}`（全空对象） | **这个子会话的投影基线还没取到** | 模型未知 |
| 有 `provider`/`model` 的 | 正常 | 显示模型 id |

坑就在这里：`{}` 如果被当成"读到了，只是没值"，那一行就会**永远**停在"模型未知"——哪怕子会话自己的日志里明明写着 `request/header` 的模型。所以：

- `routeOfValue` 把全空对象折成 `undefined`（= 尚未读到），允许后续推送补上；
- 订阅时**主动调一次 `ctx.sessions.refreshProjections(childId)`**：一个刚 `retain` 的子会话不一定有投影基线，会话列表那一行也只带"构建时已缓存"的值，不主动拉就永远等不到。

## 那 200 个字符从哪来

一个窗口，**一条流**：

| 来源 | 更新时机 | 内容 |
|---|---|---|
| 投影折叠 `assistant/message` | **每一步结束时** | 该步的正文（没有正文则用该步的思考） |
| 子会话事件源的 `transient` 增量 | **流式 token 到达时** | 正在生成的那段文本 |

两条路合成一条流：已提交的那步 + 正在生成的那段。拼接规则是"只在两个 ASCII 字母数字之间插空格"，所以
`题目` + `1` → `题目1`、`答案` + `(` → `答案(`，不会长出多余缝隙。

流式增量有两个容易踩的坑，这里都处理了：

- **增量是分片，不是全文**。把一片 delta 当完整文本用，界面上就只显示一个 `(`（上一版的 bug 就是这个）。
  所以这里不做"猜它是分片还是全文"的启发式，而是**把事件窗口里的所有增量按顺序拼起来**
  （`liveTextOf`），再用**最长重叠对齐**把新窗口折到已有尾巴上（`foldTail`）—— 新窗口、长大的窗口、滑出旧条目的窗口三种情况都不会重复也不会丢。累积量有 800 字符上界。
- 流式 token 不进会话日志（commit 之前不存在于磁盘），所以**单靠投影只能做到"每步更新"**；实时那一半必须靠客户端读事件源。两条路互不依赖：事件源没有 transient 文本时，就只显示投影里那份已提交的最近输出。

## 每行的操作菜单

每行末尾有个「⋯」按钮，菜单卡片照官方 `Menu` 的样式（同一个霜化底、`--dsw-radius-md` 行、危险项用
`--dsw-alias-state-error-primary` + `--dsw-alias-interactive-bg-hover-danger`）：

| 菜单项 | 走什么接口 | 说明 |
|---|---|---|
| 打开子会话 | `ctx.uiWorkspace.openSession(id)` | 官方接口，和内置弹窗的「打开」同一个 |
| 停止子会话 | `ctx.uiWorkspace.archiveSession(id, { stopActivity: true })` | 官方接口：停止正在跑的工作并归档（DSH 原生没有"只停不归档"的接口） |
| 删除子会话 | `POST /dsh-true-delete/delete` | **依赖可选的 `dsh-true-delete` 插件**；没装就自动隐藏这一项并在菜单里注明，不会报错 |

- 「停止」和「删除」需要**点两次**才执行（第一次变成"再点一次确认…"），避免误触。
- 删除项在菜单打开时由一次 `/dsh-true-delete/version` 探测决定是否出现，探测失败按"没有"处理。
- 菜单支持 Esc 关闭、点卡片外部关闭。

## 配置

投影的折叠行为可以在 profile 的 `cordis.patch.yml` 里改（用户的补丁层，升级不丢）：

```yaml
- id: dsh-subagent-model
  name: dsh-subagent-model
  config:
    # false = 只显示答句；某一步只调工具没正文时该行不显示输出
    showReasoning: true
```

这份 `config` 在插件启动**之前**就由 cordis 校验：它读的是插件的 `Config` 上的 Standard Schema
（`Config["~standard"].validate(config)`），不是 zod 的 `parse`。所以键值写错会当场报
`ValidationError: invalid config`，而不是静默套用默认值；`config` 整段不写则按 `{}` 处理（沿用默认）。

## 两个半边

| 部件 | 位置 | 作用 |
|---|---|---|
| `lib/index.js` | 宿主 | `ctx.sessionProjections.register()` 注册 `agentModel` 投影（key=`agentModel`，stateVersion=3），折叠 route（请求头优先、descriptor 兜底）与输出摘录 |
| `lib/schema.js` | 宿主 | 自带的极小 schema 层（`object` / `string` / `boolean` / `min` / `optional` / `strict` / `nullable` + `parse` / `safeParse`），不绑定 profile 的 zod 大版本；另外给每个 schema 挂上 Standard Schema 的 `~standard`，因为 cordis 只用这一个接口校验 `Config`（缺了它插件根本启用不了） |
| `lib/client.js` | 浏览器 | `conversation.input.dock` 里的卡片；清单取 `subagentCatalog`，名称/运行状态取会话列表快照，模型与输出**取子会话自己的投影面 + 事件源**，操作菜单走 `uiWorkspace` 与真删除路由 |
| `locale/*.json` | 浏览器 | 插件卡片文案（渲染文案走 `ctx.locale.register`，中英键集相同） |

为什么客户端要 `sessions.retain()` 去读子会话的投影面，而不直接读会话列表：

`ctx.sessions.refreshProjections` 是**每个会话每个连接只加载一次**的基线（加载完标记 `ready` 就直接返回）。
如果某个子会话的投影基线在本插件装上之前就抓过了，那份基线里永远不会有 `agentModel` 这个键。所以插件
对每个子智能体 `retain()` 一次，拿它**自己的投影面**并订阅 —— 这条面是实时驱动的，永远带着当前注册的全部键。
这也是官方子智能体侧栏聊天用的同一套机制。

## 安装

用会话里的 `plugin_manager`（不要手工改 profile 的 `package.json`）：

```
plugin_manager action=install_bundle target=<本目录绝对路径>
```

- **客户端半边**：装完热生效，刷新页面即可。样式表 id 带版本号（`styles.v5.css`），所以热更新不会继承旧一代的规则。
- **宿主半边**（投影注册 + 事件解析）：宿主代码只在应用启动时加载，所以**必须重启一次 DSH** 才会生效。
  重启前的表现是模型位置显示"模型未知"、输出位置显示"等待输出…"。

卸载：`plugin_manager action=remove_bundle target=dsh-subagent-model`，完全还原，不改 DSH 安装目录任何文件。

## 自检

```
node test/check.mjs          # 投影折叠（one-shot/请求头优先级、输出摘录与清空、部分合并）+ 客户端纯函数 + retain 生命周期 + 渲染树 + 菜单能力探测 + `Config` 的 Standard Schema 形状
node test/cordis-config.mjs  # 用 profile 里真实的 cordis 跑一遍 `ctx.plugin()`：各种 config 形状都必须能启用（坏值只许报 ValidationError，不许 TypeError）
node test/zod-parity.mjs     # 自带 schema 与 profile 里真实 zod 的行为对拍（含必填字段缺失、嵌套 config）
node test/tokens.mjs         # 直接读 app.asar，校验 CSS 里引用的每个主题 token 都真实存在
node test/rehearse.mjs       # 拿本机真实会话日志把插件两个半边的逻辑跑一遍，打印每一行会渲染成什么样
```

这五个脚本都只用 Node 内置模块，不需要装依赖，也不需要 DSH 在跑；`test/cordis-config.mjs` 会去
`~/.dsh/profiles` 里找 `@deepseek-ai/cordis`（找不到就跳过），其余四个完全离线。

`test/tokens.mjs` 会抓出"我编了一个不存在的 token"这类问题 —— 这类错误在浏览器里是静默的
（`var(--nope)` 直接解析为空），只能靠校验发现。它连**独立的 `.module.css` 文件**一起扫，
因为 `StateDot` 的颜色就写在 CSS 文件里而不是 JS bundle 里。

## 已知边界

- 只列出**当前会话的直接子智能体**（和内置弹窗同一范围）。打开某个子会话后，它自己的子智能体（孙代）会在那条会话里显示。
- 输出窗口显示的是"最近一步的尾部 + 正在流式生成的这一段"，不是完整日志；要看全文点菜单里的「打开子会话」。
- 模型值来自子会话自己的日志；投影还没读到时显示"模型未知"（caption 色、字重 400，不会被误认成一个模型 id）。
- 客户端每 1.2 秒重渲染一次（只在有子智能体运行时），用于推进那 200 字符窗口。
- 「停止」按官方语义是**停止并归档**；「删除」只有在装了 `dsh-true-delete` 时才出现。
- 不修改 DSH 安装目录里的任何文件。
