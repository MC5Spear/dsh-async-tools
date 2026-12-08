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

/** `lib/` 目录的绝对路径。 */
const LIB_DIR = fileURLToPath(new URL('../lib/', import.meta.url));

/** cordis 的 `FiberState.ACTIVE`（`@deepseek-ai/cordis` 4.0.5，`lib/types/fiber.d.ts:67-74` 的 const enum，ACTIVE = 2）。 */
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
 * - `profileContext`：安装锚（async_goal 的官方模块装载，需求 §3.5）。缺席
 *   ＝非 profile 启动形态，目标继续按「官方运行时不可证」保守不合资格——
 *   工具行其余行为完全不受影响，写进 inject 会把该形态升级成整行不激活。
 *
 * - `agentPresets`：预设组合目录（async_goal 的组合交叉印证，设计 §3.7.1）。
 *   缺席＝无法交叉印证 → 保守不合资格；与 profileContext 同理可选。
 *
 * - `configEditor`：profile 文档哨兵取 `documentPath`（`lib/settings.js` 的
 *   `startDocumentSentinel`——双进程宿主上「用户已提交翻转」在本侧最早的
 *   信号源，见该函数头注）。缺席＝哨兵缺席，候选/活值/快照各层口径照常，
 *   失效安全方向不变；写进 inject 会把宿主行耦合到编辑器装载序。
 *
 * （`settings` 不在此列：`lib/` 已无 `ctx.get` 调用点。）
 *
 * 除这些以外的任何名字都说明作者要么该写进 `inject`、要么该解释为什么可选——两种情况都要求人来看一眼。
 */
// Gateway, access and Typert are only required by the optional ask feature.
const OPTIONAL_SERVICE_READS = new Set(['approval', 'sandboxPolicy', 'workflowEngine', 'subagentModelSelection', 'llm', 'sessions', 'systemPrompt', 'profileContext', 'agentPresets', 'configEditor', 'typertGateway', 'remoteAccess', 'typert']);

/** cordis 自带的上下文成员：不是服务，不需要（也不能）写进 `inject`。
 * （`fiber`／`events`／`registry` 由 async_goal 接线行使用——fiber 是当前
 * fiber 引用、events 是根事件枢纽（监听者清单枚举）、registry 是插件注册
 * 表；三者与 effect／on 同级，是 cordis 上下文的原生成员。） */
const BUILTIN_CTX_MEMBERS = new Set(['effect', 'on', 'emit', 'get', 'logger', 'inject', 'fiber', 'events', 'registry']);

/**
 * 构造最小 cordis 上下文：注册假服务，并记录工具注册。
 * @param {Function} Context - 真 cordis 的 `Context`。
 * @param {object|null} [jobsService] - 行 `jobs` 服务覆写（FD-EVT 用——注入
 *   事件枢纽在场等特殊形态）；缺省用挂载级最小假件（无 events＝降级形态）。
 * @returns {object} 上下文与探针。
 */
