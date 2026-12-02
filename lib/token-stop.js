/**
 * Token 停用核心（需求 §3.6.2，设计 §1.2/§1.4/§1.5）：纯函数面＋模块级状态面。
 *
 * ## 分工
 *
 * - **纯函数面**（本文件主体，无宿主依赖、离线可测）：基线克隆与保真判据、
 *   RowRef/ToolRef 行寻径、覆盖合成（行级 disabled＋级联移除＋代内标记行）、
 *   目录合成（基线×compositionInventory×已保存选择→逐条目供应态）。
 * - **模块级状态面**：跨装载行共享（两份预设声明行写入、宿主行 RPC 读取），
 *   成立条件与 `lib/refresh-bus.js` 同款——同进程同模块实例；按预设登记
 *   `{savedRevision, appliedRevision?, status, diagnostic?}`（design :1011）。
 *
 * ## 停用路线（设计 §1.4 表）
 *
 * | 条目 | 路线 | 实现 |
 * |---|---|---|
 * | workflow-ptc | 行级 disabled＋级联移除 | delegation 组内行 disabled:true＋移除 async-workflow 行（dsh-async-tools 行） |
 * | tool-schedule／time-context／tool-office | 行级 disabled | 顶层行 disabled:true（tool-office 原生条件表达式被覆盖为 true） |
 * | schedule_view／office_convert／office_recalculate／subagent_codex／subagent_claude_code | restrict | 代内标记行携带 denyTools，agent/created 时对该代 Agent 作用域 restrict({deny})（lib/preset-assembly.js） |
 * | present | 工具（缺口呈现） | 冷回放取证前列为不可独立停用（需求 :434 工具项；不给停用动作）——设计 §6 |
 *
 * 撤销（取消勾选/关总开关）＝新定义从基线重新克隆合成（原生 disabled 原样恢复、
 * 级联行回归、条件表达式按引用复用），绝不回写用户配置（design :1005）。
 *
 * ## 清单匹配的已知限制（57f61744 实测返修＋71e656ec 复验 P1 修法＋返修六/九）
 *
 * `compositionInventory` 声明形（定义未驻留）的 entryId **不带组路径**（宿主
 * `flattenRows` 递归组时逐行只带裸子 id）——组信息在清单里不存在。目录侧
 * （`synthesizeCatalog`）经 `matchInventoryRow` 读两形态：**挂载形**（清单带
 * 任一**组前缀**行——entryId 为 `<组>:<子>` 且组段＝基线声明中真实组 id，或
 * path 数组行；返修九：本包 `async-tools:token-stop` 这类 **owner 前缀**行不
 * 是组前缀，不计挂载签名——真机实测「任意 `:` 即挂载形」被它误触发；返修
 * 十：标记行按**具名身份**（entryId＋MARKER_MODULE）恒排除——基线含名为
 * `async-tools` 的合法组时首段撞组 id 集也不误判，且不参与任何目标命中）只认
 * 「整串＝全路径」的命中（恰一条即用；零或多于一条 ⇒ unknown）——裸行不入
 * 末段回退；**声明形**的末段回退须命中恰一条**且**实际基线（含组内同名行全集）中同
 * 末段同模块身份恰一条——顶层单段 ref 的表面精确串与组内同名子行裸串不可
 * 分，同受身份唯一判定（返修六）。不并入 `rowMatchesRef`（`.find` 首命中会把
 * 组外同名末段行误认成目标行，71e656ec 复验 P1）。确认与级联
 * （preset-assembly inventoryProblem）沿用 `rowMatchesRef` 严格全路径——
 * rc.5 acquireScope 后代已驻留、清单为挂载形，不取末段回退；声明形下确认读不到
 * 目标行 ⇒ 按缺口不确认不操作。残余限制：声明形「不同组同名同模块行」不可
 * 区分 ⇒ 目录 unknown（不冒称；本包两预设子行 id 全局唯一，实际无歧义）。
 * 宿主若未来在声明形补组路径，可撤掉末段回退。
 *
 * ## 树保真（design :1003）
 *
 * 克隆只接受普通数据（对象/数组/原始值）与 `!!js` 包装（`{__jsExpr}` 标记对象、
 * 函数按引用透传）；其余形态（Date/RegExp/Symbol…）判不保真拒绝。行名拒绝相对
 * 说明符（不以 `.`／`/` 开头）——本包入口成为声明方后相对行会按本包模块 URL
 * 重解释（来源歧义），按设计口径拒绝而不是静默改指。
 *
 * @module dsh-async-tools/lib/token-stop
 */
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

/** 代内标记行的模块名（行插入每个合成代；`lib/token-marker.js` 承载）。 */
export const MARKER_MODULE = 'dsh-async-tools/lib/token-marker';
/** 代内标记行的行 ID（确认协议按它在 readDocument 回读里核对尝试身份）。 */
export const MARKER_ROW_ID = 'async-tools:token-stop';

/**
 * 停用候选表（设计 §1.4）：`ref` 是本包两份预设补丁里的行身份锚（wire 校验的
 * RowRef/ToolRef 同形）。`stop` 路线见模块头表；`cascadeRemove` 只随父条目
 * 停用触发（撤销时随基线重克隆自然回归）；`affects` 列出该条目停用时一并
 * 受影响的入口 ID，`retained` 列出「仍可用」说明所依赖的入口 ID——两者的
 * 实际供应由 `synthesizeCatalog` 按基线行逐项核对后随条目下发（需求 :1289
 * 「联动列表只列实际受影响的入口」；客户端只按下发的供应结果呈现）。
 */
export const STOP_CATALOG = Object.freeze([
  Object.freeze({
    id: 'workflow-ptc', kind: 'plugin', stop: 'row',
    ref: Object.freeze({ path: Object.freeze(['delegation', 'workflow-ptc']), module: '@deepseek-ai/dsh-workflow-ptc' }),
    cascadeRemove: Object.freeze([
      Object.freeze({ path: Object.freeze(['delegation', 'async-workflow']), module: 'dsh-async-tools', tool: 'async_workflow' })
    ]),
    // 两内置原生 workflow 默认已关，不列为本次联动（设计 :995）。
    affects: Object.freeze(['async_workflow']),
    retained: Object.freeze(['async_agent'])
  }),
  Object.freeze({
    id: 'tool-schedule', kind: 'plugin', stop: 'row',
    ref: Object.freeze({ path: Object.freeze(['tool-schedule']), module: '@deepseek-ai/dsh-tool-schedule' }),
    affects: Object.freeze(['schedule_create', 'schedule_list', 'schedule_view', 'schedule_edit'])
  }),
  Object.freeze({
    id: 'time-context', kind: 'plugin', stop: 'row',
    ref: Object.freeze({ path: Object.freeze(['time-context']), module: '@deepseek-ai/dsh-time-context' })
  }),
  Object.freeze({
    id: 'tool-office', kind: 'plugin', stop: 'row',
    ref: Object.freeze({ path: Object.freeze(['tool-office']), module: '@deepseek-ai/dsh-tool-office' }),
    affects: Object.freeze(['office_render', 'office_convert', 'office_recalculate'])
  }),
  Object.freeze({
    // 本包两预设从未供应这两个后端身份（provider 形态不证明后端；设计 §1.4）：
    // 按确证未供应呈现（absent），不因所属插件行原生禁用而误报 native-off。
    id: 'subagent_codex', kind: 'tool', stop: 'restrict', notSupplied: true,
    ref: Object.freeze({ path: Object.freeze(['delegation', 'tool-subagent']), module: '@deepseek-ai/dsh-tool-subagent', tool: 'subagent_codex' })
  }),
  Object.freeze({
    id: 'subagent_claude_code', kind: 'tool', stop: 'restrict', notSupplied: true,
    ref: Object.freeze({ path: Object.freeze(['delegation', 'tool-subagent']), module: '@deepseek-ai/dsh-tool-subagent', tool: 'subagent_claude_code' })
  }),
  Object.freeze({
    id: 'schedule_view', kind: 'tool', stop: 'restrict',
    ref: Object.freeze({ path: Object.freeze(['tool-schedule']), module: '@deepseek-ai/dsh-tool-schedule', tool: 'schedule_view' }),
    retained: Object.freeze(['schedule_list'])
  }),
  Object.freeze({
    id: 'office_convert', kind: 'tool', stop: 'restrict',
    ref: Object.freeze({ path: Object.freeze(['tool-office']), module: '@deepseek-ai/dsh-tool-office', tool: 'office_convert' })
  }),
  Object.freeze({
    id: 'office_recalculate', kind: 'tool', stop: 'restrict',
    ref: Object.freeze({ path: Object.freeze(['tool-office']), module: '@deepseek-ai/dsh-tool-office', tool: 'office_recalculate' })
  }),
  Object.freeze({
    // 文件交付卡按需求 :434 属工具；冷回放取证前列为不可独立停用（设计 §6
    // 缺口口径：呈现缺口与原因，不给停用动作）。
    id: 'present', kind: 'tool', stop: 'row', pendingEvidence: true,
    ref: Object.freeze({ path: Object.freeze(['present']), module: '@deepseek-ai/dsh-tool-present' })
  })
]);

/** 目录内按 refKey 索引（合成只执行已证候选——盲审 P1②：未知与不支持不执行）。 */
const CATALOG_BY_REF = new Map();
for (const entry of STOP_CATALOG) CATALOG_BY_REF.set(refKey(entry.ref), entry);
/** 工具条目的父插件条目（同路径同模块的 plugin 行级候选）。 */
function parentPluginOf(entry) {
  if (entry.kind !== 'tool') return undefined;
  return STOP_CATALOG.find((item) => item.kind === 'plugin' && item.stop === 'row'
    && item.ref.path.join('/') === entry.ref.path.join('/') && item.ref.module === entry.ref.module);
}

/**
 * 联动入口与保留入口的供应行（设计 :994-:997）：`affects`／`retained` 里的入口
 * ID 由哪一行供应——插件工具由所属插件行供应，本包编排入口与原生 workflow
 * 由各自行供应。供应证据取**基线声明行**（停用前的原配置）：行在场且不是
 * 原生禁用才算供应；条件表达式按供应计（求值结果静态不可读——rc.1 上 Office
 * 探测为关时联动列表可能多列，属已知限制）。原生 workflow 两预设默认已关，
 * 因此不进联动列表。
 */
