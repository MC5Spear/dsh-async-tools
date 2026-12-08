/**
 * 宿主接线冒烟测试（T3 + T6）。
 *
 * 为什么必须有这个文件：其余测试文件的 `ctx` 都是 `test/_helpers.mjs` 自己捏的替身，
 * **替身要什么有什么**，所以"`inject` 漏声明某个服务"这类缺陷在假件测试里永远绿。
 * 真实 cordis 上下文上，漏声明的服务访问会以 `cannot get property "<svc>"
 * without inject` 在插件树加载期暴露——例如 `timer` 只被 `async_wait` 消费
 * （`async_run` 的让出走宿主 `jobs.wait`、请求显式 `onExpiry: 'none'`，
 * 不经 `ctx.timer`），漏声明它时红的正是等待入口。
 *
 * 本文件做两件事，缺一不可：
 * 1. **静态扫描** `lib/` 下所有 `.js` 里的 `ctx.<服务>` 访问，断言它们是 `inject` 的子集
 *    —— 这条在漏声明时立刻变红，是 T6 的核心；
 * 2. 用**真 `@deepseek-ai/cordis`** 起最小 Context，注册假服务后挂载插件行，
 *    断言按 `config.toolName` 注册了工具、卸载后注销。
 *
 * 宿主包解析不到时（没有本地 `node_modules` 的离线环境）整个文件跳过——
 * 只吞「`@deepseek-ai/` 解析失败」这一种，语法错误、模块内部抛错、相对文件缺失
 * 一律让本文件红着，避免"跳过＝通过"的假绿。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { HOST_SKIP_REASON, loadOfflineSafe } from './_host-gate.mjs';
import { pinSubagentForm } from './_helpers.mjs';

/** `lib/` 目录的绝对路径。 */
const LIB_DIR = fileURLToPath(new URL('../lib/', import.meta.url));

/** cordis 的 `FiberState.ACTIVE`（`@deepseek-ai/cordis` 4.1.0，`lib/types/fiber.d.ts:70` 的 const enum，ACTIVE = 2）。 */
const ACTIVE = 2;

/** 加载宿主入口（守卫式动态 import，判据见 `_host-gate.mjs`）。 */
const loadHost = () => loadOfflineSafe('../lib/index.js');

/**
 * 动态加载真 cordis：静态 `import` 在离线环境会让**整个文件**加载失败，
 * 连 T6 的静态扫描都跑不成，所以这里退化成一个可判定的 `undefined`。
 * @returns {Promise<Function | undefined>} `Context` 构造函数。
 */
async function loadCordis() {
  try {
    const module = await import('@deepseek-ai/cordis');
    return module.Context;
  } catch (error) {
    const message = String(error?.message ?? error);
    if (error?.code === 'ERR_MODULE_NOT_FOUND' && message.includes('@deepseek-ai/')) return undefined;
    throw error;
  }
}

/** 读出 `lib/` 下所有 `.js` 的源码（含子目录）。 */
function libSources() {
  const files = readdirSync(LIB_DIR, { recursive: true }).filter((entry) => String(entry).endsWith('.js'));
  return files.map((entry) => {
    const relative = String(entry).replaceAll('\\', '/');
    return { name: relative, text: readFileSync(new URL(relative, new URL('../lib/', import.meta.url)), 'utf8') };
  });
}

/**
 * 去掉注释与字符串字面量，只留代码。
 *
 * 必须去：错误文案里就写着 `ctx.sandboxPolicy`（`lib/jobs.js` 的 fail-fast 消息），
 * 不去掉的话静态扫描会把"文案里提到的一个服务名"当成真实访问，
 * 逼着人往 `inject` 里塞一个根本没用到的固定依赖。
 * @param {string} text - 源码。
 * @returns {string} 只剩代码的等价文本（长度与位置不保证一致，只用于匹配）。
 */
function stripNonCode(text) {
  let out = '';
  let index = 0;
  while (index < text.length) {
    const ch = text[index];
    const next = text[index + 1];
    if (ch === '/' && next === '/') {
      while (index < text.length && text[index] !== '\n') index += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      index += 2;
      while (index < text.length && !(text[index] === '*' && text[index + 1] === '/')) index += 1;
      index += 2;
      continue;
    }
    if (ch === '"' || ch === '\'' || ch === '`') {
      const quote = ch;
      index += 1;
      while (index < text.length) {
        if (text[index] === '\\') { index += 2; continue; }
        if (text[index] === quote) { index += 1; break; }
        index += 1;
      }
      out += ' ';
      continue;
    }
    out += ch;
    index += 1;
  }
  return out;
}

/**
 * 从源码里抓出所有 `ctx.<标识符>` 访问。
 *
 * **先摘掉 `ctx.inject([...], (cb) => {…})` 的回调体**：回调里的 `ctx.settings` 是
 * 可选等待拿到的服务（等价于 `ctx.get`），不是"必须写进 inject"的强制访问。
 * 不摘的话，凡是用 `ctx.inject` 等可选服务的地方都会被误报成漏声明——
 * 而那个写法恰恰是既有插件的成例（`dsh-pwsh-local/lib/index.js:229`）。
 *
 * @param {string} text - 源码。
 * @returns {Set<string>} 标识符集合。
 */