function makeContext(Context, jobsService = null) {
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
  ctx.provide('jobs', jobsService ?? {
    start: () => 'async-command-1',
    get: () => ({ status: 'running' }),
    read: () => ({ text: '' }),
    wait: async () => ({ status: 'running' }),
    kill: () => 'requested'
  });
  ctx.provide('shell', {
    resolve: (request) => request,
    start: () => { throw new Error('接线测试不该启动进程'); }
  });
  ctx.provide('shellEnv', { collect: () => Object.freeze({ DSH_HOME: 'x' }) });
  ctx.provide('subagents', { listChildren: async () => [], interrupt: () => {}, getProvider: () => undefined });
  ctx.provide('timer', { timeout: () => () => {}, interval: () => () => {} });
  // 模型选择的第七服务：挂载级假件只需"无记录"初值形态（list-models 的原生
  // 目标口径读取它；async_agent 行不再注册投影——实时口径，设计 §3.3）。
  // 投影 fold 行为由 test/agent-policy.test.mjs 专测。
  ctx.provide('sessionProjections', { stateOf: () => null });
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
 * 才执行 `apply`（`@deepseek-ai/cordis` 4.0.5 `lib/index.js:1349-1358` 的
 * `_reload` 链），因此推有限的微任务轮次就够，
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
      // These two direct members are read only by ask Remote methods in a
      // Gateway-created invocation. The official Gateway injects remoteAccess
      // and provides invocation; neither is a prerequisite of the plugin row.
      if (source.name === 'ask-takeover.js' && (member === 'invocation' || member === 'remoteAccess')) continue;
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

test('T3：inject 恰为九项服务；apply 按 config.toolName 注册工具；卸载后注销', async (t) => {
  const host = await loadHost();
  if (host === undefined || Context === undefined) {
    t.skip(HOST_SKIP_REASON);
    return;
  }

  assert.deepEqual(
    host.inject,
    ['tools', 'jobs', 'shell', 'shellEnv', 'subagents', 'timer', 'sessionProjections', 'agents', 'workingDirectory'],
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
  // ——独立盲审风险点③的对策：遮蔽段静态复制宿主文案，宿主改版不会自动跟进）。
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
  assert.ok(/minWaitMs(=\d+)? > maxWaitMs(=\d+)?/.test(String(readDegraded())), '首播降级同样登记（模型可见侧；detail 带日志前缀原文；两态错误文本——裸名或带值——都必须命中）');
  assert.equal(readSnapshot().minWaitMs, 20000, '降级快照 = 出厂默认（minWaitMs）');
  assert.equal(readSnapshot().maxResultChars, 12000, '降级快照 = 出厂默认（maxResultChars）');
  assert.ok(degradeEvents.some((message) => /宿主行配置自检失败/.test(String(message)) && /按出厂默认运行/.test(String(message))),
    '必须 warn 说明"忽略了什么、正在按什么运行"');
  assert.ok(stderrChunks.some((line) => line.includes('宿主行忽略持久化的非法设置') && /minWaitMs(=\d+)? > maxWaitMs(=\d+)?/.test(line)),
    'stderr 通告行必须真的写出去且带上违例明细（进程外唯一出口；两态错误文本都算命中）');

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
  assert.match(String(readDegraded()), /minWaitMs(=\d+)? > maxWaitMs(=\d+)?/,
    '刷新失败必须登记降级（模型可见侧随描述警示段出现；武装/容忍两态文案都认）');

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

test('RT-1（READOUT-01·设计 §9.1）：启动降级登记 startup——运行时快照为出厂默认、模式可读；基线等值重存不改模式，合法修复清除', async (t) => {
  const settings = await loadOfflineSafe('../lib/settings.js');
  const config = await loadOfflineSafe('../lib/config.js');
  if (settings === undefined || config === undefined) { t.skip(HOST_SKIP_REASON); return; }
  const listeners = new Map();
  const ctx = {
    on: (name, cb) => { listeners.set(name, cb); return () => { listeners.delete(name); }; },
    logger: { warn: () => {} }
  };
  const live = { settings: { minWaitMs: 30000, defaultWaitMs: 20000 } };
  settings.clearSnapshot();
  settings.clearDegraded();
  const wiring = settings.attachSnapshotSource(ctx, live);
  try {
    assert.equal(settings.readDegradedMode(), 'startup', '启动首播自检失败登记 startup 模式');
    const defaults = config.resolveConfig({});
    const snap = settings.readSnapshot();
    for (const key of config.SETTING_FIELD_KEYS) {
      assert.deepEqual(snap[key], defaults[key], `降级快照 ${key} 必须等于出厂默认`);
    }
    assert.notEqual(snap.minWaitMs, live.settings.minWaitMs, '降级快照不得保留持久化原值');
    // 与基线等值的原样重存：放行但解析仍抛错，模式保持 startup。
    listeners.get('loader/volatile-update')();
    assert.equal(settings.readDegradedMode(), 'startup',
      '启动降级期间与基线等值的重存不得改标成 runtime');
    // 合法修复：清模式。
    live.settings.minWaitMs = 20000;
    live.settings.defaultWaitMs = 30000;
    listeners.get('loader/volatile-update')();
    assert.equal(settings.readDegradedMode(), undefined, '合法修复后模式清空');
  } finally {
    wiring.dispose();
    settings.clearSnapshot();
    settings.clearDegraded();
  }
});

test('RT-2（READOUT-01·设计 §9.1）：internal/config 自检失败登记 runtime；启动降级期间的同一事件保持 startup', async (t) => {
  const settings = await loadOfflineSafe('../lib/settings.js');
  if (settings === undefined) { t.skip(HOST_SKIP_REASON); return; }
  const ownFiber = { runtime: { name: 'dsh-async-tools' } };
  const next = () => {};
  const illegal = { minWaitMs: 999999, maxWaitMs: 250 };
  // ① 正常启动后运行中非法候选 → runtime。
  const listeners = new Map();
  const ctx = {
    on: (name, cb) => { listeners.set(name, cb); return () => { listeners.delete(name); }; },
    logger: { warn: () => {} }
  };
  settings.clearSnapshot();
  settings.clearDegraded();
  const wiring = settings.attachSnapshotSource(ctx, { settings: { minWaitMs: 250, maxWaitMs: 600000 } });
  try {
    listeners.get('internal/config').call(ownFiber, illegal, next);
    assert.equal(settings.readDegradedMode(), 'runtime', '武装态非法候选登记 runtime');
  } finally {
    wiring.dispose();
    settings.clearSnapshot();
    settings.clearDegraded();
  }
  // ② 启动降级中同一事件 → 保持 startup（不覆盖已知来源）。
  const listeners2 = new Map();
  const ctx2 = {
    on: (name, cb) => { listeners2.set(name, cb); return () => { listeners2.delete(name); }; },
    logger: { warn: () => {} }
  };
  const wiring2 = settings.attachSnapshotSource(ctx2, { settings: { minWaitMs: 30000, defaultWaitMs: 20000 } });
  try {
    assert.equal(settings.readDegradedMode(), 'startup', '前置：启动降级');
    listeners2.get('internal/config').call(ownFiber, illegal, next);
    assert.equal(settings.readDegradedMode(), 'startup', '启动降级中同一事件不得改写成 runtime');
  } finally {
    wiring2.dispose();
    settings.clearSnapshot();
    settings.clearDegraded();
  }
});

test('RT-3（READOUT-01·设计 §9.1）：SettingsStateService 形状与隔离——仅设置字段、普通值深复制、快照缺席为 null、方法带 Remote 标记', async (t) => {
  const host = await loadOfflineSafe('../lib/host.js');
  const settings = await loadOfflineSafe('../lib/settings.js');
  const config = await loadOfflineSafe('../lib/config.js');
  const cordis = await loadOfflineSafe('@deepseek-ai/cordis');
  if (host === undefined || settings === undefined || config === undefined || cordis === undefined) {
    t.skip(HOST_SKIP_REASON);
    return;
  }
  settings.clearSnapshot();
  settings.clearDegraded();
  const ctx = new cordis.Context();
  const service = new host.SettingsStateService(ctx);
  try {
    let value = await service.state();
    assert.equal(value.settings, null, '快照缺席：settings 为 null');
    assert.equal(value.degraded, 'none', '无降级：degraded 为 none');
    settings.seedSnapshot(config.resolveConfig({}));
    value = await service.state();
    assert.deepEqual(Object.keys(value.settings).sort(), [...config.SETTING_FIELD_KEYS].sort(),
      'settings 键集恰为设置字段（不含 toolName／owningPreset／agentOptions／allowedAgentPresets／agentPreset）');
    for (const key of ['toolName', 'owningPreset', 'agentOptions', 'allowedAgentPresets', 'agentPreset']) {
      assert.equal(Object.hasOwn(value.settings, key), false, `行级键 ${key} 不得进入回执`);
    }
    assert.deepEqual(value.settings.boundPresets, config.resolveConfig({}).boundPresets,
      '设置值按普通值投影（boundPresets 深复制）');
    value.settings.boundPresets.push('mutated-by-test');
    const again = await service.state();
    assert.notDeepEqual(again.settings.boundPresets, value.settings.boundPresets,
      '回执是深复制：改回执不得污染模块快照');
    settings.seedDegraded('startup detail', 'startup');
    assert.equal((await service.state()).degraded, 'startup', 'startup 模式');
    // issues（UI-SETTINGS-STARTUP-RECOVERY-01）：只在 startup 时非空；条目只带
    // 约定键；rawReadable 为假时省略 raw（非有限数不跨 RPC）；raw 深复制。
    assert.deepEqual((await service.state()).issues, [], '不带问题条目的登记：issues 为空数组');
    const seeded = [
      { key: 'pollIntervalMs', kind: 'range', raw: -5, rawReadable: true, message: 'pollIntervalMs=-5 is outside the allowed range [1, 2147483647]' },
      { key: 'defaultWaitMs', kind: 'conflict', raw: 20000, rawReadable: true, peers: ['minWaitMs'], message: 'defaultWaitMs=20000 outside [minWaitMs=30000, maxWaitMs=600000]' },
      { key: 'pollIntervalMs', kind: 'type', raw: Infinity, rawReadable: false, message: 'pollIntervalMs must be a finite number, got Infinity' },
      { key: null, kind: 'corrupt', raw: { a: [1, { b: 2 }] }, rawReadable: true, message: 'settings must be an object, got "foo"' }
    ];
    settings.seedDegraded('startup detail', 'startup', seeded);
    value = await service.state();
    assert.deepEqual(value.issues, [
      { key: 'pollIntervalMs', kind: 'range', raw: -5, rawReadable: true, message: 'pollIntervalMs=-5 is outside the allowed range [1, 2147483647]' },
      { key: 'defaultWaitMs', kind: 'conflict', raw: 20000, rawReadable: true, peers: ['minWaitMs'], message: 'defaultWaitMs=20000 outside [minWaitMs=30000, maxWaitMs=600000]' },
      { key: 'pollIntervalMs', kind: 'type', rawReadable: false, message: 'pollIntervalMs must be a finite number, got Infinity' },
      { key: null, kind: 'corrupt', raw: { a: [1, { b: 2 }] }, rawReadable: true, message: 'settings must be an object, got "foo"' }
    ], 'startup：问题条目按约定形状下发，key:null 表示整体损坏');
    assert.equal(Object.hasOwn(value.issues[2], 'raw'), false, '非有限数原值不跨 RPC：rawReadable 为假时没有 raw 键（不会以 null 的形态出现）');
    assert.notEqual(value.issues[3].raw, seeded[3].raw, 'raw 是深复制（外层）');
    assert.notEqual(value.issues[3].raw.a[1], seeded[3].raw.a[1], 'raw 是深复制（内层）');
    settings.seedDegraded('runtime detail', 'runtime');
    value = await service.state();
    assert.equal(value.degraded, 'runtime', 'runtime 模式');
    assert.deepEqual(value.issues, [], 'runtime 模式 issues 恒为空');
    settings.seedDegraded('startup detail', 'startup');
    assert.deepEqual((await service.state()).issues, [], 'startup 模式下未登记问题条目时为空数组');
    settings.clearDegraded();
    assert.equal((await service.state()).degraded, 'none', '清空后回 none');
    assert.deepEqual((await service.state()).issues, [], '无降级 issues 为空');
    // 真实登记路径：启动首播自检失败写入的问题条目进回执；自愈后清空。
    const wiring = settings.attachSnapshotSource(
      { on: () => () => {}, logger: { warn: () => {} } },
      { settings: { minWaitMs: 30000, defaultWaitMs: 20000, pollIntervalMs: Infinity } }
    );
    try {
      assert.equal(settings.readDegradedMode(), 'startup', '前置：启动降级');
      value = await service.state();
      assert.deepEqual(value.issues.map((issue) => [issue.key, issue.kind, issue.raw, issue.rawReadable, issue.peers]),
        [['defaultWaitMs', 'conflict', 20000, true, ['minWaitMs']], ['pollIntervalMs', 'type', undefined, false, undefined]],
        '首播自检的问题条目进回执（非有限数那条不带 raw）');
      assert.deepEqual(Object.keys(value.issues[0]).sort(), ['key', 'kind', 'message', 'peers', 'raw', 'rawReadable'], '条目只带约定的六个键');
      settings.clearDegraded();
      assert.deepEqual((await service.state()).issues, [], '自愈后 issues 清空');
    } finally {
      wiring.dispose();
    }
    const { remoteMethods } = await import('@deepseek-ai/dsh-typert-protocol');
    assert.ok(remoteMethods(service).some((marker) => marker.method === 'state'),
      'state 必须带 Remote 标记（与 GoalStatusService 同款）');
  } finally {
    settings.clearSnapshot();
    settings.clearDegraded();
  }
});

test('RT-3b（UI-SETTINGS-STARTUP-RECOVERY-01·设计 §4.5）：readFixLocations——三项来源、--patch 两种写法按 cwd 解析成绝对路径、取不到的项缺席；服务构造第二参进回执且与降级无关', async (t) => {
  const host = await loadOfflineSafe('../lib/host.js');
  const settings = await loadOfflineSafe('../lib/settings.js');
  const config = await loadOfflineSafe('../lib/config.js');
  const cordis = await loadOfflineSafe('@deepseek-ai/cordis');
  if (host === undefined || settings === undefined || config === undefined || cordis === undefined) {
    t.skip(HOST_SKIP_REASON);
    return;
  }
  const { resolve } = await import('node:path');
  const profileDir = resolve('rt3b-profile');
  const home = resolve('rt3b-home');
  const cwd = resolve('rt3b-cwd');
  const profileContext = { name: 'rt3b', home, dir: profileDir, cwd, patchPath: join(profileDir, 'cordis.patch.yml') };
  const argvBefore = process.argv;
  try {
    // ① 三项齐全：--patch 空格写法与等号写法都收，按 profileContext.cwd 解析成
    //    绝对路径并保持出现顺序；homePatch＝home 目录下的 cordis.patch.yml。
    process.argv = ['node', 'dsh', '--patch', 'a.yml', '--verbose', '--patch=b/c.yml'];
    const full = settings.readFixLocations({ get: (name) => (name === 'profileContext' ? profileContext : undefined) });
    assert.deepEqual(full, {
      profilePatch: join(profileDir, 'cordis.patch.yml'),
      homePatch: join(home, 'cordis.patch.yml'),
      cliPatches: [join(cwd, 'a.yml'), join(cwd, 'b', 'c.yml')]
    }, '三项来源与解析规则');
    assert.ok(Object.values(full).flat().every((path) => path.includes('rt3b') && !path.startsWith('.')), '全部是绝对路径');
    // ② 无 --patch：cliPatches 缺席；profileContext 缺 home：homePatch 缺席。
    process.argv = ['node', 'dsh', '--patch-file', 'not-a-patch.yml'];
    assert.deepEqual(settings.readFixLocations({ get: (name) => (name === 'profileContext' ? profileContext : undefined) }),
      { profilePatch: join(profileDir, 'cordis.patch.yml'), homePatch: join(home, 'cordis.patch.yml') },
      '没有 --patch 参数时 cliPatches 缺席（--patch-file 不算）');
    assert.deepEqual(settings.readFixLocations({ get: (name) => (name === 'profileContext' ? { cwd, patchPath: 'p.yml' } : undefined) }),
      { profilePatch: 'p.yml' }, '缺 home 时 homePatch 缺席；patchPath 原样取用（宿主给的是绝对路径）');
    // ③ profileContext 整体缺席或读取抛错：fixLocations 整体缺席，不抛。
    assert.equal(settings.readFixLocations({ get: () => undefined }), undefined, 'ctx.get 返回 undefined：整体缺席');
    assert.equal(settings.readFixLocations({ get: () => { throw new Error('no inject'); } }), undefined, 'ctx.get 抛错：整体缺席，不向外抛');
    assert.equal(settings.readFixLocations({}), undefined, '没有 get 方法：整体缺席');
  } finally {
    process.argv = argvBefore;
  }
  // ④ 服务构造第二参：进回执，与降级模式无关（合法覆盖被拒时页面不降级，
  //    同样要指出修复位置）；只收字符串与字符串数组，没有可用项时不带该键。
  settings.clearSnapshot();
  settings.clearDegraded();
  const ctx = new cordis.Context();
  try {
    const withPaths = new host.SettingsStateService(ctx, { fixLocations: { profilePatch: 'P', homePatch: 'H', cliPatches: ['C1', 'C2'] } });
    let value = await withPaths.state();
    assert.equal(value.degraded, 'none', '前置：无降级');
    assert.deepEqual(value.fixLocations, { profilePatch: 'P', homePatch: 'H', cliPatches: ['C1', 'C2'] },
      'degraded === none 时 fixLocations 照常在场');
    settings.seedSnapshot(config.resolveConfig({}));
    settings.seedDegraded('startup detail', 'startup', [{ key: 'pollIntervalMs', kind: 'range', raw: -5, rawReadable: true, message: 'm' }]);
    value = await withPaths.state();
    assert.equal(value.degraded, 'startup', 'startup 模式');
    assert.deepEqual(value.fixLocations, { profilePatch: 'P', homePatch: 'H', cliPatches: ['C1', 'C2'] }, 'startup 时同样在场');
    // 同一 ctx 上同名服务只能注册一次：后面三个实例各挂一个独立 Context。
    const filtered = new host.SettingsStateService(new cordis.Context(), { fixLocations: { profilePatch: 5, homePatch: 'H', cliPatches: ['ok', 7] } });
    assert.deepEqual((await filtered.state()).fixLocations, { homePatch: 'H', cliPatches: ['ok'] }, '非字符串项被丢弃');
    const empty = new host.SettingsStateService(new cordis.Context(), { fixLocations: { profilePatch: 5, cliPatches: [] } });
    assert.equal(Object.hasOwn(await empty.state(), 'fixLocations'), false, '没有可用项时不带 fixLocations');
    const single = new host.SettingsStateService(new cordis.Context());
    assert.equal(Object.hasOwn(await single.state(), 'fixLocations'), false, '单参构造（既有形态）不带 fixLocations');
    assert.deepEqual((await single.state()).issues.map((issue) => issue.key), ['pollIntervalMs'], '单参构造照常给出 issues');
  } finally {
    settings.clearSnapshot();
    settings.clearDegraded();
  }
});

test('RT-4（READOUT-01·设计 §9.1）：回调切换不改模式——启动降级中基线等值候选保持 startup，合法修复清空', async (t) => {
  const settings = await loadOfflineSafe('../lib/settings.js');
  if (settings === undefined) { t.skip(HOST_SKIP_REASON); return; }
  const listeners = new Map();
  const ctx = {
    on: (name, cb) => { listeners.set(name, cb); return () => { listeners.delete(name); }; },
    logger: { warn: () => {} }
  };
  const live = { settings: { minWaitMs: 30000, defaultWaitMs: 20000 } };
  settings.clearSnapshot();
  settings.clearDegraded();
  const wiring = settings.attachSnapshotSource(ctx, live);
  try {
    assert.equal(settings.readDegradedMode(), 'startup', '前置：启动降级');
    listeners.get('internal/config').call({ runtime: { name: 'dsh-async-tools' } },
      { minWaitMs: 30000, defaultWaitMs: 20000 }, () => {});
    assert.equal(settings.readDegradedMode(), 'startup', '基线等值候选走等值跳过分支（不改成 runtime、不另记失败）');
    live.settings.minWaitMs = 20000;
    live.settings.defaultWaitMs = 30000;
    listeners.get('loader/volatile-update')();
    assert.equal(settings.readDegradedMode(), undefined, '合法修复清模式');
  } finally {
    wiring.dispose();
    settings.clearSnapshot();
    settings.clearDegraded();
  }
});

test('RT-5（021 降级自愈·设计 §5.1.5）：等值合法提交清 runtime 且刷新恰一次；工具行解析与再次非法保留；startup 下合法候选不改模式、不清详情', async (t) => {
  // 宿主 `configEditor.edit` 对与现值深度相等的候选不更新 refs、不派发
  // `loader/volatile-update`（loader `_commitVolatile` 在 paths 为空时直接返回）：
  // 运行中降级若只靠 volatile 监听清除，同值合法写回后就会永久残留——页面顶部
  // 「运行中拒绝」行不消失，host RPC 持续报 runtime。internal/config 成功路径因此
  // 必须承担自愈：只清 runtime（startup 只由修复后成功启动／成功应用调整），只认
  // 宿主行候选（工具行也装载同一模块，其 resolve 不是设置提交）。自愈的刷新与
  // 降级登记对称：警示段出现、消失各一次，一次自愈恰一次通知；startup 不是运行中
  // 自愈，合法候选不得改动模式或详情。
  const settings = await loadOfflineSafe('../lib/settings.js');
  const host = await loadOfflineSafe('../lib/host.js');
  const cordis = await loadOfflineSafe('@deepseek-ai/cordis');
  if (settings === undefined || host === undefined || cordis === undefined) {
    t.skip(HOST_SKIP_REASON);
    return;
  }
  const listeners = new Map();
  const ctx = {
    on: (name, cb) => { listeners.set(name, cb); return () => { listeners.delete(name); }; },
    logger: { warn: () => {} }
  };
  const live = { settings: { minWaitMs: 250, maxWaitMs: 600000 } };
  settings.clearSnapshot();
  settings.clearDegraded();
  let wiring = settings.attachSnapshotSource(ctx, live);
  const ownFiber = { runtime: { name: 'dsh-async-tools' } };
  const internalConfig = listeners.get('internal/config');
  const service = new host.SettingsStateService(new cordis.Context());
  const bus = await import('../lib/refresh-bus.js');
  let refreshes = 0;
  const offBus = bus.onSettingsChanged(() => { refreshes += 1; });
  /** 让 markDegraded／自愈的异步描述刷新落定（动态 import → notify 的微任务链）。 */
  const settle = () => new Promise((resolve) => { setTimeout(resolve, 0); });
  try {
    assert.equal(settings.readDegradedMode(), undefined, '前置：正常启动无降级');
    // ① 运行中非法提交：internal/config 自检失败登记 runtime，host RPC 如实报告。
    internalConfig.call(ownFiber, { minWaitMs: 999999, maxWaitMs: 250 }, () => {});
    assert.equal(settings.readDegradedMode(), 'runtime', '非法提交登记 runtime');
    assert.equal((await service.state()).degraded, 'runtime', 'host RPC 报告 runtime');
    // ② 工具行同模块解析合法：不是设置提交，不得清除宿主行降级。
    internalConfig.call(ownFiber, { toolName: 'async_run' }, () => {});
    assert.equal(settings.readDegradedMode(), 'runtime', '工具行解析不冒充合法提交');
    // ③ 同值合法写回：候选与现值深度相等（volatile-update 不派发），成功路径自愈。
    await settle();
    const drained = refreshes;
    await settle();
    assert.equal(refreshes, drained, '前置：降级登记的刷新已全部落定（后续计数只归自愈）');
    const before = refreshes;
    internalConfig.call(ownFiber, { settings: { minWaitMs: 250, maxWaitMs: 600000 } }, () => {});
    assert.equal(settings.readDegradedMode(), undefined, '等值合法提交后模式清空');
    assert.equal(settings.readDegraded(), undefined, '降级详情一并清空（描述警示段随之消失）');
    assert.equal((await service.state()).degraded, 'none', 'host RPC 返回 none');
    await settle();
    assert.equal(refreshes - before, 1, '清降级必须恰转达一次描述刷新（与降级登记对称；不得重复广播）');
    // ④ 反例：再次非法提交仍登记 runtime——成功路径的清除不得吞掉新失败。
    internalConfig.call(ownFiber, { minWaitMs: 999999, maxWaitMs: 250 }, () => {});
    assert.equal(settings.readDegradedMode(), 'runtime', '再次非法提交仍保留 runtime');
    assert.equal((await service.state()).degraded, 'runtime', 'host RPC 仍报告 runtime');
    // ⑤ startup 降级中合法候选：internal/config 成功路径只清 runtime，startup 只由
    // 修复后成功启动／成功应用调整清除——合法候选不得误清模式或详情。
    wiring.dispose();
    const startupListeners = new Map();
    const startupCtx = {
      on: (name, cb) => { startupListeners.set(name, cb); return () => { startupListeners.delete(name); }; },
      logger: { warn: () => {} }
    };
    wiring = settings.attachSnapshotSource(startupCtx, { settings: { minWaitMs: 30000, defaultWaitMs: 20000 } });
    assert.equal(settings.readDegradedMode(), 'startup', '前置：启动降级');
    const startupDetail = settings.readDegraded();
    assert.equal(typeof startupDetail, 'string', '前置：启动降级详情在场');
    startupListeners.get('internal/config').call(ownFiber, { settings: { minWaitMs: 250, maxWaitMs: 600000 } }, () => {});
    assert.equal(settings.readDegradedMode(), 'startup', 'startup 下合法候选不得清模式');
    assert.equal(settings.readDegraded(), startupDetail, 'startup 下合法候选不得清降级详情');
    assert.equal((await service.state()).degraded, 'startup', 'host RPC 仍报告 startup');
  } finally {
    offBus();
    wiring.dispose();
    settings.clearSnapshot();
    settings.clearDegraded();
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

test('T15（R38；R44 换钉）：九个 dsh* peer 共用同一支持集合——集合外宿主拒载；cordis/timer 随宿主树升窗；本包 version 随核心版本', async () => {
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
  // 提示同步需求、版本与文档。
  const SUPPORT = '0.2.1-rc.2 || 0.2.1-rc.3 || 0.2.1-rc.4 || 0.2.1-rc.5';
  const expected = {
    '@deepseek-ai/cordis': '~4.0.5',
    '@deepseek-ai/cordis-plugin-timer': '~1.1.7',
    '@deepseek-ai/dsh': SUPPORT,
    '@deepseek-ai/dsh-jobs': SUPPORT,
    '@deepseek-ai/dsh-llm': SUPPORT,
    '@deepseek-ai/dsh-sandbox': SUPPORT,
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
    '11 条 peer 必须全部标记 optional:true 且键集与 peerDependencies 完全一致——防止开启自动补齐（autoInstallPeers:true）的 profile 安装补装宿主依赖树；宿主准入不读该键，集合外拒载不受影响');
  assert.equal(pkg.engines?.dsh, undefined,
    '不得声明 engines.dsh——宿主在场时它会顶替九条 peer 单独决定，支持集合因此失效');
  assert.equal(pkg.dependencies?.['@deepseek-ai/schemastery'], '~3.18.5',
    'schemastery 叶子依赖形态不变（~ 窗随宿主树）');
  // 需求 §7.3.1：稳定形态为 `<核心>+dsh.<兼容线>`，alpha 形态为 `<核心>-alpha.N+dsh.<兼容线>`
  // （构建元数据不算预发布）。判形用锚定正则，不放宽成「任意版本」：核心号与
  // 兼容线元数据逐字固定，预发布标识只认 alpha.N（N≥1）；漏元数据、错核心、
  // 错兼容线、beta/rc 标识、alpha.0、多余后缀都必须红。
  const versionOk = (v) => /^0\.2\.9(?:-alpha\.[1-9]\d*)?\+dsh\.0\.2\.1-rc$/.test(v);
  assert.ok(versionOk(pkg.version),
    `本包 version 必须按需求 §7.3.1 带构建元数据全标识（核心 0.2.9 + 兼容线 dsh.0.2.1-rc，稳定或 alpha.N 形态；实际：${pkg.version}）——漏元数据会让用户失去兼容信息`);
  assert.ok(versionOk('0.2.9+dsh.0.2.1-rc') && versionOk('0.2.9-alpha.3+dsh.0.2.1-rc'),
    '合法稳定形态与合法 alpha 形态都必须被接受——判形不得只认其中一种');
  for (const bad of [
    '0.2.9', '0.2.9-alpha.2', '0.2.9+dsh.0.2.1', '0.2.9+dsh.0.2.1-rc.1',
    '0.2.9+dsh.0.2.2', '0.2.10-alpha.2+dsh.0.2.1-rc', '0.2.9-beta.1+dsh.0.2.1-rc',
    '0.2.9-rc.1+dsh.0.2.1-rc', '0.2.9-alpha+dsh.0.2.1-rc', '0.2.9-alpha.0+dsh.0.2.1-rc',
    '0.2.9-alpha.2+dsh.0.2.1-rc.1', 'x0.2.9-alpha.2+dsh.0.2.1-rc'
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

// FD-EVT（SOL-REQ-01，021 线返修）：外来作业事件订阅必须从**本行 ctx** 取事件
// 枢纽（静态 inject 含 jobs）。修前经 `agent.ctx?.jobs?.events` 取——Agent ctx
//（dsh-subagent 挂预设子树的 child ctx）未声明注入 jobs，cordis 追踪代理对未
// 注入服务的属性访问在 getter 内**抛错**（cannot get property "jobs" without
// inject，真机插桩定案 diag-foreign-events-022），可选链拦不住，异常落入仅
// warn 的 catch → 零订阅、外来事件通路全灭（枚举降级路径仍在）。装置＝T19 同
// 款 agent/created 驱动＋行 jobs 服务覆写（事件枢纽可观察）。
test('FD-EVT：外来事件订阅从行 ctx 取枢纽——getter 抛错不触路；订阅到账面驱动；双挂注销幂等；无枢纽降级（SOL-REQ-01）', async (t) => {
  const host = await loadHost();
  const delivery = await loadOfflineSafe('../lib/delivery.js');
  if (host === undefined || delivery === undefined || Context === undefined) {
    t.skip(HOST_SKIP_REASON);
    return;
  }
  const ledger = delivery.ledger;

  // 行 jobs 服务（带事件枢纽）：subscribe 记录 filter/listener，宿主语义复刻
  // 「subscribe 把注册挂行 ctx 的 effect（行卸载即撤）」；read/wait 供订阅驱动
  // 的入账（挂链保活）与定论读取（settled）使用。
  const subscribes = [];
  const unsubCalls = [];
  const settledReads = [];
  const settle = () => new Promise((resolve) => { setImmediate(resolve); });
  let rowCtx = null;
  const jobsFake = {
    events: {
      subscribe(filter, listener) {
        const unsub = () => { unsubCalls.push(filter.owner); };
        subscribes.push({ filter, listener, unsub });
        rowCtx.effect(() => () => unsub()); // 宿主语义：注册挂行 ctx effect
        return unsub;
      }
    },
    read: async (jobId) => { settledReads.push(jobId); return { chunks: [{ channel: 'stdout', text: 'FD-EVT-BODY' }] }; },
    wait: () => new Promise(() => {}) // 挂起不结算：链行为由 PJ-BEAT 锚，此处只看入账
  };
  rowCtx = makeContext(Context, jobsFake).ctx;
  const fork = rowCtx.plugin(
    { name: host.name, inject: host.inject, Config: host.Config, apply: host.apply },
    { toolName: 'async_wait' }
  );
  await activate(fork);

  // ① 真机定案形态：Agent ctx 的 jobs 属性访问在 getter 内抛错（非 undefined）
  // ——修后订阅块只读本行 ctx.jobs，不再触碰 agent.ctx.jobs。
  const agentEffectThunks = [];
  const agentEffectLabels = [];
  const agent = {
    id: 'fd-evt-agent',
    ctx: {
      tools: {
        view() { return { visible: new Map([['async_wait', {}]]) }; },
        restrict() { return () => {}; }
      },
      effect(fn, label) { agentEffectThunks.push(fn); agentEffectLabels.push(String(label)); },
      get jobs() { throw new Error('cannot get property "jobs" without inject'); }
    }
  };
  rowCtx.emit('agent/created', { agent });
  assert.equal(subscribes.length, 1,
    '①订阅照常注册（修前：经 agent.ctx.jobs 即抛→仅 warn 降级→零订阅＝红）');
  assert.deepEqual(subscribes[0].filter, { owner: 'fd-evt-agent' }, '①过滤口径＝{owner: agent.id}');
  assert.equal(typeof subscribes[0].listener, 'function', '①listener 为函数');
  assert.equal(agentEffectLabels.length, 2,
    '①agent.ctx.effect 双挂（隐藏句柄＋事件订阅注销；修前零订阅时只有隐藏一项）');

  // ② 订阅到账面驱动：registered→账本外新作业入账挂链；settled→账本外补入账
  // ＋定论读取（reads 被调用、终态入账）；已定论条目不重复读。
  subscribes[0].listener({ type: 'registered', job: { id: 'fd-evt-r1', owner: 'fd-evt-agent' } });
  await settle();
  const r1 = ledger.jobs.get('fd-evt-r1');
  assert.ok(r1 !== undefined, '②registered：外来条目入账（有主按裸键）');
  assert.equal(r1.owner, 'fd-evt-agent', '②条目主体＝订阅 owner');
  assert.ok(r1.chain !== null, '②入账即挂保活链（观察在册）');
  subscribes[0].listener({ type: 'settled', job: { id: 'fd-evt-s1', status: 'completed', exitCode: 0, owner: 'fd-evt-agent' } });
  await settle();
  await settle();
  assert.ok(settledReads.includes('fd-evt-s1'), '②settled：账本外结算补定论读取（reads 被调用）');
  const s1 = ledger.jobs.get('fd-evt-s1');
  assert.ok(s1 !== undefined && s1.terminal?.status === 'completed', '②settled：终态事实入账');
  const readsBefore = settledReads.length;
  subscribes[0].listener({ type: 'settled', job: { id: 'fd-evt-s1', status: 'completed', exitCode: 0, owner: 'fd-evt-agent' } });
  await settle();
  assert.equal(settledReads.length, readsBefore, '②已定论条目不重复定论读取');

  // ③ 注销双挂：agent.ctx.effect 登记的注销在 Agent 结束撤订阅（effect 回调
  // 返回注销函数——与行 ctx.effect 同契约；幂等二次调用不炸）；行卸载经宿主
  // 的行 effect 注册同样撤——Agent 结束未触时的第二道注销。
  const eventsIndex = agentEffectLabels.indexOf('async-tools: foreign job events');
  assert.equal(eventsIndex, 1, '③事件订阅注销挂 agent.ctx.effect（隐藏句柄之后）');
  const eventsOff = agentEffectThunks[eventsIndex];
  assert.equal(typeof eventsOff, 'function', '③effect 回调在场');
  assert.doesNotThrow(() => eventsOff()(), '③Agent 结束：运行 effect 取注销并撤销订阅（首调）');
  assert.equal(unsubCalls.length, 1, '③宿主 unsubscribe 被调用');
  assert.doesNotThrow(() => eventsOff()(), '③幂等：注销二次调用不炸');
  // 行卸载撤订阅：宿主把 unscoped 订阅注册为行 ctx 的 effect（dsh-jobs-local
  // registrar.effect；真机 registrar＝events 的访问方 fiber）。fake 服务无
  // cordis Service tracker 的访问者绑定，registrar 以行根 ctx 代位——行卸载
  // 以 rowCtx.dispose 锚定（fork 是插件子 fiber，其 dispose 只跑插件自身
  // 效应，不触碰挂在行根 ctx 上的订阅效应）。
  await fork.dispose();
  await rowCtx.fiber.dispose(); // 根 ctx 无 dispose——cordis 停用入口在 fiber（dispose 异步收尾）
  assert.equal(unsubCalls.length, 3,
    '③行卸载撤销订阅（行 ctx effect 真实执行；thunk 首调＋幂等重调＋行卸载各贡献一次）');

  // ④ 降级口径：行 jobs 无事件枢纽（undefined）——走 fallback 分支不抛错、
  // 隐藏照常登记（handler 后续不被事件缺位阻断）。
  const stock = makeContext(Context); // 缺省 jobs 假件无 events
  const fork2 = stock.ctx.plugin(
    { name: host.name, inject: host.inject, Config: host.Config, apply: host.apply },
    { toolName: 'async_wait' }
  );
  await activate(fork2);
  const restrictProbe = [];
  assert.doesNotThrow(() => {
    stock.ctx.emit('agent/created', {
      agent: {
        id: 'fd-evt-fallback',
        ctx: {
          tools: {
            view() { return { visible: new Map([['async_wait', {}]]) }; },
            restrict(p) { restrictProbe.push(p); return () => {}; }
          },
          effect() {}
        }
      }
    });
  }, '④无枢纽不抛错（降级走枚举发现口径）');
  assert.deepEqual(restrictProbe, [{ deny: ['job_output'] }], '④事件缺位不阻断隐藏登记（handler 全程走完）');
  assert.equal(subscribes.length, 1, '④降级行零订阅（不误挂）');
  await fork2.dispose();
});