const AFFECTED_ROW = Object.freeze({
  async_workflow: Object.freeze({ path: Object.freeze(['delegation', 'async-workflow']), module: 'dsh-async-tools', tool: 'async_workflow' }),
  async_agent: Object.freeze({ path: Object.freeze(['async-agent']), module: 'dsh-async-tools', tool: 'async_agent' }),
  workflow: Object.freeze({ path: Object.freeze(['delegation', 'tool-workflow']), module: '@deepseek-ai/dsh-tool-workflow' }),
  schedule_create: Object.freeze({ path: Object.freeze(['tool-schedule']), module: '@deepseek-ai/dsh-tool-schedule' }),
  schedule_list: Object.freeze({ path: Object.freeze(['tool-schedule']), module: '@deepseek-ai/dsh-tool-schedule' }),
  schedule_view: Object.freeze({ path: Object.freeze(['tool-schedule']), module: '@deepseek-ai/dsh-tool-schedule' }),
  schedule_edit: Object.freeze({ path: Object.freeze(['tool-schedule']), module: '@deepseek-ai/dsh-tool-schedule' }),
  office_render: Object.freeze({ path: Object.freeze(['tool-office']), module: '@deepseek-ai/dsh-tool-office' }),
  office_convert: Object.freeze({ path: Object.freeze(['tool-office']), module: '@deepseek-ai/dsh-tool-office' }),
  office_recalculate: Object.freeze({ path: Object.freeze(['tool-office']), module: '@deepseek-ai/dsh-tool-office' })
});

/** 某联动入口在基线里是否供应（行在场且非原生禁用；无供应行定义＝不可证）。 */
function affectedSupplied(entryId, baselineRows) {
  const ref = AFFECTED_ROW[entryId];
  if (ref === undefined) return false;
  const row = (baselineRows ?? []).find((item) => rowMatchesRef(item, ref));
  return row !== undefined && row.disabled !== true;
}

/** `ref` 的排序键（与 lib/config.js 的规范化、客户端排序同序约定）。 */
export function refKey(ref) {
  return JSON.stringify(ref.path) + ' ' + ref.module + (ref.tool === undefined ? '' : ' ' + ref.tool);
}

/** `ref` 是否是目录里某个条目的级联移除行（确认协议据此区分停用行与移除行）。 */
export function isCascadeRef(ref) {
  return STOP_CATALOG.some((entry) => (entry.cascadeRemove ?? []).some((cascade) => refKey(cascade) === refKey(ref)));
}

/** 行名是否相对说明符（克隆前拒绝——见模块头「树保真」）。 */
function isRelativeModuleName(name) {
  return typeof name !== 'string' || name.length === 0 || name.startsWith('.') || name.startsWith('/');
}

/**
 * 深克隆插件行树（保真判据见模块头）。`!!js` 包装对象按普通对象结构克隆
 * （`{__jsExpr}` 字符串克隆后 isJsExpr 语义不变）；函数按**引用透传**（不可
 * 结构克隆且克隆会破坏身份）；其余非 JSON 形态判不保真。
 * @param {object} value - 行树节点。
 * @param {string} at - 诊断前缀（路径描述）。
 * @param {number} depth - 递归深度（上限防环）。
 * @returns {{ok: true, value: object}|{ok: false, problem: string}}
 */
export function cloneTree(value, at = 'composition', depth = 0) {
  if (depth > 64) return { ok: false, problem: `${at}: nesting deeper than 64 (cycle?)` };
  if (value === null) return { ok: true, value: null };
  const type = typeof value;
  if (type === 'string' || type === 'number' || type === 'boolean' || type === 'undefined') {
    return { ok: true, value };
  }
  if (type === 'function') return { ok: true, value };
  if (type !== 'object') return { ok: false, problem: `${at}: unfaithful value of type ${type}` };
  if (Array.isArray(value)) {
    const out = [];
    for (let index = 0; index < value.length; index += 1) {
      const item = cloneTree(value[index], `${at}[${index}]`, depth + 1);
      if (!item.ok) return item;
      out.push(item.value);
    }
    return { ok: true, value: out };
  }
  // 只接受普通对象（含 null 原型）；Date/RegExp/Map 等异形对象判不保真拒绝。
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) {
    return { ok: false, problem: `${at}: unfaithful object of class ${value?.constructor?.name ?? '(unknown)'}` };
  }
  const out = {};
  for (const key of Object.keys(value)) {
    const item = cloneTree(value[key], `${at}.${key}`, depth + 1);
    if (!item.ok) return item;
    out[key] = item.value;
  }
  return { ok: true, value: out };
}

/**
 * 在行树里按 RowRef/ToolRef 找行：`path[:-1]` 逐层下钻 `group: true` 行的
 * `config`，末段匹配 `id === path[last] && name === module`。
 *
 * ToolRef 的 `tool` **不是**行判别条件——宿主行（tool-schedule 等）无
 * `toolName` 配置、`tool` 只是 restrict 目标名；仅当同路径同模块有多行
 * （delegation 组内多条 dsh-async-tools 行）时，用 `config.toolName === tool`
 * 优先消歧（级联移除 async-workflow 行靠它）。
 * @param {object[]} rows - 行数组。
 * @param {object} ref - `{path, module, tool?}`。
 * @returns {object|undefined} 行对象（树内引用，供改写）；未命中返回 undefined。
 */
export function findRow(rows, ref) {
  if (!Array.isArray(rows) || !Array.isArray(ref?.path) || ref.path.length === 0) return undefined;
  let children = rows;
  for (let index = 0; index < ref.path.length - 1; index += 1) {
    const groupRow = (children ?? []).find((row) => row?.group === true && row.id === ref.path[index]);
    if (groupRow === undefined) return undefined;
    children = Array.isArray(groupRow.config) ? groupRow.config : undefined;
  }
  const last = ref.path[ref.path.length - 1];
  const candidates = (children ?? []).filter((row) => row?.group !== true
    && row.id === last && row.name === ref.module);
  if (candidates.length === 0) return undefined;
  if (ref.tool !== undefined) {
    const named = candidates.find((row) => row.config?.toolName === ref.tool);
    if (named !== undefined) return named;
  }
  return candidates[0];
}

/**
 * 扁平化基线行（目录合成的基线证据面）：`disabled` 归一为 `true`／`false`／
 * `undefined`（未配置）／`'expr'`（`!!js` 包装）。
 * @param {object[]} rows - 行数组。
 * @param {string[]} prefix - 递归用的 id 路径前缀。
 * @returns {object[]} `[{path, module, tool?, disabled}]`（先序）。
 */
export function flattenRows(rows, prefix = []) {
  const found = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    if (row?.group === true) {
      found.push(...flattenRows(row.config, [...prefix, row.id]));
      continue;
    }
    if (row === null || typeof row !== 'object') continue;
    let disabled;
    const raw = row.disabled;
    if (raw === null || typeof raw !== 'object') disabled = raw;
    else if (typeof raw.__jsExpr === 'string') disabled = 'expr';
    found.push({
      path: [...prefix, row.id],
      module: row.name,
      tool: typeof row.config?.toolName === 'string' ? row.config.toolName : undefined,
      disabled
    });
  }
  return found;
}

// ─── readDocument content 解析（真实契约：{agentPreset: id, content: YAML}）──

/**
 * 剥离 YAML 标量引号（单/双引号同收；无引号原样）。标记行的值都是简单标量，
 * 不处理块标量与锚点——解析不了的键按原文保留，交给调用方的相等比对定论。
 */
function unquoteScalar(text) {
  const value = String(text ?? '').trim();
  if (value.length >= 2 && (value[0] === "'" || value[0] === '"') && value[value.length - 1] === value[0]) {
    return value.slice(1, -1);
  }
  return value;
}

/**
 * 解析 `readDocument` 的 `content`（宿主真实契约 rc.5 :629-:646：`{agentPreset:
 * id字符串, content: js-yaml dump(plugins)}`——**不是**定义对象）。完整行清单
 * 无法通用回读（dump 携带 `!!js` 函数/表达式标签，任何默认 schema 的 load 都
 * 拒收）；本包需要的**身份证据**——代内标记行的 `config`（attempt/presetId/
 * savedRevision/denyTools）——是纯标量子树，按行定向解析即可保真：
 *
 * - 命中标记行 ⇒ `{readable: true, marker: {config, extraKeys}}`（`extraKeys`
 *   列出 config 里的未知键——装载验证按整体相等定论）；
 * - 未命中/形状不合 ⇒ `{readable: true, marker: null}`（文档可读但无标记行）
 *   或 `{readable: false, marker: null}`（content 非法）。
 *
 * `denyTools` 收流式 `[a, b]` 与块式标量序列；块式映射项按不可辨处理
 * （`denyTools: null`——调用方按「deny 证据不可读」降级，不猜）。
 */