function ctxMembers(text) {
  const found = new Set();
  const code = stripNonCode(text);
  // 把 inject 回调体的**参数名**收集起来，逐段剔除形如 `<param>.<name>` 的访问。
  const callbackParams = new Set();
  for (const match of code.matchAll(/\bctx\.inject\(\s*\[[^\]]*\]\s*,\s*\(?\s*([A-Za-z_$][\w$]*)/g)) {
    callbackParams.add(match[1]);
  }
  let scannable = code;
  for (const param of callbackParams) {
    scannable = scannable.replaceAll(`${param}.`, '\u0000.');
  }
  for (const match of scannable.matchAll(/\bctx\.([A-Za-z][A-Za-z0-9_]*)/g)) found.add(match[1]);
  for (const match of scannable.matchAll(/\u0000\.([A-Za-z][A-Za-z0-9_]*)/g)) found.add(`inject:${match[1]}`);
  // 上面刻意把 inject 回调里的访问记成 `inject:<name>`：它们**不该**被要求进静态 inject，
  // 但也不该被无声丢掉（否则改名这类错误就没人看得见）。
  for (const name of [...found]) {
    if (name.startsWith('inject:')) found.delete(name);
  }
  return found;
}

/**
 * 只去掉注释，**保留字符串字面量**。
 *
 * 与 `stripNonCode()` 的分工：那个把字符串也抹掉，适合扫 `ctx.<name>`（免得错误文案
 * 里的 `ctx.sandboxPolicy` 被当成真实访问）；但扫 `ctx.get('<name>')` 必须看见字面量本身，
 * 所以要另一把刀。
 *
 * 实现取向：扫描器宁可**漏报也不猜**——正则字面量里的 `//` 会让状态机提前进入注释态，
 * 那只会让它少看见几个名字，不会让它编出一个不存在的名字。反向的错（把注释里的
 * 名字当成真实访问）才是会逼人往 `inject` 里塞垃圾的那种错。
 * @param {string} text - 源码。
 * @returns {string} 去注释后的文本。
 */
function stripComments(text) {
  let out = '';
  let index = 0;
  while (index < text.length) {
    const ch = text[index];
    const next = text[index + 1];
    if (ch === '/' && next === '/') {
      while (index < text.length && text[index] !== '\n') index += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      index += 2;
      while (index < text.length && !(text[index] === '*' && text[index + 1] === '/')) index += 1;
      index += 2;
      continue;
    }
    if (ch === '"' || ch === '\'' || ch === '`') {
      const quote = ch;
      out += ch;
      index += 1;
      while (index < text.length) {
        if (text[index] === '\\') { out += text.slice(index, index + 2); index += 2; continue; }
        out += text[index];
        if (text[index] === quote) {
          index += 1;
          break;
        }
        index += 1;
      }
      continue;
    }
    out += ch;
    index += 1;
  }
  return out;
}

/**
 * 从源码里抓出 `ctx.get('<字面量>')` 这种**第二种服务访问写法**。
 *
 * 为什么必须单独抓：只扫 `ctx.<name>` 会漏掉 `ctx.get('x')`。
 * 本包已经同时用了两种写法——`lib/jobs.js` 用 `ctx.get('sandboxPolicy')`（可选服务、
 * 允许缺席），其余服务用 `ctx.<name>`（固定依赖、写进 `inject`）。实测：往
 * `lib/jobs.js` 注入 `ctx.get('someHelper')` 后，只扫 `ctx.<name>` 的版本**给出
 * `missing=[]`**——"新增一个漏声明的服务访问"这条路径是敞开的。
 *
 * 只认**字符串字面量**参数：`ctx.get(variable)` 无法静态判定，不猜（扫描器对不确定的
 * 东西保持沉默，比猜错后逼人往 `inject` 里塞垃圾好）。
 *
 * @param {string} text - 源码。
 * @returns {Set<string>} 字面量服务名集合。
 */
function ctxGetLiterals(text) {
  const found = new Set();
  const code = stripComments(text);
  for (const match of code.matchAll(/\bctx\.get\(\s*(['"])([A-Za-z][A-Za-z0-9_]*)\1\s*\)/g)) found.add(match[2]);
  return found;
}

/**
 * `ctx.get()` 的合法目标白名单：**故意**用可选读取而不是固定依赖的服务。
 *
 * - `sandboxPolicy`：只在执行器声明了约束时才存在；取不到要 fail-fast 而不是让插件卡在等待态，
 *   所以它**不能**进 `inject`。
 *
 * - `approval`：`async_run` 单次提权时**问审批**的入口（`ctx.get('approval')`，
 *   见 `lib/jobs.js` 的 `approveRunEscalation`）。它与内置 `pwsh` / `bash` / `fs`
 *   完全同口径地**可选**：`dsh-tool-pwsh` 的 `inject` 也不含它。
 *   写进 `inject` 会让"没装审批服务的部署"整行不激活，把提权这个附加功能
 *   升级成插件不可用；而缺席的正确行为是**这一次提权请求以可读错误被拒**——
 *   `approveEscalation` 自己会抛 `requires approval, but no approval service is composed`，
 *   其余功能完全不受影响。
 *
 * - `workflowEngine`：`async_workflow` 工具的编排引擎（设计 §3.5 编排作业）。它是
 *   **delegation 组内隔离服务**：本包的组外行 `ctx.get` 恒 miss——把它写进
 *   `inject` 会让宿主行与创造预设行整行不激活。现读（execute 内 `ctx.get`）的
 *   正确行为是：引擎在位（dsh-async 两预设的 delegation 组）→ 编排可用；缺席
 *   （宿主行/无引擎部署）→ `error.workflowEngineMissing` 可读拒绝，工具仍注册。
 *
 * - `subagentModelSelection`：会话模型选择策略的 Host 单例设置服务
 *   （`@deepseek-ai/dsh-tool-subagent/model-selection-settings`，设计 §3.3）。
 *   实时口径（需求 §2.3.2）：`async_agent` 每次执行经 `current()` 现读
 *   `{enabled, allowedModels}`（启动前重读防撤回），`async_list_subagent_models`
 *   的目标适用性判断同读。缺席或读取失败只影响这两条路径（可读拒绝／未确认），
 *   工具照常注册——写进 `inject` 会让未挂 model-selection-settings 的部署
 *   整行不激活（五个工具陪葬）。
 *
 * - `llm`：LLM 目录与调用配置服务（预检 `resolveCallConfig`；查询工具的
 *   `listProviders`／`listModels`／`resolveModelInfo`，需求 §2.3.1/§2.3.4）。
 *   与上面的策略服务同理可选：缺席时显式路由请求以可读错误拒绝、查询工具
 *   以可读错误失败，纯继承委托与其余四个工具完全不受影响——写进 inject
 *   会把「没接 LLM 目录的组合」升级成整行不激活。
 *
 * - `sessions`：Session 注册表（ask-takeover 的预设归属判定惰性现读）。
 *   缺席只影响归属判定（按非本包预设处理），工具行为其余部分照常——
 *   写进 inject 同样会把缺席升级成整行不激活。
 *
 * - `agents`：宿主 Agent 注册表（`async_goal` 的资格链现读，设计 §3.7.1）。
 *   目标继续工具执行时经 `ctx.get('agents')` 现读注册表做身份与回合边界
 *   复核；缺席或查无此 Agent 只影响这一条路径（`goal.error.ineligible` 可读
 *   拒绝），工具照常注册——与 `sessions` 同口径的可选读。
 *
 * - `profileContext`：剖面上下文（`async_goal` 的锚点枢纽定位现读，设计
 *   §3.7.1）。它只在带 profile 的部署存在；缺席时目标继续功能整体不可用
 *   （无可见性、无许可、零写入，`goal.error.ineligible`），其余全部功能不受
 *   影响——写进 inject 会把无 profile 部署的整行不激活。
 *
 * - `remoteAccess`：宿主的远程访问控制服务（`async-tools-ask/discover` 在方法体内
 *   现读，逐会话过滤发现结果，设计 §4.3／ASK-SESSION-DISCOVERY-022）。读这个服务
 *   的只有 `lib/ask-takeover.js` 的宿主行，不在这里的固定依赖里：`lib/index.js` 的
 *   inject 列表同时是工具行的依赖，加进去等于让提问面板的可选依赖决定五个工具
 *   能否激活。缺席时 `discover` 明确拒绝 `async-tools/discovery-unavailable`（不返回
 *   空列表、不跳过过滤），其余功能不受影响。
 *
 * （`settings` 不在此列：`lib/` 已无调用点。`agentPresets` 0.2.2 线已进
 *   `inject` 十项，缺席即整行不激活，也不再属可选读。）
 *
 * `configEditor`：profile 文档哨兵（目标继续活配置读数，设计 3.7.2／R5）读
 * `documentPath` 观察「已写盘、reconcile 未到」窗口；它只用于这一条可选增强，
 * 缺席时哨兵不启动、装载与其余功能不受影响，故按可选读登记。
 *
 * 除这些以外的任何名字都说明作者要么该写进 `inject`、要么该解释为什么可选——两种情况都要求人来看一眼。
 */
const OPTIONAL_SERVICE_READS = new Set(['approval', 'sandboxPolicy', 'workflowEngine', 'subagentModelSelection', 'llm', 'sessions', 'systemPrompt', 'agents', 'profileContext', 'configEditor', 'remoteAccess']);

/** cordis 自带的上下文成员：不是服务，不需要（也不能）写进 `inject`。`baseUrl`
 * 是宿主装载上下文的环境属性（声明身份要素，设计 §3.8.2——与宿主
 * `dsh-agent-preset` 同款读取），也不是 inject 服务。 */
const BUILTIN_CTX_MEMBERS = new Set(['effect', 'on', 'emit', 'get', 'logger', 'inject', 'registry', 'baseUrl']);

/**
 * 构造最小 cordis 上下文：注册假服务，并记录工具注册。
 * @param {Function} Context - 真 cordis 的 `Context`。
 * @returns {object} 上下文与探针。
 */
function makeContext(Context, options = {}) {
  const registered = [];
  const restrictCalls = [];
  const restrictDisposed = [];
  const ctx = new Context();
  ctx.provide('tools', {
    register(definition) {
      registered.push(definition);
      return () => {
        const index = registered.indexOf(definition);
        if (index >= 0) registered.splice(index, 1);
      };
    },
    // `restrict`（宿主 dsh-tools 的工具隐藏服务）记录器：断言 job_output 隐藏
    // 的调用参数与 disposer 接线（T19）——不是真隐藏，只验证本包的调用形态。
    restrict(policy) {
      restrictCalls.push(policy);
      return () => { restrictDisposed.push(policy); };
    }
  });
  ctx.provide('jobs', {
    start: () => 'async-command-1',
    get: () => ({ status: 'running' }),
    // 读取记录器（FD-EVT 的定论读取锚用；缺省形态与其余测试相同）。
    read(jobId) {
      if (options.jobsRead !== undefined) options.jobsRead(jobId);
      return { text: '' };
    },
    wait: options.jobsWait !== undefined
      ? options.jobsWait
      // 缺省形态＝注册表恒 running。**即时兑现的 running 会让保活链自旋**
      //（#beat 对已 resolve 的 wait 立即续排下一窗口，微任务级联饿死事件
      // 循环）——驱动 registered 事件（挂链）的测试必须覆盖为不结算形态
      //（FD-EVT 用永不兑现的 wait，语义＝长时运行的外来作业）。
      : (async () => ({ status: 'running' })),
    kill: () => 'requested',
    // 事件枢纽按需注入（外来事件订阅经**本行 ctx** 取 `ctx.jobs.events`——
    // FD-EVT／T19b 的受控枢纽；缺省不提供＝宿主无枢纽的部署形态）。
    ...(options.jobsEvents !== undefined ? { events: options.jobsEvents } : {})
  });
  ctx.provide('shell', {
    resolve: (request) => request,
    start: () => { throw new Error('接线测试不该启动进程'); }
  });
  ctx.provide('shellEnv', { collect: () => Object.freeze({ DSH_HOME: 'x' }) });
  // 双键最小替身（设计 §7.4.7）：缺 listDescendants 在扁平形态（rc.2+ 锚）会把
  // 等待路径的关系屏障打成查询失败、污染无关用例。
  ctx.provide('subagents', {
    listChildren: async () => [],
    listDescendants: async () => [],
    interrupt: () => {},
    getProvider: () => undefined
  });
  ctx.provide('timer', { timeout: () => () => {}, interval: () => () => {} });
  // 模型选择的第七服务：挂载级假件只需"无记录"初值形态（list-models 的原生
  // 目标口径读取它；async_agent 行不再注册投影——实时口径，设计 §3.3）。
  // 投影 fold 行为由 test/agent-policy.test.mjs 专测。
  ctx.provide('sessionProjections', { stateOf: () => null });
  // 第十服务（rc.1 新增）：会话预设目录——预设读取三消费点（提问接管、
  // 宿主页 ask 接线、guardPresetFor）的域读入口；挂载级假件只需
  // "无预设"形态（presetForSession 返回 null）。HC-8 的 wait_agent 隐藏腿
  // 经 options.presetForSession／options.sessions 注入受控预设判定。
  ctx.provide('agentPresets', {
    presetForSession: options.presetForSession !== undefined ? options.presetForSession : () => null
  });
  // sessions（HC-8）：installJobOutputHide 的 wait_agent 判定经
  // ctx.get('sessions')?.get?.(agent.id) 域读——缺省不提供（服务缺席形态）。
  if (options.sessions !== undefined) ctx.provide('sessions', options.sessions);
  // 第八服务：公开 Agent 注册表（wait-agent 三态判定消费；挂载级假件
  // 只需"查无驻留"形态）。
  ctx.provide('agents', { get: () => undefined });
  // 第九服务：会话当前有效目录（async_run 启动前 ensure；挂载级假件只需
  // 返回固定目录——目录解析行为由 test/jobs.test.mjs 专测）。
  ctx.provide('workingDirectory', { ensure: async () => 'D:\\work' });
  return { ctx, registered, restrictCalls, restrictDisposed };
}

/**
 * 等插件 fiber 进入 ACTIVE：cordis 的 `_reload()` 先 `await Promise.resolve()`
 * 才执行 `_execute`（`@deepseek-ai/cordis` 4.1.0 `lib/index.js:668-677` 的
 * `_reload` 链，0.2.2 线核验），因此推有限的微任务轮次就够，
 * 不是靠时间蒙。超限直接断言失败，不会静默放过一个没跑起来的插件。
 * @param {object} fork - `ctx.plugin()` 的返回值。
 */
async function activate(fork) {
  for (let turn = 0; turn < 64 && fork.state !== ACTIVE; turn++) await Promise.resolve();
  assert.equal(fork.state, ACTIVE, '插件 fiber 未在有限个微任务内激活（apply 没跑？）');
}

const Context = await loadCordis();

test('T6：lib/ 里访问的每个 ctx.<服务> 都必须在 inject 里声明', async (t) => {
  const host = await loadHost();
  if (host === undefined) {
    t.skip(HOST_SKIP_REASON);
    return;
  }

  const declared = new Set(host.inject);
  // 单包两角色：`lib/index.js` 是**唯一入口**（inject 声明九个固定依赖），宿主角色由
  // 同一入口按"行配置有无 `toolName`"分派到 `lib/host.js`——不再存在"宿主入口
  // 声明为空数组"的旧形态。所以这里核对的就是这一个入口的声明，
  // "宿主角色不许把 settings 写成固定依赖"由 test/two-planes.test.mjs 的 T4 守。
  const entries = await Promise.all(['../lib/index.js', '../lib/host.js'].map(async (relative) => {
    try {
      return await import(relative);
    } catch {
      return undefined;
    }
  }));
  for (const entry of entries) {
    for (const name of entry?.inject ?? []) declared.add(name);
  }

  const needsInject = new Set();
  for (const source of libSources()) {
    for (const member of ctxMembers(source.text)) {
      if (!BUILTIN_CTX_MEMBERS.has(member)) needsInject.add(member);
    }
  }

  const missing = [...needsInject].filter((member) => !declared.has(member));
  assert.deepEqual(
    missing,
    [],
    `这些 ctx.<服务> 访问没写进 inject，真实 cordis 上下文会在加载期抛 `
    + `cannot get property "<name>" without inject —— 漏的是：${missing.join(', ')}`
  );
  // 反向：声明了却没人用，也该清掉（`inject` 是固定依赖，多一个就多一个等待条件）。
  const unused = [...declared].filter((member) => !needsInject.has(member));
  assert.deepEqual(unused, [], `inject 里声明了但 lib/ 从未使用：${unused.join(', ')}`);
});

test('T8：作废措辞"唯一途径"只许出现在标注其作废的上下文里', () => {
  // 需求 §2.1.3：`async_wait` 是本包规定的后台结果读取途径，但不能宣称它
  // 排除宿主的其他读取工具——"唯一途径"把规定途径夸大成排他断言。`lib/` 里若有
  // 注释把它当作**生效口径**引用，照注释改代码的人会把现行口径理解错。
  //
  // 判据：出现该措辞的那一行，**同段内**必须出现
  // "作废 / 勘误 / 旧措辞"之一——也就是"只允许引用作废历史"。
  const offenders = [];
  for (const source of libSources()) {
    source.text.split('\n').forEach((line, index) => {
      if (!line.includes('唯一途径')) return;
      if (/作废|勘误|旧措辞|旧表述/.test(line)) return;
      offenders.push(`${source.name}:${String(index + 1)}: ${line.trim()}`);
    });
  }
  assert.deepEqual(
    offenders,
    [],
    '这些行把已作废的"唯一途径"当成生效需求引用了：\n' + offenders.join('\n')
  );
});

test('T6b：`ctx.get("<字面量>")` 的第二种写法也要被看见（R3 审查点名的盲区）', async (t) => {
  const host = await loadHost();
  if (host === undefined) {
    t.skip(HOST_SKIP_REASON);
    return;
  }

  const declared = new Set(host.inject);
  const reads = new Set();
  for (const source of libSources()) {
    for (const name of ctxGetLiterals(source.text)) reads.add(name);
  }

  // 每个可选读取要么已声明（那就不该用 `ctx.get`）、要么在白名单里。
  const unexplained = [...reads].filter((name) => !declared.has(name) && !OPTIONAL_SERVICE_READS.has(name));
  assert.deepEqual(
    unexplained,
    [],
    `这些 ctx.get("<name>") 既不在 inject 里、也不在 OPTIONAL_SERVICE_READS 白名单里：`
    + `${unexplained.join(', ')}。要么改成强制依赖写进 inject，要么按设计说明它为什么必须可选。`
  );
  // 白名单本身不许腐烂：白名单里的名字必须真的还在被读，否则删掉它。
  const stale = [...OPTIONAL_SERVICE_READS].filter((name) => !reads.has(name));
  assert.deepEqual(stale, [], `OPTIONAL_SERVICE_READS 里的这些名字已不再被读取，请清掉：${stale.join(', ')}`);
});

test('T3：inject 恰为十项服务；apply 按 config.toolName 注册工具；卸载后注销', async (t) => {
  const host = await loadHost();
  if (host === undefined || Context === undefined) {
    t.skip(HOST_SKIP_REASON);
    return;
  }

  assert.deepEqual(
    host.inject,
    ['tools', 'jobs', 'shell', 'shellEnv', 'subagents', 'timer', 'sessionProjections', 'agentPresets', 'agents', 'workingDirectory'],
    'inject 是与宿主组合的唯一契约，多一个少一个都是加载期错误'
  );

  // 工具行分派判据——真 cordis 上下文里按名注册成功、卸载后注销。构造时不查
  // provider 注册表（描述里的名字取自配置），所以 makeContext 的假 subagents
  // 不需要 getProvider；查询行也不查 llm（按调用可选读取）。
  for (const toolName of ['async_run', 'async_wait', 'async_agent', 'async_list_subagent_models']) {
    const { ctx, registered } = makeContext(Context);
    const fork = ctx.plugin(
      { name: host.name, inject: host.inject, Config: host.Config, apply: host.apply },
      { toolName }
    );
    await activate(fork);

    assert.deepEqual(
      registered.map((definition) => definition.name),
      [toolName],
      `config.toolName=${toolName} 应当且只应当注册这一个工具`
    );
    assert.equal(typeof registered[0].execute, 'function');
    assert.equal(typeof registered[0].output?.render, 'function', '工具必须声明 output.render');

    await fork.dispose();
    assert.deepEqual(registered, [], 'ctx.effect 的 disposer 必须在 fiber 卸载时注销工具（R4 可逆性）');
  }
});

test('T19：job_output 隐藏——agent/created 挂 agent 作用域 restrict，查询行不挂；去重与回收（9.3.5）', async (t) => {
  const host = await loadHost();
  if (host === undefined || Context === undefined) {
    t.skip(HOST_SKIP_REASON);
    return;
  }
  // 四个交付类工具行（async_run/async_wait/async_agent/async_workflow）装载后监听
  // `agent/created`，在 **Agent 作用域**上调 agent.ctx.tools.restrict({deny:['job_output']})
  // ——曾实证「行装载 ctx 上 restrict 必报 unknown global tool」（同层注册不进
  // 本层可限制名单，与行序无关），宿主语义要求挂在 Agent 继承面上（installJobOutputHide
  // 文档串）；查询行（async_list_subagent_models）不挂——9.3.5 末条「查询类工具不受影响」。
  const deliveryRows = ['async_run', 'async_wait', 'async_agent', 'async_workflow'];
  for (const toolName of [...deliveryRows, 'async_list_subagent_models']) {
    const { ctx } = makeContext(Context);
    const fork = ctx.plugin(
      { name: host.name, inject: host.inject, Config: host.Config, apply: host.apply },
      { toolName }
    );
    await activate(fork);
    // 假 Agent：agent.ctx.tools.restrict 与 agent.ctx.effect 都是 per-agent 记录器
    //（effect 记录器锚定句柄归属——挂行 ctx 则行卸载会连带摘在世 Agent 的
    // 隐藏，曾实证的缺陷形态）。
    const agentRestrictCalls = [];
    const agentEffectDisposers = [];
    // 生效边界（BA-02）：隐藏判据＝Agent 名册中 async_wait 可见——假 Agent 的
    // tools.view 提供带 async_wait 的名册（反例锚见下方 noWait/throwView/noView）。
    const fakeAgent = {
      id: `agent-${toolName}`,
      ctx: {
        tools: {
          view() { return { visible: new Map([['async_wait', {}], [toolName, {}]]) }; },
          restrict(policy) { agentRestrictCalls.push(policy); return () => {}; }
        },
        effect(fn) { agentEffectDisposers.push(fn); }
      }
    };
    ctx.emit('agent/created', { agent: fakeAgent });
    if (deliveryRows.includes(toolName)) {
      assert.deepEqual(
        agentRestrictCalls,
        [{ deny: ['job_output'] }],
        `${toolName} 行应在 agent/created 后对 agent.ctx 恰一次 restrict({deny:['job_output']})（装载期不再直接 restrict——真机 unknown-tool 失败形态即红）`
      );
      assert.equal(agentEffectDisposers.length, 1, '句柄必须挂 agent.ctx.effect（随 Agent 世代回收；挂行 ctx 则行单独卸载摘除在世 Agent 的隐藏——L-1）');
      // 同一 Agent 再次 created（多行监听/重复事件）：模块级去重，只挂一次。
      ctx.emit('agent/created', { agent: fakeAgent });
      assert.equal(agentRestrictCalls.length, 1, '同一 Agent 重复 created 不重复挂（WeakSet 去重）');
      // 故障形态：agent.ctx 缺席或 restrict 抛错——监听器不外抛（dsh-agent 对
      // created 监听器失败按 reject 处理，会阻断 Agent 创建）、降级 warn、不挡
      // 后续 Agent。
      const bare = { id: 'agent-bare' };
      ctx.emit('agent/created', { agent: bare });
      const throwing = {
        id: 'agent-throw',
        ctx: {
          tools: {
            view() { return { visible: new Map([['async_wait', {}]]) }; },
            restrict() { throw new Error('boom'); }
          }
        }
      };
      ctx.emit('agent/created', { agent: throwing });
      const afterFault = [];
      ctx.emit('agent/created', {
        agent: { id: 'agent-after-fault', ctx: { tools: {
          view() { return { visible: new Map([['async_wait', {}]]) }; },
          restrict(p) { afterFault.push(p); return () => {}; }
        } } }
      });
      assert.equal(afterFault.length, 1, '故障 Agent 不阻断后续 Agent 的隐藏登记（3.5.1 故障注入语义）');
      // 生效边界反例（BA-02，9.3.5 第 3 条）：名册无 async_wait／view 抛错／
      // view 缺席——保守不隐藏（restrict 零调用，原生 job_output 照常可见）。
      const noWaitProbe = [];
      ctx.emit('agent/created', {
        agent: { id: 'agent-no-wait', ctx: { tools: {
          view() { return { visible: new Map([['async_run', {}]]) }; },
          restrict(p) { noWaitProbe.push(p); return () => {}; }
        }, effect() {} } }
      });
      assert.equal(noWaitProbe.length, 0, '名册无 async_wait 不隐藏（单挂创建行的组合不剥夺原生读取入口）');
      const throwViewProbe = [];
      ctx.emit('agent/created', {
        agent: { id: 'agent-view-throw', ctx: { tools: {
          view() { throw new Error('view boom'); },
          restrict(p) { throwViewProbe.push(p); return () => {}; }
        }, effect() {} } }
      });
      assert.equal(throwViewProbe.length, 0, '名册读取抛错不隐藏（保守方向）');
      const noViewProbe = [];
      ctx.emit('agent/created', {
        agent: { id: 'agent-no-view', ctx: { tools: {
          restrict(p) { noViewProbe.push(p); return () => {}; }
        }, effect() {} } }
      });
      assert.equal(noViewProbe.length, 0, 'tools.view 缺席不隐藏（保守方向）');
    } else {
      assert.equal(agentRestrictCalls.length, 0, '查询行不挂隐藏（9.3.5：查询类工具不受影响）');
    }
    await fork.dispose();
    // 行卸载后监听器摘除：新 Agent 的 created 不再触发。
    const lateCalls = [];
    ctx.emit('agent/created', {
      agent: { id: 'agent-late', ctx: { tools: { restrict(p) { lateCalls.push(p); return () => {}; } } } }
    });
    assert.equal(lateCalls.length, 0, '行卸载后不再对新 Agent 挂隐藏（可逆性）');
  }
});

test('HC-8：wait_agent 隐藏——扁平＋内置预设 deny 含 wait_agent；自建预设不追加；嵌套恒不追加；presetForSession 失败不隐藏不报错；仅 wait_agent 档不置 jobOutputHidden（设计 §7.4.5 D5）', async (t) => {
  const host = await loadHost();
  if (host === undefined || Context === undefined) {
    t.skip(HOST_SKIP_REASON);
    return;
  }
  const deliveryModule = await loadOfflineSafe('../lib/delivery.js');
  const ledger = deliveryModule?.ledger;
  assert.ok(ledger !== undefined, 'delivery 账本可装载（同进程同实例——jobOutputHiddenFor 判读槽）');

  // 形态记忆是进程级单例（设计 §7.4.1）：HC-8 的判定按形态分档，用例内 pin、
  // finally 复位回 'nested' 基线（与 agent.test.mjs 的文件级 pin 同一基线）。
  const FORM_BASELINE = 'nested';
  /**
   * 单形态单 Agent 的受控装置（T19 同款：真 cordis 装载＋agent/created 假事件
   * ＋restrict 计数替身）。rosterVisible=false 模拟「名册无 async_wait」
   *（job_output 条件不成立），rosterThrows 模拟名册读取抛错。
   */
  const runHideCase = async (form, { presetForSession, withSessions = true, rosterVisible = true, rosterThrows = false } = {}) => {
    pinSubagentForm(form);
    let out;
    try {
      const restrictCalls = [];
      const effects = [];
      const { ctx } = makeContext(Context, {
        ...(presetForSession !== undefined ? { presetForSession } : {}),
        ...(withSessions ? { sessions: { get: (id) => ({ id }) } } : {})
      });
      const fork = ctx.plugin(
        { name: host.name, inject: host.inject, Config: host.Config, apply: host.apply },
        { toolName: 'async_wait' }
      );
      await activate(fork);
      const agent = {
        id: `agent-hc8-${form}-${Math.random().toString(36).slice(2, 8)}`,
        ctx: {
          tools: {
            view() {
              if (rosterThrows) throw new Error('roster boom');
              return { visible: new Map(rosterVisible ? [['async_wait', {}]] : [['async_run', {}]]) };
            },
            restrict(policy) { restrictCalls.push(policy); return () => {}; }
          },
          effect(fn, label) { effects.push(label ?? '<unlabeled>'); }
        }
      };
      // presetForSession 抛错形态的「不报错」断言面：emit 本身不得外抛
      //（dsh-agent 对 created 监听器失败按 reject 处理会阻断 Agent 创建）。
      ctx.emit('agent/created', { agent });
      await fork.dispose();
      out = { restrictCalls, effects, agent };
    } finally {
      pinSubagentForm(FORM_BASELINE);
    }
    return out;
  };

  // ① 扁平＋内置预设（dsh-async）＋job_output 条件成立 → 单次 restrict、deny
  // 两键合并（顺序固定：job_output 在前、wait_agent 在后）。
  {
    const { restrictCalls, effects } = await runHideCase('flat', { presetForSession: () => 'dsh-async' });
    assert.deepEqual(
      restrictCalls,
      [{ deny: ['job_output', 'wait_agent'] }],
      '扁平＋内置预设：两条件合并为单次 restrict 调用，deny 含 wait_agent'
    );
    assert.deepEqual(effects, ['async-tools: job_output hide'], 'effect 名仍按 job_output 档（登记与回收语义不变）');
  }
  // ② 扁平＋另一内置预设（dsh-async-create）同追加；自建预设（身份外）不追加。
  {
    const { restrictCalls } = await runHideCase('flat', { presetForSession: () => 'dsh-async-create' });
    assert.deepEqual(restrictCalls, [{ deny: ['job_output', 'wait_agent'] }], 'dsh-async-create 同属本包两内置预设');
  }
  {
    const { restrictCalls } = await runHideCase('flat', { presetForSession: () => 'my-preset' });
    assert.deepEqual(restrictCalls, [{ deny: ['job_output'] }], '自建预设（身份外）不追加 wait_agent——不越界改他册');
  }
  // ③ 嵌套形态：deny 列表与现状一致，恒不含 wait_agent（rc.1 宿主无该工具）。
  {
    const { restrictCalls } = await runHideCase('nested', { presetForSession: () => 'dsh-async' });
    assert.deepEqual(restrictCalls, [{ deny: ['job_output'] }], '嵌套形态 deny 恒不含 wait_agent');
  }
  // ④ presetForSession 抛错 → 不隐藏 wait_agent（失效安全＝入口保持可见）、
  // 监听器不外抛；job_output 条件独立成立照常挂。
  {
    const { restrictCalls } = await runHideCase('flat', {
      presetForSession() { throw new Error('preset domain read boom'); }
    });
    assert.deepEqual(restrictCalls, [{ deny: ['job_output'] }], '预设读取失败不隐藏 wait_agent、不连坐 job_output');
  }
  // ⑤ hideJobOutput 假而 waitAgentDeny 真 → 仍单次 restrict、deny=['wait_agent']、
  // effect 名 'async-tools: wait_agent hide'；jobOutputHidden 登记**不**置位
  //（HELD-RECOVER 判读不受影响——仅 wait_agent 被隐藏的形态 job_output 仍可见）。
  {
    const { restrictCalls, effects, agent } = await runHideCase('flat', {
      presetForSession: () => 'dsh-async',
      rosterVisible: false
    });
    assert.deepEqual(restrictCalls, [{ deny: ['wait_agent'] }], '仅 wait_agent 档：单次 restrict、deny 只含 wait_agent');
    assert.deepEqual(effects, ['async-tools: wait_agent hide'], 'effect 名按 wait_agent 档');
    assert.equal(ledger.jobOutputHiddenFor(agent), false, 'jobOutputHidden 不置位——held 判读不变档');
  }
  // ⑥ 服务缺席（sessions 未提供）＋名册条件也不成立 → 两条件都不成立，零调用。
  {
    const { restrictCalls } = await runHideCase('flat', { withSessions: false, rosterVisible: false });
    assert.deepEqual(restrictCalls, [], 'sessions 缺席＋名册无 async_wait：不隐藏任何入口');
  }
});

test('T20：tool:jobs 提示遮蔽——隐藏 job_output 的同一 Agent ctx 注册同名 scoped 段，指路改 async_wait（RA-HIDDEN-READER-PROMPT）', async (t) => {
  const host = await loadHost();
  if (host === undefined || Context === undefined) {
    t.skip(HOST_SKIP_REASON);
    return;
  }
  // 宿主 tool-jobs 行的 `tool:jobs` 系统提示段固定指路 job_output 收集结果；
  // 本包隐藏该工具后指路即矛盾。修复＝在隐藏生效的同一 Agent ctx 上注册
  // **同名** `tool:jobs` 段（dsh-system-prompt ScopedLayers 的 scoped 遮蔽
  // 语义）——宿主前缀逐字保留（恒英文），收集句改指 async_wait 且随
  // agentLang 换语言：text 注册为**函数文本**，宿主每次组稿现求值、经行
  // 配置视图现读生效语言（AGENT-LANG-01）。
  const deliveryRows = ['async_run', 'async_wait', 'async_agent', 'async_workflow'];
  for (const toolName of [...deliveryRows, 'async_list_subagent_models']) {
    const { ctx } = makeContext(Context);
    const fork = ctx.plugin(
      { name: host.name, inject: host.inject, Config: host.Config, apply: host.apply },
      { toolName }
    );
    await activate(fork);
    const sectionCalls = [];
    const effects = [];
    const fakeAgent = {
      id: `agent-shadow-${toolName}`,
      ctx: {
        tools: {
          view() { return { visible: new Map([['async_wait', {}]]) }; },
          restrict() { return () => {}; }
        },
        effect(fn) { effects.push(fn); },
        systemPrompt: {
          section(spec) { sectionCalls.push(spec); return () => {}; },
          getSectionOrder(name) { return name === 'TOOL_JOBS' ? 777 : NaN; }
        }
      }
    };
    ctx.emit('agent/created', { agent: fakeAgent });
    if (deliveryRows.includes(toolName)) {
      assert.equal(sectionCalls.length, 1, `${toolName}：恰注册一个遮蔽段`);
      const spec = sectionCalls[0];
      assert.equal(spec.name, 'tool:jobs', '同名段才构成 scoped 遮蔽（宿主 shadow 语义）');
      assert.equal(spec.order, 777, '段序取宿主 TOOL_JOBS 档值（落位不变）');
      assert.equal(typeof spec.text, 'function', '段文注册为函数文本（每次组稿现求值、现读 agentLang；静态串会把语言固化在登记时刻）');
      const text = spec.text();
      assert.ok(text.includes('async_wait'), '收集动作改指 async_wait 零等待领取');
      assert.ok(text.includes('job_kill'), '终止纪律逐字保留');
      assert.ok(!text.includes('job_output'), '遮蔽段不得再指路被隐藏的工具（RA-HIDDEN-READER-PROMPT 本体）');
      assert.equal(effects.length, 2, 'restrict 与遮蔽段的处置句柄都挂 agent.ctx.effect（同生存期，随 Agent 回收）');
      ctx.emit('agent/created', { agent: fakeAgent });
      assert.equal(sectionCalls.length, 1, '同一 Agent 重复 created 不重复注册（与隐藏共用去重）');
      // 降级①：agent.ctx 无 systemPrompt——监听器不外抛，隐藏不受影响。
      const barePrompt = {
        id: 'agent-no-prompt',
        ctx: {
          tools: {
            view() { return { visible: new Map([['async_wait', {}]]) }; },
            restrict() { return () => {}; }
          },
          effect() {}
        }
      };
      ctx.emit('agent/created', { agent: barePrompt });
      // 降级②：section 抛错——独立降级只记 warn，隐藏不被连坐（restrict 照挂）。
      const restrictProbe = [];
      ctx.emit('agent/created', {
        agent: {
          id: 'agent-prompt-throw',
          ctx: {
            tools: {
              view() { return { visible: new Map([['async_wait', {}]]) }; },
              restrict(p) { restrictProbe.push(p); return () => {}; }
            },
            effect() {},
            systemPrompt: { section() { throw new Error('layer conflict'); }, getSectionOrder() { return 1; } }
          }
        }
      });
      assert.equal(restrictProbe.length, 1, '提示遮蔽失败不连坐隐藏（两件事独立降级）');
    } else {
      assert.equal(sectionCalls.length, 0, '查询行不挂遮蔽段（与隐藏同口径，9.3.5 末条）');
    }
    await fork.dispose();
  }

  // zh 行配置档（settings.agentLang='zh'；快照缺席→行默认值）：收集句随
  // agentLang 换语言——该行 spec.text() 含 CJK 且与 en 档不同。混合段形态
  //（英文前缀＋中文收集句）与「zh 档含 F1 英文前缀锚」的判据归 T20b。
  const { jobsShadowText } = await import('../lib/jobs-shadow.js');
  const CJK_RE = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;
  const { ctx: zhCtx } = makeContext(Context);
  const zhFork = zhCtx.plugin(
    { name: host.name, inject: host.inject, Config: host.Config, apply: host.apply },
    { toolName: 'async_run', settings: { agentLang: 'zh' } }
  );
  await activate(zhFork);
  const zhSections = [];
  zhCtx.emit('agent/created', {
    agent: {
      id: 'agent-shadow-zh',
      ctx: {
        tools: {
          view() { return { visible: new Map([['async_wait', {}]]) }; },
          restrict() { return () => {}; }
        },
        effect() {},
        systemPrompt: {
          section(spec) { zhSections.push(spec); return () => {}; },
          getSectionOrder() { return 777; }
        }
      }
    }
  });
  assert.equal(zhSections.length, 1, 'zh 行档照常注册遮蔽段');
  const zhText = zhSections[0].text();
  assert.ok(CJK_RE.test(zhText), 'zh 行档的组稿文本含中文收集句');
  assert.notEqual(zhText, jobsShadowText('en'), 'zh 行档与 en 档组稿文本不同（语言开关真的换到收集句）');
  await zhFork.dispose();

  // 活读断言（「已有会话后续组稿刷新」的单元级判据，沿用 T3c 的 settings
  // 助手形态）：对已登记的 spec，快照挂载 zh 档后再求值得 zh、清除快照回退
  // 行默认 en——语言取自每次求值时的生效配置，不是登记时刻的快照。
  const { attachSnapshotSource, clearSnapshot } = await import('../lib/settings.js');
  clearSnapshot();
  const { ctx: liveCtx } = makeContext(Context);
  const liveFork = liveCtx.plugin(
    { name: host.name, inject: host.inject, Config: host.Config, apply: host.apply },
    { toolName: 'async_wait' }
  );
  await activate(liveFork);
  const liveSections = [];
  liveCtx.emit('agent/created', {
    agent: {
      id: 'agent-shadow-live',
      ctx: {
        tools: {
          view() { return { visible: new Map([['async_wait', {}]]) }; },
          restrict() { return () => {}; }
        },
        effect() {},
        systemPrompt: {
          section(spec) { liveSections.push(spec); return () => {}; },
          getSectionOrder() { return 777; }
        }
      }
    }
  });
  const liveSpec = liveSections[0];
  const beforeAttach = liveSpec.text();
  assert.ok(!CJK_RE.test(beforeAttach), '前置：快照缺席时按行默认 en 档组稿');
  const wiring = attachSnapshotSource({ on: () => () => {}, logger: { warn() {} } }, { agentLang: 'zh' });
  try {
    assert.ok(CJK_RE.test(liveSpec.text()), '快照挂 zh 档后同一 spec 的下一次求值即 zh（组稿活读）');
    assert.notEqual(liveSpec.text(), beforeAttach, '快照挂载前后组稿文本不同');
  } finally {
    wiring.dispose();
    clearSnapshot();
  }
  assert.equal(liveSpec.text(), beforeAttach, '快照清除后回退行默认 en 档');
  await liveFork.dispose();
});

test('T20b：遮蔽段与宿主 tool:jobs 原文同步——前缀逐字互锚＋收集句收窄判据（宿主改版必红）', async (t) => {
  // 宿主 dsh-tool-jobs 的全局 tool:jobs 段源文（守卫式读取：真离线形态自跳过
  // ——对策针对的残余风险：遮蔽段静态复制宿主文案，宿主改版不会自动跟进）。
  // 取材直接从 lib/jobs-shadow.js 导入（不 loadHost 整个入口模块——那会拖入
  // 五工具与宿主半边的依赖图）。
  // 解析基点（BA-07/T-HOST）：本包 ESM 解析钩子（tools/_host-hooks.mjs）只改
  // ESM import 的锚点，CJS 的 require.resolve 不经它——显式设置 DSAT_HOST_MODULES
  // 时以宿主 node_modules 下的合成 CJS 基点解析（'__dsat_host_probe__.cjs' 是
  // 虚拟文件名，只作解析起点，不要求在盘），宿主源进入判据、不误报离线；未设
  // 置时按仓库本地解析（本地装了 peer 的开发形态）。两种基点都解析不到才按
  // 离线形态跳过（纯公开快照＋无 env＝真离线）。
  let hostSource;
  try {
    const hostModules = process.env.DSAT_HOST_MODULES;
    const require = hostModules === undefined || hostModules === ''
      ? createRequire(import.meta.url)
      : createRequire(join(hostModules, '__dsat_host_probe__.cjs'));
    hostSource = readFileSync(require.resolve('@deepseek-ai/dsh-tool-jobs'), 'utf8');
  } catch (error) {
    if (['ERR_MODULE_NOT_FOUND', 'MODULE_NOT_FOUND', 'ENOENT'].includes(error?.code)) {
      t.skip('宿主 dsh-tool-jobs 源不在本环境（离线形态）');
      return;
    }
    throw error;
  }
  const { JOBS_SHADOW_HOST_PREFIX, jobsShadowText } = await import('../lib/jobs-shadow.js');
  const F1 = 'Track every background job id you start.';
  const F2 = "You are notified in-session when a job finishes — do not busy-poll or sleep on one; keep working on independent steps and do not duplicate a running job's work.";
  const TAIL = 'and job_kill jobs that stopped mattering';
  const includes = (fragment) =>
    hostSource.includes(fragment) || hostSource.includes(fragment.replaceAll("'", "\\'"));

  // ① 宿主源判据（全部保留）：前缀两句与收集句尾段在宿主源码逐字在场（宿主
  // 改措辞即红，人工同步前缀常量与词典 en 档收集句后再绿——遮蔽段与宿主
  // 原文的差异被限定在收集指路）。
  assert.ok(includes(F1), '追踪纪律句逐字同源');
  assert.ok(includes(F2), '通知与不重复纪律句逐字同源');
  assert.ok(includes(TAIL), 'job_kill 终止尾段逐字同源');
  // 收集句的宿主原形（job_output 指路）仍在场——替换锚未失效；宿主改写收集
  // 句时不适用本遮蔽形态，必须重审（本断言与上面三段共同构成漂移报警）。
  assert.ok(/collect every still-relevant job with job_output/.test(hostSource), '宿主收集句原形在场（job_output 指路）——锚失效即重审遮蔽段');

  // ② 组稿文本判据（新增）：两档实际组装结果。前缀保真——en/zh 都以前缀
  // 常量开头且含 F1/F2 逐字子串（zh 档含 F1 英文前缀锚：前缀不随 agentLang
  // 翻译，zh 侧译掉或组装丢段即红）；en 尾段锚在场；两档都不指路 job_output；
  // 换语言真的发生（zh 含 CJK、en 零 CJK、两档不同）。
  const en = jobsShadowText('en');
  const zh = jobsShadowText('zh');
  const CJK_RE = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;
  assert.ok(en.startsWith(JOBS_SHADOW_HOST_PREFIX) && zh.startsWith(JOBS_SHADOW_HOST_PREFIX), '两档组稿都以宿主前缀常量开头（组装不丢段、zh 不译前缀）');
  assert.ok(en.includes(F1) && zh.includes(F1), 'zh 档含 F1 英文前缀锚（前缀恒宿主语言）');
  assert.ok(en.includes(F2) && zh.includes(F2), '两档前缀第二句逐字子串在场');
  assert.ok(en.includes(TAIL), 'en 档收集句内嵌的宿主尾段锚逐字在场');
  assert.ok(!en.includes('job_output') && !zh.includes('job_output'), '两档遮蔽段都不指路被隐藏工具');
  assert.ok(CJK_RE.test(zh) && !CJK_RE.test(en), '换语言真的发生（zh 含 CJK、en 零 CJK）');
  assert.notEqual(zh, en, '两档组稿文本不同');

  // ③ 收窄反锚：被批准决定移除的过宽措辞不回潮（负向锚只钉这一短语）；zh 档
  // 收窄事实正向锚（只领取尚未交付的内容、已交付不必再领）——内容审查承接
  // 其余措辞，不做更多关键词冻结。
  assert.ok(!en.includes('every still-relevant job'), 'en 档不再引导「领取每个仍相关作业」（收窄语义，回潮即红）');
  assert.ok(zh.includes('尚未交付') && zh.includes('不必再次领取'), 'zh 档收窄事实在场');
});

test('T19b：外来作业事件订阅——agent/created 从本行 ctx 的 jobs.events 以 {owner} 过滤订阅；退订挂 agent.ctx.effect；订阅失败不炸装载、降级枚举（ACCEPT-FOREIGN-RESULT-022 观察入口③）', async (t) => {
  const host = await loadHost();
  if (host === undefined || Context === undefined) {
    t.skip(HOST_SKIP_REASON);
    return;
  }
  // 装置＝T19 的受控装载形：本行 ctx 的 jobs 服务带记录型 events 枢纽
  //（订阅段经**行 ctx** 取枢纽——Agent ctx 不再被触碰，FD-EVT 钉真机形态）；
  // 假 Agent 的 agent.ctx 捕获 effect 调用。订阅段在隐藏登记（名册判据＋
  // restrict）之后——假 Agent 须先过名册判据（tools.view 名册含 async_wait）
  // 才到达订阅挂点。
  const subscribes = [];
  const unsubscribes = [];
  let subscribeThrows = false; // 枢纽 subscribe 按需抛错（受控故障注入）
  const hub = {
    subscribe(filter, handler) {
      if (subscribeThrows) throw new Error('hub down');
      subscribes.push({ filter, handler });
      return () => { unsubscribes.push(filter); };
    }
  };
  const { ctx } = makeContext(Context, { jobsEvents: hub });
  const warns = [];
  ctx.logger = { info() {}, warn: (message) => warns.push(message) };
  const fork = ctx.plugin(
    { name: host.name, inject: host.inject, Config: host.Config, apply: host.apply },
    { toolName: 'async_run' }
  );
  await activate(fork);
  const effects = [];
  const fakeAgent = {
    id: 'agent-evsub',
    ctx: {
      tools: {
        view() { return { visible: new Map([['async_wait', {}], ['async_run', {}]]) }; },
        restrict() { return () => {}; }
      },
      // cordis 的 effect 首参是**处置 runner**：处置时调用 runner、其返回值再
      // 作为 disposer 调用（cordis `_execute`——`runner.execute.call(this)` →
      // collect）——假 effect 按同款两段式语义建模。
      effect(runner) {
        effects.push(() => {
          const disposer = runner();
          if (typeof disposer === 'function') disposer();
        });
      }
    }
  };
  ctx.emit('agent/created', { agent: fakeAgent });
  // ① 本行 ctx 的枢纽上恰一次订阅，过滤形为 {owner: <主体 id>}——宿主
  // EventHub 按该过滤送达主体自有作业与无主公开作业的 registered/settled
  //（无主事件送达全部 {owner} 订阅者，设计 §2.3 观察入口③）。
  assert.equal(subscribes.length, 1, 'agent/created ⇒ 行 ctx jobs.events 恰一次 subscribe');
  assert.deepEqual(subscribes[0].filter, { owner: 'agent-evsub' }, '订阅过滤＝{owner: 主体 id}');
  assert.equal(typeof subscribes[0].handler, 'function', '订阅登记事件处理回调');
  // ② 退订处置经 agent.ctx.effect 登记（随 Agent 世代回收；行卸载时的撤销
  // 由宿主 subscribe 把订阅挂行 ctx effect 承担）。产品登记形 `() => unsubscribe`＝
  // 「处置时交出退订函数」——触发登记的处置即验证退订确实被调用。
  assert.equal(effects.length, 2, 'restrict 句柄＋退订句柄都挂 agent.ctx.effect');
  for (const dispose of effects) dispose();
  assert.equal(unsubscribes.length, 1, 'effect 处置触发退订（订阅句柄挂 agent.ctx.effect）');
  // ③ 订阅失败（行枢纽 subscribe 抛错）不炸装载：created 监听器不外抛
  //（dsh-agent 按 reject 处理会阻断 Agent 创建）、隐藏不被连坐（restrict
  // 照挂）、warn 降级——外来观察回落到 §2.6 对账枚举路径（wait-delivery
  // FD 系列锚定的既有通道，不在此重复断言）。
  subscribeThrows = true;
  const faultRestrict = [];
  const faultAgent = {
    id: 'agent-evsub-fault',
    ctx: {
      tools: {
        view() { return { visible: new Map([['async_wait', {}]]) }; },
        restrict(policy) { faultRestrict.push(policy); return () => {}; }
      },
      effect() {}
    }
  };
  assert.doesNotThrow(() => ctx.emit('agent/created', { agent: faultAgent }),
    '订阅失败不外抛（不阻断 Agent 创建）');
  assert.equal(faultRestrict.length, 1, '订阅失败不连坐隐藏（restrict 照挂）');
  assert.ok(warns.some((message) => message.includes('foreign job event subscription skipped')),
    '订阅失败按 warn 降级（外来观察回落枚举发现）');
  await fork.dispose();
});

test('FD-EVT：外来事件订阅从行 ctx 取枢纽——Agent ctx 的 jobs getter 抛错不再触碰；订阅到账面驱动 registered／settled；注销双挂幂等；枢纽缺席降级枚举（修前：经 agent.ctx 访问即抛＝订阅全灭红）', async (t) => {
  const host = await loadHost();
  if (host === undefined || Context === undefined) {
    t.skip(HOST_SKIP_REASON);
    return;
  }
  const { ledger, resetDeliveryLedger } = await loadOfflineSafe('../lib/delivery.js');
  resetDeliveryLedger();
  // 行 ctx 枢纽与读取记录：订阅／退订／读取都可断言。
  const subscribes = [];
  const reads = [];
  const hub = {
    subscribe(filter, handler) {
      const record = { filter, handler, off: 0 };
      subscribes.push(record);
      return () => { record.off += 1; };
    }
  };
  const { ctx } = makeContext(Context, {
    jobsEvents: hub,
    jobsRead: (jobId) => reads.push(jobId),
    // 永不兑现的 wait：挂链后保活链停在首个窗口（＝长时运行的外来作业），
    // 不进入「立即续排下一窗口」的自旋。
    jobsWait: () => new Promise(() => {})
  });
  const warns = [];
  ctx.logger = { info() {}, warn: (message) => warns.push(message) };
  const fork = ctx.plugin(
    { name: host.name, inject: host.inject, Config: host.Config, apply: host.apply },
    { toolName: 'async_run' }
  );
  await activate(fork);
  const effects = [];
  const settle = () => new Promise((resolve) => setImmediate(resolve)); // readSettled 微任务链收敛
  try {
    // ① 真机定案形态（diag-foreign-events-022）：Agent ctx 未注入 jobs，
    // cordis 追踪代理在 getter 内抛错（可选链拦不住）。订阅必须从本行 ctx
    // 枢纽注册、全程不触碰 agent.ctx.jobs——经 Agent ctx 取枢纽即抛→降级
    // 零订阅、外来事件通路全灭（修前形态）。
    const canaryAgent = {
      id: 'fd-evt-agent',
      ctx: {
        tools: {
          view() { return { visible: new Map([['async_wait', {}], ['async_run', {}]]) }; },
          restrict() { return () => {}; }
        },
        effect(runner) {
          effects.push(() => {
            const disposer = runner();
            if (typeof disposer === 'function') disposer();
          });
        },
        get jobs() {
          throw new Error('cannot get property "jobs" without inject');
        }
      }
    };
    ctx.emit('agent/created', { agent: canaryAgent });
    assert.equal(subscribes.length, 1,
      '① Agent ctx 的 jobs getter 抛错下订阅照常注册（行 ctx 枢纽；修前：经 agent.ctx 取枢纽即抛＝零订阅＝红）');
    assert.deepEqual(subscribes[0].filter, { owner: 'fd-evt-agent' }, '① 订阅过滤＝{owner: 主体 id}');
    // ② 订阅到账面：registered 入账挂链；settled 对账本外作业补入账＋定论
    // 读取、对在册无链条目补定论读取（链释放路径之外的收窄面）。
    const handler = subscribes[0].handler;
    handler({ type: 'registered', job: { id: 'fd-evt-j1' } }); // 无主 → 主体分册入账
    assert.ok(ledger.entryFor('fd-evt-j1', 'fd-evt-agent') !== undefined,
      '② registered ⇒ 账本入账（无主按主体分册）');
    handler({
      type: 'settled',
      job: { id: 'fd-evt-j2', owner: 'fd-evt-agent', status: 'completed', exitCode: 0 }
    });
    await settle();
    const entry2 = ledger.entryFor('fd-evt-j2', 'fd-evt-agent');
    assert.ok(entry2 !== undefined && entry2.terminal?.status === 'completed',
      '② settled（账本外）⇒ 补入账＋终态定论');
    assert.ok(reads.includes('fd-evt-j2'), '② 定论读取经行 ctx jobs.read');
    ledger.ensureForeignJob(ctx, { maxResultChars: 400, agentLang: 'en' }, 'fd-evt-j3', 'fd-evt-agent', { unowned: false });
    handler({
      type: 'settled',
      job: { id: 'fd-evt-j3', owner: 'fd-evt-agent', status: 'completed', exitCode: 0 }
    });
    await settle();
    assert.ok(reads.includes('fd-evt-j3'), '② 在册无链 settled ⇒ 补定论读取（不双读有链形态）');
    // ③ 注销双挂：宿主 subscribe 挂行 ctx effect（行卸载即撤，宿主语义）；
    // Agent 世代注销（agent.ctx.effect）交出**同一**退订闭包——幂等双撤
    // （Agent 结束＋行卸载两道）不炸。
    assert.equal(effects.length, 2, '③ restrict 句柄＋退订句柄挂 agent.ctx.effect');
    const teardown = effects[1];
    teardown();
    assert.equal(subscribes[0].off, 1, '③ Agent 世代处置撤同一订阅');
    assert.doesNotThrow(() => { teardown(); teardown(); }, '③ 幂等双撤不炸（行卸载＋Agent 结束两道）');
    assert.equal(subscribes[0].off, 3, '③ 每次处置交出同一退订闭包');
    // ④ 枢纽缺席（行 ctx 无 jobs.events）→ 降级口径＝枚举发现：不抛错、只记
    // info，外来观察回落 §2.6 对账段。
    const bare = makeContext(Context);
    const bareInfos = [];
    bare.ctx.logger = { info: (message) => bareInfos.push(message), warn() {} };
    const fork2 = bare.ctx.plugin(
      { name: host.name, inject: host.inject, Config: host.Config, apply: host.apply },
      { toolName: 'async_run' }
    );
    await activate(fork2);
    const plainAgent = {
      id: 'fd-evt-bare',
      ctx: {
        tools: {
          view() { return { visible: new Map([['async_wait', {}]]) }; },
          restrict() { return () => {}; }
        },
        effect() {}
      }
    };
    assert.doesNotThrow(() => bare.ctx.emit('agent/created', { agent: plainAgent }),
      '④ 枢纽缺席不外抛');
    assert.ok(bareInfos.some((message) => message.includes('foreign observation falls back to enumeration')),
      '④ 降级口径＝枚举发现（info，非 warn）');
    await fork2.dispose();
  } finally {
    resetDeliveryLedger();
    await fork.dispose();
  }
});

test('T3c：快照在场时行级委托键不丢——agent_preset 照常暴露（§2.3.1，P1 回归锁）', async (t) => {
  const host = await loadHost();
  const Context = await loadCordis();
  if (host === undefined || Context === undefined) {
    t.skip(HOST_SKIP_REASON);
    return;
  }
  const { attachSnapshotSource, readSnapshot, clearSnapshot } = await import('../lib/settings.js');
  clearSnapshot();

  // 宿主行在场的正常部署形态：先有快照（宿主行首播），再挂自定义 async_agent 行
  // （带行级委托键）。快照来自宿主行——合法地不含委托键；工具行取值入口必须
  // 从本行装载期值回填它们，否则 agent_preset 不暴露、委托配置整组失效。
  const hostCtx = { on: () => () => {}, logger: { warn: () => {} } };
  const wiring = attachSnapshotSource(hostCtx, { minWaitMs: 250, maxWaitMs: 600000, maxResultChars: 30000 });
  try {
    assert.notEqual(readSnapshot(), undefined, '前置：宿主行快照在场');
    const { ctx, registered } = makeContext(Context);
    const fork = ctx.plugin(
      { name: host.name, inject: host.inject, Config: host.Config, apply: host.apply },
      { toolName: 'async_agent', allowedAgentPresets: ['reviewer', 'writer'], agentPreset: 'writer' }
    );
    await activate(fork);

    // 可失败判据：快照分支若丢行级委托键，rowPresetChoices 为 undefined →
    // agent_preset 不进参数表（构造期 readCurrentPolicy 不涉——这由纯配置决定）。
    assert.ok('agent_preset' in registered[0].parameters.properties,
      '快照在场时配置了 allowedAgentPresets 的行仍必须暴露 agent_preset（行级委托键非 volatile，不跟随宿主行快照）');
    assert.match(registered[0].parameters.properties.agent_preset.description, /reviewer, writer/,
      '可选值列表取自行配置（不是快照、也不是默认值）');

    await fork.dispose();
    assert.deepEqual(registered, []);
  } finally {
    wiring.dispose();
    clearSnapshot();
  }
});

test('T12：设置快照链的三种故障姿态——首播降级、刷新保旧、卸载清空', async () => {
  // 调用链：宿主行 `attachSnapshotSource(ctx)` —— 首播快照 + 监听
  // `loader/volatile-update`。三种姿态各有判据：
  //
  // ① 首播失败 = **降级运行**（不再 fail-fast）：跨字段违例能被设置页保存路径持久化
  //    （dsh-settings 只做逐字段校验），行若抛错死掉，describe 只收激活行、设置卡片
  //    整个消失，用户失去应用内修复通道。判据：不抛 + 快照回退出厂默认 + warn 说明
  //    + degraded 置位；后续合法 volatile 提交必须能自愈（degraded 复位）。
  // ② 刷新失败 = 用户输入问题（跨字段违例）→ **保旧快照 + warn + stderr 说出来**
  //    （绝不打掉宿主行，也绝不静默——"保存成功但行为没变且零线索"是要避免的缺陷形态）；
  // ③ 宿主行卸载 → disposer 清空快照（需求 §7.2：插件效应完全跟随插件生命周期）。
  const { attachSnapshotSource, readSnapshot, clearSnapshot, readDegraded, clearDegraded } = await import('../lib/settings.js');
  clearSnapshot();
  clearDegraded();

  // ① 首播非法（持久化着 min > max）→ 降级而不是抛。
  //：stderr 通告行也必须有行为断言——只断言 warn 的话，删掉 notice 出口
  // 全量照样绿。在这里临时捕获 process.stderr（notice.js 的默认出口）。
  const stderrChunks = [];
  const realStderrWrite = process.stderr.write.bind(process.stderr);
  process.stderr.write = (chunk) => { stderrChunks.push(String(chunk)); return true; };
  const degradeEvents = [];
  // 监听器按事件名收（装配接线登记两类监听：volatile-update 与 internal/config，
  // 单变量会被后登记者顶掉）。驱动只回调 volatile-update（internal/config 是
  // loader 的 waterfall 事件，假件不经它）。
  const degradeListeners = new Map();
  const degradeCtx = {
    on: (name, cb) => { degradeListeners.set(name, cb); return () => { degradeListeners.delete(name); }; },
    logger: { warn: (message) => degradeEvents.push(message) }
  };
  const badLive = { minWaitMs: 999999, maxWaitMs: 250 };
  let degradedWiring;
  try {
    assert.doesNotThrow(() => { degradedWiring = attachSnapshotSource(degradeCtx, badLive); },
      '首播非法不许抛——行死了设置卡片就消失，用户没有应用内修复通道');
  } finally {
    process.stderr.write = realStderrWrite;
  }
  assert.equal(degradedWiring.seeded, true);
  assert.equal(degradedWiring.degraded, true, '降级状态必须可观察');
  assert.ok(/minWaitMs=\d+ > \w+=\d+/.test(String(readDegraded())), '首播降级同样登记（模型可见侧；detail 带日志前缀原文；冲突组文案键＝左字段）');
  assert.equal(readSnapshot().minWaitMs, 20000, '降级快照 = 出厂默认（minWaitMs）');
  assert.equal(readSnapshot().maxResultChars, 12000, '降级快照 = 出厂默认（maxResultChars）');
  assert.ok(degradeEvents.some((message) => /宿主行配置自检失败/.test(String(message)) && /按出厂默认运行/.test(String(message))),
    '必须 warn 说明"忽略了什么、正在按什么运行"');
  assert.ok(stderrChunks.some((line) => line.includes('宿主行忽略持久化的非法设置') && /minWaitMs=\d+ > \w+=\d+/.test(line)),
    'stderr 通告行必须真的写出去且带上违例明细（进程外唯一出口）');

  // ①' 降级后的自愈：同一份活配置被改正（模拟用户在设置页把值改回合法再保存）。
  badLive.minWaitMs = 250;
  badLive.maxWaitMs = 600000;
  badLive.maxResultChars = 4321;
  degradeListeners.get('loader/volatile-update')();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(degradedWiring.degraded, false, '合法提交后降级状态必须复位');
  assert.equal(readDegraded(), undefined, '首播降级的登记随自愈清空');
  assert.equal(readSnapshot().maxResultChars, 4321, '自愈后快照来自重新物化（不是默认值）');
  degradedWiring.dispose();
  assert.equal(readSnapshot(), undefined);
  assert.equal(readDegraded(), undefined, '卸载清空降级登记（无跨装载残留）');
  assert.equal(degradeListeners.size, 0, '卸载撤销全部事件监听（volatile-update 与 internal/config）');

  // ② 正常首播 + 刷新失败保旧。liveConfig 就是 apply 第二参（= fiber.config）：
  //    每次重物化都从**这个对象**现读——cordis 没有 ctx.config 访问接口。
  const events = [];
  const logger = { warn: (message) => events.push(['warn', message]) };
  let liveConfig = { maxResultChars: 30000, minWaitMs: 250, maxWaitMs: 600000 };
  const listeners = new Map();
  const hostCtx = {
    on: (name, cb) => { listeners.set(name, cb); events.push(['subscribe', name]); return () => { listeners.delete(name); }; },
    logger
  };
  const wiring = attachSnapshotSource(hostCtx, liveConfig);
  assert.equal(wiring.seeded, true);
  assert.equal(readSnapshot().maxResultChars, 30000, '首播快照来自活配置对象的物化解析');

  // volatile 提交后 config 变坏 → 保旧快照 + warn（不打掉、不静默）。
  // 必须原地改字段：attachSnapshotSource 闭包捕获的是这个对象本身（真实调用链里
  // loader 也是对同一份 fiber.config 原地 `updateVolatile`，对象恒同一）。
  // 此时模块处于武装态（①' 的合法提交已再武装）：拒绝文案是 transform 回调的
  // `[async-tools] cross-field violation: minWaitMs=… > maxWaitMs=…`；初始态下则是
  // assertCrossFieldOrder 的 `minWaitMs > maxWaitMs`——两种错误文本都收。
  liveConfig.minWaitMs = 999999;
  liveConfig.maxWaitMs = 250;
  listeners.get('loader/volatile-update')();
  await Promise.resolve();
  assert.equal(readSnapshot().maxResultChars, 30000, '刷新失败必须保住旧快照');
  assert.ok(events.some(([kind, message]) => kind === 'warn' && /volatile 提交后配置自检失败/.test(String(message))),
    '必须 warn 说明是哪次提交没生效');
  assert.match(String(readDegraded()), /minWaitMs=\d+ > \w+=\d+/,
    '刷新失败必须登记降级（模型可见侧随描述警示段出现；冲突组键＝左字段）');

  // 刷新成功路径：config 合法变更 → 快照整体替换。
  liveConfig.minWaitMs = 250;
  liveConfig.maxWaitMs = 600000;
  liveConfig.maxResultChars = 4321;
  listeners.get('loader/volatile-update')();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(readSnapshot().maxResultChars, 4321, '合法提交后快照必须更新');
  assert.equal(readDegraded(), undefined, '合法提交自愈——降级登记清空（警示段随刷新消失）');

  // ③ 卸载：disposer 清快照 + 撤监听（两类监听一并撤销）。
  wiring.dispose();
  assert.equal(readSnapshot(), undefined, '宿主行卸载必须清空快照（无跨装载残留）');
  assert.equal(listeners.size, 0, '事件监听必须一并撤销');
});

test('T12b：降级登记的模型可见侧——seedDegraded/readDegraded/clearDegraded + 描述警示段', async () => {
  // 需求 §5.1「运行中收到非法配置时保留上一合法值并告警」：stderr 告警只到
  // 操作者（设计 §6.3），模型侧的告警载体是**工具描述尾部的警示段**——构建时
  // 读 `readDegraded()`，有降级就拼段（en/zh 随 agentLang），自愈后消失
  // （行为差异而非"存在但空"）。
  const { seedDegraded, clearDegraded, readDegraded } = await import('../lib/settings.js');
  const { buildToolText } = await import('../lib/descriptions.js');
  const { resolveConfig } = await import('../lib/config.js');
  try {
    clearDegraded();
    const cleanConfig = resolveConfig({ toolName: 'async_run' });
    assert.equal(readDegraded(), undefined, '干净状态无降级');
    assert.ok(!buildToolText('async_run', cleanConfig).description.includes('Live config self-check failed'),
      '无降级时描述不得出现警示段');

    seedDegraded('minYieldMs > maxYieldMs');
    assert.equal(readDegraded(), 'minYieldMs > maxYieldMs', '登记原样可读');
    const enDesc = buildToolText('async_run', cleanConfig).description;
    assert.ok(enDesc.includes('Live config self-check failed') && enDesc.includes('minYieldMs > maxYieldMs'),
      '降级时 en 描述尾部必须带警示段与违例明细');
    // 回退来源两态并列（启动失败＝出厂默认值，运行中失败＝上一合法值）——
    // 缺任一半边即红，钉住警示段不回退为单一来源断言。
    assert.ok(enDesc.includes('factory defaults') && enDesc.includes('the last valid values'),
      'en 警示段两态来源并列：factory defaults ＋ the last valid values');
    for (const name of ['async_wait', 'async_agent', 'async_workflow', 'async_list_subagent_models']) {
      assert.ok(buildToolText(name, resolveConfig({ toolName: name })).description.includes('Live config self-check failed'),
        `${name} 的描述同样拼警示段（五个工具一律）`);
    }
    const zhConfig = resolveConfig({ toolName: 'async_run', agentLang: 'zh' });
    const zhDesc = buildToolText('async_run', zhConfig).description;
    assert.ok(zhDesc.includes('生效配置自检失败'),
      'zh 档警示段为中文');
    assert.ok(zhDesc.includes('出厂默认值') && zhDesc.includes('上一合法值'),
      'zh 警示段两态来源并列：出厂默认值 ＋ 上一合法值');

    clearDegraded();
    assert.ok(!buildToolText('async_run', cleanConfig).description.includes('Live config self-check failed'),
      '清空后警示段消失（自愈可见）');
  } finally {
    clearDegraded();
  }
});

// ── UI-SETTINGS-READOUT-01（设计 §9.1）：运行时设置状态通道与降级模式 ──────────
// 模块级状态（快照＋降级详情＋降级模式＋config 校验回调）在合跑单进程里会泄漏，
// 每个用例前后整份捕获／恢复（goal.test 的 TEST-CONFIG-ISOLATION-022 同款）。
async function readoutState() {
  const settings = await import('../lib/settings.js');
  const config = await import('../lib/config.js');
  return {
    capture: () => ({ settings: settings.captureSettingsSharedState(), validation: config.captureConfigValidationState() }),
    restore: (saved) => { settings.restoreSettingsSharedState(saved.settings); config.restoreConfigValidationState(saved.validation); },
    reset: () => { settings.clearSnapshot(); settings.clearDegraded(); config.setConfigValidationArmed(false); },
    settings, config
  };
}

test('RT-1（READOUT-01）：启动降级登记 startup；与基线等值重存保持；合法修复清空', async () => {
  const state = await readoutState();
  const { settings } = state;
  const saved = state.capture();
  state.reset();
  let wiring;
  try {
    assert.equal(typeof settings.readDegradedMode, 'function', 'readDegradedMode 必须导出（状态通道的模式来源）');
    const events = new Map();
    const ctx = {
      on: (name, cb) => { events.set(name, cb); return () => { events.delete(name); }; },
      logger: { warn: () => {} }
    };
    const live = { minWaitMs: 30000, defaultWaitMs: 20000, maxWaitMs: 600000 };
    wiring = settings.attachSnapshotSource(ctx, live);
    assert.equal(settings.readDegradedMode(), 'startup', '启动自检失败＝startup（不是运行中拒绝）');
    const factory = state.config.resolveConfig({});
    for (const key of state.config.SETTING_FIELD_KEYS) {
      assert.deepEqual(settings.readSnapshot()[key], factory[key], `降级快照必须逐键等于出厂值：${key}`);
    }
    assert.equal(settings.readSnapshot().minWaitMs, 20000, '出厂 minWaitMs＝20000');
    assert.notEqual(live.minWaitMs, 20000, '前置：持久值确实非法且不同于出厂值');
    assert.ok(settings.readDegraded(), '降级详情仍在（模式新增不改字符串契约）');

    // 与基线等值的重存：放行但仍抛错 → 保持 startup，不改写为 runtime。
    events.get('loader/volatile-update')();
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(settings.readDegradedMode(), 'startup', '启动降级中的重存不得把模式改写成 runtime');

    live.minWaitMs = 20000;
    events.get('loader/volatile-update')();
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(settings.readDegradedMode(), undefined, '合法修复后模式清空');
    assert.equal(settings.readSnapshot().minWaitMs, 20000, '快照跟随合法修复');
  } finally {
    wiring?.dispose();
    state.restore(saved);
  }
});

test('RT-2（READOUT-01）：internal/config 非法候选登记 runtime；启动降级中保持 startup', async () => {
  const state = await readoutState();
  const { settings } = state;
  const saved = state.capture();
  state.reset();
  let wiring;
  try {
    const events = new Map();
    const ctx = {
      on: (name, cb) => { events.set(name, cb); return () => { events.delete(name); }; },
      logger: { warn: () => {} }
    };
    const badLive = { minWaitMs: 30000, defaultWaitMs: 20000, maxWaitMs: 600000 };
    const ownFiber = { runtime: { name: 'dsh-async-tools' } };
    wiring = settings.attachSnapshotSource(ctx, badLive);
    assert.equal(settings.readDegradedMode(), 'startup');
    const illegal = { settings: { minWaitMs: 30000, defaultWaitMs: 20000, maxWaitMs: 600000 } };
    events.get('internal/config')(ownFiber, () => illegal);
    assert.equal(settings.readDegradedMode(), 'startup', '启动降级期间同一事件保持 startup');
    wiring.dispose();
    wiring = null;

    state.reset();
    const goodLive = { minWaitMs: 20000, defaultWaitMs: 20000, maxWaitMs: 600000 };
    wiring = settings.attachSnapshotSource(ctx, goodLive);
    assert.equal(settings.readDegradedMode(), undefined, '前置：合法首播无降级');
    events.get('internal/config')(ownFiber, () => illegal);
    assert.equal(settings.readDegradedMode(), 'runtime', '武装态运行中拒绝登记 runtime');
    events.get('loader/volatile-update')();
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(settings.readDegradedMode(), undefined, '下一次合法提交自愈（模式清空）');
  } finally {
    wiring?.dispose();
    state.restore(saved);
  }
});

test('RT-3（READOUT-01）：state() 形状、行级键不投影、深复制、Remote 标记与共享状态隔离', async (t) => {
  // 服务类静态继承 typert 协议（宿主锚）：离线形态经统一守卫自跳过。
  const stateModule = await loadOfflineSafe('../lib/settings-state.js');
  if (stateModule === undefined) { t.skip(HOST_SKIP_REASON); return; }
  const state = await readoutState();
  const { settings } = state;
  const saved = state.capture();
  state.reset();
  try {
    assert.equal(typeof stateModule.SettingsStateService, 'function', 'SettingsStateService 必须导出');
    settings.seedSnapshot(state.config.resolveConfig({
      toolName: 'async_agent',
      allowedAgentPresets: ['reviewer'],
      agentPreset: 'reviewer'
    }));
    settings.seedDegraded('minWaitMs > maxWaitMs', 'startup', [
      { key: 'minWaitMs', kind: 'conflict', raw: 999999, rawReadable: true,
        peers: ['maxWaitMs'], message: 'minWaitMs=999999 > maxWaitMs=250' },
      { key: null, kind: 'corrupt', raw: { toString: true }, rawReadable: false,
        message: 'settings must be an object, got object' }
    ]);
    const ctx = (await import('./_helpers.mjs')).fakeCtx().ctx;
    const service = new stateModule.SettingsStateService(ctx);
    const value = await service.state();
    assert.deepEqual(Object.keys(value).sort(), ['degraded', 'issues', 'settings'],
      '回执含 settings／degraded／issues 三键（fixLocations 只在启动降级非空）');
    assert.equal(Array.isArray(value.issues), true, 'issues 恒为数组');
    assert.equal(value.issues.length, 2, '结构化明细逐条投影');
    assert.deepEqual(value.issues[0].peers, ['maxWaitMs'], 'conflict 的 peers 保留');
    assert.equal(Object.prototype.hasOwnProperty.call(value.issues[1], 'raw'), false,
      'rawReadable=false 的条目省略 raw（不把不可读值当数据下发）');
    assert.equal(value.fixLocations, undefined, '非启动装配路径不带 fixLocations');
    assert.deepEqual(Object.keys(value.settings), state.config.SETTING_FIELD_KEYS,
      'settings 键集＝SETTING_FIELD_KEYS（按声明顺序）');
    for (const key of state.config.SETTING_FIELD_KEYS) {
      assert.deepEqual(value.settings[key], settings.readSnapshot()[key], `逐键投影：${key}`);
    }
    for (const rowKey of ['toolName', 'owningPreset', 'agentOptions', 'allowedAgentPresets', 'agentPreset']) {
      assert.equal(Object.prototype.hasOwnProperty.call(value.settings, rowKey), false, `不得投影行级键 ${rowKey}`);
    }
    assert.equal(value.degraded, 'startup');
    // 深复制：改回执不改模块快照。
    value.settings.boundPresets = ['tampered'];
    assert.notDeepEqual(settings.readSnapshot().boundPresets, ['tampered'], '回执必须是深复制');
    // 隔离：capture／restore 必须包含 degradedMode。
    const captured = settings.captureSettingsSharedState();
    assert.equal(captured.degradedMode, 'startup', 'captureSettingsSharedState 含 degradedMode');
    settings.clearDegraded();
    assert.equal(settings.readDegradedMode(), undefined);
    settings.restoreSettingsSharedState(captured);
    assert.equal(settings.readDegradedMode(), 'startup', 'restoreSettingsSharedState 恢复 degradedMode');
    // 快照缺席 → settings === null；模式仍可读。
    settings.clearSnapshot();
    const absent = await service.state();
    assert.equal(absent.settings, null, '快照缺席时 settings 为 null');
    assert.equal(absent.degraded, 'startup', '快照缺席不影响降级模式');
    // Remote 标记（网关端点可见）。
    const typert = await import('@deepseek-ai/dsh-typert-protocol');
    const markers = typert.remoteMethods(service);
    assert.ok(Array.isArray(markers) && markers.some((marker) => marker.method === 'state'),
      `state 带 Remote 标记（实际：${JSON.stringify(markers)}）`);
  } finally {
    state.restore(saved);
  }
});

test('RT-6（CFG-STARTUP-RECOVERY-022）：启动降级回执带 issues 与 fixLocations 实际路径（设计 §4.5/§5.8）', async (t) => {
  const stateModule = await loadOfflineSafe('../lib/settings-state.js');
  if (stateModule === undefined) { t.skip(HOST_SKIP_REASON); return; }
  const state = await readoutState();
  const { settings } = state;
  const { attachSnapshotSource, clearSnapshot, clearDegraded } = await import('../lib/settings.js');
  const saved = state.capture();
  state.reset();
  clearSnapshot();
  clearDegraded();
  try {
    const profilePatch = 'D:\\profiles\\dev\\cordis.patch.yml';
    const home = 'D:\\profiles\\dev\\home';
    const ctx = {
      on: () => () => {},
      logger: { warn: () => {} },
      get: (name) => (name === 'profileContext'
        ? { patchPath: profilePatch, home, cwd: 'D:\\work' }
        : undefined)
    };
    const wiring = attachSnapshotSource(ctx, { minWaitMs: 999999, maxWaitMs: 250 });
    try {
      assert.equal(wiring.degraded, true, '启动非法值转为降级（不抛）');
      const service = new stateModule.SettingsStateService((await import('./_helpers.mjs')).fakeCtx().ctx);
      const value = await service.state();
      assert.equal(value.degraded, 'startup');
      assert.ok(Array.isArray(value.issues) && value.issues.length > 0, 'issues 随启动降级下发');
      assert.ok(value.issues.some((issue) => issue.kind === 'conflict' && issue.key === 'minWaitMs'),
        '冲突明细带左字段键');
      assert.deepEqual(value.fixLocations, {
        profilePatch,
        homePatch: 'D:\\profiles\\dev\\home\\cordis.patch.yml'
      }, 'fixLocations 给 profile 补丁与同文件名的 home 补丁实际路径');
    } finally {
      wiring.dispose();
    }
  } finally {
    clearSnapshot();
    clearDegraded();
    state.restore(saved);
  }
});

test('RT-6b（CFG-STARTUP-RECOVERY-022）：cliPatches 解析与修复位置边界（覆写 process.argv；设计 §4.5/§5.8）', async () => {
  const state = await readoutState();
  const { settings } = state;
  const { resolve: resolvePath, sep } = await import('node:path');
  const { attachSnapshotSource, clearSnapshot, clearDegraded, readFixLocations } = await import('../lib/settings.js');
  const saved = state.capture();
  const realArgv = process.argv;
  state.reset();
  /** 以给定的 profileContext 与命令行启动降级一次，读回修复位置。 */
  const boot = async (profileContext, argv) => {
    clearSnapshot();
    clearDegraded();
    process.argv = argv;
    const ctx = {
      on: () => () => {},
      logger: { warn: () => {} },
      get: (name) => (name === 'profileContext' ? profileContext : undefined)
    };
    const wiring = attachSnapshotSource(ctx, { pollIntervalMs: -5 });
    const out = readFixLocations();
    wiring.dispose();
    return out;
  };
  try {
    const cwd = `C:${sep}work`;
    const base = { patchPath: `P${sep}cordis.patch.yml`, home: 'H', cwd, overlays: [] };
    // 两种写法各一、可重复；绝对路径原样、相对路径按宿主 cwd 解析。
    assert.deepEqual(await boot(base, [
      'node', 'dsh.js', 'web', '--patch', 'a.yml', '--patch=C:\\abs\\b.yml', '--patch', './sub/c.yml'
    ]), {
      profilePatch: `P${sep}cordis.patch.yml`,
      homePatch: `H${sep}cordis.patch.yml`,
      cliPatches: [resolvePath(cwd, 'a.yml'), 'C:\\abs\\b.yml', resolvePath(cwd, './sub/c.yml')]
    }, '--patch <path> 与 --patch=<path> 都收，相对路径按 cwd 解析');
    // `--patch` 后随另一选项：选项不当路径、也不吞掉——其后的 `--patch d.yml` 照收。
    assert.deepEqual((await boot(base, ['dsh', '--profile', 'x', '--patch', '--dump-config', '--patch', 'd.yml'])).cliPatches,
      [resolvePath(cwd, 'd.yml')], '--patch 后随另一选项时不把选项当路径');
    // 空值、`--` 之后的透传参数、末尾无值的 `--patch`：都不算路径。
    assert.deepEqual(await boot(base, ['dsh', '--patch=', '--patch', '', '--patch']), {
      profilePatch: `P${sep}cordis.patch.yml`, homePatch: `H${sep}cordis.patch.yml`
    }, '空值与无值的 --patch 缺席');
    assert.deepEqual(await boot(base, ['dsh', '--', '--patch', 'e.yml']), {
      profilePatch: `P${sep}cordis.patch.yml`, homePatch: `H${sep}cordis.patch.yml`
    }, '-- 之后的参数是透传给应用的，不扫描');
    // 无 cwd 的相对路径不猜；`overlays` 只带解析后的补丁内容、不带路径，不据此编造。
    assert.deepEqual(await boot({ ...base, cwd: undefined }, ['dsh', '--patch', 'rel.yml']), {
      profilePatch: `P${sep}cordis.patch.yml`, homePatch: `H${sep}cordis.patch.yml`
    }, '无 cwd 的相对路径缺席');
    assert.deepEqual(await boot({ ...base, overlays: [{ insert: [] }] }, ['dsh']), {
      profilePatch: `P${sep}cordis.patch.yml`, homePatch: `H${sep}cordis.patch.yml`
    }, 'overlays 在场但没有 --patch 路径时不给 cliPatches');
    // `patchPath` 缺席：profile 补丁取 dir 拼补丁文件名，HOME 补丁不因此丢。
    assert.deepEqual(await boot({ dir: `D:${sep}prof`, home: 'H', cwd, overlays: [] }, ['dsh']), {
      profilePatch: `D:${sep}prof${sep}cordis.patch.yml`,
      homePatch: `H${sep}cordis.patch.yml`
    }, 'patchPath 缺席时按宿主常量拼文件名');
    // profileContext 整体缺席（不是 profile 启动）：三项都不给，不猜。
    assert.deepEqual(await boot(undefined, ['dsh', '--patch', 'a.yml']), {},
      'profileContext 缺席时不给任何修复位置');
  } finally {
    process.argv = realArgv;
    clearSnapshot();
    clearDegraded();
    state.restore(saved);
  }
});

test('RT-7（CFG-STARTUP-RECOVERY-022 §8.1 B1 直调形）：两坏一好整份回退——降级期合法自定义也按出厂值，修复后整份恢复', async () => {
  const state = await readoutState();
  const { settings, config } = state;
  const { readDegradedIssues } = await import('../lib/settings.js');
  const saved = state.capture();
  state.reset();
  let wiring;
  try {
    const events = new Map();
    const ctx = { on: (name, cb) => { events.set(name, cb); return () => events.delete(name); }, logger: { warn: () => {} } };
    // pollIntervalMs 越界（坏）；maxResultChars 是用户的合法自定义值（好）。
    const live = { pollIntervalMs: -5, maxResultChars: 50000 };
    wiring = settings.attachSnapshotSource(ctx, live);
    assert.equal(wiring.degraded, true, '启动自检失败转降级');
    const factory = config.resolveSettingsValue({});
    assert.deepEqual(settings.readSnapshot(), factory, '回退是整份出厂值——合法自定义值在降级期不保留（逐字段回退会留下 50000）');
    assert.equal(settings.readSnapshot().maxResultChars, 12000, '降级期 maxResultChars 按出厂值运行');
    assert.deepEqual(readDegradedIssues().map((issue) => [issue.key, issue.kind, issue.raw]),
      [['pollIntervalMs', 'range', -5]], '明细恰一条：合法自定义值不成条');
    // 修复：只把坏值改合法——整份持久值恢复生效，合法自定义值一起回来。
    live.pollIntervalMs = 500;
    events.get('loader/volatile-update')();
    await Promise.resolve();
    assert.equal(settings.readDegradedMode(), undefined, '合法修复后模式清空');
    assert.equal(settings.readSnapshot().pollIntervalMs, 500, '快照按修复值运行');
    assert.equal(settings.readSnapshot().maxResultChars, 50000, '合法自定义值随整份恢复（不是只恢复被修的键）');
  } finally {
    wiring?.dispose();
    state.restore(saved);
  }
});

test('RT-4（READOUT-01）：启动降级 → 与基线等值重存仍 startup → 合法修复清空', async () => {
  const state = await readoutState();
  const { settings } = state;
  const saved = state.capture();
  state.reset();
  let wiring;
  try {
    const events = new Map();
    const ctx = { on: (name, cb) => { events.set(name, cb); return () => events.delete(name); }, logger: { warn: () => {} } };
    const live = { minWaitMs: 30000, defaultWaitMs: 20000, maxWaitMs: 600000 };
    wiring = settings.attachSnapshotSource(ctx, live);
    assert.equal(settings.readDegradedMode(), 'startup');
    events.get('loader/volatile-update')();
    await Promise.resolve();
    assert.equal(settings.readDegradedMode(), 'startup', '回调三形中与基线等值的重存放行但不改模式');
    live.minWaitMs = 20000;
    events.get('loader/volatile-update')();
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(settings.readDegradedMode(), undefined, '合法修复后模式复位');
  } finally {
    wiring?.dispose();
    state.restore(saved);
  }
});

test('RT-5（READOUT-01 返修）：仅宿主行等值合法提交经 internal/config 成功路径清 runtime 降级；工具行解析与降级基线重放不清，非法提交仍保留，startup 不受影响', async (t) => {
  // 缺陷：运行中拒绝只在 internal/config 失败分支登记 runtime；等值合法写回
  // 与现值深度相等，loader `_commitVolatile` 不刷新 refs、不发
  // `loader/volatile-update`（rc.5 loader 静态核读），旧清降级点因此不可达。
  // 修后：internal/config 候选自检成功、回调武装且候选是**宿主行**（不带
  // `toolName`）时才清降级并通知刷新；工具行同样装载本模块，其 resolve 不是
  // 设置提交，不得冒充合法修复；降级回调对基线等值重放放行，但未重新武装时
  // 那不是修复。startup 降级保留（其修复仍走合法提交生效路径）。
  const stateModule = await loadOfflineSafe('../lib/settings-state.js');
  if (stateModule === undefined) { t.skip(HOST_SKIP_REASON); return; }
  const state = await readoutState();
  const { settings } = state;
  const bus = await import('../lib/refresh-bus.js');
  const saved = state.capture();
  state.reset();
  let wiring;
  let offBus;
  try {
    const events = new Map();
    const ctx = {
      on: (name, cb) => { events.set(name, cb); return () => { events.delete(name); }; },
      logger: { warn: () => {} }
    };
    const ownFiber = { runtime: { name: 'dsh-async-tools' } };
    const goodLive = { minWaitMs: 20000, defaultWaitMs: 20000, maxWaitMs: 600000 };
    const illegal = { settings: { minWaitMs: 30000, defaultWaitMs: 20000, maxWaitMs: 600000 } };
    const equalValue = { settings: { minWaitMs: 20000, defaultWaitMs: 20000, maxWaitMs: 600000 } };
    wiring = settings.attachSnapshotSource(ctx, goodLive);
    assert.equal(settings.readDegradedMode(), undefined, '前置：合法首播无降级');

    events.get('internal/config')(ownFiber, () => illegal);
    assert.equal(settings.readDegradedMode(), 'runtime', '运行中非法提交登记 runtime');
    const service = new stateModule.SettingsStateService((await import('./_helpers.mjs')).fakeCtx().ctx);
    assert.equal((await service.state()).degraded, 'runtime', '前置：RPC 也报 runtime');
    events.get('internal/config')(ownFiber, () => illegal);
    assert.equal(settings.readDegradedMode(), 'runtime', '再次非法提交仍保留 runtime（不清反例）');
    // 清掉前两次非法登记遗留的异步描述刷新，通知计数从下一次成功清除起算。
    const settle = () => new Promise((resolve) => setImmediate(resolve));
    await settle();

    let notifications = 0;
    offBus = bus.onSettingsChanged(() => { notifications += 1; });
    // 反例①：工具行合法 resolve 不是设置提交——候选带 `toolName`，即使自检
    // 通过且回调仍武装，也不得清宿主行的 runtime 降级、不得发描述刷新。
    events.get('internal/config')(ownFiber, () => ({
      toolName: 'async_run',
      settings: { minWaitMs: 20000, defaultWaitMs: 20000, maxWaitMs: 600000 }
    }));
    assert.equal(settings.readDegradedMode(), 'runtime',
      '工具行合法 resolve 不清宿主行 runtime 降级（候选带 toolName）');
    assert.equal((await service.state()).degraded, 'runtime', '工具行解析后 RPC 仍报 runtime');
    await settle();
    assert.equal(notifications, 0, '工具行解析不冒充合法修复，零描述刷新');

    events.get('internal/config')(ownFiber, () => equalValue);
    await settle();
    assert.equal(settings.readDegradedMode(), undefined,
      '等值合法提交（无 volatile-update）后 readDegradedMode() 为 undefined');
    assert.equal(settings.readDegraded(), undefined, '降级详情一并清空（描述警示段退场）');
    assert.equal((await service.state()).degraded, 'none', 'RPC 返回 degraded:none（客户端重读得到无降级）');
    assert.equal(notifications, 1, '清降级时发一次描述刷新通知（与 seedDegraded 对称）');

    events.get('internal/config')(ownFiber, () => ({
      settings: { minWaitMs: 20000, defaultWaitMs: 5000, maxWaitMs: 600000 }
    }));
    assert.equal(settings.readDegradedMode(), 'runtime', '后续非法提交重新登记 runtime（清降级不吞失败）');
    await settle();
    notifications = 0;

    // 反例②：降级回调下与基线等值重放虽能通过 resolve，但不是合法修复——
    // 未武装时不得清 runtime 降级（否则后续非法值可借旧基线继续通过）。
    state.config.setConfigValidationDegraded(state.config.resolveSettingsValue(equalValue));
    events.get('internal/config')(ownFiber, () => equalValue);
    assert.equal(settings.readDegradedMode(), 'runtime',
      '降级回调下的基线等值重放不清 runtime 降级（未重新武装）');
    await settle();
    assert.equal(notifications, 0, '基线等值重放不触发描述刷新（没有自愈发生）');
    state.config.setConfigValidationArmed(true);
    offBus();
    offBus = undefined;

    wiring.dispose();
    wiring = null;
    state.reset();
    const badLive = { minWaitMs: 30000, defaultWaitMs: 20000, maxWaitMs: 600000 };
    wiring = settings.attachSnapshotSource(ctx, badLive);
    assert.equal(settings.readDegradedMode(), 'startup', '前置：首播自检失败登记 startup');
    events.get('internal/config')(ownFiber, () => equalValue);
    assert.equal(settings.readDegradedMode(), 'startup',
      'internal/config 成功路径只清 runtime——startup 降级保留');
  } finally {
    offBus?.();
    wiring?.dispose();
    state.restore(saved);
  }
});

test('T14：lib/ 的裸包 import 清单 ⊆ package.json 的 deps∪peers——漏声明即红', async () => {
  // 为什么需要：`@deepseek-ai/dsh-shell-env` 若被从 peerDependencies 删掉，
  // 依据句会写成"零服务消费"，而实际上 lib/jobs.js 一直在调 ctx.shellEnv.collect
  // （服务消费）。inject/服务访问是动态的，静态扫描管不到；但**直接 import** 是静态
  // 可判的——任何 lib/ 里 import 了却没进 deps∪peers 的包，代际核查就覆盖
  // 不到它。本断言守这一半；服务消费半边由 peer 依据表人工核（表内
  // 每行注明性质与行号）。
  const pkg = JSON.parse(readFileSync(fileURLToPath(new URL('../package.json', import.meta.url)), 'utf8'));
  const declared = new Set([
    ...Object.keys(pkg.dependencies ?? {}),
    ...Object.keys(pkg.peerDependencies ?? {})
  ]);
  assert.ok(declared.has('@deepseek-ai/dsh-shell-env'),
    'T14 的回归锚：dsh-shell-env（ctx.shellEnv.collect 的提供包）必须在 peerDependencies');

  const imported = new Set();
  for (const name of readdirSync(LIB_DIR)) {
    if (!name.endsWith('.js')) continue;
    const source = readFileSync(`${LIB_DIR}${name}`, 'utf8');
    for (const match of source.matchAll(/from\s+['"]([^'"]+)['"]/g)) {
      const specifier = match[1];
      // 只管裸包说明符：相对路径与 node: 内建不算。
      if (specifier.startsWith('.') || specifier.startsWith('node:') || specifier.startsWith('/')) continue;
      const pkgName = specifier.startsWith('@')
        ? specifier.split('/').slice(0, 2).join('/')
        : specifier.split('/')[0];
      imported.add(pkgName);
    }
  }
  const undeclared = [...imported].filter((name) => !declared.has(name));
  assert.deepEqual(undeclared, [],
    `lib/ import 了未声明的包（R15 代际核查覆盖不到）：${undeclared.join(', ')}`);
});

test('T15（R38；R44 换钉）：十个 dsh* peer 共用同一支持集合——集合外宿主拒载；cordis/timer 随宿主树升窗；本包 version 随核心版本', async () => {
  // 为什么需要：peer 校验只看 @deepseek-ai/dsh 与 dsh-* 前缀，支持集合让
  // 「集合内任一宿主可装、集合外拒载」为本包工作。任一条漏改或写成不同集合，
  // 在集合外宿主上就是中间态（failed to import / skipping profile bundle）——
  // 本用例把「漏改」在仓库里就地打红，不用等真机。新增 rc 时先扩集合，本用例
  // 与支持集合一起红，强迫整表同步换代。version 断言：
  // 把「tag 已打而 version 漏改」拦在 tag 之前，不再只靠切换穿指读回退。
  const pkg = JSON.parse(readFileSync(fileURLToPath(new URL('../package.json', import.meta.url)), 'utf8'));
  // 这里的期望串是**测试侧的需求固定副本**：按需求 §7.3 固定预期支持集合，用来发现
  // 包清单被悄悄改写（声明漂移）。测试期望作为需求副本，与包清单的 peer 原文并存是合理的；
  // 运行期判据（准入、junction、安装说明）一律从包清单取集合。集合变化时本用例变红，
  // 提示同步需求、版本与文档。0.2.2 适配线五成员（rc.1–rc.5 同包，设计 §7.4.6）：
  // rc.4／rc.5 的证据复用按分包哈希划定（设计 §7.4.10），peer 原文仍五成员逐字同串。
  // Token 停用轮（TOKEN-STOP-01）新增 @deepseek-ai/dsh-scope（代内标记行的
  // scopeOf/scopeParentOf）为第十条 dsh peer，同一支持集合（五树实核同 rc 在场）。
  const SUPPORT = '0.2.2-rc.1 || 0.2.2-rc.2 || 0.2.2-rc.3 || 0.2.2-rc.4 || 0.2.2-rc.5';
  const expected = {
    '@deepseek-ai/cordis': '~4.1.0',
    '@deepseek-ai/cordis-plugin-timer': '~1.2.0',
    '@deepseek-ai/dsh': SUPPORT,
    '@deepseek-ai/dsh-jobs': SUPPORT,
    '@deepseek-ai/dsh-llm': SUPPORT,
    '@deepseek-ai/dsh-sandbox': SUPPORT,
    '@deepseek-ai/dsh-scope': SUPPORT,
    '@deepseek-ai/dsh-shell': SUPPORT,
    '@deepseek-ai/dsh-shell-env': SUPPORT,
    '@deepseek-ai/dsh-subagent': SUPPORT,
    '@deepseek-ai/dsh-typert-protocol': SUPPORT,
    '@deepseek-ai/dsh-tools': SUPPORT
  };
  assert.deepEqual(pkg.peerDependencies, expected,
    `peerDependencies 必须与需求 §7.3 兼容基准逐键逐值一致（实际：${JSON.stringify(pkg.peerDependencies)}）`);
  assert.deepEqual(pkg.peerDependenciesMeta,
    Object.fromEntries(Object.keys(expected).map((name) => [name, { optional: true }])),
    '12 条 peer 必须全部标记 optional:true 且键集与 peerDependencies 完全一致——防止开启自动补齐（autoInstallPeers:true）的 profile 安装补装宿主依赖树；宿主准入不读该键，集合外拒载不受影响');
  assert.equal(pkg.engines?.dsh, undefined,
    '不得声明 engines.dsh——宿主在场时它会顶替十条 peer 单独决定，支持集合因此失效');
  assert.equal(pkg.dependencies?.['@deepseek-ai/schemastery'], '~3.19.0',
    'schemastery 叶子依赖形态不变（~ 窗随宿主树）');
  // 需求 §7.3.1：稳定形态为 `<核心>+dsh.<兼容线>`，alpha 形态为 `<核心>-alpha.N+dsh.<兼容线>`
  // （构建元数据不算预发布）。判形用锚定正则，不放宽成「任意版本」：核心号与
  // 兼容线元数据逐字固定，预发布标识只认 alpha.N（N≥1）；漏元数据、错核心、
  // 错兼容线、beta/rc 标识、alpha.0、多余后缀都必须红。本轮核心号随支持集合
  // 扩充递增至 0.2.12（需求 §7.3.1 修订）。
  const versionOk = (v) => /^0\.2\.12(?:-alpha\.[1-9]\d*)?\+dsh\.0\.2\.2$/.test(v);
  assert.ok(versionOk(pkg.version),
    `本包 version 必须按需求 §7.3.1 带构建元数据全标识（核心 0.2.12 + 兼容线 dsh.0.2.2，稳定或 alpha.N 形态；实际：${pkg.version}）——漏元数据会让用户失去兼容信息`);
  assert.ok(versionOk('0.2.12+dsh.0.2.2') && versionOk('0.2.12-alpha.3+dsh.0.2.2'),
    '合法稳定形态与合法 alpha 形态都必须被接受——判形不得只认其中一种');
  for (const bad of [
    '0.2.12', '0.2.12-alpha.2', '0.2.12+dsh.0.2.2-rc.1', '0.2.12+dsh.0.2.1-rc',
    '0.2.11-alpha.2+dsh.0.2.2', '0.2.12-beta.1+dsh.0.2.2', '0.2.12-rc.1+dsh.0.2.2',
    '0.2.12-alpha+dsh.0.2.2', '0.2.12-alpha.0+dsh.0.2.2', '0.2.13-alpha.2+dsh.0.2.2',
    'x0.2.12-alpha.2+dsh.0.2.2'
  ]) {
    assert.ok(!versionOk(bad), `错误版本形态必须被拒绝：${bad}`);
  }
});

test('T21：refreshToolDescriptions 递归同步嵌套参数说明——en→zh→en 各层同步、结构／枚举／对象身份不变', async (t) => {
  // 语言切换只改一级 description 时，meta.properties.*、phases.items.* 等嵌套层
  // 会滞留在旧语言（FUNC-NESTED-DESCRIPTION-REFRESH）。用真 defineTool 固化的
  // 借用 schema 驱动导出的 refreshToolDescriptions（其存在意义即让这条链可直测，
  // 见 lib/index.js 导出注释），断言 en→zh→en 全层同步且就地改写不换对象。
  const host = await loadHost();
  const Context = await loadCordis();
  if (host === undefined || Context === undefined) {
    t.skip(HOST_SKIP_REASON);
    return;
  }
  const workflowModule = await loadOfflineSafe('../lib/workflow.js');
  const waitModule = await loadOfflineSafe('../lib/wait.js');
  if (workflowModule === undefined || waitModule === undefined) {
    t.skip(HOST_SKIP_REASON);
    return;
  }
  const { refreshToolDescriptions } = host;
  const { resolveConfig } = await import('../lib/config.js');
  const CJK = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;
  const mk = makeContext(Context);

  // ① async_workflow：一级（script/meta）＋meta.properties（name/phases…）＋
  // phases.items.properties（title/…）三层嵌套。
  const en = resolveConfig({ toolName: 'async_workflow' });
  const zh = resolveConfig({ toolName: 'async_workflow', agentLang: 'zh' });
  const wf = workflowModule.createWorkflowTool(mk.ctx, en);
  const meta = wf.parameters.properties.meta;
  const phases = meta.properties.phases;
  const phaseItem = phases.items;
  const nodes = {
    script: wf.parameters.properties.script,
    meta,
    metaName: meta.properties.name,
    metaDescription: meta.properties.description,
    metaWhenToUse: meta.properties.whenToUse,
    phases,
    phaseTitle: phaseItem.properties.title,
    phaseDetail: phaseItem.properties.detail,
    phaseModel: phaseItem.properties.model
  };
  const enTexts = new Map(Object.entries(nodes).map(([key, node]) => [key, node.description]));
  for (const [key, text] of enTexts) {
    assert.ok(typeof text === 'string' && text.length > 0, `前置：${key} 有描述`);
    assert.ok(!CJK.test(text), `前置：${key} 构造档为 en（无 CJK）`);
  }
  const keysBefore = JSON.stringify([
    Object.keys(wf.parameters.properties),
    Object.keys(meta.properties),
    Object.keys(phaseItem.properties)
  ]);
  refreshToolDescriptions(wf, zh);
  for (const [key, node] of Object.entries(nodes)) {
    assert.ok(CJK.test(node.description), `zh 刷新后 ${key} 的嵌套描述同步换 zh`);
    assert.notEqual(node.description, enTexts.get(key), `${key} 的 zh 文案与 en 不同（真换语言）`);
  }
  // 就地改写：schema 根、各层节点与 items 的对象身份一律不变（工具表按引用借用）。
  assert.equal(wf.parameters.properties.meta, meta, 'meta 节点身份不变');
  assert.equal(meta.properties.phases, phases, 'phases 节点身份不变');
  assert.equal(phases.items, phaseItem, 'phases.items 节点身份不变');
  assert.equal(phaseItem.properties.title, nodes.phaseTitle, '叶子节点身份不变');
  assert.equal(JSON.stringify([
    Object.keys(wf.parameters.properties),
    Object.keys(meta.properties),
    Object.keys(phaseItem.properties)
  ]), keysBefore, '各层参数键集不变（增删只由条件键逻辑负责）');
  refreshToolDescriptions(wf, en);
  for (const [key, node] of Object.entries(nodes)) {
    assert.equal(node.description, enTexts.get(key), `回切 en 后 ${key} 恢复原描述`);
  }

  // ② async_wait：items 嵌套（targets.items.properties.*）同步且枚举／required
  // 不被改写——同步只动 description。
  const waiter = waitModule.createWaitTool(mk.ctx, en);
  const targets = waiter.parameters.properties.targets;
  const kind = targets.items.properties.kind;
  const targetId = targets.items.properties.id;
  const enumBefore = [...kind.enum];
  const requiredBefore = structuredClone(targets.items.required);
  const idEn = targetId.description;
  assert.ok(Array.isArray(enumBefore) && enumBefore.includes('job'), '前置：kind 枚举在构造档固化');
  refreshToolDescriptions(waiter, zh);
  assert.equal(waiter.parameters.properties.targets, targets, 'targets 节点身份不变');
  assert.ok(CJK.test(targetId.description), 'targets.items.properties.id 的描述换 zh（修前只换一级）');
  assert.ok(CJK.test(targets.description), 'targets 一级描述照常换 zh（既有行为不回归）');
  assert.deepEqual(kind.enum, enumBefore, '枚举值不被改写');
  assert.deepEqual(targets.items.properties, { kind, id: targetId }, 'items.properties 子节点集合不变');
  assert.strictEqual(targets.items.properties.kind, kind, 'kind 子节点引用不变');
  assert.strictEqual(targets.items.properties.id, targetId, 'id 子节点引用不变');
  assert.deepEqual(targets.items.required, requiredBefore, '中文刷新不改 required');
  refreshToolDescriptions(waiter, en);
  assert.equal(targetId.description, idEn, '回切 en 恢复原描述');
  assert.deepEqual(kind.enum, enumBefore, '枚举在回切后仍不变');
  assert.strictEqual(targets.items.properties.kind, kind, '回切后 kind 子节点引用不变');
  assert.strictEqual(targets.items.properties.id, targetId, '回切后 id 子节点引用不变');
  assert.deepEqual(targets.items.required, requiredBefore, '回切后 required 不变');
});

test('WAIT-F04：设置链三处 logger.warn 的 detail 经 escapeLogValue 单行化——多行 detail 不伪造日志行（jobs 注册拒绝出口已修，既有判据在 test/jobs.test.mjs「async_run（WAIT-F04）」锚，随回归同跑）', async () => {
  // 修前红：启动降级／快照刷新失败／提交自检失败三处 warn 原样插值 detail——
  // 注入含 CR/LF/TAB 的自检失败原文即可把一条告警拆成多行（伪造操作者视野的
  // 日志行）。修后：detail 一律经 escapeLogValue（lib/output.js 同款，jobs 注册
  // 拒绝出口 L690-691 为成例），一条告警恰一行。
  const { attachSnapshotSource, clearSnapshot, clearDegraded } = await import('../lib/settings.js');
  clearSnapshot();
  clearDegraded();
  const warns = [];
  const mkCtx = () => {
    const listeners = new Map();
    return {
      listeners,
      ctx: {
        on: (name, cb) => { listeners.set(name, cb); return () => { listeners.delete(name); }; },
        logger: { warn: (message) => warns.push(String(message)) }
      }
    };
  };

  // ① 启动降级：首播自检抛多行错。getter「抛一次」注入——catch 路径的降级基线
  // 解析（resolveSettingsValue）随后读同一 getter 必须拿到合法值，否则接线自身
  // 抛错、根本到不了 warn。
  {
    const boom = { mode: 'armed' };
    const badLive = {
      get minWaitMs() {
        if (boom.mode === 'armed') { boom.mode = 'spent'; throw new Error('cross check line1\r\nline2\ttabbed'); }
        return 250;
      },
      maxWaitMs: 600000
    };
    const { ctx, listeners } = mkCtx();
    const wiring = attachSnapshotSource(ctx, badLive);
    assert.equal(wiring.degraded, true, '前置：首播降级成立');
    assert.ok(warns.some((line) => line.includes('宿主行配置自检失败')), '前置：降级 warn 在场');
    wiring.dispose();
  }

  // ② 快照刷新失败：合法首播后 volatile 提交再抛多行错（同款「抛一次」getter）。
  {
    const boom = { mode: 'idle' };
    const live = {
      get minWaitMs() {
        if (boom.mode === 'armed') { boom.mode = 'spent'; throw new Error('volatile line1\r\nline2\ttabbed'); }
        return 250;
      },
      maxResultChars: 30000,
      maxWaitMs: 600000
    };
    const { ctx, listeners } = mkCtx();
    const wiring = attachSnapshotSource(ctx, live);
    boom.mode = 'armed';
    listeners.get('loader/volatile-update')();
    assert.ok(warns.some((line) => line.includes('volatile 提交后配置自检失败')), '前置：刷新失败 warn 在场');
    wiring.dispose();
  }

  // ③ 提交自检失败：internal/config waterfall 上本包行候选自检抛多行错
  //（候选 toolName 先行通过归属甄别，minWaitMs getter 在 snapshotFromConfig 的
  // 物化展开中抛错；本路径不做降级基线二次解析，getter 每次都抛）。
  {
    const { ctx, listeners } = mkCtx();
    const wiring = attachSnapshotSource(ctx, { minWaitMs: 250, maxWaitMs: 600000 });
    const candidate = {
      toolName: 'async_run',
      get minWaitMs() { throw new Error('recent commit line1\r\nline2\ttabbed'); }
    };
    const fiber = { runtime: { name: 'dsh-async-tools' } };
    assert.doesNotThrow(() => { listeners.get('internal/config')(fiber, () => candidate); },
      '自检失败只登记不抛（waterfall 始终放行）');
    assert.ok(warns.some((line) => line.includes('最近提交的原始值自检失败')), '前置：提交自检 warn 在场');
    wiring.dispose();
  }

  // 判据：三处 warn 每条恰一行（无原始 CR/LF/TAB），换行以字面 \r\n 在场。
  assert.ok(warns.length >= 3, `前置：三处告警都已触发（实测 ${String(warns.length)} 条）`);
  for (const line of warns) {
    assert.ok(!/[\r\n\t]/.test(line),
      `WAIT-F04：logger.warn 每条单行——多行 detail 的 CR/LF/TAB 必须转义（实测：${JSON.stringify(line.slice(0, 120))}）`);
  }
  assert.ok(warns.some((line) => line.includes('line1\\r\\nline2\\ttabbed')),
    '转义后字面 \\r\\n／\\t 在场（escapeLogValue 同款口径）');
  clearSnapshot();
  clearDegraded();
});