export function parsePresetContent(content) {
  if (typeof content !== 'string' || content === '') return { readable: false, marker: null };
  const lines = content.split(/\r?\n/);
  const itemStart = /^-\s+/;
  let itemLines = null;
  for (let index = 0; index < lines.length; index += 1) {
    if (!itemStart.test(lines[index])) continue;
    // 收集该顶层条目的行块（缩进 > 0 或后续空行），直到下一个顶层条目。
    const block = [];
    for (let scan = index; scan < lines.length; scan += 1) {
      if (scan > index && itemStart.test(lines[scan])) break;
      block.push(lines[scan]);
    }
    // js-yaml 把映射条目的**首键**放在 dash 行上（`- id: …`），其余键缩进。
    let itemId = null;
    for (const line of block) {
      const idMatch = /^(?:-\s*id:|\s+id:)\s*(\S.*)$/.exec(line);
      if (idMatch !== null) {
        itemId = unquoteScalar(idMatch[1]);
        break;
      }
    }
    if (itemId !== MARKER_ROW_ID) continue;
    itemLines = block;
    break;
  }
  if (itemLines === null) return { readable: true, marker: null };
  const configAt = itemLines.findIndex((line) => /^\s+config:\s*$/.test(line));
  if (configAt === -1) return { readable: true, marker: null };
  const configIndent = itemLines[configAt].match(/^\s*/)[0].length;
  const config = {};
  const extraKeys = [];
  let seqKey = null;
  for (let index = configAt + 1; index < itemLines.length; index += 1) {
    const line = itemLines[index];
    if (line.trim() === '') continue;
    const indent = line.match(/^\s*/)[0].length;
    if (indent <= configIndent) break;
    const entry = /^(\s*)([\w.-]+):(?:\s+(.*))?$/.exec(line);
    const seqEntry = /^\s+-\s+(.*)$/.exec(line);
    if (seqKey !== null && seqEntry !== null && entry === null) {
      const item = seqEntry[1];
      if (/^[{\[]/.test(item) || item.includes('!!js')) {
        // 块式序列里混进映射/标签 ⇒ 该键不可辨（调用方降级，不猜）。
        config[seqKey] = null;
        seqKey = null;
        continue;
      }
      if (Array.isArray(config[seqKey])) config[seqKey].push(unquoteScalar(item));
      continue;
    }
    seqKey = null;
    if (entry === null) continue;
    const [, lead, key, raw] = entry;
    if (lead.length !== configIndent + 2) continue;
    if (raw === undefined || raw === '') {
      // 空值 ⇒ 可能是块式序列头；待后续 `- ` 行填充。
      seqKey = key;
      config[key] = [];
      continue;
    }
    if (raw.includes('!!js')) {
      config[key] = null;
      continue;
    }
    if (raw.startsWith('[')) {
      const inner = raw.replace(/^\[/, '').replace(/\]\s*$/, '').trim();
      config[key] = inner === '' ? [] : inner.split(',').map((part) => unquoteScalar(part));
      continue;
    }
    if (/^-?\d+$/.test(raw)) {
      config[key] = Number(unquoteScalar(raw));
      continue;
    }
    config[key] = unquoteScalar(raw);
  }
  for (const key of Object.keys(config)) {
    if (!['attempt', 'presetId', 'savedRevision', 'denyTools'].includes(key)) extraKeys.push(key);
  }
  return { readable: true, marker: { config, extraKeys } };
}

/**
 * 基线行或清单行是否与 ref 同一（盲审 P1②/P3：**全路径**比对，不是末段后缀
 * ——不同组下的同名末段行不得互认，`.find` 择首会把覆盖安到错行上）。
 * `compositionInventory` 的 `entryId` 有**两种宿主形态**（57f61744 实测返修）：
 * - **挂载形**（定义已被 Agent 世代驻留，`mountedCompositionRows`）：行 id 由
 *   装载器按 `父代 id:子 id` 组合——entryId 是 `组:子`（或 `/` 连接）的全路径；
 * - **声明形**（注册未驻留，`definitionComposition`/`flattenRows`）：组递归展开
 *   时逐行只带**裸子 id**——组路径在清单里不存在。
 * 本函数只认全路径（`module` 必须同串）——**确认与级联路径（preset-assembly
 * 的 inventoryProblem）沿用本函数**：rc.5 acquireScope 取租约后代已驻留，清单
 * 即挂载形，无需也不取末段回退（71e656ec 复验 P1：布尔并入末段回退后 `.find`
 * 先到先得会把组外同名末段行误认成目标行——确认/级联不得用末段回退）。
 * 目录（synthesizeCatalog）对未驻留的声明形走 `matchInventoryRow`（全清单
 * 全路径优先＋单一末段回退＋冲突 unknown），见其头注。
 * `tool` 仅对**自带 toolName 的行**（本包行）作判别——宿主行无
 * toolName，`ref.tool` 只是 restrict 目标名（见 `findRow` 头注）。
 */
export function rowMatchesRef(row, ref) {
  if (row === undefined || row === null || !Array.isArray(ref?.path) || ref.path.length === 0) return false;
  const wanted = ref.path;
  if (Array.isArray(row.path)) {
    if (row.path.length !== wanted.length) return false;
    for (let index = 0; index < wanted.length; index += 1) {
      if (row.path[index] !== wanted[index]) return false;
    }
  } else {
    const entryId = row.entryId;
    if (typeof entryId !== 'string' || entryId === '') return false;
    if (entryId !== wanted.join(':') && entryId !== wanted.join('/')) return false;
  }
  const module = row.module ?? row.moduleName;
  if (module !== ref.module) return false;
  return row.tool === undefined || ref.tool === undefined || row.tool === ref.tool;
}

/**
 * 目录侧的清单行匹配（57f61744 返修＋71e656ec 复验 P1 修法＋返修六收紧）：
 * token/state 目录不依赖定义是否驻留，声明形（裸子 id）也要读得出——但
 * **不得**把布尔并入 rowMatchesRef（`.find` 先到先得会把同模块的组外同名
 * 末段行误认成目标行）。规则：
 * - 扫**全清单**（非首命中）：全路径命中（entryId 整串＝`组:子`／`/` 连接，
 *   或 row.path 数组同串；module 同串）**优先**——恰一条全路径命中即用；
 *   全路径命中多于一条＝冲突 ⇒ undefined（unknown）。**单段（顶层）ref 在
 *   声明形清单上的表面精确串同样歧义**（返修六追加①：裸串与组内同名子行
 *   的裸串不可分——基线同时有顶层与组内同 id 同模块行时须歧义化）。
 * - 末段回退（entryId＝末段且 module 同串——含单段 ref 的表面精确串在无
 *   挂载签名的清单上）须**同时**过两道收紧（返修六·71e656ec 余 P2：目标
 *   缺席时单条裸顶层／另一组同末段同模块行不得被冒认）：
 *   ① **挂载清单禁用末段回退**——清单里存在任何**组前缀**行（entryId 为
 *      `<组>:<子>`／`/` 连接且 **组段＝基线声明中真实组 id**——返修九：
 *      rc.5 挂载形 entryId 由宿主按 `父代id:子id` 组合，组段必是基线组；
 *      本包行 `async-tools:token-stop` 这类 **owner 前缀**行不是组前缀，
 *      不计挂载签名）或 path 数组行 ⇒ 该清单是挂载形（挂载形行 id 必带
 *      全路径：多段 ref 的裸行必非目标；单段 ref 的目标行也是全路径串
 *      命中）⇒ 不在末段回退取行 ⇒ undefined。**标记行具名排除（返修十）**
 *      先于该判定：owner 前缀形 `async-tools:token-stop` 或声明形裸
 *      `token-stop` 且 module＝MARKER_MODULE 的本包标记行既不计签名也
 *      不参与任何命中（基线含名为 `async-tools` 的合法组时同理——排除
 *      优先于组前缀判）。基线缺席（未传）时组 id 集不可知，退回「任意含
 *      `:`／`/` 行即挂载形」的保守旧判（标记行排除不依赖基线，恒先适用）；
 *   ② **基线身份唯一**——实际基线（`baselineRows`）中同末段同模块的行
 *      恰一条（目标本身）才允许末段回退；多于一条（基线即有跨组同名行）或
 *      零条 ⇒ 身份不唯一 ⇒ undefined。基线缺席（未传）时不做该判。
 *   过两道后恰一条裸行 ⇒ 该行；零条或多条 ⇒ undefined。
 * 返回 undefined 时调用方按 unknown/不操作呈现（目录行级 unknown；retained
 * 供应保守不认在场）。
 * @param {object[]} rows - 清单行数组。
 * @param {object} ref - `{path, module, tool?}`。
 * @param {object[]} [baselineRows] - 实际基线行（`flattenRows` 产物，目录合成
 *   两处调用点都传入）——末段回退与单段表面串的基线身份唯一判据。
 * @returns {object|undefined} 行对象或 undefined（未命中/冲突/身份不唯一）。
 */
export function matchInventoryRow(rows, ref, baselineRows) {
  if (!Array.isArray(rows) || !Array.isArray(ref?.path) || ref.path.length === 0) return undefined;
  const wanted = ref.path;
  const fullColon = wanted.join(':');
  const fullSlash = wanted.join('/');
  const last = wanted[wanted.length - 1];
  // 组 id 集（返修九·57f61744 真机复验）：真实组 id＝基线声明行 path 的全部
  // 非末段。前缀行的**首段**∈组 id 集才是挂载形组前缀行（rc.5 挂载形 entryId
  // 按 `父代id:子id` 组合）；`async-tools:token-stop` 这类 owner 前缀行首段
  // 不是基线组 id ⇒ 不计挂载签名（真机实测它使「任意 `:` 即挂载形」误判，
  // 裸 workflow-ptc 被禁用末段回退 ⇒ unknown）。基线缺席时组 id 集不可知 ⇒ 退回
  // 保守旧判（任意含分隔符行即挂载签名）。
  const groupIds = Array.isArray(baselineRows) ? new Set() : null;
  if (groupIds !== null) {
    for (const row of baselineRows) {
      if (row === undefined || row === null || Array.isArray(row.path) === false) continue;
      for (let index = 0; index + 1 < row.path.length; index += 1) groupIds.add(row.path[index]);
    }
  }
  const entryIdPrefix = function (entryId) {
    const colonIndex = entryId.indexOf(':');
    const slashIndex = entryId.indexOf('/');
    const first = colonIndex === -1 ? slashIndex : slashIndex === -1 ? colonIndex : Math.min(colonIndex, slashIndex);
    return first === -1 ? null : entryId.slice(0, first);
  };
  const hits = [];
  let mountedSignature = false;
  // 本包代内标记行的裸形 id（MARKER_ROW_ID 的 owner 前缀剥去后）。
  const markerBareId = MARKER_ROW_ID.slice(MARKER_ROW_ID.indexOf(':') + 1);
  const isMarkerRow = function (rowModule, rowEntryId) {
    return rowModule === MARKER_MODULE
      && (rowEntryId === MARKER_ROW_ID || rowEntryId === markerBareId);
  };
  for (const row of rows) {
    if (row === undefined || row === null) continue;
    // 标记行具名身份排除（返修十）：本包代内标记行（owner 前缀形
    // `async-tools:token-stop` 或声明形裸 `token-stop`，module＝
    // MARKER_MODULE）先于一切判定排除——既**不计挂载签名**（基线含名为
    // `async-tools` 的合法组时首段撞组 id 集也不误判），也**不参与任何目标
    // 命中**（即使 ref.path 恰为 ['async-tools','token-stop']——目录不含该
    // ref，防御性排除；实测修前会当组内精确命中）。排除优先于组前缀判定。
    if (!Array.isArray(row.path)) {
      const markerEntryId = row.entryId;
      if (typeof markerEntryId === 'string'
        && isMarkerRow(row.module ?? row.moduleName, markerEntryId)) continue;
    }
    // 挂载签名按全清单逐行判定（不限同模块行）；签名在循环结束后才定论
    //（不依赖行序）。path 数组行＝挂载形投影；字符串 entryId 行须为**组前缀**
    // 形（首段∈组 id 集；基线缺席时退回任意前缀保守判）。
    if (Array.isArray(row.path)) {
      mountedSignature = true;
    } else {
      const signatureId = row.entryId;
      if (typeof signatureId === 'string' && signatureId !== ''
        && (signatureId.includes(':') || signatureId.includes('/'))) {
        const prefix = entryIdPrefix(signatureId);
        if (groupIds === null || (prefix !== null && groupIds.has(prefix))) mountedSignature = true;
      }
    }
    const module = row.module ?? row.moduleName;
    if (module !== ref.module) continue;
    if (Array.isArray(row.path)) {
      if (row.path.length !== wanted.length) continue;
      let equal = true;
      for (let index = 0; index < wanted.length; index += 1) {
        if (row.path[index] !== wanted[index]) { equal = false; break; }
      }
      if (equal) hits.push(row);
      continue;
    }
    const entryId = row.entryId;
    if (typeof entryId !== 'string' || entryId === '') continue;
    // 表面命中：全路径串（多段＝组:子；单段＝行 id 本身）或裸末段。
    if (entryId === fullColon || entryId === fullSlash || entryId === last) hits.push(row);
  }
  // 挂载形（清单带任一全路径行）：行 id 必带全路径——只认「整串＝全路径」
  // 的命中（单段 ref 的全路径串＝其 id 本身，同一判据）；裸行不进入末段回退
  //（返修六：目标缺席时组外同名末段行不冒认）。恰一条 ⇒ 该行；零或多于
  // 一条 ⇒ undefined。
  if (mountedSignature) {
    const fulls = hits.filter((row) => Array.isArray(row.path)
      || row.entryId === fullColon || row.entryId === fullSlash);
    return fulls.length === 1 ? fulls[0] : undefined;
  }
  // 声明形（无挂载签名）：全部命中都是裸串——多段 ref 的全路径串若在场即
  // 构成挂载签名（不会到这）；单段 ref 的表面串与组内同名子行的裸串不可分
  //（返修六追加①：基线同时有顶层与组内同 id 同模块行 ⇒ 歧义）。两道收紧：
  // ①命中恰一条；②实际基线（含组内同名行全集）中同末段同模块身份恰一条
  //（目标本身）。任一不满足 ⇒ undefined（unknown）。
  if (hits.length !== 1) return undefined;
  if (Array.isArray(baselineRows)) {
    let identityCount = 0;
    for (const row of baselineRows) {
      if (row === undefined || row === null || Array.isArray(row.path) === false) continue;
      if (row.module !== ref.module) continue;
      if (row.path[row.path.length - 1] !== last) continue;
      identityCount += 1;
    }
    if (identityCount !== 1) return undefined;
  }
  return hits[0];
}

/**
 * 覆盖合成（设计 §1.2）：从基线声明克隆并应用停用选择，产出可直接交给
 * `agentPresets.register` 的定义与 restrict 侧 deny 清单。
 *
 * **只按已证候选执行**（盲审 P1②）：`disabledPlugins`／`disabledTools` 里的
 * 每个 ref 必须逐字命中 STOP_CATALOG 的行身份锚（完整路径×模块×工具名），
 * 且路线可执行（`stop: 'row'` 的插件行／`stop: 'restrict'` 的工具行）、
 * 非取证缺口项（pendingEvidence）——三者任一不满足即**跳过不执行但保留
 * 选择**（需求 :421「目录或运行状态不明时……保留已有选择」），进 `skipped`
 * 并给出原因（`unknown-ref`／`pending-evidence`／`native-off`／
 * `parent-stopped`），不阻断整次合成。
 *
 * - `disabledPlugins`：命中行置 `disabled: true`（覆盖原生字面或条件表达式；
 *   基线原生已禁用的行按「宿主已关不作可关闭项」跳过——需求 :421）；随表内
 *   `cascadeRemove` 移除级联行（async-workflow）。
 * - `disabledTools`：不改树——工具名进 `denyTools`（代内标记行携带，
 *   agent/created 时 restrict）。父插件行原生禁用或本次一并停用时跳过：
 *   工具行随之不在树上，restrict 未知名会被宿主整批拒绝，父停用已覆盖。
 * - 未命中树内行（目标暂缺：目录变化/他预设选择/旧版本行）同样跳过并如实
 *   报告（需求 :435「目标暂缺不自动移除保存的选择」），进 `unmatched`。
 * - 每个合成定义追加代内标记行（MARKER_ROW_ID/MARKER_MODULE）——不改写已有
 *   行身份（design :1003）；基线里已有同 ID 行判冲突拒绝（防重复身份）。
 *
 * @param {object} baseline - 声明行收到的完整原始配置（`{id, name?, description?, order?, plugins}`）。
 * @param {object} [choices] - 该预设的已保存选择 `{guidance?, disabledTools?, disabledPlugins?}`。
 * @param {object} marker - 标记行配置（`{attempt, presetId, savedRevision}` 由调用方组装）。
 * @returns {{ok: true, definition: object, applied: object[], unmatched: object[], skipped: object[], denyTools: string[]}
 *   |{ok: false, problem: string}}
 */
/** 行的禁用值是否为条件表达式（`!!js` 包装；findRow 取原始行，值是对象）。 */
function isConditionalDisabled(raw) {
  return raw !== null && typeof raw === 'object' && typeof raw.__jsExpr === 'string';
}

export function synthesizeDefinition(baseline, choices, marker) {
  if (baseline === null || typeof baseline !== 'object' || !Array.isArray(baseline.plugins)) {
    return { ok: false, problem: 'baseline config has no plugins list' };
  }
  for (const row of baseline.plugins) {
    if (row?.group !== true && isRelativeModuleName(row?.name)) {
      return { ok: false, problem: `relative or empty row name ${JSON.stringify(row?.name)} would be reinterpreted from this package` };
    }
  }
  const cloned = cloneTree(baseline, 'preset config');
  if (!cloned.ok) return { ok: false, problem: cloned.problem };
  const definition = cloned.value;
  if (definition.plugins.some((row) => row?.id === MARKER_ROW_ID)) {
    return { ok: false, problem: `baseline already carries marker row ${MARKER_ROW_ID}` };
  }
  const applied = [];
  const removed = [];
  const unmatched = [];
  const skipped = [];
  const denyTools = [];
  const pluginRefs = Array.isArray(choices?.disabledPlugins) ? choices.disabledPlugins : [];
  const toolRefs = Array.isArray(choices?.disabledTools) ? choices.disabledTools : [];
  const stoppedPluginRefKeys = new Set();
  for (const ref of pluginRefs) {
    const entry = CATALOG_BY_REF.get(refKey(ref));
    if (entry === undefined) {
      skipped.push({ ref, reason: 'unknown-ref' });
      continue;
    }
    if (entry.pendingEvidence === true) {
      skipped.push({ ref, reason: 'pending-evidence' });
      continue;
    }
    if (entry.notSupplied === true) {
      // 设计 §1.4：subagent 两项＝确证未供应——合成面明确拒绝，不按
      // unknown-ref 混报（盲审 P1②增量）。
      skipped.push({ ref, reason: 'not-supplied' });
      continue;
    }
    if (entry.kind !== 'plugin' || entry.stop !== 'row') {
      skipped.push({ ref, reason: 'unknown-ref' });
      continue;
    }
    const row = findRow(definition.plugins, ref);
    if (row === undefined) { unmatched.push(ref); continue; }
    if (row.disabled === true) {
      // 基线原生禁用＝宿主已关（需求 :421「宿主原已禁用的项不作为可关闭项」）。
      skipped.push({ ref, reason: 'native-off' });
      continue;
    }
    row.disabled = true;
    applied.push(ref);
    stoppedPluginRefKeys.add(refKey(ref));
    for (const cascade of entry.cascadeRemove ?? []) {
      const child = findRow(definition.plugins, cascade);
      if (child === undefined) { unmatched.push(cascade); continue; }
      removeRow(definition.plugins, cascade);
      applied.push(cascade);
      removed.push(cascade);
    }
  }
  for (const ref of toolRefs) {
    const entry = CATALOG_BY_REF.get(refKey(ref));
    if (entry === undefined) {
      skipped.push({ ref, reason: 'unknown-ref' });
      continue;
    }
    if (entry.pendingEvidence === true) {
      skipped.push({ ref, reason: 'pending-evidence' });
      continue;
    }
    if (entry.notSupplied === true) {
      skipped.push({ ref, reason: 'not-supplied' });
      continue;
    }
    if (entry.kind !== 'tool' || entry.stop !== 'restrict') {
      skipped.push({ ref, reason: 'unknown-ref' });
      continue;
    }
    const parentEntry = parentPluginOf(entry);
    const parentRow = parentEntry === undefined ? undefined : findRow(definition.plugins, parentEntry.ref);
    if (parentEntry !== undefined
      && (stoppedPluginRefKeys.has(refKey(parentEntry.ref)) || parentRow?.disabled === true)) {
      // 父插件行原生禁用或本次一并停用：工具行不在注册树上，restrict 未知名
      // 会被宿主整批拒绝（盲审 P1②）；父停用已覆盖该工具。
      skipped.push({ ref, reason: 'parent-stopped' });
      continue;
    }
    if (parentRow !== undefined && (parentRow.disabled === true || isConditionalDisabled(parentRow.disabled))) {
      // 父插件行为条件表达式（rc.1 Office 形态）：求值为关时整行不装载，
      // restrict 一个不在树上的工具只会拿到整批拒绝（盲审 P1②增量）。
      skipped.push({ ref, reason: 'parent-conditional' });
      continue;
    }
    const row = findRow(definition.plugins, ref);
    if (row === undefined) { unmatched.push(ref); continue; }
    if (row.disabled === true || isConditionalDisabled(row.disabled)) {
      skipped.push({ ref, reason: 'native-off' });
      continue;
    }
    if (typeof ref.tool === 'string' && !denyTools.includes(ref.tool)) denyTools.push(ref.tool);
    applied.push(ref);
  }
  definition.plugins = [...definition.plugins,
    { id: MARKER_ROW_ID, name: MARKER_MODULE, config: { ...marker, denyTools: [...denyTools] } }];
  return { ok: true, definition, applied, removed, unmatched, skipped, denyTools };
}

/** 从行树移除一行（findRow 同款定位；组内用 splice，不动其他行身份）。 */
function removeRow(rows, ref) {
  const path = ref.path;
  let children = rows;
  for (let index = 0; index < path.length - 1; index += 1) {
    const groupRow = children.find((row) => row?.group === true && row.id === path[index]);
    if (groupRow === undefined) return false;
    children = groupRow.config;
  }
  const candidates = children
    .map((row, at) => ({ row, at }))
    .filter(({ row }) => row?.group !== true
      && row.id === path[path.length - 1] && row.name === ref.module);
  if (candidates.length === 0) return false;
  let hit = candidates[0];
  if (ref.tool !== undefined) {
    const named = candidates.find(({ row }) => row.config?.toolName === ref.tool);
    if (named !== undefined) hit = named;
  }
  children.splice(hit.at, 1);
  return true;
}

/**
 * 目录合成（设计 §1.5/§2；四轮返修：逐条运行证据取**组合清单**，注册登记
 * 镜像只作「本功能声明过该停用」的旁证，不单独冒充运行证据）：基线×组合
 * 清单×当前注册代 → 逐候选条目供应态。
 *
 * 状态：`enabled`（清单启用）／`native-off`（基线原生禁用——宿主已关，不作
 * 可关闭项，需求 :421）／`conditional`（清单报条件表达式）／`stopped`（运行
 * 证据成立：行级条目在清单里确实关且本功能声明过该停用；restrict 条目的
 * deny 已对该代至少一个 Agent 实际挂上）／`scheduled`（restrict 条目的 deny
 * 只在代内标记登记、尚无 Agent 实际挂上——登记不等于已停，不冒称）／
 * `parent-disabled`（工具条目所属插件行**在清单里**已关——选择保留；五轮
 * 返修⑦：注册登记单独推不出）／`absent`
 * （未供应：本预设树无此行、条件求值为关或按设计确证未供应）／`unknown`
 * （清单缺席、不可读或代健康未核——说明原因，不冒称；五轮返修⑦：行级条目
 * 在这些情况下不再由登记镜像单独推出 stopped）。
 *
 * `stoppable`：路线可执行且状态为 `enabled`／`conditional`／`stopped`／
 * `scheduled`（需求 :421「已由本功能关闭的项仍可找到并撤销停用」）；
 * `pendingEvidence` 条目（present）取证前按不可独立停用呈现（设计 §6）——
 * 供应态照常按证据下发（enabled 不因缺口改 unknown），只去掉动作并附
 * `reason: 'pending-evidence'`（客户端按需求 5.7.13 原文呈现缺口）。
 * `affects`／`retained` 按基线行逐项核对实际供应后下发 `[{id, supplied}]`
 * （需求 :1289：联动列表只列实际供应的入口）。
 *
 * @param {object} parts
 * @param {object[]} [parts.baselineRows] - `flattenRows(baseline.plugins)`。
 * @param {object[]|null} [parts.inventoryRows] - `compositionInventory` 该预设行清单；null＝读取失败或代健康未核（逐条 unknown）。
 * @param {object[]} [parts.registeredRows] - `flattenRows(当前注册定义.plugins)`；只作「本功能声明过停用」的旁证。
 * @param {string[]} [parts.registeredDenyTools] - 当前注册代标记行携带的 denyTools。
 * @param {string[]} [parts.appliedDenyTools] - 当前代已对**全部**已绑定 Agent 实际挂上的 deny 工具名（交集口径）。
 * @param {number} [parts.restrictFailedSessions] - 当前代绑定 Agent 中 restrict 失败的会话数（七轮②：>0 ⇒ 预设级不冒充 stopped）。
 * @returns {{items: object[]}} `{items: [{id, kind, stop, state, stoppable, reason?, affects?, retained?}]}`。
 */
export function synthesizeCatalog({ baselineRows, inventoryRows, registeredRows, registeredDenyTools, appliedDenyTools, restrictFailedSessions, wholeGroupConfirmed }) {
  const registered = registeredRows ?? [];
  const denySet = new Set(registeredDenyTools ?? []);
  const appliedSet = new Set(appliedDenyTools ?? []);
  // 七轮②：任一绑定 Agent 失败 ⇒ 预设级不冒充 stopped（失败计入分母——
  // scheduled 留部分/未知口径）。
  const anyRestrictFailure = typeof restrictFailedSessions === 'number' && restrictFailedSessions > 0;
  // 目录侧清单匹配走 matchInventoryRow（全清单全路径优先＋声明形单一末段回退
  // ＋冲突 unknown——71e656ec 复验 P1：不得 `.find` 首命中把组外同名末段行
  // 误认成目标行；确认/级联侧仍走 rowMatchesRef 严格全路径）。
  const inventoryRowOf = (ref) => inventoryRows === null ? undefined
    : matchInventoryRow(inventoryRows ?? [], ref, baselineRows);
  const stateOfRow = (entry) => {
    const baselineRow = (baselineRows ?? []).find((row) => rowMatchesRef(row, entry.ref));
    if (entry.notSupplied === true) return { state: 'absent', reason: 'not-supplied' };
    if (baselineRow === undefined) return { state: 'absent' };
    if (baselineRow.disabled === true) return { state: 'native-off' };
    if (entry.kind === 'tool' && entry.stop === 'restrict') {
      if (inventoryRows === null) return { state: 'unknown', reason: 'inventory-unavailable' };
      const parentEntry = parentPluginOf(entry);
      const parentRow = parentEntry === undefined ? undefined : inventoryRowOf(parentEntry.ref);
      if (parentRow !== undefined && parentRow.enabled === false) {
        // 父插件行在**清单里**确关 ⇒ 按父停用呈现（五轮返修⑦：注册登记单独
        // 推不出 parent-disabled——登记是意图不是运行证据；清单不可读时上面
        // 已按 unknown 交回）。条目自己的选择保留（需求 :421）。
        return { state: 'parent-disabled' };
      }
      if (typeof entry.ref.tool === 'string' && denySet.has(entry.ref.tool)) {
        // deny 名单只是代内登记（设计 :1008 失效方向＝开放）：没有 Agent 实际
        // 挂上的证据就不称已停。六轮③：applied 也只证「**该会话限制已挂**」
        // （dsh-tools 同作用域注册不受继承层限制——按名 deny 后 own 注册仍可
        // 见，不证「整组已生效」），reason 标会话级证据口径。九轮补充①
        // （6ff825a6 八轮终审）：目录级 stopped 只在**整组 confirmed** 时产出
        // ——仅有会话证据时产出 scheduled＋reason 保留（client 按 reason 分流，
        // 不再把仅挂限制当工具实际撤除）。
        if (appliedSet.has(entry.ref.tool) && !anyRestrictFailure) {
          return wholeGroupConfirmed === true
            ? { state: 'stopped', reason: 'session-restriction-applied' }
            : { state: 'scheduled', reason: 'session-restriction-applied' };
        }
        return { state: 'scheduled' };
      }
    }
    const inventoryRow = inventoryRowOf(entry.ref);
    if (entry.kind === 'plugin' && entry.stop === 'row'
      && registered.some((row) => rowMatchesRef(row, entry.ref) && row.disabled === true)) {
      // 本功能声明过该停用：**清单证据**确关 ⇒ stopped（五轮返修⑦：清单不可读
      // 或该行缺席 ⇒ unknown——注册登记镜像单独不冒充运行证据；读取失败不是
      // 反证也不是证据）；清单报启用或条件则按供应态呈现。未声明过 ⇒ 归因不
      // 明（组级禁用等），不冒领。
      if (inventoryRow === undefined) return { state: 'unknown', reason: 'inventory-unavailable' };
      if (inventoryRow.enabled === true || inventoryRow.enabled === 'conditional') {
        return { state: inventoryRow.enabled === true ? 'enabled' : 'conditional' };
      }
      return { state: 'stopped' };
    }
    if (inventoryRow === undefined) return { state: 'unknown' };
    if (inventoryRow.enabled === 'conditional') return { state: 'conditional' };
    if (inventoryRow.enabled === true) return { state: 'enabled' };
    // 清单报关且本功能无覆盖：条件表达式求值为关＝未供应；归因不明＝unknown。
    if (baselineRow.disabled === 'expr') return { state: 'absent', reason: 'conditional-off' };
    return { state: 'unknown', reason: 'disabled-unattributed' };
  };
  // 六轮④＋七轮补③（6ff825a6）：联动（affects）与保留（retained）的供应口径
  // 分开——
  // - **affects（联动入口）按停用前的基线供应**：级联行（如 async-workflow）
  //   随停用被移除后，当前清单读不到它是停用的**效果**，拿停用后清单反证
  //   supplied:false 是循环论证（联动行被隐藏＝用户失去该入口的说明）。基线
  //   是同代绑定的停用前清单——声明在场且非原生关＝停用前确有供应。
  // - **retained（仍可用）按当前实际供应**：基线声明 ∧ 清单行在场且未关
  //   （清单缺席时退回基线声明——「仍可用」的实证读不到时保守按声明，行级
  //   整体已按 unknown 交回）。清单冲突（同末段多行、matchInventoryRow 取
  //   不到唯一行）时保守不认在场（supplied:false——不冒称仍可用）。
  const supplyBaseline = (ids) => ids.map((id) => ({ id, supplied: affectedSupplied(id, baselineRows) }));
  const supplyCurrent = (ids) => ids.map((id) => {
    const declared = affectedSupplied(id, baselineRows);
    if (!Array.isArray(inventoryRows) || inventoryRows === null) return { id, supplied: declared };
    const ref = AFFECTED_ROW[id];
    const row = ref === undefined ? undefined : matchInventoryRow(inventoryRows, ref, baselineRows);
    return { id, supplied: declared && row !== undefined && row.enabled !== false };
  });
  const items = STOP_CATALOG.map((entry) => {
    const { state, reason } = stateOfRow(entry);
    const actionable = entry.stop === 'row' || entry.stop === 'restrict';
    const stoppable = actionable && entry.pendingEvidence !== true
      && (state === 'enabled' || state === 'conditional' || state === 'stopped' || state === 'scheduled');
    // pendingEvidence 条目附缺口原因（无更具体原因时）：状态照常按证据下发。
    const noteReason = reason !== undefined ? reason
      : (entry.pendingEvidence === true ? 'pending-evidence' : undefined);
    return {
      id: entry.id, kind: entry.kind, stop: entry.stop, state, stoppable,
      ...(noteReason !== undefined ? { reason: noteReason } : {}),
      ...(Array.isArray(entry.affects) && entry.affects.length > 0 ? { affects: supplyBaseline(entry.affects) } : {}),
      ...(Array.isArray(entry.retained) && entry.retained.length > 0 ? { retained: supplyCurrent(entry.retained) } : {})
    };
  });
  return { items };
}

// ─── 模块级状态面（跨装载行共享；成立条件见模块头）───────────────────────

/** 按预设登记的应用状态（design :1011 的四态＋诊断）。 */
const applications = new Map();
/** 状态变更监听（宿主行 RPC／测试订阅）。 */
const applicationListeners = new Set();
/** 基线登记：presetId → `{config, rows}`（目录合成的基线证据面）。 */
const baselines = new Map();
/** 当前注册代登记：presetId → `{rows, denyTools, attempt, at}`。 */
const registered = new Map();
/** 十四轮P1：注册变更戳（presetId → 单调计数）——host 读窗口前后比对用。 */
const registryStamps = new Map();
/**
 * 十六轮P1（701d27e2 复审 85ccacd）：**撤销中**持久标识（presetId → true）——
 * drain 发起（bump 同步点）至成功删除镜像（clearRegistered）或新代确证
 * （recordRegistered）全程在场。变更是**先于** RPC 开始发生时变更戳窗口比对
 * 检不出（前后戳相等），但宿主已同步删定义、release Promise 未返回——此时
 * 在册镜像残旧、文档 not-found，不得回退旧 ledger.attempt 出整组确认。
 * 该标识在场 ⇒ host 把该预设文档/清单按证据缺失处理、整组检查不放行。
 */
const withdrawing = new Map();

/** 十六轮P1：标记某预设进入撤销中（preset-assembly drain 发起时调用）。 */
export function markWithdrawing(presetId) {
  withdrawing.set(presetId, true);
}

/** 十六轮P1：读撤销中预设集合（副本）。 */
export function readWithdrawing() {
  return new Set(withdrawing.keys());
}
/** restrict 失败登记：presetId → `{attempt, tools, diagnostic, at}`（代内；对账成功清除）。 */
const restrictFailures = new Map();
/**
 * 试装凭证登记（设计 :988 分阶段应用②）：真隔离试装由验收侧受控工具完成并
 * 签署；运行时只核签、核身份，不在本进程试装，也不采信自报的来源标记。
 * presetId → 规范化凭证（身份八字段＋verdict＋at＋trusted/trustedVia）。
 */
const trialCredentials = new Map();
/** 候选登记（分阶段①的输出投影）：presetId → 身份八字段＋at——状态面暴露，供试装工具对身份签署。 */
const candidates = new Map();
/** 代内标记登记：代作用域键 → `{presetId, attempt, denyTools}`（token-marker 写入）。 */
export const markerRegistry = new Map();
/**
 * restrict 登记表（盲审 P1④增量：WeakMap→Map——驻留取证需要枚举「仍持有旧代
 * 限制的活 Agent」；条目随 Agent 世代 effect 回收删除，不泄漏）。
 */
export const restrictLedger = new Map();

/**
 * restrict 登记表变更通知（六轮返修②）：Agent 绑定证据（挂载/对账写restrict 登记表）到达本身要能
 * 触发对该候选的重确认——不等下一次无关设置变更。写点（token-marker 首挂、
 * host 对账）在 set/delete 后调用 notify；监听失败不阻断写点。
 */
const restrictLedgerListeners = new Set();
export function onRestrictLedgerChanged(listener) {
  restrictLedgerListeners.add(listener);
  return () => { restrictLedgerListeners.delete(listener); };
}
export function notifyRestrictLedgerChanged() {
  for (const listener of [...restrictLedgerListeners]) {
    try { listener(); } catch { /* 监听失败不阻断 */ }
  }
}

/**
 * 逐条挂 deny（盲审 P1③增量）：整批 `tools.restrict({deny})` 遇到任一未知名
 * 会被宿主整批拒绝——先试整批，失败后退化为逐条，**只**把真正失败的条目交回
 * （独立合法项不因邻居被牵连）。返回 `{applied, failed, error}`；`applied` 为
 * 成功挂上的工具名（含整批成功），`failed` 为逐条也失败的条目。
 * @param {string[]} tools - 目标工具名。
 * @param {Function} restrict - `(deny: string[]) => dispose` 形态的 restrict 入口。
 * @returns {{applied: string[], failed: string[], disposes: Array, error?: string}}
 */
export function applyDeny(tools, restrict) {
  const list = [...new Set(tools.filter((name) => typeof name === 'string' && name.length > 0))];
  const out = { applied: [], failed: [], disposes: [], error: undefined };
  if (list.length === 0) return out;
  try {
    const dispose = restrict(list);
    if (dispose === undefined || dispose === null) throw new Error('restrict returned no disposer');
    out.applied = [...list];
    out.disposes.push(dispose);
    return out;
  } catch (batchError) {
    out.error = batchError instanceof Error ? batchError.message : String(batchError);
  }
  for (const name of list) {
    try {
      const dispose = restrict([name]);
      if (dispose === undefined || dispose === null) throw new Error('restrict returned no disposer');
      out.applied.push(name);
      out.disposes.push(dispose);
    } catch (singleError) {
      out.failed.push(name);
      if (out.error === undefined) {
        out.error = singleError instanceof Error ? singleError.message : String(singleError);
      }
    }
  }
  return out;
}

/**
 * 记录某预设的应用状态（整体替换；preset-assembly 调用）。
 * @param {string} presetId - 预设 ID。
 * @param {object} record - `{status, savedRevision, appliedRevision?, attempt?, diagnostic?, restore?}`。
 *   status ∈ `'unconfirmed'|'confirmed'|'failed'|'pending-decision'`（分阶段：
 *   试装缺口/待专项决定/切换观察超时＝未确认；试装凭证齐全且其余全过＝
 *   待专项决定；明确失败＝failed；读回证实＝confirmed）。
 * @returns {void}
 */
export function recordApplication(presetId, record) {
  const previous = applications.get(presetId);
  if (previous !== undefined) {
    // 内容不变的重求值（凭证到达/无关广播驱动）不刷新 updatedAt——修订与时间
    // 戳都不伪动。`attempt` 是求值序号（每次重求值自增），不参与「内容是否
    // 变化」的比对；内容相同保留原记录（attempt/updatedAt 一并保留）。
    const compareKeys = ['status', 'savedRevision', 'appliedRevision', 'digest', 'diagnostic', 'restore',
      'generationAttempt']; // 十一轮P1：在册代标记身份变化也构成记录更新。
    const same = compareKeys.every((key) => (
      JSON.stringify(previous[key] ?? null) === JSON.stringify(record[key] ?? null)));
    if (same) return;
  }
  applications.set(presetId, { ...record, updatedAt: Date.now() });
  for (const listener of applicationListeners) {
    try { listener(presetId); } catch { /* 单个监听器失败不阻断广播 */ }
  }
}

/** 读全部应用状态（宿主行 RPC 供值；返回普通对象副本，读方不可变写）。 */
export function readApplications() {
  const out = {};
  for (const [presetId, record] of applications) out[presetId] = { ...record };
  return out;
}

/** 订阅应用状态变更（返回注销函数）。 */
export function onApplicationsChanged(listener) {
  applicationListeners.add(listener);
  return () => { applicationListeners.delete(listener); };
}

/** 登记基线（preset-assembly 装载时调用；重复装载整体替换）。 */
export function recordBaseline(presetId, config) {
  baselines.set(presetId, { config, rows: flattenRows(config?.plugins) });
}

/** 读某预设的基线（`{config, rows}` 或 undefined）。 */
export function readBaseline(presetId) {
  return baselines.get(presetId);
}

/**
 * 撤销基线登记（测试装置复位用——十四轮 T8 跨预设屏障腿临时加第二预设后
 * 还原 ownedPresetIds；生产路径不调用）。
 */
export function forgetBaseline(presetId) {
  baselines.delete(presetId);
}

/**
 * 当前已注册代登记（preset-assembly 每次注册/恢复后调用；盲审 P1②/P1④——
 * 目录与状态按**实际注册的代**取证，不按草稿选择推断）。
 * @param {string} presetId - 预设 ID。
 * @param {object} definition - 刚交给 `agentPresets.register` 的定义；也接受
 *   `{rows, denyTools, attempt}` 现成记录（测试/装置注入形态）。
 * @returns {void}
 */
export function recordRegistered(presetId, definition) {
  withdrawing.delete(presetId); // 十六轮P1：新代确证 ⇒ 撤销中状态解除
  if (definition !== null && typeof definition === 'object' && Array.isArray(definition.rows)) {
    registered.set(presetId, { ...definition, at: definition.at ?? Date.now() });
    registryStamps.set(presetId, (registryStamps.get(presetId) ?? 0) + 1);
    return;
  }
  const marker = (Array.isArray(definition?.plugins) ? definition.plugins : [])
    .find((row) => row?.id === MARKER_ROW_ID);
  registered.set(presetId, {
    rows: flattenRows(definition?.plugins),
    denyTools: [...(marker?.config?.denyTools ?? [])],
    attempt: marker?.config?.attempt,
    at: Date.now()
  });
  registryStamps.set(presetId, (registryStamps.get(presetId) ?? 0) + 1);
}

/**
 * 十四轮P1（701d27e2 复审 7040173）：注册**变更戳**——每次 recordRegistered
 * （换代注册/恢复/测试注入）同步递增。host 状态 RPC 在宿主读窗口前后各取一次
 * 快照比对：窗口内发生过注册 ⇒ 该预设的文档/清单证据链可能与实时在册代错位
 * （跨第二预设 await 换代时第一预设两遍文档读都是旧代、复核遍检不出）⇒ 按
 * 证据不一致降级。戳是**单调计数**不解读 attempt 语义（文档优先于装载登记的
 * 既有口径不受影响——登记早于本次 RPC 的写入不改变窗口内戳值）。
 * @returns {Map<string, number>} 各预设当前变更戳快照（副本）。
 */
export function readRegistryStamps() {
  return new Map(registryStamps);
}

/** 读某预设的当前注册代（`{rows, denyTools, attempt, at}` 或 undefined）。 */
export function readRegistered(presetId) {
  return registered.get(presetId);
}

/**
 * 撤销当前注册代登记（只清调用方指明的那一代——`attempt` 与登记不符不动；
 * preset-assembly 注销自己的注册后调用，镜像不滞留已撤代）。
 * @param {string} presetId - 预设 ID。
 * @param {string} attempt - 被撤销代的尝试身份。
 * @returns {void}
 */
/**
 * 十五轮P1：手动递增注册变更戳（preset-assembly 在**发起**排空/宿主释放的
 * await 之前调用——撤销的变动登记先于任何等待窗口，状态 RPC 不得在撤销在途
 * 时仍按旧代出整组确认/停用结论）。
 */
export function bumpRegistryStamp(presetId) {
  registryStamps.set(presetId, (registryStamps.get(presetId) ?? 0) + 1);
}

export function clearRegistered(presetId, attempt) {
  const record = registered.get(presetId);
  if (record !== undefined && record.attempt === attempt) {
    registered.delete(presetId);
    withdrawing.delete(presetId); // 十六轮P1：成功删除 ⇒ 撤销完成
    // 十五轮P1（701d27e2 复审 327ec30）：删除镜像同样递增变更戳——撤销与
    // 注册对读窗口同权（只 bump 注册不 bump 撤销 ⇒ 撤销落在窗口内时目录仍
    // 按旧代出 parent-disabled/整组 confirmed）。
    registryStamps.set(presetId, (registryStamps.get(presetId) ?? 0) + 1);
  }
}

/** 稳定序列化（键排序；函数以占位符表示——`!!js` 求值结果不可结构哈希；非普通对象按类名占位）。 */
function canonicalValue(value, depth = 0) {
  if (depth > 64) return '[depth]';
  if (value === null) return null;
  const type = typeof value;
  if (type === 'function') return '[function]';
  if (type === 'undefined') return '[undefined]';
  if (type !== 'object') return type === 'number' && !Number.isFinite(value) ? String(value) : value;
  if (Array.isArray(value)) return value.map((item) => canonicalValue(item, depth + 1));
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return `[class:${value?.constructor?.name ?? 'unknown'}]`;
  const out = {};
  for (const key of Object.keys(value).sort()) out[key] = canonicalValue(value[key], depth + 1);
  return out;
}

/**
 * 结构摘要（候选身份的声明/基础配置/产物摘要）：同一结构同摘要，键序无关。
 * @param {*} value - 可结构化的值。
 * @returns {string} sha256 十六进制。
 */
export function stableDigest(value) {
  return createHash('sha256').update(JSON.stringify(canonicalValue(value))).digest('hex');
}

/** 候选身份的全部字段（凭证须逐项一致；签名覆盖这些字段＋结论＋时间＋来源）。 */
const TRIAL_IDENTITY_KEYS = Object.freeze(['presetId', 'hostVersion', 'savedRevision', 'digest',
  'declarationDigest', 'baseConfigDigest', 'artifactDigest', 'previousConfirmedRevision']);
/** 可信提交来源标记。 */
export const TRIAL_SOURCE = 'acceptance-trial';
/** 凭证有效期：超出即过期（试装环境可能与当前实例有时差，按有界有效期处理）。 */
const TRIAL_TTL_MS = 24 * 60 * 60 * 1000;
/** 时钟偏移容忍。 */
const TRIAL_CLOCK_SKEW_MS = 5 * 60 * 1000;
/** 运行时签名密钥的环境变量（十六进制，至少 32 字节；缺席＝远程凭证无法核签）。 */
const TRIAL_KEY_ENV = 'DSH_ASYNC_TOOLS_TRIAL_KEY';
/** 测试密钥覆盖：`undefined`＝未设置（读环境变量）；`null`＝强制无密钥。 */
let trialKeyOverride;

function trialKey() {
  if (trialKeyOverride !== undefined) return trialKeyOverride ?? null;
  const hex = process.env[TRIAL_KEY_ENV];
  if (typeof hex !== 'string' || hex.length < 64 || !/^[0-9a-fA-F]+$/.test(hex)) return null;
  return Buffer.from(hex, 'hex');
}

/**
 * 测试注入口：替换或清除运行时签名密钥（生产面只读环境变量）。
 * @param {Uint8Array|null} key - 密钥字节；`null`＝无密钥。
 * @returns {void}
 */
export function setTrialSigningKeyForTests(key) {
  trialKeyOverride = key === null ? null : (key instanceof Uint8Array ? Buffer.from(key) : undefined);
}

/** 凭证的规范化形态（缺字段记 null；形状不对返回 null）。 */
function normalizeCredential(presetId, credential) {
  if (credential === null || typeof credential !== 'object' || Array.isArray(credential)
    || typeof presetId !== 'string' || presetId === '' || credential.presetId !== presetId) return null;
  const verdict = credential.verdict;
  if (verdict === null || typeof verdict !== 'object' || Array.isArray(verdict)) return null;
  const optionalString = (value) => (typeof value === 'string' && value !== '' ? value : null);
  const optionalRevision = (value) => (value === null || value === undefined ? null
    : (Number.isSafeInteger(value) && value >= 0 ? value : null));
  return {
    presetId,
    hostVersion: optionalString(credential.hostVersion),
    savedRevision: optionalRevision(credential.savedRevision),
    digest: optionalString(credential.digest),
    declarationDigest: optionalString(credential.declarationDigest),
    baseConfigDigest: optionalString(credential.baseConfigDigest),
    artifactDigest: optionalString(credential.artifactDigest),
    previousConfirmedRevision: optionalRevision(credential.previousConfirmedRevision),
    verdict: {
      targetsOk: verdict.targetsOk === true,
      nonTargetsOk: verdict.nonTargetsOk === true,
      rollbackOk: verdict.rollbackOk === true
    },
    at: Number.isFinite(credential.at) ? credential.at : NaN,
    source: optionalString(credential.source),
    signature: optionalString(credential.signature),
    trusted: false,
    trustedVia: null
  };
}

/** 签名覆盖的载荷文本（身份字段＋三项结论＋时间＋来源；与字段顺序无关）。 */
function trialPayload(credential) {
  const payload = {};
  for (const key of TRIAL_IDENTITY_KEYS) payload[key] = credential[key] ?? null;
  payload.verdict = credential.verdict;
  payload.at = credential.at;
  payload.source = credential.source;
  return JSON.stringify(payload);
}

/**
 * 为试装凭证签署（验收侧受控试装工具在持有运行时密钥的一侧调用）：写入来源
 * 标记与 HMAC-SHA256 签名。无密钥时抛错——不产出自称可信的凭证。
 * @param {object} credential - 规范化前的凭证（含身份字段、verdict、at）。
 * @returns {object} 带签名的凭证。
 */
export function signTrialCredential(credential) {
  const key = trialKey();
  if (key === null) throw new Error(`trial signing key unavailable (set ${TRIAL_KEY_ENV})`);
  const signed = { ...credential, source: TRIAL_SOURCE };
  signed.signature = createHmac('sha256', key).update(trialPayload(normalizeCredential(signed.presetId, signed))).digest('hex');
  return signed;
}

/**
 * 核签（运行时）：签名存在且与运行时密钥的 HMAC 一致。无密钥＝一律不可核签。
 * @param {object} credential - 提交的凭证。
 * @returns {boolean} 核签是否通过。
 */
export function verifyTrialSignature(credential) {
  const key = trialKey();
  if (key === null || typeof credential?.signature !== 'string') return false;
  const normalized = normalizeCredential(credential?.presetId, credential);
  if (normalized === null) return false;
  const expected = createHmac('sha256', key).update(trialPayload(normalized)).digest();
  const given = Buffer.from(credential.signature, 'hex');
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/** 单份凭证相对候选身份的核对（纯函数；`candidateAt` 缺省不比较试装早晚）。 */
function credentialVerdict(record, identity, candidateAt, now) {
  if (record.trusted !== true) return { ok: false, reason: 'trial-evidence-untrusted' };
  for (const key of ['presetId', 'savedRevision', 'digest', 'declarationDigest', 'baseConfigDigest',
    'artifactDigest', 'previousConfirmedRevision']) {
    if (record[key] !== identity[key]) return { ok: false, reason: 'trial-evidence-stale' };
  }
  if (typeof identity.hostVersion !== 'string' || identity.hostVersion === '') {
    return { ok: false, reason: 'trial-evidence-host-unknown' };
  }
  if (record.hostVersion !== identity.hostVersion) return { ok: false, reason: 'trial-evidence-host-mismatch' };
  if (!Number.isFinite(record.at) || record.at > now + TRIAL_CLOCK_SKEW_MS
    || now - record.at > TRIAL_TTL_MS
    || (Number.isFinite(candidateAt) && record.at < candidateAt - TRIAL_CLOCK_SKEW_MS)) {
    return { ok: false, reason: 'trial-evidence-expired' };
  }
  if (!record.verdict.targetsOk || !record.verdict.nonTargetsOk || !record.verdict.rollbackOk) {
    return { ok: false, reason: 'trial-verdict-failed' };
  }
  return { ok: true };
}

/** 凭证与当前候选的相关度：0＝身份已失效（不是关于当前候选的证据），1＝关于当前候选但不可用，2＝可用。 */
function relevanceOf(record, presetId, now) {
  const candidate = candidates.get(presetId);
  const verdict = credentialVerdict(record, candidateIdentityOf(candidate, presetId), candidate?.at, now);
  if (verdict.reason === 'trial-evidence-stale') return 0;
  return verdict.ok ? 2 : 1;
}

function candidateIdentityOf(candidate, presetId) {
  return {
    presetId, savedRevision: candidate?.savedRevision, digest: candidate?.digest,
    declarationDigest: candidate?.declarationDigest, baseConfigDigest: candidate?.baseConfigDigest,
    artifactDigest: candidate?.artifactDigest, previousConfirmedRevision: candidate?.previousConfirmedRevision,
    hostVersion: candidate?.hostVersion
  };
}

/**
 * 记录试装凭证（运行时只核对不试装）。`trusted` 只由提交入口按来源判定
 * （进程内直调＝宿主自有代码；经 Remote 的提交须核签通过）——自报的
 * `trusted`/`source` 字段不采信。**失效输入不覆盖好凭证**：不可信的提交不
 * 覆盖已采信凭证（可信提交可替换不可信登记——诊断来源更好）；身份已失效
 * （不是关于当前候选）的提交不覆盖仍相关的凭证；同等相关时旧时间戳不覆盖
 * 新时间戳。
 * @param {string} presetId - 预设 ID。
 * @param {object} credential - 身份字段＋`verdict`＋`at`（＋签名）。
 * @param {{trusted?: boolean}} [options] - 提交入口给出的来源判定。
 * @returns {{accepted: boolean, reason: string}} `accepted=false` 时状态面不变。
 */
export function recordTrialCredential(presetId, credential, options = {}) {
  const record = normalizeCredential(presetId, credential);
  if (record === null) return { accepted: false, reason: 'trial-evidence-malformed' };
  if (options.trusted === true) {
    record.trusted = true;
    record.trustedVia = record.signature !== null ? 'signature' : 'in-process';
  }
  const existing = trialCredentials.get(presetId);
  if (existing !== undefined) {
    if (existing.trusted === true && record.trusted !== true) {
      return { accepted: false, reason: 'trial-evidence-untrusted' };
    }
    if (record.trusted === true && existing.trusted !== true) {
      // 可信提交替换不可信登记（不可信登记不因先到占位挡住可信证据）。
      trialCredentials.set(presetId, record);
      return { accepted: true, reason: 'accepted' };
    }
    const now = Date.now();
    const incomingRelevance = relevanceOf(record, presetId, now);
    const existingRelevance = relevanceOf(existing, presetId, now);
    if (incomingRelevance < existingRelevance
      || (incomingRelevance === existingRelevance && !(record.at >= existing.at))) {
      return { accepted: false, reason: 'trial-evidence-superseded' };
    }
  }
  trialCredentials.set(presetId, record);
  return { accepted: true, reason: record.trusted ? 'accepted' : 'trial-evidence-untrusted' };
}

/** 读某预设的试装凭证（副本或 undefined；不含签名字节）。 */
export function readTrialCredential(presetId) {
  const credential = trialCredentials.get(presetId);
  if (credential === undefined) return undefined;
  const { signature, ...rest } = credential;
  return { ...rest, verdict: { ...credential.verdict } };
}

/**
 * 核对试装凭证与候选身份（分阶段②）：来源可信、身份逐项一致、宿主版本在场
 * 且一致、未过期且三项结论全过才放行；各缺口给独立原因。
 * @param {string} presetId - 预设 ID。
 * @param {object} identity - 候选身份（`TRIAL_IDENTITY_KEYS` 各字段）。
 * @param {number} [now] - 核对时刻（测试注入）。
 * @returns {{ok: true}|{ok: false, reason: string}} reason ∈ `'trial-evidence-missing'|
 *   'trial-evidence-untrusted'|'trial-evidence-stale'|'trial-evidence-host-unknown'|
 *   'trial-evidence-host-mismatch'|'trial-evidence-expired'|'trial-verdict-failed'`。
 */
export function trialCredentialVerdict(presetId, identity, now = Date.now()) {
  const credential = trialCredentials.get(presetId);
  if (credential === undefined) return { ok: false, reason: 'trial-evidence-missing' };
  return credentialVerdict(credential, identity, candidates.get(presetId)?.at, now);
}

/**
 * 登记候选身份（preset-assembly 分阶段①后调用；状态面暴露给试装工具）。
 * 身份不变的重求值不改登记时间——凭证早于登记时间会被判过期，不能因重求值
 * 误伤好凭证。
 */
export function recordCandidate(presetId, identity) {
  const previous = candidates.get(presetId);
  const same = previous !== undefined && TRIAL_IDENTITY_KEYS.every((key) => previous[key] === identity[key]);
  if (same) return;
  const record = {};
  for (const key of TRIAL_IDENTITY_KEYS) record[key] = identity[key] ?? null;
  candidates.set(presetId, { ...record, at: Date.now() });
}

/** 读某预设的候选身份（副本或 undefined）。 */
export function readCandidate(presetId) {
  const candidate = candidates.get(presetId);
  return candidate === undefined ? undefined : { ...candidate };
}

/**
 * restrict 失败登记（盲审 P1③/P1④）：agent/created 挂载或组稿对账失败时逐条
 * 投影到该预设**的那一代**（attempt 隔离——旧代失败不污染新代；失败不阻断
 * 工具可用——fail-open；客户端按缺口呈现）。十二轮P2③（701d27e2 复审）：
 * 登记**按「预设×代」分桶**——单键记录会被同代另一 Agent 的写入整条覆盖
 *（A 部分失败 present、B 部分失败 schedule_view 两存活时只剩后者），也会被
 * 旧代迟到写入覆盖当前代。写入时即按桶聚合存活 Agent 的失败工具集合（并集）；
 * 退役（refreshRestrictFailureRepresentation）按restrict 登记表中的存活条目重算该桶。
 * @param {string} presetId - 预设 ID。
 * @param {string} [attempt] - 失败所属的代内尝试身份（marker 携带；null 桶＝旧形态无代身份）。
 * @param {string[]} tools - 未能生效的 deny 工具名。
 * @param {string} diagnostic - 单行原因。
 * @returns {void}
 */
export function recordRestrictFailure(presetId, attempt, tools, diagnostic) {
  const key = attempt ?? null;
  let bucket = restrictFailures.get(presetId);
  if (bucket === undefined) {
    bucket = new Map();
    restrictFailures.set(presetId, bucket);
  }
  const existing = bucket.get(key);
  const merged = new Set(Array.isArray(existing?.tools) ? existing.tools : []);
  for (const tool of Array.isArray(tools) ? tools : []) merged.add(tool);
  bucket.set(key, {
    attempt: key, tools: [...merged].sort(), diagnostic, at: existing?.at ?? Date.now()
  });
}

/**
 * 清某预设的 restrict 失败登记（对账成功或新一代注册时调用）。带 `attempt`
 * 时只清该代桶（旧代迟到失败不清新代登记）。
 * @param {string} presetId - 预设 ID。
 * @param {string} [attempt] - 只清该尝试身份的桶；缺省清全部。
 * @returns {void}
 */
export function clearRestrictFailure(presetId, attempt) {
  if (attempt === undefined) { restrictFailures.delete(presetId); return; }
  const bucket = restrictFailures.get(presetId);
  if (bucket === undefined) return;
  bucket.delete(attempt ?? null);
  if (bucket.size === 0) restrictFailures.delete(presetId);
}

/**
 * 十轮P2⑤（双审九轮终审）：预设级 restrict 失败登记的**生产清除**——该代在
 * restrict 登记表里已无失败代表（Agent 世代 effect 清理触发）时按代清除，否则保留
 *（同代还有别的失败 Agent ⇒ 登记仍有代表，不清）。修复前：effect 只删
 * restrictLedger，preset 级 map 无生产清除——host 仍投影同 attempt 的
 * restrictFailed、client 继续锁该项。十轮复审 P2（sol 701d27e2 初审）：失败
 * 代表不只 `failed:true`——**部分挂成功、部分失败**的同代 Agent（applied
 * 记录带 `partial`＋`failedTools`）同样是代表（首挂 marker 与 host 对账的
 * 部分失败写点都落该标记），否则另一 Agent detach/换代会误清仍有部分失败
 * Agent 的登记（违反「同代尚有失败 Agent 则保留」）。十一轮P2 终审：改为按
 * 存活 Agent 的失败工具集合**重算**（不是只保留最后写入者）——仍有代表但集合
 * 与登记不同步 ⇒ 重写 tools；无失败代表 ⇒ 清除；存在不带 failedTools 的
 * failed 条目（范围不可重算）⇒ 保守保留。
 * @param {string} presetId - 预设 ID。
 * @param {string} attempt - 失败登记的代身份。
 * @returns {void}
 */
export function refreshRestrictFailureRepresentation(presetId, attempt) {
  const bucket = restrictFailures.get(presetId);
  const key = attempt ?? null;
  const record = bucket?.get(key);
  if (record === undefined) return;
  const tools = new Set();
  for (const entry of restrictLedger.values()) {
    if (entry?.presetId !== presetId || entry.attempt !== attempt) continue;
    if (entry.failed === true && !Array.isArray(entry.failedTools)) return; // 范围不可重算 ⇒ 保守保留
    if (entry.failed === true || entry.partial === true) {
      for (const tool of Array.isArray(entry.failedTools) ? entry.failedTools : []) tools.add(tool);
    }
  }
  if (tools.size === 0) {
    bucket.delete(key);
    if (bucket.size === 0) restrictFailures.delete(presetId);
    return;
  }
  const sorted = [...tools].sort();
  const recorded = [...(Array.isArray(record.tools) ? record.tools : [])].sort();
  if (JSON.stringify(sorted) !== JSON.stringify(recorded)) {
    bucket.set(key, { ...record, tools: sorted });
  }
}

/**
 * 读全部 restrict 失败登记（状态 RPC 供值）：每预设一条**按代桶数组**（插入
 * 序），各桶 `{attempt, tools, diagnostic, at}`——host 按当前在册代选择桶；
 * 十二轮P2③ 前是单记录（同代后写覆盖先写、旧代迟到写入覆盖当前代）。
 */
export function readRestrictFailures() {
  const out = {};
  for (const [presetId, bucket] of restrictFailures) {
    out[presetId] = [...bucket.values()].map((record) => ({ ...record, tools: [...record.tools] }));
  }
  return out;
}

/**
 * 驻留代取证（盲审 P1④增量：以 **Agent 代身份**佐证，不按任意存活标记）——
 * markerRegistry 的标记行可能仅因**租约/装载**存活（没有 Agent 用它）；
 * 「旧会话保留旧代」只有在 restrictLedger 里仍有**活 Agent** 持有 attempt ≠
 * 当前注册代的限制（或失败登记）时才成立（需求 :1017「以 Agent 代身份佐证」）。
 * @param {string} presetId - 预设 ID。
 * @returns {{residentOld: boolean, oldAttempts: string[], currentAttempt?: string}}
 */
export function residentGenerationEvidence(presetId, currentAttemptOverride) {
  // 覆盖态优先（host 状态面以实际注册文档的标记行 attempt 定当前代）；缺省
  // 用装载登记的 attempt。
  const currentAttempt = currentAttemptOverride !== undefined
    ? currentAttemptOverride : registered.get(presetId)?.attempt;
  const oldAttempts = [];
  const oldSessions = [];
  for (const record of restrictLedger.values()) {
    if (record?.presetId !== presetId) continue;
    if (record.attempt === undefined || record.attempt === currentAttempt) continue;
    // restrict 登记表的键是 Agent（Map）——条目在 Agent 世代回收时删除，在场即活证据。
    if (!oldAttempts.includes(record.attempt)) oldAttempts.push(record.attempt);
    // 会话身份（五轮返修⑦）：「此会话仍按原配置」只在查看者身份匹配时呈现。
    if (typeof record.sessionId === 'string' && !oldSessions.includes(record.sessionId)) {
      oldSessions.push(record.sessionId);
    }
  }
  return { residentOld: oldAttempts.length > 0, oldAttempts, oldSessions, currentAttempt };
}

/** 当前已登记基线的预设 ID 清单（「本包自有预设」的运行时事实面）。 */
export function ownedPresetIds() {
  return [...baselines.keys()];
}

/** 测试复位：清空模块级状态面（restrict 登记表的键是 Agent 对象——Map 直接清）。 */
export function resetTokenStopState() {
  applications.clear();
  applicationListeners.clear();
  baselines.clear();
  registered.clear();
  registryStamps.clear();
  withdrawing.clear();
  restrictFailures.clear();
  trialCredentials.clear();
  candidates.clear();
  markerRegistry.clear();
  restrictLedger.clear();
}
