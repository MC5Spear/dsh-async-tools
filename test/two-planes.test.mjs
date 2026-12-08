/**
 * 两层分工的锁（需求 §3.2 可见性与隔离、§5.1 设置来源与生效）。
 *
 * 这一组用例防的是**架构退化**：三条约束都是"写错了也能跑、但会在别人机器上炸"的类型，
 * 靠人工复查守不住，必须有能失败的断言。
 *
 * | 用例 | 锁住的约束 | 违反后的真实后果 |
 * | --- | --- | --- |
 * | T1 | 设置快照链：宿主行播报、工具行读快照（无 installSection / settings.get） | 多行注册撞名；或设置改了工具永远不知道 |
 * | T2 | 宿主半边不注册任何工具 | 工具进入全局工具层，出现在每个预设里 |
 * | T3 | 工具读取用的是"调用时取值"的视图（`readSnapshot() ?? initial`） | 改设置不生效（构造时快照），需求 §5.1 落空 |
 * | T10 | volatile 提交事件 → 快照 → refresh-bus → 描述 就地刷新，整链贯通 | 行为活、描述死（模型看到过期数字） |
 *
 * ## 现行判据口径
 *
 * - 设置侧**没有** `installSection`、没有 `settings.get(ns)` 服务接口：宿主行
 *   `attachSnapshotSource(ctx)` 首播快照 + 监听 `loader/volatile-update`；
 *   工具行 `readSnapshot() ?? initial`。卡片挂在 `plugins.bundle.config` keyed 槽
 *   （`client.js`，静态判据见 T5/T16；设计 §5.3）。
 * - 预设补丁判据见 `test/preset.test.mjs` 与 `tools/validate-preset.mjs`（以文件头声明为准）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { HOST_SKIP_REASON, loadOfflineSafe } from './_host-gate.mjs';

const ROOT = resolve(import.meta.dirname, '..');
const read = (relative) => readFileSync(resolve(ROOT, relative), 'utf8');

/** 去掉行注释与块注释，保留其余文本（含字符串字面量）。 */
function stripComments(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '');
}

/** client.js 去注释后的代码（T14/T16 只扫代码，注释里必然引用颜色值）。 */
function clientCode() {
  return read('client.js').split('\n').filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line)).join('\n');
}

test('T1：设置快照链——宿主行播报、工具行读快照、任何地方都没有 installSection', () => {
  // ① 旧注册机制（installSection / settings.get）在整个 lib/ 不得复活：
  //    设置 describe 自动遍历活动条目的 volatile 字段，宿主侧零注册
  //    （`dsh-settings/lib/index.js:413-451`）；再写 installSection 会在
  //    不存在的服务接口上调用，且多行注册撞 `already registered`。
  for (const file of ['lib/index.js', 'lib/settings.js', 'lib/config-view.js', 'lib/host.js']) {
    const code = stripComments(read(file));
    assert.doesNotMatch(code, /installSection/, `${file} 出现了 installSection（现行设置链不走该注册机制）`);
    assert.doesNotMatch(code, /settings\.get\(/, `${file} 出现了 settings.get（服务接口没有这个方法）`);
  }

  // ② 宿主半边必须接的就是快照链：`attachSnapshotSource`（首播 + volatile 监听）。
  const hostCode = stripComments(read('lib/host.js'));
  assert.match(hostCode, /attachSnapshotSource\(ctx, liveConfig\)/, 'lib/host.js 必须把 apply 第二参（活配置）交给 attachSnapshotSource——否则快照永远缺席');

  // ③ 快照模块的四个入口（seed/read/clear + 接线）——工具行的取值入口点名 readSnapshot。
  const entryCode = stripComments(read('lib/index.js'));
  assert.match(entryCode,
    /makeConfigView\(\(\) => \{\s*const snapshot = readSnapshot\(\);\s*return snapshot === undefined\s*\?\s*initial\s*: \{\s*\.\.\.snapshot,\s*owningPreset: initial\.owningPreset,\s*\.\.\.\(initial\.agentOptions === undefined \? \{\} : \{ agentOptions: initial\.agentOptions \}\),\s*\.\.\.\(initial\.agentPreset === undefined \? \{\} : \{ agentPreset: initial\.agentPreset \}\),\s*\.\.\.\(initial\.allowedAgentPresets === undefined \? \{\} : \{ allowedAgentPresets: initial\.allowedAgentPresets \}\)\s*\};\s*\}\)/,
    '工具行取值必须是"快照优先、缺快照回退本行默认值"的活视图；快照合并保留本行装载期的 owningPreset 与三个行级委托键（行身份与委托配置都非 volatile、不进宿主行快照，设计 §6.2／§3.3）——漏保留即宿主行在场时自定义行委托配置整组失效');
});

test('T2（R6）：宿主入口不注册任何工具', () => {
  const code = stripComments(read('lib/host.js'));
  assert.doesNotMatch(
    code,
    /tools\.register|ctx\.tools/,
    // 措辞要准：**"可见"不等于"每个预设都会用"**——每个预设都有自己的工具列表，
    // 使用者可以取舍。被禁的是"**不经选择地默认塞给所有预设**"，差别在**同意**，不在功能取舍。
    'lib/host.js 不得接触工具表：宿主侧注册的工具会进全局工具层，于是**每个预设都默认带上它们**，不需要也无法拒绝'
  );
  // 宿主入口也不该把工具的工厂 import 进来——import 了迟早会被用上。
  // （这条正则必须覆盖 agent.js——光改注释不改正则，
  // 宿主半边悄悄引入第四个工厂会全绿放行。）
  assert.doesNotMatch(code, /from '\.\/(jobs|wait|wait-job-target|wait-agent-target|agent)\.js'/, '宿主入口不得引入任何工具的工厂');
});

test('T2b（R6）：单包两角色——默认入口按 toolName 分派，./host 子路径入口不得复活', () => {
  const pkg = JSON.parse(read('package.json'));
  const main = pkg.exports['.'].default;
  assert.ok(typeof main === 'string' && main.length > 0, '默认入口必须存在');
  // 浏览器半边挂在平名主包上（./client 子路径导出是 dsh.client 的取件口，不是行名）。
  assert.equal(pkg.exports['./client'], './client.js', '必须导出 ./client 指向包根的 client.js');
  assert.notEqual(main, pkg.exports['./client'], '宿主半边与浏览器半边不能是同一个文件');
  // ./host 入口不得出现：行名带子路径进不了客户端模块图，
  // 而宿主角色由默认入口分派，`./host` 入口只剩误导。
  assert.equal(pkg.exports['./host'], undefined,
    '`./host` 子路径入口不得出现：宿主角色已由默认入口按 toolName 分派，'
    + '留着它只会让人以为还有第二个入口');
  // 分派前提：入口源码里必须真的按 toolName 分叉（删掉分派等于宿主行去注册工具）。
  const code = stripComments(read('lib/index.js'));
  assert.match(code, /rawConfig\?\.toolName === undefined/, '入口必须按 toolName 缺省分派宿主角色');
  assert.match(code, /applyHostHalf\(ctx, rawConfig\)/, '宿主角色必须分派到 lib/host.js 的 applyHostHalf');
});

test('T3：改设置后模型看到的数字真的跟着变（行为差异，不是文本匹配；英文锚）', async (t) => {
  // 宿主入口（lib/index.js → ask-takeover.js → @deepseek-ai/dsh-llm）在离线环境
  // 不可解析时跳过——jobs/wait 本身离线可跑，但本用例的核心判据
  // （refreshToolDescriptions 的行为）依赖宿主入口，跳过即丢判据，交给 test:inproc。
  const hostIndex = await loadOfflineSafe('../lib/index.js');
  if (hostIndex === undefined) { t.skip(HOST_SKIP_REASON); return; }
  // "源码里出现 makeConfigView"式文本匹配在把实现退化成构造时快照后
  // **仍然全绿**——它对行为一无所知，本判据必须断言行为。
  const { createRunTool } = await import('../lib/jobs.js');
  const { createWaitTool } = await import('../lib/wait.js');
  const { refreshToolDescriptions } = hostIndex;

  let current = {
    toolName: 'async_run',
    agentLang: 'en',
    defaultYieldMs: 20000,
    minYieldMs: 1000,
    maxYieldMs: 600000,
    defaultWaitMs: 30000,
    minWaitMs: 250,
    maxWaitMs: 600000,
    maxResultChars: 30000,
    jobKind: 'async-command',
    pollIntervalMs: 500
  };
  const view = new Proxy({}, { get: (_target, key) => current[key] });
  const ctx = { logger: { info() {}, warn() {}, debug() {} }, get: () => undefined };

  for (const [name, tool, param] of [
    ['async_run', createRunTool(ctx, view), 'yield_ms'],
    ['async_wait', createWaitTool(ctx, view), 'wait_ms']
  ]) {
    const topBefore = tool.description;

    current = { ...current, defaultYieldMs: 5000, maxYieldMs: 120000, defaultWaitMs: 7000, maxWaitMs: 130000 };
    refreshToolDescriptions(tool, view);

    assert.notEqual(tool.description, topBefore, `${name}：改设置后顶层描述必须变化（否则模型看到的是过期的上限）`);
    // 锚④：尾部摘要的等待区间（waitDigest 拼出，以 `;` 结尾）——四个等待语义
    // 工具共享同一句，是 wait 范围在描述里的**单点**（正文不再重复第二遍）。
    const topRange = /Per-call wait budgets must be passed explicitly, range (\d+)–(\d+) ms;/.exec(tool.description);
    assert.deepEqual([topRange?.[1], topRange?.[2]], ['250', '130000'], `${name}：尾部摘要的等待区间必须更新`);

    // ── 正文那处必须单独断言（各工具的正文形态不一样，断言不能一刀切）──────
    //
    // | 工具 | 正文里有 | 英文锚 |
    // |---|---|---|
    // | `async_run` | 只有首次等待区间 | `The first wait defaults to N ms (pass yield_ms, range N–M ms)` |
    // | `async_wait` / `async_agent` | 等待区间只在尾部摘要 | 已由锚④覆盖 |
    if (name === 'async_run') {
      const yieldBody = /The first wait defaults to (\d+) ms \(pass yield_ms, range (\d+)–(\d+) ms\)/.exec(tool.description);
      assert.deepEqual([yieldBody?.[1], yieldBody?.[2], yieldBody?.[3]], ['5000', '1000', '120000'],
        'async_run：正文里的**首次等待**数字必须更新成首次等待的值，不能写成单次等待');
    }

    // 参数说明由 `defineTool` 固化，必须一并刷新。
    const paramText = String(tool.parameters.properties[param].description);
    const range = /\((\d+)-(\d+)\)/.exec(paramText);
    const expected = name === 'async_run' ? ['1000', '120000'] : ['250', '130000'];
    assert.deepEqual([range?.[1], range?.[2]], expected, `${name}：参数描述的区间必须更新`);
    if (name === 'async_run') assert.match(paramText, /Defaults to 5000\b/, 'async_run：参数描述的默认值必须更新');

    // 复位，免得几条用例互相影响。
    current = { ...current, defaultYieldMs: 20000, maxYieldMs: 600000, defaultWaitMs: 30000, maxWaitMs: 600000 };
  }

  // 上一条只验"刷新函数做了什么"。**接线**必须单独锁：`lib/index.js` 必须把**活视图**
  // 交给工厂。变异 M3（把 `configView` 换成 `initial`）会在行为测试里逃过——因为它直接
  // 调工厂、绕过了接线，而工厂拿到的 Proxy 与快照在那条路径上读到相同的初始值。
  const wiring = stripComments(read('lib/index.js'));
  assert.match(wiring,
    /const configView = makeConfigView\(\(\) => \{\s*const snapshot = readSnapshot\(\);\s*return snapshot === undefined\s*\?\s*initial\s*: \{\s*\.\.\.snapshot,\s*owningPreset: initial\.owningPreset,\s*\.\.\.\(initial\.agentOptions === undefined \? \{\} : \{ agentOptions: initial\.agentOptions \}\),\s*\.\.\.\(initial\.agentPreset === undefined \? \{\} : \{ agentPreset: initial\.agentPreset \}\),\s*\.\.\.\(initial\.allowedAgentPresets === undefined \? \{\} : \{ allowedAgentPresets: initial\.allowedAgentPresets \}\)\s*\};\s*\}\)/,
    '必须构造"快照优先、缺快照回退本行默认值"的活取值视图（owningPreset 与三个行级委托键恒取装载期值——设计 §6.2／§3.3）');
  assert.match(wiring, /factory\(ctx, configView\)/, '工厂必须拿到活视图，不能拿构造时的快照');
});

test('T3b（R10）：刷新描述不得抛，也不得悄悄注销工具', async (t) => {
  const hostIndex = await loadOfflineSafe('../lib/index.js');
  if (hostIndex === undefined) { t.skip(HOST_SKIP_REASON); return; }
  const { refreshToolDescriptions } = hostIndex;
  const view = new Proxy({}, { get: () => undefined });
  // 形状异常的工具对象不该让刷新路径炸掉（`parameters` 可能是空对象）。
  assert.doesNotThrow(() => refreshToolDescriptions({ description: 'x', parameters: {} }, view));
  assert.doesNotThrow(() => refreshToolDescriptions({ description: 'x' }, view));
  // 就地刷新**不碰工具表**：源码里不得出现"先注销再注册"那条有窗口的路径。
  const code = stripComments(read('lib/index.js'));
  assert.doesNotMatch(code, /disposeTool\(\);\s*\n\s*register\(\);/,
    '不得用"先注销再注册"刷新描述——register 抛错会让工具凭空消失');
  assert.match(code, /refreshToolDescriptions\(tool, configView\)/, 'onSettingsChanged 回调里必须调用就地刷新');
});

test('T5：单包两形态正确——bundle 补丁数组、宿主行不带 toolName、卡片挂 plugins.bundle.config keyed 槽', () => {
  const pkg = JSON.parse(read('package.json'));

  // ① 包名必须是**平名**：`dsh-client-modules` 只把平名包纳入客户端模块图
  // （`dsh-client-modules/lib/index.js:132-138`、`:683`、`:779`）。
  assert.equal(pkg.name, 'dsh-async-tools', '包名必须是平名（不含 `/`）');
  assert.ok(!pkg.name.includes('/'), '包名含 `/` 会被 dsh-client-modules 静默跳过');

  // ② bundle 声明（**数组**，宿主行补丁 + 两份预设补丁；第三项为
  //    异步创造模式补丁）。
  //    进了 `dsh.profile.bundles` 却没有 `dsh.bundle` 的话，`dsh-app-boot` 会
  //    **直接启动失败**（不是静默）。
  const patches = pkg.dsh?.bundle?.patch;
  assert.ok(Array.isArray(patches), `dsh.bundle.patch 必须是数组（三份补丁），实得 ${typeof patches}`);
  assert.deepEqual(patches,
    ['./cordis.patch.yml', './presets/dsh-async.patch.yml', './presets/dsh-async-create.patch.yml'],
    '补丁清单必须是 [宿主行补丁, dsh-async 预设补丁, dsh-async-create 预设补丁] 三份');
  for (const patch of patches) {
    assert.ok(existsSync(resolve(ROOT, patch.replace('./', ''))), `${patch} 必须真实存在`);
    // files 里列的可能是精确路径，也可能是覆盖它的目录（`presets`）——两者都算交付。
    const covered = pkg.files.some((entry) => entry === patch.replace('./', '')
      || patch.replace('./', '').startsWith(`${entry}/`));
    assert.ok(covered, `files 必须包含 ${patch}（直接或经目录）`);
  }

  // ③ 浏览器半边：platform、注入表、取件口、文件、files 五件套。
  assert.equal(pkg.dsh?.client?.platform, 'web', '必须声明 dsh.client.platform = web');
  assert.ok(Array.isArray(pkg.dsh?.client?.inject) && pkg.dsh.client.inject.length > 0,
    '必须声明 dsh.client.inject（卡片依赖的客户端模块）');
  assert.equal(pkg.exports?.['./client'], './client.js', '必须导出 ./client 指向包根 client.js');
  assert.ok(existsSync(resolve(ROOT, 'client.js')), 'client.js 必须真实存在');
  assert.ok(pkg.files.includes('client.js'), 'files 必须包含 client.js');

  // ④ 宿主侧**恰两行**、平名：宿主行（async-tools-host）**不得带 `toolName`**
  //    ——带了就会把这一行变成工具行，宿主侧的工具进全局工具层（需求 §3.2）；
  //    目标继续接线行（async-tools-goal）是 bundle 内的独立可选接线行，行 config
  //    恰为 `toolName: async_goal`（需求 §3.5；设计 §3.7——不注册全局工具，
  //    按 Agent 作用域装配）。注释里的字样不算（先剥掉 YAML 注释行再查）。
  const patchCode = read('cordis.patch.yml')
    .split('\n')
    .filter((line) => !/^\s*#/.test(line))
    .join('\n');
  const insertCount = (patchCode.match(/-\s*id:/g) ?? []).length;
  assert.equal(insertCount, 2, `宿主 patch 必须恰插两行（宿主行＋async_goal 接线行），实际 ${String(insertCount)} 行`);
  assert.match(patchCode, /id:\s*async-tools-host/, '宿主行 id 必须是 async-tools-host');
  assert.match(patchCode, /name:\s*dsh-async-tools\s*$/m, '宿主行名必须是平名 dsh-async-tools');
  const hostRow = patchCode.split(/-\s*id:/)[1] ?? '';
  assert.doesNotMatch(hostRow.split(/-\s*id:/)[0] ?? '', /toolName/,
    '宿主行不得带 toolName——带了就变成工具行，工具会泄漏进全局工具层（R4）');
  assert.match(patchCode, /id:\s*async-tools-goal/, '目标继续接线行 id 必须是 async-tools-goal');
  assert.match(patchCode, /toolName:\s*async_goal\s*$/m,
    '目标继续接线行的行 config 必须恰为 toolName: async_goal');

  // ⑤ 卡片挂插件管理页的 **`plugins.bundle.config`** keyed 槽（设计 §5.3）：
  //    槽键 = **包名**（被配置的那个 bundle），宿主把它渲染在**插件页的描述与组件行之间**
  //    ——设置就在插件页上。键写错时页面不报错、只是永远不渲染；`plugins.item` 按契约
  //    留给官方伴随包，`plugins.row.config` 是另一条落点（会把设置埋进组件行子页，本包不用）。
  const client = clientCode();
  assert.match(client, /var ENTRY = "async-tools-host"/, 'client.js 必须有字面量 ENTRY 常量');
  assert.match(client, /name: "plugins\.bundle\.config"/, 'client.js 必须注册到 plugins.bundle.config keyed 槽');
  assert.match(client, /key: PACKAGE_NAME,/, 'bundle 槽的键必须是被配置的包名（keyed 槽缺 key 抛错）');
  assert.doesNotMatch(client, /name: "plugins\.row\.config"/, 'R24：不得退回组件行子页落点（plugins.row.config）');
  assert.doesNotMatch(client, /name: "plugins\.item"/, 'R24：不得挂 plugins.item（该槽按契约留给官方伴随包）');
  assert.match(client, /var PACKAGE_NAME = "dsh-async-tools"/, '包名常量必须是平名 dsh-async-tools');
  assert.match(client, /whileServed\(\[ENTRY\]/, '注册必须包在 whileServed 守卫里（宿主行没装载就不注册，部署无痕）');
  // bundle 槽**不传** `form`：表单必须由卡片从控制器自取，读 `props.form` 会渲染空卡。
  // 表单本体是官方 `SettingsFormModel`（scope = 控制器），重渲染走模型的快照存储 +
  // `useSyncExternalStore`——订阅责任从卡片手写 effect 移到模型构造里。
  assert.match(client, /ctx\.configForms\.get\(ENTRY\)/, '表单必须由卡片自取控制器');
  assert.match(client, /new P\.SettingsFormModel\(view, makeSpecs\(\)\)/,
    '控制器（经 settings 子树→平铺寻址的适配视图）必须交给官方 SettingsFormModel（R27：暂存/差集/保存语义不自绘）');
  assert.match(client, /useSyncExternalStore\(card\.store\.subscribe, card\.store\.getSnapshot\)/,
    '卡片必须订阅模型的快照存储（bind 的 store）重渲染——不订阅就停在旧值');
});

test('T6（R10）：浏览器半边不引入会被打包器执行不到的 ESM 语法', () => {
  const client = read('client.js');
  // 它是 `window.__ModuleLoader__.load({factory: (require) => ...})` 的 CJS 包裹，
  // 顶层用 `import`/`export` 会让整块加载失败，而失败发生在浏览器里、本机测试看不见。
  const body = client.slice(0, client.indexOf('factory:'));
  assert.doesNotMatch(body, /^\s*(import|export)\s/m, '浏览器半边顶层不得使用 ESM 语法');
  assert.match(client, /React\.createElement/, '必须用 React.createElement（无 JSX 转译）');
  // JSX 判据**不能要求标签在行首**：若写成 `/^\s*<[A-Z][A-Za-z]*[\s/>]/m`，
  // 而退化成 JSX 的代码通常是嵌在表达式里的（`return <div ...>,`），行首匹配抓不到它。
  // 判据取"整份文件里不出现 JSX 形态的标签"（变异 M9 证明它能失败）。
  assert.doesNotMatch(client, /<[A-Za-z][A-Za-z0-9]*(\s[^<>]*)?\/?>/, '不得出现 JSX 标签');
});

test('T7（R10）：校验只有一套判据 —— 非法值必须在 schema 层被拒', async () => {
  // 缺陷形态：`Config` 的数值字段若没有下界约束，则
  // ① 设置页放行 `-1` / `0` / 空串；② 运行时 `resolveConfig` 才抛错并被吞掉。
  // 修法是把约束放进 schema —— 它同时就是设置页逐字段校验用的那份 schema
  //（字段校验住进 settings 子树，设计 §5.1）。
  // 启动坏值恢复（设计 §4.4）之后字段层放宽到 `z.any()`，schema 节点的拒绝只
  // 发生在**武装态**（装配自检通过之后；冷启动首播未武装、降级态放行基线）。
  // 本用例自带武装前置、结束时复原原状态位——不依赖同进程里先跑的别的测试
  // 文件留下什么状态（`--test-isolation=none` 下按文件名序共享模块实例）。
  const { Config, setConfigValidationArmed, isConfigValidationArmed } = await import('../lib/config.js');
  const wasArmed = isConfigValidationArmed();
  setConfigValidationArmed(true);
  try {
    // 值字段判据挂在 **settings 子树**上；身份字段（toolName）在根上单独测。
    // 子树基底带 `toolName`：否则宿主行缺省语义混进判据；恒真检查在最后
    //（"基底本身必须通过"——不通过则"必须被拒"那组没有区分力）。
    const rejectsSettings = (patch) => {
      try { Config({ toolName: 'async_run', settings: patch }); return false; } catch { return true; }
    };
    const rejectsRoot = (patch) => {
      try { Config(patch); return false; } catch { return true; }
    };
    for (const [label, patch] of [
      ['jobKind 空串', { jobKind: '' }],
      ['maxResultChars = 0', { maxResultChars: 0 }],
      ['maxResultChars 负数', { maxResultChars: -5 }],
      ['pollIntervalMs 负数', { pollIntervalMs: -1 }],
      ['minYieldMs = 0', { minYieldMs: 0 }],
      ['maxWaitMs 负数', { maxWaitMs: -1 }]
    ]) {
      assert.equal(rejectsSettings(patch), true, `${label} 必须被 schema 拒绝`);
    }
    assert.equal(rejectsRoot({ toolName: 'nope' }), true, 'toolName 不在枚举里必须被 schema 拒绝');
    // 反向：别把正常路径一起挡掉。
    for (const [label, patch] of [
      ['空子树（全默认）', {}],
      ['正常区间', { minWaitMs: 250, maxWaitMs: 600000 }],
      ['极小但合法', { maxResultChars: 1, pollIntervalMs: 1 }]
    ]) {
      assert.equal(rejectsSettings(patch), false, `${label} 必须通过`);
    }
    assert.equal(rejectsRoot({ toolName: 'async_run' }), false, '只给 toolName 必须通过');
    // 恒真检查：两个基底本身**必须通过**。
    assert.equal(rejectsSettings({}), false, 'settings 基底必须通过——否则上面的拒绝断言没有区分力');

    // 宿主行没有 toolName，`Config` 必须放行（角色分派的前提），
    // 且**不得回填默认值**——默认值会让宿主行静默变成工具行，把工具泄漏进全局工具层（需求 §3.2）。
    const empty = Config({});
    assert.equal(empty.toolName, undefined,
      '缺省 toolName 必须保持缺省（= 宿主角色），不得回填任何默认值');
  } finally {
    setConfigValidationArmed(wasArmed);
  }
});

test('T7b（R10）：跨字段约束必须覆盖**每一个**默认值字段（活路径直测）', async () => {
  // 缺陷形态：只查 `defaultYieldMs` 落在区间内，
  // 漏了 `defaultWaitMs`。后果是设置页放行 `defaultWaitMs: 999999`、存进设置文档，
  // 然后在某次 async_wait 调用里被夹紧——使用者看到的是"我设了但没效果"。
  // 本用例直测**活路径** resolveConfig（跨字段判据内联在 resolveConfig 里）——
  // 连同 assertCrossFieldOrder 的导出集（探针直测入口）一起钉住单一事实源。
  const { resolveConfig, assertCrossFieldOrder } = await import('../lib/config.js');
  const base = {
    defaultYieldMs: 5,
    minYieldMs: 1,
    maxYieldMs: 10,
    defaultWaitMs: 5,
    minWaitMs: 1,
    maxWaitMs: 10,
    // pollIntervalMs 受 maxWaitMs 配对约束——基准必须显式给值
    // （缺省会回默认 500，撞上本基准的 maxWaitMs: 10）。
    pollIntervalMs: 5
  };
  assert.doesNotThrow(() => resolveConfig({ ...base }), '合法的基准配置必须通过 resolveConfig');
  assert.doesNotThrow(() => assertCrossFieldOrder(base), '同一份判据（导出接口）对合法配置必须通过');

  const rejects = (patch, label) => {
    assert.throws(() => resolveConfig({ ...base, ...patch }), Error, `${label} 必须被拒`);
  };
  rejects({ minYieldMs: 9, maxYieldMs: 1 }, 'minYieldMs > maxYieldMs');
  rejects({ minWaitMs: 9, maxWaitMs: 1 }, 'minWaitMs > maxWaitMs');
  rejects({ pollIntervalMs: 9, maxWaitMs: 8 }, 'pollIntervalMs > maxWaitMs（R29-d 配对）');
  rejects({ defaultYieldMs: 99 }, 'defaultYieldMs 超出让出区间');
  rejects({ defaultYieldMs: 0.5 }, 'defaultYieldMs 低于让出下限');
  rejects({ defaultWaitMs: 99 }, 'defaultWaitMs 超出等待区间');
  rejects({ defaultWaitMs: 0.5 }, 'defaultWaitMs 低于等待下限');
});

test('T8：volatile 提交失败必须**响亮**，不能静默退回', () => {
  const code = stripComments(read('lib/settings.js'));
  // 快照缺席（宿主行未装载）可以安静退回（工具行有 stderr 通告）；但"提交后自检失败"
  // 必须 warn + stderr 说明——否则用户看到"保存成功"而行为停在旧值（缺陷形态）。
  assert.match(code, /volatile 提交后配置自检失败/, '刷新失败必须 warn 说明是哪次提交没生效');
  assert.match(code, /volatile 提交未生效/, '还必须有 stderr 审计行（emitLifecycleNotice）');
  const warnCount = (code.match(/logger\?\.warn\?\./g) ?? []).length;
  assert.ok(warnCount >= 1, 'lib/settings.js 里必须至少有一条 warn（非法值路径）');
});

test('T9：保存语义由官方模型承担——布尔为假即失败且草稿保留；恢复默认只暂存', async () => {
  // 宿主缺陷形态：`mutate()` 在 `!response.ok` 时
  // 只恢复读然后返回布尔假，**不抛错**——自绘的 try/catch 永远不进 catch，用户看到
  // 成功提示而写入已被拒绝。保存语义整体交给官方 `SettingsFormModel`：
  // 布尔为假 → `failed` 并**保留草稿**；成功 → 清草稿、由活 section 值回填。
  // 这里在沙箱里加载 CJS 包裹（primitives 用忠实替身），对**本包装配出来的模型**做行为验证。
  const { makePrimitivesDouble } = await import('./_primitives-double.mjs');
  const reactStub = { createElement: () => undefined, useState: () => [undefined, () => {}], useEffect: () => {}, useRef: (v) => ({ current: v }) };
  const double = makePrimitivesDouble(reactStub);
  const source = readFileSync(resolve(ROOT, 'client.js'), 'utf8');
  let loaded;
  new Function('window', source)({ __ModuleLoader__: { load: (spec) => { loaded = spec; } } });
  const product = loaded.factory((name) => (name === 'react' ? reactStub : double));
  assert.ok(product !== undefined, 'factory 必须产出模块');

  // ① 装配断言：specs 的字段键集合与 FIELDS 逐项相等——漏一个字段即红。
  const specs = product.makeSpecs();
  assert.deepEqual(specs.map((spec) => spec.field), product.FIELDS.map((field) => field.key),
    'specs 的字段键集合必须与 FIELDS 逐项相等（顺序也一致——保存的 op 顺序随之确定）');

  // ② 假 scope 必须给**完整** SettingsFormScope：模型构造时就 `scope.subscribe(...)`，
  //    缺 `subscribe` 必须当场抛错（"假件不许宽容"的一处落点）。
  const brokenScope = { getSnapshot: () => ({}), mutate: async () => true };
  assert.throws(() => new double.SettingsFormModel(brokenScope, []),
    /subscribe is not a function/,
    'scope 缺 subscribe 必须在构造时抛错——模型靠它订阅快照替换');

  const snapshot = (revision, user, value) => ({
    status: 'ready',
    value: value ?? { jobKind: 'async-command', uiLang: 'auto' },
    base: {},
    user,
    revision,
    writable: true,
    mode: 'host'
  });
  const mutateCalls = [];
  const makeScope = (snap) => ({
    getSnapshot: () => snap,
    subscribe: () => () => {},
    mutate: async (ops, rev) => { mutateCalls.push({ ops, rev }); return mutateResult; }
  });
  let mutateResult = true;
  let scope = makeScope(snapshot(7, {}));
  const model = new double.SettingsFormModel(scope, product.makeSpecs());
  const store = model.bind(() => ({ shell: model.shell(), jobKind: model.field('jobKind') }));
  const actions = model.actions();

  // ③ 改一个字段 → 保存（宿主接受）：mutate 恰一次、带读取时的 revision、成功后草稿清空。
  //    官方 `actions().save` 是按钮接线的即发即弃形态（不返回 Promise）；可等待的
  //    驱动走同一底层 `model.save()`（actions.save 调的就是它）。
  actions.edit('jobKind', 'my-kind');
  await model.save();
  assert.equal(mutateCalls.length, 1, '有改动时 mutate 必须恰一次（判据 8）');
  assert.deepEqual(mutateCalls[0].ops, [{ op: 'set', path: ['jobKind'], value: 'my-kind' }],
    '保存必须把改动做成 set op 交给宿主');
  assert.equal(mutateCalls[0].rev, 7, '写入必须带暂存开始时的 revision（revision 栅栏）');
  assert.equal(store.getSnapshot().shell.dirty, false, '成功后草稿清空 ⇒ 不再 dirty');

  // ④ 无改动再保存：不得再发写（空暂存在模型里直接返回，判据 8 的"无改动时不多发"）。
  await model.save();
  assert.equal(mutateCalls.length, 1, '无改动时不得多发 mutate（模型对空 plan 直接返回）');

  // ⑤ 失败路径（判据 6）：宿主拒绝（mutate 回 false）→ failed 且草稿仍在。
  mutateResult = false;
  actions.edit('jobKind', 'rejected-kind');
  await model.save();
  const failedState = store.getSnapshot();
  assert.equal(mutateCalls.length, 2, '失败的保存也是一次 mutate（本用例的驱动必须真的走到保存路径）');
  assert.equal(failedState.shell.failed, true, '布尔为假必须落 failed（不抛错、不静默）');
  assert.equal(failedState.jobKind.text, 'rejected-kind', '失败的保存必须保留草稿（使用者改得动而不是重打）');
  assert.equal(failedState.shell.dirty, true, '草稿仍在 ⇒ 仍 dirty');
  mutateResult = true;

  // ⑥ 恢复默认只暂存（判据 3）：点「恢复默认」不发写；保存时才发 unset。
  scope = makeScope(snapshot(8, { jobKind: 'old-kind' }));
  const model2 = new double.SettingsFormModel(scope, product.makeSpecs());
  const store2 = model2.bind(() => ({ shell: model2.shell(), jobKind: model2.field('jobKind') }));
  const actions2 = model2.actions();
  const beforeReset = mutateCalls.length;
  assert.equal(store2.getSnapshot().jobKind.overridden, true,
    'user 层在场的字段必须带覆盖徽标（在场即覆盖，与值无关）');
  actions2.resetField('jobKind');
  assert.equal(mutateCalls.length, beforeReset, '恢复默认不得直接发写（只暂存——判据 3 的保存前半）');
  assert.equal(store2.getSnapshot().jobKind.text, '',
    '恢复默认的暂存文本 = 复合层基准的格式化（这里 base 缺省 ⇒ 空串）');
  assert.equal(store2.getSnapshot().jobKind.overridden, false,
    '徽标预演保存结果：暂存的是清除 ⇒ 不再显示覆盖');
  await model2.save();
  const lastCall = mutateCalls[mutateCalls.length - 1];
  assert.deepEqual(lastCall.ops, [{ op: 'unset', path: ['jobKind'] }],
    '保存把"恢复默认"做成 unset op（清除用户层覆盖）');
  model.dispose();
  model2.dispose();
});

test('T9b：成功回填生效值、失败保留草稿；卸载丢弃草稿', async () => {
  // 判据是**行为**口径：成功 ⇒ 草稿清空、字段由活 section 值回填（宿主静默丢写的
  // 可见后果就是"字段回到生效值"，谎报成功没有藏身处）；失败 ⇒ 草稿保留；卸载 ⇒ 丢弃。
  const { makePrimitivesDouble } = await import('./_primitives-double.mjs');
  const reactStub = { createElement: () => undefined, useState: () => [undefined, () => {}], useEffect: () => {}, useRef: (v) => ({ current: v }) };
  const double = makePrimitivesDouble(reactStub);
  const source = readFileSync(resolve(ROOT, 'client.js'), 'utf8');
  let loaded;
  new Function('window', source)({ __ModuleLoader__: { load: (spec) => { loaded = spec; } } });
  const product = loaded.factory((name) => (name === 'react' ? reactStub : double));

  let snap = { status: 'ready', value: { jobKind: 'old' }, base: {}, user: {}, revision: 3, writable: true };
  const mutateCalls = [];
  let mutateOk = true;
  const scope = {
    getSnapshot: () => snap,
    subscribe: () => () => {},
    mutate: async (ops, rev) => { mutateCalls.push({ ops, rev }); return mutateOk; }
  };
  const model = new double.SettingsFormModel(scope, product.makeSpecs());
  const store = model.bind(() => ({ shell: model.shell(), jobKind: model.field('jobKind') }));
  const actions = model.actions();

  // ① 成功路径：保存被接受、宿主写进新值（快照换新）⇒ 字段回到生效值、不再 dirty。
  actions.edit('jobKind', 'new');
  await actions.save();
  snap = { status: 'ready', value: { jobKind: 'new' }, base: {}, user: { jobKind: 'new' }, revision: 4, writable: true };
  model.publish();
  const after = store.getSnapshot();
  assert.equal(after.jobKind.text, 'new', '成功后字段由活 section 值回填（回到生效值）');
  assert.equal(after.shell.dirty, false, '成功后草稿清空');

  // ② 失败路径：草稿保留（T9 ⑤ 的口径在"回填生效值"对照下再钉一次）。
  mutateOk = false;
  actions.edit('jobKind', 'draft-kept');
  await actions.save();
  assert.equal(store.getSnapshot().jobKind.text, 'draft-kept', '失败的保存必须保留草稿');
  mutateOk = true;

  // ③ 卸载丢弃（判据 9 的模型侧）：SettingsForm 卸载时调 onDiscard（接线在卡片），
  //    模型的 discard 清空暂存 ⇒ 字段回到生效值。真机的"离开页面再回来"由端到端验证。
  actions.edit('jobKind', 'to-be-discarded');
  assert.equal(store.getSnapshot().shell.dirty, true, '丢弃前必须有暂存（本用例的驱动必须真的改过）');
  actions.discard();
  const discarded = store.getSnapshot();
  assert.equal(discarded.jobKind.text, 'new', '丢弃后字段回到生效值（暂存清空、由 section 回填）');
  assert.equal(discarded.shell.dirty, false, '丢弃后不再 dirty');
  model.dispose();
});

test('T10：宿主侧的 volatile 提交必须真的到达预设工具的描述', async (t) => {
  // 缺陷形态：就地刷新函数没问题，但**触发通道不存在**。
  // 通道是：设置表单提交 → loader 就地提交 fiber config → 向宿主行 fiber 派发
  // `loader/volatile-update` → 快照重播 + refresh-bus 广播 → 工具行就地刷新描述。
  //
  // 这条用例走**真实 cordis 调用链**：两个层各自装载（工具行带 toolName、宿主行不带），
  // 然后在宿主行上下文上真实派发 volatile-update，断言描述变了。
  // cordis（经 cosmokit 传递依赖）与宿主入口任一不可解析（离线环境）即跳过。
  const cordisModule = await loadOfflineSafe('@deepseek-ai/cordis');
  const cosmokitModule = await loadOfflineSafe('@deepseek-ai/cosmokit');
  const preset = await loadOfflineSafe('../lib/index.js');
  if (cordisModule === undefined || cosmokitModule === undefined || preset === undefined) {
    t.skip(HOST_SKIP_REASON);
    return;
  }
  const bus = await import('../lib/refresh-bus.js');
  const { readSnapshot, clearSnapshot } = await import('../lib/settings.js');
  const { Context } = cordisModule;
  const { createVolatile, updateVolatile } = cosmokitModule;
  clearSnapshot();

  const registeredTools = new Map();
  const services = {
    tools: { register: (definition) => { registeredTools.set(definition.name, definition); return () => registeredTools.delete(definition.name); } },
    jobs: { list: () => [], get: () => undefined, start: () => 'j', wait: async () => ({}), read: () => ({ chunks: [] }) },
    shell: { resolve: (resource) => resource, async execute() { throw new Error('unused'); } },
    shellEnv: { collect: () => Object.freeze({}) },
    subagents: { listChildren: async () => [] },
    timer: { timeout: () => () => {}, interval: () => () => {} },
    // 模型选择的第七服务：挂载级假件只需"无 policy"初值形态。
    sessionProjections: { stateOf: () => null },
    // 第八服务：公开 Agent 注册表（挂载级假件只需"查无驻留"形态）。
    agents: { get: () => undefined },
    // 第九服务：会话当前有效目录（挂载级假件返回固定目录即可）。
    workingDirectory: { ensure: async () => 'D:\\work' },
    logger: { info() {}, warn() {}, debug() {} }
  };

  const mount = async (ctx, plugin, config) => {
    const fork = ctx.plugin(plugin, config);
    for (let turn = 0; turn < 64 && fork.state !== 2; turn += 1) await Promise.resolve();
    return fork;
  };

  // ① 预设层（工具行）：快照缺席是合法状态——工具退本行默认值（stderr 通告）。
  const presetCtx = new Context();
  for (const [name, value] of Object.entries(services)) presetCtx.provide(name, value);
  const presetFork = await mount(
    presetCtx,
    { name: preset.name, inject: preset.inject, Config: preset.Config, apply: preset.apply },
    { toolName: 'async_run' }
  );
  assert.equal(presetFork.state, 2, '预设层必须激活');
  const tool = registeredTools.get('async_run');
  assert.ok(tool !== undefined, '工具必须注册');
  assert.ok(bus.listenerCount() >= 1, '预设层装载后登记表里必须有刷新回调');
  assert.match(tool.description, /pass yield_ms, range 20000–600000 ms/, '快照缺席时描述用本行默认值');

  // ② 宿主侧（同一插件、行配置没有 toolName）：首播快照。settings 子树形态：
  //    20 个可编辑字段住在 `settings` 键下（设计 §5.1——新根形态；PRESET-BIND-01 后含 boundPresets）。
  const hostCtx = new Context();
  for (const [name, value] of Object.entries(services)) hostCtx.provide(name, value);
  const hostFork = await mount(
    hostCtx,
    { name: preset.name, inject: preset.inject, Config: preset.Config, apply: preset.apply },
    { settings: { maxWaitMs: 600000 } }
  );
  assert.equal(hostFork.state, 2, '宿主角色必须激活');
  assert.equal(registeredTools.size, 1,
    `宿主角色不得注册工具（实际有 ${[...registeredTools.keys()].join('、')}）`);
  assert.ok(readSnapshot() !== undefined, '宿主行装载必须首播快照');

  // ③ volatile 提交：照 loader `_commitVolatile` 的同款方式**原地**改 Ref
  //    （`updateVolatile(ref, createVolatile(newValue))`，`cosmokit/lib/index.js:149-151`），
  //    再在 **fiber 自己的 ctx** 上派发事件（loader 也是 `fiber.ctx.emit`，cordis 的
  //    事件向上冒泡，从根 ctx 派发到不了 fiber 的监听）——快照必须重播、描述必须就地刷新。
  assert.equal(typeof hostFork.config.settings?.get, 'function',
    'fiber.config 的 settings 子树必须是 Ref（Schema.resolve 包的 createVolatile）——不是的话就地提交链不成立');
  const before = tool.description;
  updateVolatile(hostFork.config.settings, createVolatile({
    ...hostFork.config.settings.get(),
    maxWaitMs: 130000,
    defaultYieldMs: 5000,
    // 出厂 minYieldMs=20000 会把 defaultYieldMs=5000 顶爆组合校验（快照重播
    // 拒绝、保旧值）——显式给出合法下限，测的仍是「提交→重播→描述刷新」链。
    minYieldMs: 1000
  }));
  hostFork.ctx.emit('loader/volatile-update');
  // 快照重播是同步的（先于 refresh-bus 的动态 import）；描述刷新要等微任务+宏任务。
  assert.equal(readSnapshot().maxWaitMs, 130000, '事件派发后快照必须同步重播');
  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));

  assert.notEqual(tool.description, before,
    'volatile 提交后描述必须变化——否则通道是断的（行为活、描述死）');
  const range = /Per-call wait budgets must be passed explicitly, range (\d+)–(\d+) ms;/.exec(tool.description);
  assert.deepEqual([range?.[1], range?.[2]], ['20000', '130000'], '描述里的等待区间必须更新');
  assert.match(String(tool.parameters.properties.yield_ms.description), /Defaults to 5000/,
    '参数说明也必须更新');

  // ④ 一个回调抛错不得让整条通知停摆，也不得冒泡进宿主上下文。
  const offBad = bus.onSettingsChanged(() => { throw new Error('故意失败'); });
  assert.doesNotThrow(() => hostFork.ctx.emit('loader/volatile-update'), '通知不得冒泡');
  offBad();

  // ⑤ 卸载：宿主行卸载清快照（需求 §7.2 生命周期释放），工具行卸载注销刷新回调。
  const beforeUnload = bus.listenerCount();
  await presetFork.dispose();
  assert.ok(bus.listenerCount() < beforeUnload, '工具行卸载后必须注销回调');
  await hostFork.dispose();
  assert.equal(readSnapshot(), undefined, '宿主行卸载必须清空快照（R17：效应跟随生命周期）');
  clearSnapshot();
});

test('T11（R6）：包清单事实必须自洽', () => {
  // 两条都是"静默不报错"的类型，所以必须显式断言：
  //
  // ① `files` / `exports` 里的幽灵条目：`npm pack` 会静默忽略不存在的路径，于是
  //    "清单里每个文件都存在"这条验收永远不成立却看不出来。
  // ② 不得依赖宿主包 dsh-async-tools-host——任何依赖引用都等于"装不上还挂着名"。
  const mainPkg = JSON.parse(readFileSync(resolve(ROOT, 'package.json'), 'utf8'));

  for (const file of mainPkg.files ?? []) {
    // `presets` 与 `lib` 是目录，同样要求存在。
    assert.ok(existsSync(resolve(ROOT, file)), `files 里的 ${file} 不存在——npm pack 会静默忽略它，这条验收就成了空话`);
  }
  for (const [sub, target] of Object.entries(mainPkg.exports ?? {})) {
    const rel = typeof target === 'string' ? target : target?.default;
    if (typeof rel !== 'string') continue;
    assert.ok(existsSync(resolve(ROOT, rel.replace(/^\.\//, ''))),
      `exports["${sub}"] 指到的 ${rel} 不存在——客户端模块图按它取件，静默失效`);
  }

  assert.equal(mainPkg.dependencies?.['dsh-async-tools-host'], undefined,
    '不得依赖宿主包 dsh-async-tools-host');
  assert.equal(mainPkg.peerDependencies?.['dsh-async-tools-host'], undefined,
    '同上：peerDependencies 也不得依赖 dsh-async-tools-host');
});

test('T13：静态 inject 九项服务；设置链不引入任何服务依赖', () => {
  // 唯一的静态 `inject` 在 `lib/index.js`（工具角色的九项固定依赖，宿主行共用；
  // `sessionProjections` 是模型选择的白名单读取，`workingDirectory` 是 async_run
  // 的会话当前有效目录）。
  // `settings` / `agentPresets` 不得出现在其中：写了就等于要求"这个部署必须有它们"，
  // 缺一个就让整行不激活 → 升级成 dsh 启动失败。设置快照链**不依赖任何
  // 服务**（宿主行的活配置经 apply 的第二参取得——cordis 没有 `ctx.config` 访问口，
  // volatile 提交监听挂在宿主行自己的 ctx 上），所以这两个名字没有
  // 存在的理由。
  const code = stripComments(read('lib/index.js'));
  const injectMatch = code.match(/export const inject\s*=\s*(\[[^\]]*\])/);
  assert.ok(injectMatch !== null, '入口必须显式声明 inject');
  const declared = JSON.parse(injectMatch[1].replace(/'/g, '"'));
  for (const name of ['settings', 'agentPresets']) {
    assert.ok(
      !declared.includes(name),
      `静态 inject 不得包含 ${name}：缺该服务的部署会让整行不激活，升级成 dsh 启动失败`
    );
  }
  // 宿主半边没有 `ctx.get`（设置快照不查服务）、也不等任何服务；有
  // 运行时 `ctx.inject`：纪律段只等 systemPrompt（预设过滤两服务经
  // `ctx.get` 在 text 内**组稿期现读**——需求 §6.3：c 防线按目标会话实际预设
  // 过滤；不进等待名单，服务缺席 ⇒ 空串 ⇒ 段不出现，失效安全 = 关）、提问能力检查
  // 的 remoteAccess 段（round-3 ASK-SUBMISSION-SCOPE-01：动态读部署侧授权配置
  // 标识，服务缺席＝unknown＝检查保持不放行，**独立 fiber** 不拦三服务段激活）与提问
  // 接线的三服务段（ask 批次登记要读会话/投影/子代理）。静态 inject 列表依旧
  // 不动、快照链依旧零服务依赖。除此之外的任何服务等待仍然禁止——`settings`/
  // `agentPresets` 那类"缺服务整行不激活"的等待形态没有回潮的理由。
  const hostCode = stripComments(read('lib/host.js'));
  const hostInjects = [...hostCode.matchAll(/ctx\.inject\(\s*(\[[^\]]*\])/g)].map((m) => m[1]);
  assert.deepEqual(hostInjects,
    ["['systemPrompt']", "['remoteAccess', 'typertGateway', 'typert']", "['sessions', 'sessionProjections', 'agents']"],
    '宿主半边只允许 R28 纪律段、ask 能力检查（remoteAccess）与 R30 提问接线三个运行时注入；其余服务等待仍禁止（快照链零服务依赖）');
  // 宿主半边的 `ctx.get` 只服务于纪律段 text 的预设过滤（sessions/sessionProjections
  // 两服务的现读，各一处）——设置快照链（`attachSnapshotSource`）依旧零服务读取，
  // 其它任何服务探测都没有存在的理由。
  const hostGets = [...hostCode.matchAll(/ctx\.get\(\s*'([^']+)'\s*\)/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(hostGets)].sort(), ['sessionProjections', 'sessions'],
    '宿主半边 ctx.get 只许读预设过滤两服务（组稿期现读，缺席=关）');
});

test('T14（R10）：卡片样式必须走主题变量，不得写死颜色', () => {
  const code = clientCode();
  // ## 这条判据守什么
  //
  // 颜色若**写死**成浅色主题的取值，深色主题下渲染出来是页面中央一块
  // **白底黑框**的输入区，与周围完全脱节——而**单元测试、真机验收全都不会红**。
  //
  // 宿主自己的 `fields.module.css` **唯一的固定色是 `#0000`（透明）**，
  // 其余全走 CSS 变量。所以正确做法不是"再挑一组好看的固定色"，而是用同一批变量。
  assert.doesNotMatch(code, /#[0-9a-fA-F]{3,8}\b/, '卡片不得写死颜色（要跟随深浅主题，用 --dsw-alias-* 变量）');
  assert.doesNotMatch(code, /\brgba?\(/, '卡片不得写死颜色（同上）');
  // 正面：确实是靠主题变量在取色，且取的是宿主那一套。
  assert.match(code, /var\(--dsw-alias-bg-layer-3\)/, '输入框底色要取宿主的层次底色变量');
  assert.match(code, /var\(--dsw-alias-label-primary\)/, '主文字要取宿主的主文字变量');
  assert.match(code, /var\(--dsw-alias-border-l4\)/, '输入框边框要取宿主的边框变量');
});

test('T16：plugins.bundle.config keyed 槽契约 + 毫秒换算秒读数', async () => {
  // 卡片壳（标题/图标/面包屑/折叠）由宿主画，本组件只出 summary/page 两个视图；
  // 折叠语义由宿主提供，视觉探针在真机上验。
  const code = clientCode();

  // ① 视图分派：`page` 渲染表单（bundle 槽只请求这一个视图），其余视图给一句话回退。
  assert.match(code, /props\.view !== "page"/, '必须按 view 分派：page 出表单、其余出 summary 一句话');
  // loading/unavailable/只读三种态都由官方 `SettingsForm` 渲染：
  // `!state.available` → `labels.unavailable`，`!state.writable` → `labels.readOnly`。
  // 行为侧在 T18 里用 loading 快照验（渲染出 unavailable 文案而不是白屏）。
  assert.match(code, /unavailable: t\("unavailable"\)/, '不可用态文案必须交给官方框架渲染（labels.unavailable）');
  assert.match(code, /readOnly: t\("readOnly"\)/, '只读态文案必须交给官方框架渲染（labels.readOnly）');
  // ② 两段读数的**行为侧**在 T18 与 ③-b 里判（按 ` · ` 切段、随键入实时、
  //    亚 10 ms、空姿态）；这里只保留接线锚——说明行由 `composeHint` 单点拼出
  //    （它拿得到生效值与暂存文本两个输入，缺一个输入段就无从谈起）。
  assert.match(code, /var hint = composeHint\(t, field, runtimeEffectiveMs\(state, field\.key\),/,
    '说明行必须由 composeHint 以（运行时生效值, 暂存文本, 是否有草稿）拼出——生效段才有运行时数据源');

  // ③ 秒数换算行为（浏览器外可验证，词典键化后用 zh 词典当 t）：secondsNumber
  //    只出数值文本（整数秒不带小数、小数保留两位）；亚 10 ms 与无效值返回空串
  //    交上层占位。secondsWord 出完整秒读数词（单位/短句来自词典键
  //    readout.secondsUnit／readout.subSecond——需求 5.7.4 秒数读数行）。
  const { makePrimitivesDouble } = await import('./_primitives-double.mjs');
  const made16 = [];
  const reactRecord = {
    createElement: (type, props, ...children) => {
      const element = { type, props: props ?? {}, children };
      made16.push(element);
      return element;
    },
    useState: () => [undefined, () => {}], useEffect: () => {}, useRef: (v) => ({ current: v })
  };
  const double = makePrimitivesDouble(reactRecord);
  const source = readFileSync(resolve(ROOT, 'client.js'), 'utf8');
  let loaded;
  new Function('window', source)({ __ModuleLoader__: { load: (spec) => { loaded = spec; } } });
  const product = loaded.factory((name) => (name === 'react' ? reactRecord : double));
  const zhT = (key) => product.DICTIONARIES.zh[key];
  assert.equal(typeof product.secondsNumber, 'function', 'secondsNumber 必须导出（浏览器外判据）');
  assert.equal(product.secondsNumber(20000), '20', '20000 ms → "20"');
  assert.equal(product.secondsNumber(1500), '1.5', '1500 ms → "1.5"');
  assert.equal(product.secondsNumber(250), '0.25', '250 ms → "0.25"');
  assert.equal(product.secondsNumber(4), '', '4 ms → 空（亚 10 ms 由 secondsWord 出短句）');
  assert.equal(product.secondsNumber(9), '', '9 ms → 空（亚 10 ms 上界内侧）');
  assert.equal(product.secondsNumber(10), '0.01', '10 ms → "0.01"（恰好可表示）');
  assert.equal(product.secondsNumber(999), '1', '999 ms → "1"（两位舍入进位，不带拖零）');
  assert.equal(product.secondsNumber(0), '', '0 不得显示读数（不是有效的时长）');
  assert.equal(product.secondsNumber(-5), '', '负数不得显示读数');
  assert.equal(product.secondsNumber('x'), '', '非数字不得显示读数');
  assert.equal(typeof product.secondsWord, 'function', 'secondsWord 必须导出（秒读数词判据）');
  assert.equal(product.secondsWord(zhT, 20000), '20 秒', '20000 ms → "20 秒"（单位来自词典）');
  assert.equal(product.secondsWord(zhT, 1500), '1.5 秒', '1500 ms → "1.5 秒"');
  assert.equal(product.secondsWord(zhT, 4), '小于 0.01 秒', '4 ms → 词典短句（亚 10 ms 正值）');
  assert.equal(product.secondsWord(zhT, 0), null, '0 → null（调用方按未知/占位处理）');
  assert.equal(product.secondsWord(zhT, -5), null, '负数 → null');

  // ③-b composeHint 行为（两段形状、换行、分隔符、秒读数词、空姿态）：
  //    t 直接用 zh 词典（键真、占位符真——readout.current/unsaved 带 {值} 占位，
  //    没有占位替换会让"值没填进去"漏过）。非毫秒字段无读数；两段相等也不隐藏；
  //    四「—」字段（hint 键缺席）读数行独立在场（设计 §5.4）；生效值不可核实
  //    → readout.unknown。
  assert.equal(typeof product.composeHint, 'function', 'composeHint 必须导出（读数拼接的浏览器外判据）');
  assert.equal(typeof product.draftReadout, 'function', 'draftReadout 必须导出（输入段姿态的浏览器外判据）');
  const msField = { key: 'defaultYieldMs', ms: true };
  const plainField = { key: 'jobKind' };
  const dashField = { key: 'minYieldMs', ms: true };
  /** 说明行 children → {desc, hasBr, eff, effClass, input, inClass, dot}（结构读数，非字符串比对）。 */
  const shapeOf = (children) => {
    const list = Array.isArray(children) ? children : [children];
    const spans = list.filter((child) => child !== null && typeof child === 'object' && child.type === 'span');
    // 本用例的 createElement 替身把 children 放在元素顶层（T18 的 shim 放进 props——两处读法兼容）。
    const kidsOf = (node) => node.children ?? node.props.children;
    const textOf = (span) => {
      const kids = kidsOf(span);
      return Array.isArray(kids) ? kids.join('') : String(kids);
    };
    return {
      desc: String(list[0]),
      hasBr: list.some((child) => child !== null && typeof child === 'object' && child.type === 'br'),
      dot: list.includes(' · ') ? ' · ' : undefined,
      eff: spans[0] === undefined ? undefined : textOf(spans[0]),
      effClass: spans[0] === undefined ? '' : String(spans[0].props.className),
      input: spans[1] === undefined ? undefined : textOf(spans[1]),
      inClass: spans[1] === undefined ? '' : String(spans[1].props.className)
    };
  };
  assert.equal(product.composeHint(zhT, plainField, 20000, 'my-kind', false),
    product.DICTIONARIES.zh['hint.jobKind'], '非毫秒字段不得有任何读数段');
  let shape = shapeOf(product.composeHint(zhT, msField, 20000, '20000', false));
  assert.ok(shape.desc === product.DICTIONARIES.zh['hint.defaultYieldMs'] && shape.hasBr,
    '毫秒字段的说明行 = 字段说明 + 换行 + 生效段（无草稿不渲染分隔符与输入段）');
  assert.equal(shape.eff, '生效：20 秒', '生效段 = readout.current 填秒读数词（无毫秒、无等号）');
  assert.equal(shape.input, undefined, '无草稿（plan 无条目）时不得出现「待保存」段');
  assert.equal(shape.dot, undefined, '无草稿时不渲染分隔符文本节点');
  assert.ok(!shape.inClass.includes('ats-sec-invalid'), '合法草稿不得带非法标记');
  shape = shapeOf(product.composeHint(zhT, msField, 500, '04321', true));
  assert.equal(shape.eff, '生效：0.5 秒');
  assert.equal(shape.input, '待保存：4.32 秒', '输入段取解析值的换算（04321 → 4.32 秒），未保存就反映键入');
  assert.equal(shape.dot, ' · ', '有草稿时两段之间用「 · 」并列');
  shape = shapeOf(product.composeHint(zhT, msField, 500, '4', true));
  assert.equal(shape.eff, '生效：0.5 秒', '生效段不动');
  assert.equal(shape.input, '待保存：小于 0.01 秒', '逐位键入的中间态给亚 10 ms 读数（不得 0 秒、不得消失）');
  shape = shapeOf(product.composeHint(zhT, msField, 500, '', true));
  assert.equal(shape.eff, '生效：0.5 秒', '空草稿：生效段仍在');
  assert.equal(shape.input, '待保存：—', '空文本 → 输入段 — 占位（不残留旧读数、不给秒数）');
  assert.ok(!shape.inClass.includes('ats-sec-invalid'), '空草稿不是非法（清除覆盖的意图），不得标红');
  shape = shapeOf(product.composeHint(zhT, msField, 500, '  ', true));
  assert.equal(shape.input, '待保存：—', '纯空白等同空文本（按 trim 后判空）');
  for (const bad of ['abc', '0', '-3']) {
    shape = shapeOf(product.composeHint(zhT, msField, 500, bad, true));
    assert.equal(shape.input, '待保存：—', `${bad} → 输入段 — 占位`);
    assert.ok(shape.inClass.includes('ats-sec-invalid'), `${bad} → 输入段带非法标记（颜色侧走 state-error）`);
    assert.equal(shape.eff, '生效：0.5 秒', `${bad} → 生效段仍在`);
  }
  shape = shapeOf(product.composeHint(zhT, msField, undefined, '20000', false));
  assert.equal(shape.eff, '生效：未知', '生效值不可核实 → 词典 readout.unknown（未知）');
  assert.equal(shape.input, undefined, '生效值不可核实且无草稿 → 只有生效段');
  // 四「—」字段：hint 键缺席 → 说明退场、读数行独立在场（首个成员是换行元素）。
  const dashRow = product.composeHint(zhT, dashField, 20000, '20000', false);
  assert.ok(Array.isArray(dashRow), '无 hint 的毫秒字段返回读数行数组（而非 undefined）');
  shape = shapeOf(dashRow);
  assert.ok(shape.hasBr, '读数行独立在场：换行元素是首成员');
  assert.equal(shape.eff, '生效：20 秒', '「—」字段的读数照常换算');
  assert.equal(shape.input, undefined, '「—」字段无草稿时同样只有生效段');
  assert.deepEqual(product.draftReadout(zhT, '4321'), { fill: '4.32 秒', invalid: false }, 'draftReadout：正数 → 秒读数词');
  assert.deepEqual(product.draftReadout(zhT, ''), { fill: '—', invalid: false }, 'draftReadout：空 → — 不标非法');
  assert.deepEqual(product.draftReadout(zhT, 'abc'), { fill: '—', invalid: true }, 'draftReadout：非数字 → — 标非法');
  assert.equal(product.ENTRY, 'async-tools-host', 'ENTRY 导出必须等于宿主行 id（三同串）');

  // ④ 槽位注册的**运行期**判据：静态 grep 只能证明"源码里出现过某个词"，
  //    证明不了"注册真的发生、键真的等于包名、绑定的是本包词典"。这一条同时就是
  //    可推翻对照：删掉卡片注册 → registrations 为空；改错槽键 → 键比对变红。
  const registrations = [];
  const fakeCtx = {
    locale: { register: function () { return function () {}; } },
    configForms: {
      whileServed: function (ids, load) { return load(); },
      get: function () {
        return { getSnapshot: () => ({ status: 'ready', value: {}, user: {} }), subscribe: () => () => {}, mutate: async () => true };
      }
    },
    // ask 接线的两个 effect 需要 remote（$mount 挂命名空间）与 uiWorkspace（跳转动作）。
    remote: { $mount: function () { return Promise.resolve(function () {}); }, $on: function () { return function () {}; } },
    // connection/reset 是预设目录刷新通知的宿主接口（PRESET-BIND-01）。
    on: function () { return function () {}; },
    uiWorkspace: { openSession: function () {} },
    // ask 座位在 $mount 生效后经**动态** ctx.inject(['remote.async-tools-ask'])
    // 装配（自 mount 命名空间的取用口径——不能直接读 ctx.remote 下标）；注入即回调。
    // 预设目录服务（remote.agentPresets）经同一动态 inject 形态注入。
    inject: function (list, fn) {
      fn({ remote: { 'async-tools-ask': {}, agentPresets: { list: function () { return Promise.resolve({ ok: true, value: { presets: [] } }); } } } });
    },
    slots: {
      inject: function (slotName, load) { return load(); },
      register: function (options, Component) { registrations.push({ options: options, Component: Component }); }
    },
    effect: function (fn) { return fn(); }
  };
  product.apply(fakeCtx);
  // ask 座位在 $mount promise 的微任务之后注册（真机同款顺序）——冲两轮微任务再数。
  await Promise.resolve();
  await Promise.resolve();
  // apply() 注册**三**个座位：设置卡 + ask overlay + ask sidebar（后两个默认关——
  // 计数 0 时组件渲染 null，注册本身在场是零行为口径的一部分：渲染 null = 无行为）。
  assert.equal(registrations.length, 3, 'apply() 注册一张设置卡 + 两个 ask 座位');
  const registered = registrations[0].options;
  assert.equal(registered.name, 'plugins.bundle.config', '槽位名必须是 plugins.bundle.config（bundle 页槽）');
  assert.equal(registered.key, 'dsh-async-tools', 'bundle 槽的键必须是被配置的包名');
  assert.equal(registered.key, product.PACKAGE_NAME, '槽键必须等于包名常量（不是 `<包名>#<行 id>`）');
  assert.equal(product.SLOT_NAME, 'plugins.bundle.config', 'SLOT_NAME 导出必须与注册的槽一致');
  assert.equal(registered.locale, 'settings.async-tools', '卡片必须绑本插件的词典命名空间');
  assert.equal(typeof registrations[0].Component, 'function', '注册的必须是卡片组件');
  assert.equal(registrations[1].options.name, 'shell.overlay', 'ask overlay 座位 = shell.overlay（/G2：ui-layout 声明）');
  assert.equal(registrations[1].options.id, 'async-tools-ask', 'ask overlay 座位 id 固定');
  assert.equal(registrations[2].options.name, 'sidebar.footer.action', 'ask sidebar 座位 = sidebar.footer.action');
  assert.equal(typeof registrations[1].Component, 'function', 'overlay 座位注册的是组件');
  assert.equal(typeof registrations[2].Component, 'function', 'sidebar 座位注册的是组件');
});

// CL-INJECT（验收 ACCEPT-CLIENT-INJECT-01）：预设目录服务的动态注入按 fiber
// 生命周期管理——`ctx.inject` 同步返回 fiber（不因 `.then` 解包错认清理句柄），
// whileServed 退出清理调 `fiber.dispose()` **恰一次**，fiber 内部跑注入回调自身
// 返回的清理（清目录服务引用）；两轮服务周期（服务实现变化）各自独立装配，
// 重复清理幂等（fiber 句柄置空后不再 dispose）。
test('CL-INJECT：预设目录注入走 fiber 生命周期——dispose 恰一次、回调清理 detach、两轮服务周期', async () => {
  // 装置同 T16 的装载形态（window.__ModuleLoader__ 工厂 + React 原语替身）。
  const { makePrimitivesDouble } = await import('./_primitives-double.mjs');
  const reactRecord = {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    useState: () => [undefined, () => {}], useEffect: () => {}, useRef: (v) => ({ current: v })
  };
  const double = makePrimitivesDouble(reactRecord);
  const source = readFileSync(resolve(ROOT, 'client.js'), 'utf8');
  let loaded;
  new Function('window', source)({ __ModuleLoader__: { load: (spec) => { loaded = spec; } } });
  const product = loaded.factory((name) => (name === 'react' ? reactRecord : double));

  const fibers = [];        // 每次 agentPresets 注入产出的 fiber（按周期序）
  const servedLoads = [];   // whileServed 装载闭包（产品接线，可重跑＝服务周期重估）
  const servedCleanups = [];
  let attachRuns = 0;       // 注入回调执行次数（= 服务周期数）
  let detachRuns = 0;       // 回调清理（detach）执行次数
  let serviceId = 0;        // 每轮服务实现的标识（fiber 闭包捕获当轮）
  const registrations = [];
  const fakeCtx = {
    locale: { register: () => () => {} },
    configForms: {
      get: () => ({ getSnapshot: () => ({ status: 'ready', value: {}, user: {} }), subscribe: () => () => {}, mutate: async () => true }),
      // 真机同款：whileServed 条件内装配，返回退出清理；装载闭包记录在案
      //（产品接线原样可重跑＝第二服务周期）。
      whileServed: (ids, load) => {
        servedLoads.push(load);
        const off = load();
        servedCleanups.push(off);
        return off;
      }
    },
    remote: { $mount: () => Promise.resolve(() => {}), $on: () => () => {} },
    on: () => () => {},
    uiWorkspace: { openSession() {} },
    // 真机同款形态：ctx.inject 返回 fiber——宿主在 fiber 内跑回调，回调返回的
    // 清理函数挂到 fiber 生命周期（dispose 时执行）。ask 座位的动态注入
    //（remote.async-tools-ask）同走本口，返回最小 fiber 形状。
    inject: (list, fn) => {
      if (list[0] !== 'remote.agentPresets') {
        return { dispose() {} };
      }
      const currentService = { id: ++serviceId, list: () => Promise.resolve({ ok: true, value: { presets: [] } }) };
      let disposed = false;
      const cleanup = fn({ remote: { agentPresets: currentService } });
      attachRuns += 1;
      const fiber = {
        service: currentService,
        dispose: () => {
          if (disposed) throw new Error('fiber double-disposed');
          disposed = true;
          detachRuns += 1;
          cleanup();
        }
      };
      fibers.push(fiber);
      return fiber;
    },
    slots: { inject: (slot, load) => load(), register: (options, Component) => registrations.push({ options, Component }) },
    effect: (fn) => fn()
  };
  product.apply(fakeCtx);
  await Promise.resolve();
  await Promise.resolve();
  // 预设接线是 apply 里第一个 whileServed 装载（设置卡在其后）。
  assert.equal(attachRuns, 1, '首轮服务周期：注入回调执行一次');
  assert.equal(fibers.length, 1, '首轮：恰一个 fiber（同步返回本体）');
  assert.equal(fibers[0].service.id, 1, 'fiber 持当轮服务实现');

  // ① 退出清理（whileServed 条件失效）：产品清理调 fiber.dispose 恰一次，
  //    dispose 执行注入回调返回的清理（目录 detach）。
  servedCleanups[0]();
  assert.equal(detachRuns, 1, '① dispose 执行回调清理（目录 detach）恰一次');
  // ② 幂等：重复退出清理不再 dispose（产品清理把 fiber 句柄置空）。
  servedCleanups[0]();
  assert.equal(detachRuns, 1, '② 重复清理幂等（不再 dispose）');
  // ③ 第二轮服务周期（服务实现变化→whileServed 重跑同一装载闭包）：新 fiber、
  //    新当轮服务引用；退出同样 dispose 恰一次。
  const secondOff = servedLoads[0]();
  assert.equal(attachRuns, 2, '③ 第二轮注入回调执行');
  assert.equal(fibers.length, 2, '③ 第二轮新 fiber');
  assert.notEqual(fibers[1], fibers[0], '③ 新 fiber 本体');
  assert.equal(fibers[1].service.id, 2, '③ 第二轮闭包捕获新服务实现');
  secondOff();
  assert.equal(detachRuns, 2, '③ 第二轮退出 dispose 恰一次');
  secondOff();
  assert.equal(detachRuns, 2, '③ 第二轮重复清理同样幂等');
});

// G-CL（需求 5.7.4「授权无法确认」行的数据源）：目标继续授权状态模型
// （client.js createGoalStatus）——未注入／attach(undefined)／畸形回执一律回
// 未确认档，不让旧读数冒充当前授权事实；宿主回执三档切换；旧代回执零写入。
// 回执按宿主网关契约喂封套 `{ok:true, value:{status, generation, revision}}`
// （dsh-api-gateway 客户端 invoke() 不拆包）：未包装的裸值是畸形档，不得当成
// 已知读数；generation／revision 缺席或类型不符即代际无法确认。
// 装置同 T9/T16 的装载形态（window.__ModuleLoader__ 工厂 + 原语替身）。
test('G-CL：目标继续授权状态模型——未注入与畸形回执回未确认档、封套回执三档切换、字段只读一次、旧代回执零写入', async () => {
  const { makePrimitivesDouble } = await import('./_primitives-double.mjs');
  const reactStub = { createElement: () => undefined, useState: () => [undefined, () => {}], useEffect: () => {}, useRef: (v) => ({ current: v }) };
  const double = makePrimitivesDouble(reactStub);
  const source = readFileSync(resolve(ROOT, 'client.js'), 'utf8');
  let loaded;
  new Function('window', source)({ __ModuleLoader__: { load: (spec) => { loaded = spec; } } });
  const product = loaded.factory((name) => (name === 'react' ? reactStub : double));
  assert.equal(typeof product.createGoalStatus, 'function', 'createGoalStatus 必须导出（测试锚定口）');
  assert.equal(typeof product.createGoalStatus().invalidate, 'function',
    'invalidate 必须随模型导出（本包失效通知与重连「先置未知再重读」的入口）');
  /** 回执链是微任务：冲一个宏任务等全部在途回执落定。 */
  const tick = () => new Promise((resolve) => { setTimeout(resolve, 0); });
  const UNKNOWN = { status: 'unknown', settled: false };
  /** 宿主封套回执（dsh-api-gateway 客户端 invoke() 的结算形状）。 */
  const envelope = (status, generation = 1, revision = 1) =>
    ({ ok: true, value: { status, generation, revision } });
  /** 服务端 state() 的裸返回值——未经网关包装，客户端不应收到这种形状。 */
  const bare = (status, generation = 1, revision = 1) => ({ status, generation, revision });

  // ① 未注入（从未 attach）：refresh 不派服务读取，快照停在未确认档。
  const model = product.createGoalStatus();
  assert.deepEqual(model.store.getSnapshot(), { status: 'unknown', settled: false },
    '初始＝未确认档（未注入不得冒充任何档）');
  model.refresh();
  assert.deepEqual(model.store.getSnapshot(), { status: 'unknown', settled: false },
    '未注入的 refresh 不改档');
  // attach(undefined)：宿主作用域里没有本命名槽——同为「服务不在场」档。
  model.attach(undefined);
  await tick();
  assert.deepEqual(model.store.getSnapshot(), { status: 'unknown', settled: false },
    'attach(undefined) ＝ 服务不在场 → 未确认档');

  // ② 三档切换：宿主封套回执 enabled → disabled → unknown（成功读到回执即
  //    settled，「读到 unknown」与「没读到」是两个事实）。
  let reply = envelope('enabled', 1, 1);
  model.attach({ state: async () => reply });
  await tick();
  assert.deepEqual(model.store.getSnapshot(), { status: 'enabled', settled: true }, '封套回执 enabled → enabled 档');
  reply = envelope('disabled', 1, 2);
  model.refresh();
  await tick();
  assert.deepEqual(model.store.getSnapshot(), { status: 'disabled', settled: true }, '封套回执 disabled → disabled 档');
  reply = envelope('unknown', 1, 3);
  model.refresh();
  await tick();
  assert.deepEqual(model.store.getSnapshot(), { status: 'unknown', settled: true },
    '宿主侧 unknown 封套回执 → 未确认档且已落定（区分「读到 unknown」与「没读到」）');
  // 世代与事实序只核对形状、不比较新旧：服务重建（世代变大）与序号回退都照常落定。
  reply = envelope('enabled', 7, 0);
  model.refresh();
  await tick();
  assert.deepEqual(model.store.getSnapshot(), { status: 'enabled', settled: true },
    '世代 7、事实序 0 的封套回执照常落定（客户端不比较 generation／revision 的新旧）');

  // ③ 畸形回执（封套 ok:false／未包装的裸值／多层包装／status 越界或缺席／
  //    世代字段缺席或类型不符）→ 未确认档＋未落定：形状不明不当成功也不当拒绝。
  //    同一服务上逐个 refresh（不经 attach，排除「换代置未知」的影响）。
  const MALFORMED = [
    ['null', () => null],
    ['字符串', () => 'enabled'],
    ['undefined', () => undefined],
    ['status 越界', () => envelope('weird')],
    ['status 缺席', () => ({ ok: true, value: { generation: 1, revision: 1 } })],
    ['封套 ok:false', () => ({ ok: false, error: { code: 'gateway/internal', message: 'x' } })],
    ['ok 为字符串', () => ({ ok: 'true', value: bare('enabled') })],
    ['缺 ok', () => ({ value: bare('enabled') })],
    ['未包装的裸值', () => bare('enabled')],
    ['带 length 的裸值', () => ({ ...bare('enabled'), length: 0 })],
    ['value 为 null', () => ({ ok: true, value: null })],
    ['value 为数组', () => ({ ok: true, value: [bare('enabled')] })],
    ['多层包装', () => ({ ok: true, value: envelope('enabled') })],
    ['整体为数组', () => [envelope('enabled')]],
    // 数组回执同时带 ok 与合法 value：只有「result 须为非数组对象」这一条把它
    // 挡在未确认档（上一行的数组没有 ok，缺了这条判定同样回 null，钉不住它）。
    ['数组回执带 ok 与 value', () => Object.assign([bare('enabled')], { ok: true, value: bare('enabled') })],
    ['缺 generation 与 revision', () => ({ ok: true, value: { status: 'enabled' } })],
    ['缺 revision', () => ({ ok: true, value: { status: 'enabled', generation: 1 } })],
    ['generation 为字符串', () => ({ ok: true, value: bare('enabled', '1', 1) })],
    ['generation 为小数', () => ({ ok: true, value: bare('enabled', 1.5, 1) })],
    ['generation 为负数', () => ({ ok: true, value: bare('enabled', -1, 1) })],
    ['generation 超出安全整数', () => ({ ok: true, value: bare('enabled', 2 ** 53, 1) })],
    ['generation 为 NaN', () => ({ ok: true, value: bare('enabled', NaN, 1) })],
    ['revision 为负数', () => ({ ok: true, value: bare('enabled', 1, -1) })],
    ['revision 为 null', () => ({ ok: true, value: bare('enabled', 1, null) })]
  ];
  for (const [label, bad] of MALFORMED) {
    reply = bad();
    model.refresh();
    await tick();
    assert.deepEqual(model.store.getSnapshot(), UNKNOWN,
      `畸形回执（${label}）→ 未确认档且未落定`);
  }
  model.attach({
    state: async () => { throw new Error('rpc down'); }
  });
  await tick();
  assert.deepEqual(model.store.getSnapshot(), UNKNOWN, '读取抛错 → 未确认档且未落定');

  // ④ 回执字段取值抛错 → 未确认档且未落定，不停在先前的读数（判读函数整体
  //    承接；抛出若漏到落定链的空 catch，快照会停在下面的前置读数上）。
  model.attach({ state: async () => reply });
  reply = envelope('enabled', 2, 1);
  await tick();
  assert.deepEqual(model.store.getSnapshot(), { status: 'enabled', settled: true }, '前置：重新注入后读到 enabled');
  for (const [label, exploding] of [
    ['ok', () => ({ get ok() { throw new Error('ok getter exploded'); }, value: bare('enabled') })],
    ['value', () => ({ ok: true, get value() { throw new Error('value getter exploded'); } })],
    ['status', () => ({ ok: true, value: { get status() { throw new Error('status getter exploded'); }, generation: 1, revision: 1 } })],
    ['generation', () => ({ ok: true, value: { status: 'enabled', get generation() { throw new Error('generation getter exploded'); }, revision: 1 } })],
    ['revision', () => ({ ok: true, value: { status: 'enabled', generation: 1, get revision() { throw new Error('revision getter exploded'); } } })]
  ]) {
    reply = exploding();
    model.refresh();
    await tick();
    assert.deepEqual(model.store.getSnapshot(), UNKNOWN,
      `${label} 的 getter 抛错 → 未确认档且未落定（不停在先前的 enabled）`);
  }

  // ⑤ 字段只读一次：status 首读 'enabled'、后读 'disabled' → 只读一次，快照取
  //    首读值；generation、revision 同样各恰一次。
  const reads = { status: 0, generation: 0, revision: 0 };
  reply = {
    ok: true,
    value: {
      get status() { reads.status += 1; return reads.status === 1 ? 'enabled' : 'disabled'; },
      get generation() { reads.generation += 1; return 1; },
      get revision() { reads.revision += 1; return 1; }
    }
  };
  model.refresh();
  await tick();
  assert.deepEqual(reads, { status: 1, generation: 1, revision: 1 }, 'status、generation、revision 各只读一次');
  assert.deepEqual(model.store.getSnapshot(), { status: 'enabled', settled: true }, '快照取首读值（不吃后读的 disabled）');
  // 另一侧：status 首读 'disabled'、后读 'enabled'。enabled 路径上三档判定的
  // 后两次比较被 && 短路，二次读取只有在 disabled 路径才会真的发生——这一腿
  // 钉住 disabled 路径同样只读一次，快照取首读的 disabled。
  const readsAgain = { status: 0, generation: 0, revision: 0 };
  reply = {
    ok: true,
    value: {
      get status() { readsAgain.status += 1; return readsAgain.status === 1 ? 'disabled' : 'enabled'; },
      get generation() { readsAgain.generation += 1; return 1; },
      get revision() { readsAgain.revision += 1; return 1; }
    }
  };
  model.refresh();
  await tick();
  assert.deepEqual(readsAgain, { status: 1, generation: 1, revision: 1 }, 'disabled 路径上 status 同样只读一次');
  assert.deepEqual(model.store.getSnapshot(), { status: 'disabled', settled: true }, '快照取首读值（不吃后读的 enabled）');

  // ⑥ detach：已落定的读数即刻回未确认档（撤下事实不等待在途回执）。
  reply = envelope('enabled', 2, 1);
  model.refresh();
  await tick();
  assert.deepEqual(model.store.getSnapshot(), { status: 'enabled', settled: true }, '前置：重新读到 enabled');
  model.detach();
  assert.deepEqual(model.store.getSnapshot(), UNKNOWN,
    'detach 同步回未确认档（旧读数不得冒充当前事实）');

  // ⑦ 旧代回执零写入：attach 慢服务 A 后等首读真正进入对 A 的在途读取，再 attach
  //    服务 B——A 的回执迟到，按注入代际失配弃用，不覆盖 B 的读数。
  //    （refresh 在微任务里才调 service.state()，且读的是**当前** service——
  //    不先等一步就换代理，慢服务的 state 根本不会被调用。）
  let releaseA;
  const gate = new Promise((resolve) => { releaseA = resolve; });
  const model2 = product.createGoalStatus();
  model2.attach({
    state: async () => {
      await gate;
      return envelope('disabled', 9, 9);
    }
  });
  await Promise.resolve();
  model2.attach({ state: async () => envelope('enabled', 1, 1) });
  await tick();
  assert.deepEqual(model2.store.getSnapshot(), { status: 'enabled', settled: true },
    '新代理首读不被旧代理在途请求挡住');
  releaseA();
  await tick();
  assert.deepEqual(model2.store.getSnapshot(), { status: 'enabled', settled: true },
    '旧代理迟到回执按代际失配零写入（不覆盖新代理读数）');
});

// G-CL3（设计 §3.7.2「收到变更但未重读显示未知」）：先置未知再重读的触发——
// 注入变化（attach，服务在场时同样）与本包失效通知／重连（经 invalidate）在
// 重读回执返回之前就把已落定读数置回未确认档；普通重读（refresh：卡片装载、
// 保存结算及其后编辑）沿用上次读数到回执返回，状态行不闪现。装置同 G-CL。
test('G-CL3：目标继续授权状态模型——attach 与 invalidate 先置未知再重读、refresh 沿用旧读数、未确认档上 invalidate 不增发布', async () => {
  const { makePrimitivesDouble } = await import('./_primitives-double.mjs');
  const reactStub = { createElement: () => undefined, useState: () => [undefined, () => {}], useEffect: () => {}, useRef: (v) => ({ current: v }) };
  const double = makePrimitivesDouble(reactStub);
  const source = readFileSync(resolve(ROOT, 'client.js'), 'utf8');
  let loaded;
  new Function('window', source)({ __ModuleLoader__: { load: (spec) => { loaded = spec; } } });
  const product = loaded.factory((name) => (name === 'react' ? reactStub : double));
  const tick = () => new Promise((resolve) => { setTimeout(resolve, 0); });
  const UNKNOWN = { status: 'unknown', settled: false };
  const SETTLED = (status) => ({ status, settled: true });
  const envelope = (status, generation = 1, revision = 1) =>
    ({ ok: true, value: { status, generation, revision } });
  /** 挂起的回执：state() 返回受控放行的 Promise，放行前读取不落定。 */
  const deferred = () => {
    let release;
    const promise = new Promise((resolve) => { release = resolve; });
    return { promise, release };
  };

  // 腿 A（attach，服务在场分支）：读到 enabled → attach 一个回执挂起的新服务 →
  //      快照同步即回未确认档 → 放行后落定。重复 attach 同一服务（fiber 重挂）
  //      同样置未知。
  {
    const model = product.createGoalStatus();
    model.attach({ state: async () => envelope('enabled') });
    await tick();
    assert.deepEqual(model.store.getSnapshot(), SETTLED('enabled'), '前置：读到 enabled');
    let held = deferred();
    const service = { state: () => held.promise };
    model.attach(service);
    assert.deepEqual(model.store.getSnapshot(), UNKNOWN, 'attach 后同步即未知（不等微任务）');
    await tick();
    assert.deepEqual(model.store.getSnapshot(), UNKNOWN, '回执挂起期间保持未知');
    held.release(envelope('disabled', 2, 1));
    await tick();
    assert.deepEqual(model.store.getSnapshot(), SETTLED('disabled'), '回执到达后落定');
    held = deferred();
    model.attach(service);
    assert.deepEqual(model.store.getSnapshot(), UNKNOWN, '重复 attach 同一服务（fiber 重挂）同样先置未知');
    held.release(envelope('enabled', 2, 2));
    await tick();
    assert.deepEqual(model.store.getSnapshot(), SETTLED('enabled'), '回执到达后落定');
  }

  // 腿 B（失效通知／重连）：读到 enabled → 服务改为挂起 → invalidate() → 快照
  //      同步即未知、置未知只发布一次、恰发起一次重读 → 放行后落定。
  {
    const model = product.createGoalStatus();
    let reply = envelope('enabled');
    let calls = 0;
    model.attach({ state: async () => { calls += 1; return reply; } });
    await tick();
    assert.deepEqual(model.store.getSnapshot(), SETTLED('enabled'), '前置：读到 enabled');
    const held = deferred();
    reply = held.promise;
    let published = 0;
    model.store.subscribe(() => { published += 1; });
    model.invalidate();
    assert.deepEqual(model.store.getSnapshot(), UNKNOWN, 'invalidate 后同步即未知');
    assert.equal(published, 1, '置未知发布恰一次');
    await tick();
    assert.equal(calls, 2, 'invalidate 恰发起一次重读');
    assert.deepEqual(model.store.getSnapshot(), UNKNOWN, '回执挂起期间保持未知');
    assert.equal(published, 1, '回执未返回不再发布');
    held.release(envelope('disabled', 1, 2));
    await tick();
    assert.deepEqual(model.store.getSnapshot(), SETTLED('disabled'), '回执到达后落定');
    assert.equal(published, 2, '落定发布恰一次');
  }

  // 腿 C（对照，钉死现行行为）：同一装置上改调 refresh()——回执挂起期间沿用
  //      旧读数、零发布（保存结算与编辑触发的重读走这条路径，状态行不闪现）。
  {
    const model = product.createGoalStatus();
    let reply = envelope('enabled');
    model.attach({ state: async () => reply });
    await tick();
    assert.deepEqual(model.store.getSnapshot(), SETTLED('enabled'), '前置：读到 enabled');
    const held = deferred();
    reply = held.promise;
    let published = 0;
    model.store.subscribe(() => { published += 1; });
    model.refresh();
    assert.deepEqual(model.store.getSnapshot(), SETTLED('enabled'), 'refresh 不置未知：同步仍是旧读数');
    await tick();
    assert.deepEqual(model.store.getSnapshot(), SETTLED('enabled'), '回执挂起期间沿用旧读数');
    assert.equal(published, 0, '挂起期间零发布');
    held.release(envelope('disabled', 1, 2));
    await tick();
    assert.deepEqual(model.store.getSnapshot(), SETTLED('disabled'), '回执到达后落定新值');
  }

  // 腿 D（服务在场且回执挂起）：未确认档上连续 invalidate() 不增加发布——
  //      不复用无条件发布的 settle。
  {
    const model = product.createGoalStatus();
    const held = deferred();
    model.attach({ state: () => held.promise });
    await tick();
    assert.deepEqual(model.store.getSnapshot(), UNKNOWN, '前置：服务在场、回执挂起、未确认档');
    let published = 0;
    model.store.subscribe(() => { published += 1; });
    model.invalidate();
    model.invalidate();
    model.invalidate();
    await tick();
    assert.equal(published, 0, '未确认档上连续 invalidate 不增加发布');
    assert.deepEqual(model.store.getSnapshot(), UNKNOWN);
    held.release(envelope('enabled'));
    await tick();
    assert.deepEqual(model.store.getSnapshot(), SETTLED('enabled'), '最后一次读取落定');
    assert.equal(published, 1, '落定发布恰一次');
  }

  // 腿 E（置未知之前在途的回执）：读取在途时 invalidate 另发一次读取——先发出
  //      的那份回执迟到，按读取序号弃用，不覆盖未知档；后一份落定。
  {
    const model = product.createGoalStatus();
    const pending = [];
    model.attach({
      state: () => {
        const held = deferred();
        pending.push(held);
        return held.promise;
      }
    });
    await tick();
    assert.equal(pending.length, 1, '前置：一次读取在途');
    model.invalidate();
    await tick();
    assert.equal(pending.length, 2, 'invalidate 另发一次读取');
    assert.deepEqual(model.store.getSnapshot(), UNKNOWN);
    pending[0].release(envelope('enabled'));
    await tick();
    assert.deepEqual(model.store.getSnapshot(), UNKNOWN, '置未知之前在途的回执迟到：零写入');
    pending[1].release(envelope('disabled'));
    await tick();
    assert.deepEqual(model.store.getSnapshot(), SETTLED('disabled'), '后一次读取落定');
  }

  // 腿 F（已落定读数上的变体）：读到 enabled → refresh 的读取在途（沿用旧读数）
  //      → invalidate() 同步置未知并另发一次读取 → refresh 那份回执迟到：按读取
  //      序号弃用，不把未知档改回读数；invalidate 的读取落定。
  {
    const model = product.createGoalStatus();
    const pending = [];
    model.attach({
      state: () => {
        const held = deferred();
        pending.push(held);
        return held.promise;
      }
    });
    await tick();
    assert.equal(pending.length, 1, '前置：attach 的首读在途');
    pending[0].release(envelope('enabled'));
    await tick();
    assert.deepEqual(model.store.getSnapshot(), SETTLED('enabled'), '前置：已落定 enabled');
    model.refresh();
    await tick();
    assert.equal(pending.length, 2, '前置：refresh 的读取在途');
    assert.deepEqual(model.store.getSnapshot(), SETTLED('enabled'), 'refresh 在途期间沿用旧读数');
    let published = 0;
    model.store.subscribe(() => { published += 1; });
    model.invalidate();
    assert.deepEqual(model.store.getSnapshot(), UNKNOWN, 'invalidate 同步置未知');
    assert.equal(published, 1, '置未知发布恰一次');
    await tick();
    assert.equal(pending.length, 3, 'invalidate 另发一次读取');
    pending[1].release(envelope('disabled', 1, 5));
    await tick();
    assert.deepEqual(model.store.getSnapshot(), UNKNOWN,
      'invalidate 之前在途的 refresh 回执迟到：零写入（不把未知档改回读数）');
    assert.equal(published, 1, '迟到回执不发布');
    pending[2].release(envelope('disabled', 1, 6));
    await tick();
    assert.deepEqual(model.store.getSnapshot(), SETTLED('disabled'), 'invalidate 的读取落定');
    assert.equal(published, 2, '落定发布恰一次');
  }
});

// G-CL2（需求 5.7.4＋设置卡「目标继续」组视图面）：授权未确认档只出**状态行**，
// 不得吞掉 agentManageGoal 字段行——状态行与字段是两条渲染线（makeGoalStatusNode
// 在表单顶部全局状态区，组体字段由 FIELDS/GROUPS 静态装配，不读 goalState）。
// 防的是「读数未确认 ⇒ 组内容为空、复选框消失」的同族缺陷（022 线实测过组内容
// 为空）。装置同 T18：不注入 async-tools-goal 服务 ⇒ goalStatus 停在未确认档；
// 再对照注入 enabled 档，断言两种档位下字段行都在、状态行按档进退。
test('G-CL2：授权未确认只出状态行——agentManageGoal 复选框两种档位都在场', async () => {
  const { react, begin, flush, unmount } = makeReactShim();
  const { makePrimitivesDouble } = await import('./_primitives-double.mjs');
  const double = makePrimitivesDouble(react);
  const source = readFileSync(resolve(ROOT, 'client.js'), 'utf8');
  let loaded;
  new Function('window', source)({ __ModuleLoader__: { load: (spec) => { loaded = spec; } } });
  const product = loaded.factory((name) => (name === 'react' ? react : double));

  // 全 21 字段默认值（含 agentManageGoal）——值层缺席会让读数行为失真。
  const DEFAULTS = {
    defaultYieldMs: 20000, minYieldMs: 20000, maxYieldMs: 600000,
    defaultWaitMs: 30000, minWaitMs: 20000, maxWaitMs: 600000,
    pollIntervalMs: 500, maxResultChars: 12000,
    jobKind: 'async-command', subagentProvider: '', uiLang: 'auto', agentLang: 'en',
    silentFailureGuard: false, agentManageGoal: false,
    askTakeover: false, askTimeoutMs: 60000, askExtendMs: 60000, askUiSeat: 'sidebar',
    boundPresets: ['dsh-async', 'dsh-async-create']
  };
  const current = {
    status: 'ready',
    value: { settings: { ...DEFAULTS } },
    base: {},
    user: { settings: {} },
    revision: 7,
    writable: true,
    mode: 'host'
  };
  const controller = {
    getSnapshot: () => current,
    subscribe: () => () => {},
    mutate: async () => true
  };
  const registrations = [];
  const remoteServices = {};
  product.apply({
    locale: { register: () => () => {} },
    configForms: {
      whileServed: (ids, load) => load(),
      get: () => controller
    },
    remote: { $mount: () => Promise.resolve(() => {}), $on: () => () => {} },
    on: () => () => {},
    uiWorkspace: { openSession: () => {} },
    inject: (list, fn) => fn({ remote: {
      'async-tools-ask': {},
      agentPresets: { list: () => Promise.resolve({ ok: true, value: { presets: [] } }) },
      ...remoteServices
    } }),
    slots: {
      inject: (slotName, load) => load(),
      register: (options, Component) => { registrations.push(Component); }
    },
    effect: (fn) => fn()
  });
  await Promise.resolve();
  await Promise.resolve();
  const Card = registrations[0];
  const t = (key) => `${key}|`;
  const expand = (node) => {
    if (node === null || node === undefined || typeof node !== 'object') return node;
    if (Array.isArray(node)) return node.map(expand);
    if (typeof node.type === 'function') {
      const component = node.type;
      begin(component, node.props?.key);
      const rendered = component(node.props ?? {});
      flush();
      return expand(rendered);
    }
    const children = node.props?.children;
    if (children !== undefined) {
      const expanded = expand(children);
      if (expanded !== children) return { ...node, props: { ...node.props, children: expanded } };
    }
    return node;
  };
  const renderCard = () => expand({ type: Card, props: { view: 'page', t } });
  // flag 字段的自绘开关是 button[role=switch]（UI-SETTINGS-AX），不是 input——
  // 定位器按 id＋role 找（父级 label 经 htmlFor 关联它）。
  const goalSwitch = (tree) => findNode(tree, (node) => node.type === 'button'
    && node.props?.id === 'plugin-config-agentManageGoal' && node.props?.role === 'switch');
  const statusRow = (tree) => findNode(tree, (node) => node.type === 'p'
    && node.props?.className === 'ats-goal-status');

  // ① 未确认档（服务未注入）：状态行在场，且 agentManageGoal 开关**同样在场**
  //    （目标继续组默认展开，字段行不因读数未确认而消失）。
  let tree = renderCard();
  const unknownRow = statusRow(tree);
  assert.ok(unknownRow !== undefined, '未确认档必须有全局状态行（ats-goal-status）');
  assert.match(unknownRow.props.children.props.children, /goal\.authorizationUnknown\|/,
    '状态行文案＝goal.authorizationUnknown（未确认通告）');
  const switchUnknown = goalSwitch(tree);
  assert.ok(switchUnknown !== undefined,
    '未确认档不得吞掉 agentManageGoal 字段行——开关必须在场（同族缺陷的判别锚）');
  assert.equal(switchUnknown.props['aria-checked'], false,
    '默认值 false → 开关未勾选（新鲜默认态的用户可见判据）');

  // ② 确认档（enabled/disabled）：状态行退场——用导出的 makeGoalStatusNode 直接
  //    锁三档（021 卡的渲染线：确认档 null、未确认档状态行；字段行与档位无关，
  //    已由 ① 的在场断言锁住）。
  const statusNode = product.makeGoalStatusNode(t, { status: 'enabled', settled: true });
  assert.equal(statusNode, null, 'enabled 档不得渲染状态行');
  assert.equal(product.makeGoalStatusNode(t, { status: 'disabled', settled: true }), null,
    'disabled 档不得渲染状态行');
  assert.notEqual(product.makeGoalStatusNode(t, { status: 'unknown', settled: false }), null,
    'unknown 档必须渲染状态行');
  unmount();
});

// G-CL4（设计 §3.7.2 重读触发；需求 5.7.4 状态行的进退）：置未知的接线面——
// 注入变化（attach，服务在场）、本包失效通知（settings/document-updated 载荷
// ns＝async-tools-goal）与重连（connection/reset）在回执返回前就让状态行回到
// 页面；保存结算与其后编辑触发的重读（卡片模型 effect → refresh）沿用上次
// 读数，状态行不闪现。装置同 P16（product.apply＋控制器替身＋React 替身），
// 另注入回执可挂起的 async-tools-goal 服务。
test('G-CL4：授权状态行的置未知接线——注入、失效通知与重连先置未知再重读；保存结算与其后编辑的重读不闪现', async () => {
  const { react, begin, flush, unmount } = makeReactShim();
  const { makePrimitivesDouble } = await import('./_primitives-double.mjs');
  const double = makePrimitivesDouble(react);
  const source = readFileSync(resolve(ROOT, 'client.js'), 'utf8');
  let loaded;
  new Function('window', source)({ __ModuleLoader__: { load: (spec) => { loaded = spec; } } });
  const product = loaded.factory((name) => (name === 'react' ? react : double));

  // 全 21 字段默认值——值层缺席会让读数行为失真。
  const DEFAULTS = {
    defaultYieldMs: 20000, minYieldMs: 20000, maxYieldMs: 600000,
    defaultWaitMs: 30000, minWaitMs: 20000, maxWaitMs: 600000,
    pollIntervalMs: 500, maxResultChars: 12000,
    jobKind: 'async-command', subagentProvider: '', uiLang: 'auto', agentLang: 'en',
    silentFailureGuard: false, agentManageGoal: false,
    askTakeover: false, askTimeoutMs: 60000, askExtendMs: 60000, askUiSeat: 'sidebar',
    boundPresets: ['dsh-async', 'dsh-async-create']
  };
  const snapshot = (revision, overrides, user) => ({
    status: 'ready',
    value: { settings: { ...DEFAULTS, ...overrides } },
    base: {},
    user: { settings: user },
    revision,
    writable: true,
    mode: 'host'
  });
  let current = snapshot(7, {}, {});
  const listeners = [];
  const mutateCalls = [];
  /** 换新快照并通知控制器的订阅者（真机上由控制器的 store 派发，模型据此重投影）。 */
  const replace = (next) => { current = next; for (const listener of listeners) listener(); };
  const controller = {
    getSnapshot: () => current,
    subscribe: (listener) => {
      listeners.push(listener);
      return () => {
        const at = listeners.indexOf(listener);
        if (at >= 0) listeners.splice(at, 1);
      };
    },
    // 与宿主同序：写入即换新快照并通知订阅者（模型据此清 dirty），再结算——
    // 保存回执才会落到 saved，回执 store 换对象，卡片 effect 据此重读。
    mutate: async (ops, rev) => {
      mutateCalls.push({ ops, rev });
      const settings = { ...current.value.settings };
      const user = { ...current.user.settings };
      for (const op of ops) {
        if (op.op !== 'set' || op.path?.[0] !== 'settings') continue;
        settings[op.path[1]] = op.value;
        user[op.path[1]] = op.value;
      }
      replace(snapshot(rev + 1, settings, user));
      return true;
    }
  };
  // 可控目标状态服务：hold 为真时下一次 state() 的回执挂起（放进 held，由用例放行）。
  const ENABLED = { ok: true, value: { status: 'enabled', generation: 1, revision: 1 } };
  const DISABLED = { ok: true, value: { status: 'disabled', generation: 1, revision: 2 } };
  let goalReply = ENABLED;
  let hold = false;
  let stateCalls = 0;
  const held = [];
  const goalService = {
    state: () => {
      stateCalls += 1;
      if (!hold) return Promise.resolve(goalReply);
      hold = false;
      return new Promise((resolveRead) => { held.push(resolveRead); });
    }
  };
  const noticeSubs = [];
  const injections = [];
  const registrations = [];
  product.apply({
    locale: { register: () => () => {} },
    configForms: { whileServed: (ids, load) => load(), get: () => controller },
    remote: {
      $mount: () => Promise.resolve(() => {}),
      $on: (event, listener) => { noticeSubs.push({ event, listener }); return () => {}; }
    },
    on: (event, listener) => { noticeSubs.push({ event, listener }); return () => {}; },
    uiWorkspace: { openSession: () => {} },
    inject: (list, fn) => {
      const scope = { remote: {
        'async-tools-ask': {},
        'async-tools-goal': goalService,
        agentPresets: { list: () => Promise.resolve({ ok: true, value: {
          presets: [{ id: 'dsh-async' }, { id: 'dsh-async-create' }]
        } }) }
      } };
      const cleanup = fn(scope);
      injections.push({ list, fn, scope, cleanup });
      return cleanup;
    },
    slots: {
      inject: (slotName, load) => load(),
      register: (options, Component) => { registrations.push(Component); }
    },
    effect: (fn) => fn()
  });
  await Promise.resolve();
  await Promise.resolve();
  const Card = registrations[0];
  const t = (key) => `${key}|`;
  const expand = (node) => {
    if (node === null || node === undefined || typeof node !== 'object') return node;
    if (Array.isArray(node)) return node.map(expand);
    if (typeof node.type === 'function') {
      const component = node.type;
      begin(component, node.props?.key);
      const rendered = component(node.props ?? {});
      flush();
      return expand(rendered);
    }
    const children = node.props?.children;
    if (children !== undefined) {
      const expanded = expand(children);
      if (expanded !== children) return { ...node, props: { ...node.props, children: expanded } };
    }
    return node;
  };
  const renderCard = () => expand({ type: Card, props: { view: 'page', t } });
  // 宏任务一轮：排空全部在途微任务。
  const settle = () => new Promise((resolveTick) => { setTimeout(resolveTick, 0); });
  const buttonByLabel = (aTree, label) =>
    findNode(aTree, (node) => node.type === 'button' && textOf(node).join('') === label);
  const inputById = (aTree, id) =>
    findNode(aTree, (node) => (node.type === 'input' || node.type === 'select') && node.props.id === id);
  const groupToggleOf = (aTree, groupId) => findNode(aTree,
    (node) => node.type === 'button' && node.props.id === `plugin-config-group-${groupId}-toggle`);
  const statusRow = (aTree) => findNode(aTree, (node) => node.type === 'p'
    && node.props?.className === 'ats-goal-status');
  const goalInjection = () => injections.find((entry) => entry.list.includes('remote.async-tools-goal'));
  const fire = (event, ...args) => { for (const entry of noticeSubs) if (entry.event === event) entry.listener(...args); };

  // ① 装载：首读未返回时状态行在场（未知档）；读到 enabled 后退场。装载期的
  //    读取＝注入回调的首读（attach）＋卡片模型 effect 首跑；此后重渲染不重读。
  //    读取在微任务里发出：读数断言一律放在冲刷之后。
  let tree = renderCard();
  assert.ok(statusRow(tree) !== undefined, '装载首读未返回：状态行在场');
  await settle();
  let callsBefore = stateCalls;
  assert.ok(callsBefore >= 1, '装载期已发起读取');
  tree = renderCard();
  assert.equal(statusRow(tree), undefined, '读到 enabled：状态行退场');
  assert.equal(stateCalls, callsBefore, '重渲染本身不重读');

  // ② 保存结算的重读不闪现：保存 → 回执 store 换对象 → effect 重读；回执挂起
  //    期间状态行不出现（沿用 enabled）。jobKind 在「高级设置」组，该组默认
  //    收起，先展开（纯浏览动作，不触发重读）。
  groupToggleOf(tree, 'advanced').props.onClick();
  tree = renderCard();
  await settle();
  assert.equal(stateCalls, callsBefore, '展开组体不触发重读');
  hold = true;
  inputById(tree, 'plugin-config-jobKind').props.onChange({ target: { value: 'my-kind' } });
  tree = renderCard();
  await settle();
  assert.equal(stateCalls, callsBefore, '回执仍为 none 时的编辑不触发重读');
  await buttonByLabel(tree, 'save|').props.onClick();
  assert.equal(mutateCalls.length, 1, '保存恰一次 mutate');
  tree = renderCard();
  assert.equal(statusRow(tree), undefined, '保存结算的重读在回执返回前沿用 enabled（状态行不闪现）');
  await settle();
  assert.equal(stateCalls, callsBefore + 1, '保存结算触发恰一次重读');
  assert.equal(held.length, 1, '该次读取的回执挂起');
  tree = renderCard();
  assert.equal(statusRow(tree), undefined, '回执仍挂起：状态行不出现');
  held.shift()(ENABLED);
  await settle();
  tree = renderCard();
  assert.equal(statusRow(tree), undefined, '回执返回 enabled：状态行不在场');
  callsBefore = stateCalls;

  // ③ 保存后的第一次编辑：回执从 saved 回到 none（换对象）→ effect 重读；回执
  //    挂起期间同样不闪现。
  hold = true;
  inputById(tree, 'plugin-config-jobKind').props.onChange({ target: { value: 'my-kind-2' } });
  tree = renderCard();
  assert.equal(statusRow(tree), undefined, '编辑触发的重读在回执返回前沿用 enabled（状态行不闪现）');
  await settle();
  assert.equal(stateCalls, callsBefore + 1, '保存后的第一次编辑触发恰一次重读');
  assert.equal(held.length, 1, '该次读取的回执挂起');
  tree = renderCard();
  assert.equal(statusRow(tree), undefined, '回执仍挂起：状态行不出现');
  held.shift()(ENABLED);
  await settle();

  // ④ 本包失效通知：回执挂起时状态行立即回到页面；放行后按新读数退场。别的
  //    命名空间的同一事件不触发重读。
  callsBefore = stateCalls;
  fire('settings/document-updated', 'async-tools-ask');
  await settle();
  assert.equal(stateCalls, callsBefore, '别的命名空间的失效通知不触发重读');
  hold = true;
  fire('settings/document-updated', 'async-tools-goal');
  tree = renderCard();
  assert.ok(statusRow(tree) !== undefined, '失效通知后、回执返回前：状态行已在页面（先置未知）');
  await settle();
  assert.equal(stateCalls, callsBefore + 1, '本包失效通知触发恰一次重读');
  assert.equal(held.length, 1, '该次读取的回执挂起');
  tree = renderCard();
  assert.ok(statusRow(tree) !== undefined, '回执挂起期间状态行保持在场');
  held.shift()(ENABLED);
  await settle();
  tree = renderCard();
  assert.equal(statusRow(tree), undefined, '回执返回 enabled：状态行退场');

  // ⑤ 重连：同 ④。
  callsBefore = stateCalls;
  hold = true;
  fire('connection/reset');
  tree = renderCard();
  assert.ok(statusRow(tree) !== undefined, '重连后、回执返回前：状态行已在页面（先置未知）');
  await settle();
  assert.equal(stateCalls, callsBefore + 1, '重连触发恰一次重读');
  assert.equal(held.length, 1, '该次读取的回执挂起');
  held.shift()(ENABLED);
  await settle();
  tree = renderCard();
  assert.equal(statusRow(tree), undefined, '回执返回 enabled：状态行退场');

  // ⑥ 注入变化（服务在场）：注入回调重跑（服务实现变化／fiber 重挂）→ 回执
  //    返回前状态行已在页面；撤下（detach）同步回未知档（原有行为）。
  callsBefore = stateCalls;
  hold = true;
  let detachGoal = goalInjection().fn(goalInjection().scope);
  tree = renderCard();
  assert.ok(statusRow(tree) !== undefined, '注入变化后、回执返回前：状态行已在页面（先置未知）');
  await settle();
  assert.equal(stateCalls, callsBefore + 1, '注入变化触发恰一次重读');
  assert.equal(held.length, 1, '该次读取的回执挂起');
  held.shift()(DISABLED);
  await settle();
  tree = renderCard();
  assert.equal(statusRow(tree), undefined, '回执返回 disabled：状态行退场');
  detachGoal();
  tree = renderCard();
  assert.ok(statusRow(tree) !== undefined, '服务撤下：状态行同步回到页面');
  unmount();
});

/**
 * 最小 React 替身：实现卡片与表单组件用到的 `createElement` / `useState` / `useEffect`
 * / `useRef` / `useSyncExternalStore`（`useSyncExternalStore` 订阅模型的快照存储，
 * `useRef` 承载卡片模型句柄与官方表单的卸载丢弃）。
 *
 * 为什么需要它：`page` 视图的值来自 `ctx.configForms.get(ns)` 的控制器（bundle 槽**不传**
 * `form`），静态断言最多只能说"源码里没有 `props.form` 这个词"，说不出"用控制器
 * 渲染真的出全部字段、保存真的走 mutate"。而组件真去读 `props.form` 时不抛错——
 * 它只是渲染出一张空卡，本机测试若不渲染就看不见。
 *
 * **hook 存储按组件函数＋元素 key 分槽**：卡片组件自己也有 hook（模型句柄、订阅、
 * 卸载清理），与表单组件共用一个游标会互相踩（两个组件的 `hooks[0]` 互相覆盖）；
 * 而 19 个字段壳是**同一个组件函数的 19 个实例**（PRESET-BIND-01 后另有 1 个
 * 预设绑定块——独立组件，不与字段壳共用函数），只按函数分槽会让它们的
 * `helpOpen` 互踩（点一个字段的开全部字段的）——真实 React 按「组件类型＋元素
 * key」复用 fiber 局部状态，替身照抄这条语义（`begin(component, key)`；无 key
 * 的组件归入 `''` 槽）。
 *
 * `useSyncExternalStore(subscribe, getSnapshot)`：订阅一次（存 disposer），快照由监听器
 * 就地刷新——重渲染由测试显式驱动（renderCard 再调一次组件函数）。
 *
 * @returns {{react: object, begin: Function, flush: Function, unmount: Function}} 替身与驱动。
 */
function makeReactShim() {
  // 外层 = 组件函数 → 内层 = 元素 key → hook 槽数组（同一函数的多个实例各拿各的
  // 局部状态；无 key 的组件归入 `''` 槽——单实例组件本来就不互踩）。
  const stores = new Map();
  let current = null;
  let store = [];
  let cursor = 0;
  let queued = [];
  return {
    react: {
      createElement(type, props, ...children) {
        const merged = Object.assign({}, props ?? {});
        if (children.length === 1) merged.children = children[0];
        else if (children.length > 1) merged.children = children;
        return { type, props: merged };
      },
      useState(initial) {
        const index = cursor;
        cursor += 1;
        // 捕获**本次渲染所属组件**的 hook 槽：setter 在渲染之后才被调用（事件、effect、
        // 订阅回调），那时 `store` 早已指向另一个组件——不捕获就会把状态写进别人的槽
        // （真实 React 的 setter 绑定它自己那个 fiber，这里照抄这条语义）。
        const own = store;
        if (!(index in own)) own[index] = typeof initial === 'function' ? initial() : initial;
        return [own[index], (next) => {
          own[index] = typeof next === 'function' ? next(own[index]) : next;
        }];
      },
      useEffect(effect, deps) {
        const index = cursor;
        cursor += 1;
        const own = store;
        const previous = own[index];
        // 照抄 React 的 deps 语义：传了 deps 且与上次浅相等就跳过。没有这条，"每次渲染都重新订阅"
        // 这类泄漏在替身里完全不可见。
        if (Array.isArray(deps) && previous !== undefined && Array.isArray(previous.deps)
          && previous.deps.length === deps.length
          && previous.deps.every((value, i) => Object.is(value, deps[i]))) {
          return;
        }
        own[index] = { deps: Array.isArray(deps) ? [...deps] : undefined, cleanup: previous?.cleanup };
        queued.push(() => {
          if (typeof own[index].cleanup === 'function') own[index].cleanup();
          const cleanup = effect();
          own[index].cleanup = typeof cleanup === 'function' ? cleanup : undefined;
        });
      },
      useRef(initial) {
        const index = cursor;
        cursor += 1;
        const own = store;
        if (!(index in own)) own[index] = { current: typeof initial === 'function' ? initial() : initial };
        return own[index];
      },
      useSyncExternalStore(subscribe, getSnapshot) {
        const index = cursor;
        cursor += 1;
        const own = store;
        if (!(index in own)) {
          own[index] = { snapshot: getSnapshot(), disposer: undefined };
          own[index].disposer = subscribe(() => { own[index].snapshot = getSnapshot(); });
        }
        return own[index].snapshot;
      }
    },
    begin(component, key) {
      cursor = 0;
      queued = [];
      current = component;
      if (!stores.has(component)) stores.set(component, new Map());
      const byKey = stores.get(component);
      const slotKey = String(key ?? '');
      if (!byKey.has(slotKey)) byKey.set(slotKey, []);
      store = byKey.get(slotKey);
    },
    flush() { const run = queued; queued = []; for (const effect of run) effect(); },
    // 卸载：跑**所有**已挂载组件（含同函数多实例）的 effect cleanup（含官方表单的
    // 卸载丢弃）并解订阅，销毁 hook 状态——下一次 begin 同名组件等于一次全新挂载
    // （真 React 的卸载语义）。
    unmount() {
      for (const byKey of stores.values()) {
        for (const slots of byKey.values()) {
          for (const slot of slots) {
            if (slot && typeof slot.cleanup === 'function') slot.cleanup();
            if (slot && typeof slot.disposer === 'function') slot.disposer();
          }
        }
      }
      stores.clear();
      store = [];
    }
  };
}

/** 深度优先找第一个满足判据的节点。 */
function findNode(node, predicate) {
  if (node === null || node === undefined || typeof node !== 'object') return undefined;
  if (Array.isArray(node)) {
    for (const child of node) {
      const hit = findNode(child, predicate);
      if (hit !== undefined) return hit;
    }
    return undefined;
  }
  if (predicate(node)) return node;
  return findNode(node.props?.children, predicate);
}

/** 收集树里所有 `input` 节点。 */
function collectInputs(node, out = []) {
  return collectByType(node, 'input', out);
}

/** 收集树里所有指定类型的节点（`input` / `select` / `button` …）。 */
function collectByType(node, type, out = []) {
  if (node === null || node === undefined || typeof node !== 'object') return out;
  if (Array.isArray(node)) {
    for (const child of node) collectByType(child, type, out);
    return out;
  }
  if (node.type === type) out.push(node);
  collectByType(node.props?.children, type, out);
  return out;
}

/** 把树里的文本拼成一个串（断言通告文案用）。 */
function textOf(node, out = []) {
  if (typeof node === 'string' || typeof node === 'number') { out.push(String(node)); return out; }
  if (node === null || node === undefined || typeof node !== 'object') return out;
  if (Array.isArray(node)) {
    for (const child of node) textOf(child, out);
    return out;
  }
  textOf(node.props?.children, out);
  return out;
}

test('T18（R24/R27）：官方表单形态——字段集合/说明行/准入控制/失败态/恢复默认/卸载丢弃', async () => {
  const { react, begin, flush, unmount } = makeReactShim();
  const { makePrimitivesDouble } = await import('./_primitives-double.mjs');
  const double = makePrimitivesDouble(react);
  const source = readFileSync(resolve(ROOT, 'client.js'), 'utf8');
  let loaded;
  new Function('window', source)({ __ModuleLoader__: { load: (spec) => { loaded = spec; } } });
  const product = loaded.factory((name) => (name === 'react' ? react : double));

  // 控制器替身：真实形态是 `ctx.configForms.get(<entryId>)` 返回的 `ConfigFormController`
  // （`getSnapshot` / `subscribe` / `mutate`）。假件必须给**完整** SettingsFormScope
  // ——模型构造时就 subscribe（T9 ② 验过缺成员会抛错）。value/user 层给**全字段**
  // 嵌套形状（真机 describe 把 20 字段展平在 `settings` 键下——毫秒说明行的读数
  // 才有东西可换算；client.js 经 makeSettingsScopeView 适配官方模型的平铺寻址）。
  const DEFAULTS = {
    defaultYieldMs: 20000, minYieldMs: 20000, maxYieldMs: 600000,
    defaultWaitMs: 30000, minWaitMs: 20000, maxWaitMs: 600000,
    pollIntervalMs: 500, maxResultChars: 12000,
    jobKind: 'async-command', subagentProvider: '', uiLang: 'auto', agentLang: 'en',
    silentFailureGuard: false,
    askTakeover: false, askTimeoutMs: 60000, askExtendMs: 60000, askUiSeat: 'sidebar',
    boundPresets: ['dsh-async', 'dsh-async-create']
  };
  const snapshot = (revision, user, overrides) => ({
    status: 'ready',
    value: { settings: { ...DEFAULTS, ...overrides } },
    base: {},
    user: { settings: user },
    revision,
    writable: true,
    mode: 'host'
  });
  let current = snapshot(7, {});
  // 运行时状态服务（设计 §4.2）：读数行「生效」段只取它；初值＝出厂默认，
  // 与 describe 值同源。后续保存/换快照不改它——与运行时实际采用值相符。
  const runtimeValues = { ...DEFAULTS };
  let runtimeDegraded = 'none';
  let runtimeCalls = 0;
  const settingsService = {
    state: () => {
      runtimeCalls += 1;
      return Promise.resolve({ ok: true, value: { settings: { ...runtimeValues }, degraded: runtimeDegraded } });
    }
  };
  const listeners = [];
  const mutateCalls = [];
  let mutateOk = true;
  const controller = {
    getSnapshot: () => current,
    subscribe: (listener) => {
      listeners.push(listener);
      return () => {
        const at = listeners.indexOf(listener);
        if (at >= 0) listeners.splice(at, 1);
      };
    },
    mutate: async (ops, rev) => { mutateCalls.push({ ops, rev }); return mutateOk; }
  };
  const asked = [];
  const registrations = [];
  product.apply({
    locale: { register: () => () => {} },
    configForms: {
      whileServed: (ids, load) => load(),
      get: (id) => { asked.push(id); return controller; }
    },
    // ask 接线需要 remote（$mount）与 uiWorkspace（跳转动作，惰性调用）。
    // $on/on 是预设目录刷新通知的宿主接口（PRESET-BIND-01）。
    remote: { $mount: () => Promise.resolve(() => {}), $on: () => () => {} },
    on: () => () => {},
    uiWorkspace: { openSession: () => {} },
    // ask 座位经 $mount 后的动态 ctx.inject 装配（注入即回调）；预设目录服务
    //（remote.agentPresets）同形态注入——目录里放两个预设供绑定块渲染。
    inject: (list, fn) => fn({ remote: {
      'async-tools-ask': {},
      'async-tools-settings': settingsService,
      agentPresets: { list: () => Promise.resolve({ ok: true, value: { presets: [
        { id: 'dsh-async' }, { id: 'dsh-async-create' }
      ] } }) }
    } }),
    slots: {
      inject: (slotName, load) => load(),
      register: (options, Component) => { registrations.push(Component); }
    },
    effect: (fn) => fn()
  });
  // ask 模型在 $mount promise 的微任务之后取控制器——冲两轮再数。
  await Promise.resolve();
  await Promise.resolve();
  // 运行时状态读取有两层 promise（state() 外再包一层回执链），用宏任务排空。
  await new Promise((resolveTick) => { setTimeout(resolveTick, 0); });
  const Card = registrations[0];
  // 测试词典约定：键 + '|'；读数/秒单位键带占位（实现用 replace 填值——没有占
  // 位的桩会让"值没填进去"漏过）。真机上 props.t 是宿主翻译函数，语义相同。
  const t = (key) => ({
    'readout.current': 'readout.current|{值}',
    'readout.unsaved': 'readout.unsaved|{值}',
    'readout.secondsUnit': '{数值} s',
    'readout.subSecond': '< 0.01 s'
  }[key] ?? `${key}|`);

  // 全树展开：卡片 → 官方 SettingsForm → 全部字段组件（值字段/枚举字段/开关/徽标）都是
  // 函数组件，逐个展开（每个组件调 begin 切自己的 hook 槽、调 flush 跑它排的 effect）。
  const expand = (node) => {
    if (node === null || node === undefined || typeof node !== 'object') return node;
    if (Array.isArray(node)) return node.map(expand);
    if (typeof node.type === 'function') {
      const component = node.type;
      begin(component, node.props?.key);
      const rendered = component(node.props ?? {});
      flush();
      return expand(rendered);
    }
    const children = node.props?.children;
    if (children !== undefined) {
      const expanded = expand(children);
      if (expanded !== children) return { ...node, props: { ...node.props, children: expanded } };
    }
    return node;
  };
  const renderCard = () => expand({ type: Card, props: { view: 'page', t } });
  /** 换新快照并触发控制器的订阅者（真机上由控制器的 store 派发，模型据此重投影）。 */
  const replace = (next) => { current = next; for (const listener of listeners) listener(); };
  const buttonByLabel = (tree, label) =>
    findNode(tree, (node) => node.type === 'button' && textOf(node).join('') === label);
  const inputById = (tree, id) =>
    findNode(tree, (node) => (node.type === 'input' || node.type === 'select') && node.props.id === id);

  // ①-a 渲染本身：**props 里没有 `form`**（bundle 槽不传）。值必须来自控制器。
  //     先核七组渐进披露的**默认形态**（设计 §5.3）：四组展开（适用预设/待答问题/
  //     目标继续/语言）、三组收起（命令与等待/发送给 Agent 的内容/高级设置）；收起组
  //     只渲染组头（体区与字段控件不在 DOM）；待答子组与「选择预设」入口默认收起。
  let tree = renderCard();
  // `configForms.get` 被调**两次**：ask 模型在 apply 期取一次（待答界面），
  // 卡片模型在挂载期取一次——两次都必须按 entry id（不是按包名）。
  assert.deepEqual(asked, ['async-tools-host', 'async-tools-host'], 'ask 模型与卡片都必须按 entry id 向 configForms 取控制器（不是按包名）');
  assert.equal(listeners.length, 2, '卡片模型与 ask 模型各订阅控制器恰好一次（bind 一次 + 订阅一次）');
  const groupSectionOf = (aTree, groupId) => findNode(aTree,
    (node) => node.type === 'section' && node.props.id === `plugin-config-group-${groupId}`);
  const groupToggleOf = (aTree, groupId) => findNode(aTree,
    (node) => node.type === 'button' && node.props.id === `plugin-config-group-${groupId}-toggle`);
  for (const groupId of ['presets', 'ask', 'budget', 'agentContent', 'goalContinuation', 'advanced', 'lang']) {
    const section = groupSectionOf(tree, groupId);
    assert.ok(section !== undefined, `七组之一 ${groupId} 必须以 section 在场`);
    const body = findNode(section, (node) => node.type === 'div'
      && node.props.id === `plugin-config-group-${groupId}-body`);
    const toggle = groupToggleOf(tree, groupId);
    assert.ok(toggle !== undefined, `${groupId} 的组头折叠按钮必须在场`);
    assert.equal(toggle.props['aria-controls'], `plugin-config-group-${groupId}-body`,
      '折叠按钮 aria-controls 必须指向体区 id');
    const openExpected = groupId === 'presets' || groupId === 'ask' || groupId === 'goalContinuation' || groupId === 'lang';
    assert.equal(toggle.props['aria-expanded'], openExpected ? 'true' : 'false',
      `${groupId} 默认${openExpected ? '展开' : '收起'}（设计 §5.3 七组默认开合）`);
    assert.equal(body !== undefined, openExpected,
      `${groupId} ${openExpected ? '展开时体区必须渲染' : '收起时体区不渲染（渐进披露）'}`);
  }
  // 收起组的字段控件不在 DOM（渐进披露的硬证据）；展开组的控件在场。
  assert.ok(inputById(tree, 'plugin-config-defaultYieldMs') === undefined,
    '命令与等待组默认收起：defaultYieldMs 控件不在 DOM');
  assert.ok(inputById(tree, 'plugin-config-askTimeoutMs') === undefined,
    '待答子组「等待与加时」默认收起：askTimeoutMs 控件不在 DOM');
  assert.ok(findNode(tree, (node) => node.type === 'input' && node.props.id === 'plugin-config-boundPresets-list') === undefined,
    '「选择预设」入口默认收起：完整目录不在 DOM');
  assert.ok(inputById(tree, 'plugin-config-askUiSeat') !== undefined, '待答组展开：askUiSeat 控件在场');
  assert.ok(inputById(tree, 'plugin-config-uiLang') !== undefined, '语言组展开：uiLang 控件在场');
  // 组级标记默认不在场（无暂存/无错误）；组级帮助按钮五个组（语言组不设）。
  // 标记改走宿主 P.Tag 后没有专属类名，只在组头按钮的子树里按 data-tone 找。
  const groupToggleButtons = collectByType(tree, 'button')
    .filter((node) => /^plugin-config-group-.+-toggle$/.test(String(node.props.id ?? '')));
  assert.equal(collectByType(groupToggleButtons, 'span').filter((node) =>
    node.props['data-tone'] === 'neutral' || node.props['data-tone'] === 'warning').length, 0,
  '无修改无错误：组头不得有 Tag 标记（组级标记默认不在场）');
  const groupHelpButtons = collectByType(tree, 'button')
    .filter((node) => node.props.className === 'ats-help-button'
      && String(node.props['aria-controls'] ?? '').endsWith('-help-body'));
  assert.equal(groupHelpButtons.length, 5,
    '五个设组级帮助的组（presets/budget/agentContent/advanced/ask）帮助按钮随组头恒在——收起只藏体区不藏头；语言组无组级帮助（5.7.5）');
  assert.ok(!groupHelpButtons.some((node) => String(node.props['aria-controls'] ?? '').includes('group-lang')),
    '语言组不设组级帮助按钮');
  // 展开组的组级帮助按钮在场（ask 组）。
  const askGroupHelp = findNode(tree, (node) => node.type === 'button'
    && node.props.id === 'plugin-config-group-ask-help');
  assert.ok(askGroupHelp !== undefined, '待答组展开：组级帮助按钮在场（设计 §5.6 五组设帮助）');
  // 需求 5.5（UI-WAIT-HELP-01）：组级常驻说明退场——「命令与等待」组只有问号
  // 帮助（默认展开，四段原文：首次等待 → 示例 → 每次等待 → 上下限），位置在组头
  // 行之后、组体之前；问号收起后同屏不再有同一组说明。设置项默认收起不变。
  const sectionChildNodes = (section) => {
    const children = section.props.children;
    return (Array.isArray(children) ? children : [children]).flat(Infinity);
  };
  const subtitleOf = (node) => node !== null && node.type === 'p'
    && typeof node.props.className === 'string'
    && node.props.className.split(' ').includes('ats-group-note')
    && node.props.className.split(' ').includes('ats-group-subtitle');
  const budgetSection = groupSectionOf(tree, 'budget');
  assert.deepEqual(collectByType(budgetSection, 'p').filter(subtitleOf), [],
    '命令与等待组不再渲染常驻组说明（需求 5.5：问号收起后无重复说明）');
  const budgetHelpRegion = findNode(budgetSection, (node) => node.type === 'div'
    && node.props.role === 'region' && node.props.id === 'plugin-config-group-budget-help-body');
  assert.ok(budgetHelpRegion !== undefined, '命令与等待组问号帮助默认展开（需求 5.5）');
  assert.deepEqual(collectByType(budgetHelpRegion, 'p').map((node) => textOf(node).join('')),
    ['groupHelp.budget.firstWait|', 'groupHelp.budget.firstWaitExample|',
      'groupHelp.budget.singleWait|', 'groupHelp.budget.ranges|'],
  '组帮助四段顺序＝需求 5.7.5 第 728→729→730→731 行原文');
  const budgetHelpButton = findNode(budgetSection, (node) => node.type === 'button'
    && node.props.id === 'plugin-config-group-budget-help');
  assert.equal(budgetHelpButton.props['aria-expanded'], true, '默认展开态的 aria-expanded 同步为 true');
  assert.equal(groupToggleOf(tree, 'budget').props['aria-expanded'], 'false',
    '组帮助默认展开不改变设置项默认收起（需求 5.5）');
  const budgetHeadIndex = sectionChildNodes(budgetSection).findIndex((node) => node !== null
    && node.type === 'div' && typeof node.props.className === 'string'
    && node.props.className.split(' ').includes('ats-group-headrow'));
  const budgetHelpIndex = sectionChildNodes(budgetSection).findIndex((node) => node !== null
    && node.type === 'div' && node.props.id === 'plugin-config-group-budget-help-body');
  assert.ok(budgetHeadIndex >= 0 && budgetHelpIndex > budgetHeadIndex,
    '组帮助必须渲染在组头行之后（显示在组标题下方）');

  // ①-b 撑开全部组与子组/入口（六组结构的全部字段控件在场），再做清单核对。
  //     开合状态存在卡片组件的 shim 槽里（真 React 的 useState），点击组头按钮
  //     即真实开合路径——之后的字段交互全在展开树上进行。
  const toggleAllOpen = () => {
    for (const groupId of ['budget', 'agentContent', 'advanced', 'askTimes']) {
      const toggle = groupToggleOf(tree, groupId);
      if (toggle !== undefined && toggle.props['aria-expanded'] === 'false') toggle.props.onClick();
    }
    const entry = findNode(tree, (node) => node.type === 'button'
      && node.props.id === 'plugin-config-boundPresets-entry');
    if (entry !== undefined && entry.props['aria-expanded'] === 'false') entry.props.onClick();
    tree = renderCard();
  };
  toggleAllOpen();
  for (const groupId of ['budget', 'agentContent', 'advanced', 'askTimes']) {
    assert.equal(groupToggleOf(tree, groupId).props['aria-expanded'], 'true', `${groupId} 展开后 aria-expanded="true"`);
  }
  assert.ok(inputById(tree, 'plugin-config-defaultYieldMs') !== undefined, '展开后 defaultYieldMs 控件在场');
  assert.ok(findNode(tree, (node) => node.type === 'div' && node.props.id === 'plugin-config-boundPresets-list') !== undefined,
    '展开「选择预设」入口后目录区在场（div#boundPresets-list）');
  // UI-PRESET-CHOOSER-021：入口是可辨控件——开合态可视（前导箭头随
  // aria-expanded 旋转）、aria 同步、键盘走原生 button 的 Enter/Space。
  const expandedEntry = findNode(tree, (node) => node.type === 'button'
    && node.props.id === 'plugin-config-boundPresets-entry');
  assert.equal(expandedEntry.props['aria-expanded'], 'true', '展开后入口 aria-expanded=true');
  assert.equal(expandedEntry.props['aria-controls'], 'plugin-config-boundPresets-list',
    '入口 aria-controls 指向目录列表');
  assert.equal(expandedEntry.props.type, 'button', '入口是原生 button（Enter/Space 可用）');
  assert.ok(String(expandedEntry.props.className).split(' ').includes('ats-preset-entry'),
    '入口带可辨控件类（箭头＋文字同排）');
  assert.ok(findNode(expandedEntry, (node) => node.type === 'span'
    && String(node.props.className).split(' ').includes('ats-group-chevron')) !== undefined,
  '入口有可视展开箭头（aria-hidden，语义由 aria-expanded 承担）');
  // 列表打开后刷新目录不收起（刷新只重读，不碰入口开合）。
  const refreshButton = findNode(tree, (node) => node.type === 'button'
    && textOf(node).join('') === 'preset.refresh|');
  assert.ok(refreshButton !== undefined, '目录刷新按钮在场');
  refreshButton.props.onClick();
  tree = renderCard();
  assert.equal(findNode(tree, (node) => node.type === 'button'
    && node.props.id === 'plugin-config-boundPresets-entry').props['aria-expanded'], 'true',
  '刷新目录后入口保持展开（不收起）');
  assert.ok(findNode(tree, (node) => node.type === 'div' && node.props.id === 'plugin-config-boundPresets-list') !== undefined,
    '刷新目录后列表仍在');
  // idle 态（目录服务未注入/未响应）：展开区不得空白——按读取中状态行显示；
  // 主动读取在服务缺席时进入可重试错误态（需求 5.4.1）。
  const idleCatalog = product.createPresetCatalog();
  const idleState = {
    shell: { writable: true },
    planEntries: {},
    fields: { boundPresets: { text: '', overridden: false } },
    effective: { boundPresets: [] }
  };
  const idleProps = {
    state: idleState, actions: { edit() {}, resetField() {} }, t,
    catalog: idleCatalog, entryOpen: true, onToggleEntry() {}
  };
  let idleTree = expand({ type: product.PresetBindingBlock, props: idleProps });
  assert.ok(textOf(idleTree).join('').includes('preset.loading|'),
    'idle 态展开区显示读取中状态行（不是空白）');
  assert.ok(!textOf(idleTree).join('').includes('preset.empty|'),
    'idle 态不得冒充「没有可供选择的预设」');
  idleCatalog.load();
  idleTree = expand({ type: product.PresetBindingBlock, props: idleProps });
  assert.ok(textOf(idleTree).join('').includes('preset.unavailable|'),
    '服务缺席时读取进入可读错误态');
  assert.ok(findNode(idleTree, (node) => node.type === 'button'
    && textOf(node).join('') === 'preset.retry|') !== undefined,
  '服务缺席态提供重试入口（不空白）');
  // D1（续）：展开后组内仍无常驻说明；组帮助仍在组头之后、组体之前，不落进组体。
  const openBudgetSection = groupSectionOf(tree, 'budget');
  const openBudgetBody = findNode(openBudgetSection, (node) => node.type === 'div'
    && node.props.id === 'plugin-config-group-budget-body');
  assert.ok(openBudgetBody !== undefined, 'budget 展开后组体在场');
  assert.deepEqual(collectByType(openBudgetBody, 'p').filter(subtitleOf), [],
    '组说明不得落在组体之内（本线已无常驻组说明）');
  const openSectionNodes = sectionChildNodes(openBudgetSection);
  const openBudgetHeadIndex = openSectionNodes.findIndex((node) => node !== null
    && node.type === 'div' && typeof node.props.className === 'string'
    && node.props.className.split(' ').includes('ats-group-headrow'));
  const openBudgetHelpIndex = openSectionNodes.findIndex((node) => node !== null
    && node.type === 'div' && node.props.id === 'plugin-config-group-budget-help-body');
  const openBudgetBodyIndex = openSectionNodes.findIndex((node) => node !== null
    && node.type === 'div' && node.props.id === 'plugin-config-group-budget-body');
  assert.ok(openBudgetHelpIndex > openBudgetHeadIndex
    && openBudgetBodyIndex > openBudgetHelpIndex,
  '展开后组帮助仍在组头之后、组体之前（组体之外）');
  // S2 同套（022 5549b7e）：解析 ENUM_CSS 的规则声明表，按「特异度优先、同特异度
  // 源序在后」挑出组体的生效 padding，锚住左右 ≥14px 不退化（021 的组体只挂
  // ats-group-body，当前已成立；纯文本版面由 .ats-group-subtitle 承担）。
  const enumRules = [];
  const enumRuleRe = /([^{}]+)\{([^{}]*)\}/g;
  let enumMatch;
  while ((enumMatch = enumRuleRe.exec(product.ENUM_CSS)) !== null) {
    const decls = {};
    for (const part of enumMatch[2].split(';')) {
      const colon = part.indexOf(':');
      if (colon > 0) decls[part.slice(0, colon).trim()] = part.slice(colon + 1).trim();
    }
    enumRules.push({ selector: enumMatch[1].trim(), decls });
  }
  const classTokensOf = (selector) => selector.match(/\.[A-Za-z0-9_-]+/g) ?? [];
  const matchesElement = (selector, classes) => /^(?:\.[A-Za-z0-9_-]+)+$/.test(selector)
    && classTokensOf(selector).every((token) => classes.includes(token.slice(1)));
  const paddingWinnerOf = (classes) => {
    let winner = null;
    for (let index = 0; index < enumRules.length; index += 1) {
      const rule = enumRules[index];
      if (!matchesElement(rule.selector, classes) || rule.decls.padding === undefined) continue;
      const specificity = classTokensOf(rule.selector).length;
      if (winner === null || specificity > winner.specificity
        || (specificity === winner.specificity && index > winner.index)) {
        winner = { selector: rule.selector, specificity, index, padding: rule.decls.padding };
      }
    }
    return winner;
  };
  const bodyPadding = paddingWinnerOf(['ats-group-body']);
  assert.ok(bodyPadding !== null, '组体的左右内距必须有 CSS 规则声明');
  const paddingParts = bodyPadding.padding.split(/\s+/).map((token) => {
    if (token === '0') return 0;
    const px = /^([\d.]+)px$/.exec(token);
    return px === null ? NaN : Number(px[1]);
  });
  const bodyPaddingShorthand = paddingParts.length === 1
    ? [0, 1, 2, 3].map(() => paddingParts[0])
    : paddingParts.length === 2
      ? [paddingParts[0], paddingParts[1], paddingParts[0], paddingParts[1]]
      : paddingParts.length === 3
        ? [paddingParts[0], paddingParts[1], paddingParts[2], paddingParts[1]]
        : paddingParts;
  assert.equal(bodyPaddingShorthand.length, 4, 'padding 简写必须能解析成四边');
  assert.ok(bodyPaddingShorthand.every(Number.isFinite), `组体 padding 必须是 px 值（实得 ${bodyPadding.padding}）`);
  assert.ok(bodyPaddingShorthand[3] >= 14 && bodyPaddingShorthand[1] >= 14,
    `组体左右内距必须 ≥14px（实得 ${bodyPadding.padding}，来自 ${bodyPadding.selector}）`);
  const inputs = collectByType(tree, 'input').filter((node) => node.props.type !== 'checkbox');
  const selects = collectByType(tree, 'select');
  // 12 个值字段（10 预算 + askTimeoutMs + askExtendMs）、3 个枚举下拉
  // （askUiSeat + 两语言）。预设绑定块的复选框（type=checkbox）不算值字段输入框。
  assert.equal(inputs.length, 12, '十二个值字段必须以官方 input 在场（10 预算 + R30 askTimeoutMs + askExtendMs）');
  assert.equal(selects.length, 3, '三个枚举字段必须以 select 在场（askUiSeat + 两语言；控件本体自绘，裁定 B）');
  // 五个布尔开关（提问接管 + 两个展示开关 + 静默失败防护 + 目标继续授权）：
  // 控件本体是自绘 role="switch" 按钮（UI-SETTINGS-AX：官方 P.Switch 收不了
  // id/aria 关联），不进 input/select 的 id 清单——按无障碍属性
  // （role/aria-label/aria-checked）钉在场；id/label-for/aria-describedby 由
  // ② 段的统一循环钉（不再豁免）。
  const switchButtons = collectByType(tree, 'button').filter((node) => node.props.role === 'switch');
  assert.equal(switchButtons.length, 5, '五个布尔开关必须以 role=switch 的按钮在场（askTakeover/workflowProgressLog/fullCommandEcho/silentFailureGuard/agentManageGoal）');
  const switchByLabel = (label) => switchButtons.find((node) => node.props['aria-label'] === label);
  assert.equal(switchByLabel('askTakeover|')?.props['aria-checked'], false,
    'R30 总开关默认关（零行为硬性边界的界面证据）；无障碍名 = 可见标签');
  assert.equal(switchByLabel('workflowProgressLog|')?.props['aria-checked'], false,
    'workflowProgressLog 默认关（需求 9.3.4）；无障碍名 = 可见标签');
  assert.equal(switchByLabel('fullCommandEcho|')?.props['aria-checked'], false,
    'fullCommandEcho 默认关（需求 9.3.4）；无障碍名 = 可见标签');
  assert.equal(switchByLabel('silentFailureGuard|')?.props['aria-checked'], false,
    '默认关：无覆盖时开关显示生效姿态 false；无障碍名 = 可见标签');
  assert.equal(switchByLabel('agentManageGoal|')?.props['aria-checked'], false,
    '目标继续授权默认关（需求 §3.5 零可见硬性边界的界面证据）；无障碍名 = 可见标签');
  // 开关字段的说明行与值/枚举字段同形（p + id），文案走同一条 hint 通道——在此钉住，
  // 补足 ② 循环豁免后的结构覆盖。
  const flagMessage = findNode(tree, (node) =>
    node.type === 'p' && node.props.id === 'plugin-config-silentFailureGuard-message');
  assert.ok(flagMessage !== undefined, '开关字段必须有说明行（判据 2 的结构同形）');
  assert.ok(String(flagMessage.props.children).includes('hint.silentFailureGuard|'),
    '开关说明行必须带该字段的说明文案');
  const expectedKeys = product.FIELDS.map((field) => field.key);
  // DOM 收集是「全部 input 再全部 select」——分型别各自按 FIELDS 顺序核对，不拼
  // 交错序（六组结构的字段序 = FIELDS 序）。绑定字段（binding: true）以独立的
  // 预设绑定块渲染（复选组），不进 input/select 清单。
  const expectedInputKeys = product.FIELDS
    .filter((field) => field.options === undefined && field.flag !== true && field.binding !== true).map((field) => field.key);
  const expectedSelectKeys = product.FIELDS
    .filter((field) => field.options !== undefined).map((field) => field.key);
  assert.deepEqual(inputs.map((node) => node.props.id),
    expectedInputKeys.map((key) => `plugin-config-${key}`),
    '值字段身份必须按 id 逐项核对（判据 1，六组序＝FIELDS 顺序）');
  assert.deepEqual(selects.map((node) => node.props.id),
    expectedSelectKeys.map((key) => `plugin-config-${key}`),
    '枚举字段身份必须按 id 逐项核对（判据 1，六组序＝FIELDS 顺序）');
  assert.deepEqual(selects.map((node) => node.props.children.map((option) => option.props.value)),
    [['sidebar', 'overlay'], ['auto', 'zh', 'en'], ['en', 'zh']],
    '选项集就是契约（写错值宿主会 fail-fast；askUiSeat 选项序 [sidebar, overlay]——需求 §5.2/5.5，默认标记位在 sidebar）');
  assert.equal(inputById(tree, 'plugin-config-uiLang').props.value, 'auto',
    '无覆盖时下拉显示生效值（不是空选项——下拉为空等于丢掉当前生效值，硬性条目①）');
  assert.equal(inputById(tree, 'plugin-config-askUiSeat').props.value, 'sidebar',
    'askUiSeat 无覆盖时下拉显示生效值 sidebar（需求 §5.2：默认值即 sidebar）');

  // ② label↔id 绑定 + 说明行（判据 2 的结构；0.5px 分隔线是计算样式，真机探针验）。
  // 布尔开关自绘后（UI-SETTINGS-AX）不再豁免：button[id] 也是控件本体，label
  // `for`/`aria-describedby` 判据与 select/input 同一条。绑定字段仍不进：预设
  // 绑定块有自己的头注/帮助/读数结构（P18/P19 单独钉），不复用字段壳的 for/id 契约。
  const controlById = (aTree, id) => findNode(aTree, (node) =>
    (node.type === 'input' || node.type === 'select'
      || (node.type === 'button' && node.props.role === 'switch')) && node.props.id === id);
  // 四「—」字段（5.7.5 第一表说明列为 —）：无字段级 hint/help——说明行退场但
  // 读数行独立在场（设计 §5.4），label/控件/describedby 结构同其余字段。
  const DASH_FIELD_KEYS = ['minYieldMs', 'maxYieldMs', 'minWaitMs', 'maxWaitMs'];
  for (const key of expectedKeys.filter((k) => k !== 'boundPresets')) {
    const control = controlById(tree, `plugin-config-${key}`);
    const label = findNode(tree, (node) =>
      node.type === 'label' && node.props.htmlFor === `plugin-config-${key}`);
    assert.ok(label !== undefined, `字段 ${key} 的 label 必须以 for=<id> 绑定控件`);
    const message = findNode(tree, (node) => node.type === 'p' && node.props.id === `plugin-config-${key}-message`);
    assert.ok(message !== undefined, `字段 ${key} 必须有说明/错误行（aria-describedby 的指向）`);
    if (DASH_FIELD_KEYS.includes(key)) {
      const children = Array.isArray(message.props.children) ? message.props.children : [message.props.children];
      assert.ok(children.some((child) => child !== null && typeof child === 'object' && child.type === 'br'),
        `「—」字段 ${key} 的说明行缺席、读数行独立在场（换行元素在首）`);
    } else {
      assert.ok(String(message.props.children).includes(`hint.${key}|`),
        `字段 ${key} 的说明行必须带该字段的说明文案`);
    }
    assert.equal(control.props['aria-describedby'], `plugin-config-${key}-message`,
      `字段 ${key} 的控件必须以 aria-describedby 指向说明行（同形硬性条目②）`);
  }
  // 毫秒字段的说明行带**两段**读数（决定 D / 判据 10 / 用户决定）：字段说明
  // **换行**接 `生效：{v} · 输入：{v}`——行首不带点、值只写秒文本（毫秒原值输入框里
  // 本来就有）。结构读数（不是字符串拼比对）：desc / 换行 / 两段 span 的文本与类名。
  const messageNode = (aTree, key) => findNode(aTree,
    (node) => node.type === 'p' && node.props.id === `plugin-config-${key}-message`);
  const readoutOf = (aTree, key) => {
    const message = messageNode(aTree, key);
    const children = Array.isArray(message.props.children) ? message.props.children : [message.props.children];
    const spans = children.filter((child) => child !== null && typeof child === 'object' && child.type === 'span');
    const textOf = (span) => Array.isArray(span.props.children) ? span.props.children.join('') : String(span.props.children);
    return {
      line: children.map((child) => (child !== null && typeof child === 'object'
        ? (child.type === 'br' ? '\n' : textOf(child))
        : String(child ?? ''))).join(''),
      desc: String(children[0]),
      hasBr: children.some((child) => child !== null && typeof child === 'object' && child.type === 'br'),
      dot: children.includes(' · ') ? ' · ' : undefined,
      eff: spans[0] === undefined ? undefined : textOf(spans[0]),
      input: spans[1] === undefined ? undefined : textOf(spans[1]),
      inClass: spans[1] === undefined ? '' : String(spans[1].props.className)
    };
  };
  const msKeys = product.FIELDS.filter((field) => field.ms).map((field) => field.key);
  for (const key of msKeys) {
    const readout = readoutOf(tree, key);
    if (!DASH_FIELD_KEYS.includes(key)) {
      assert.ok(readout.desc.startsWith(`hint.${key}|`), `毫秒字段 ${key} 的说明行第一行必须是字段说明`);
    }
    assert.ok(readout.hasBr, `毫秒字段 ${key} 的读数必须与字段说明换行（行首不带点；「—」字段以换行开头）`);
    assert.match(String(readout.eff), /^readout\.current\|[\d.]+ s$/,
      `毫秒字段 ${key} 的生效段 = readout.current + 秒读数词（取运行时值）`);
    assert.equal(readout.input, undefined,
      `毫秒字段 ${key} 无草稿时不得出现「待保存」段（只有真实 plan 条目才并列）`);
    assert.equal(readout.dot, undefined, `毫秒字段 ${key} 无草稿时不渲染分隔符`);
  }
  const poll = () => readoutOf(tree, 'pollIntervalMs');
  assert.equal(poll().eff, 'readout.current|0.5 s', 'defaultYieldMs=20000 之外：生效段 = 生效值换算（500 → 0.5 s）');
  for (const key of ['maxResultChars', 'jobKind', 'uiLang']) {
    assert.equal(messageNode(tree, key).props.children, `hint.${key}|`,
      `非毫秒字段 ${key} 的说明行不得带任何读数段（连 children 都还是纯字符串）`);
  }

  // ②-b 输入段实时（判据 10 的核心）：**不保存**、只在输入框键入 → 输入段当场变；
  //     逐位键入的中间态（4）给亚 10 ms 读数；非法/非正数 → — 占位 + 非法标记
  //     （非法原因行另加、常驻说明与读数保留，见 ④）；清空 = — 占位。
  //     （真机对应探针：`verify/_visual/probe-r24-bundle-config.mjs` 的两段读数断言。）
  inputById(tree, 'plugin-config-pollIntervalMs').props.onChange({ target: { value: '4' } });
  tree = renderCard();
  assert.equal(poll().eff, 'readout.current|0.5 s', '键入 4（未保存）：生效段不动');
  assert.equal(poll().input, 'readout.unsaved|< 0.01 s',
    '键入 4（未保存）：输入段当场 = 亚 10 ms 读数（不得 0 s），读数接的是草稿');
  inputById(tree, 'plugin-config-pollIntervalMs').props.onChange({ target: { value: '04321' } });
  tree = renderCard();
  assert.equal(poll().input, 'readout.unsaved|4.32 s', '键入 04321：输入段显示解析值的换算（不是生效值）');
  inputById(tree, 'plugin-config-pollIntervalMs').props.onChange({ target: { value: 'not-a-number' } });
  tree = renderCard();
  // 契约（需求 §5.4／§5.6）：非法原因行（-invalid）是**附加**，常驻说明行（-message）
  // 与双读数不被顶掉——非数字草稿的输入段给 — 占位并标红，生效段照常。
  const invalidLineOf = (aTree, key) => findNode(aTree,
    (node) => node.type === 'p' && node.props.id === `plugin-config-${key}-invalid`);
  assert.equal(String(invalidLineOf(tree, 'pollIntervalMs')?.props.children), 'invalidNumber|',
    '非数字 → 原因行（-invalid）= invalidNumber 档');
  assert.equal(poll().eff, 'readout.current|0.5 s', '非法态常驻行的生效段照常显示（不被原因行顶掉）');
  assert.equal(poll().input, 'readout.unsaved|—', '非法草稿的输入段给 — 占位（不给误导性秒数）');
  assert.ok(poll().inClass.includes('ats-sec-invalid'), '非法草稿的输入段标红');
  inputById(tree, 'plugin-config-pollIntervalMs').props.onChange({ target: { value: '0' } });
  tree = renderCard();
  // FIELD_MIN 进 parse（§5.4 下界补齐）后：'0' 可解析但低于下界 1 → 官方非法通道
  // 的 belowRange 档走原因行（保存经 state.invalid 禁用），常驻读数同形保留。
  assert.equal(String(invalidLineOf(tree, 'pollIntervalMs')?.props.children), 'invalidBelow|',
    '0（可解析、低于下界 1）：belowRange 档走原因行（min 在 parse 里拦）');
  assert.equal(poll().eff, 'readout.current|0.5 s', '下界非法态常驻行的生效段照常显示');
  assert.equal(poll().input, 'readout.unsaved|—', '下界非法草稿的输入段同样给 — 占位');
  inputById(tree, 'plugin-config-pollIntervalMs').props.onChange({ target: { value: '' } });
  tree = renderCard();
  assert.equal(poll().input, 'readout.unsaved|—', '清空 → 输入段 — 占位');
  assert.ok(!poll().inClass.includes('ats-sec-invalid'), '清空不是非法（清除覆盖的意图），不得标红');
  assert.ok(invalidLineOf(tree, 'pollIntervalMs') === undefined, '回到合法态：原因行退场');
  // 收尾：改回生效值（stage 清掉非法态与草稿），后续用例从干净状态出发。
  inputById(tree, 'plugin-config-pollIntervalMs').props.onChange({ target: { value: '500' } });
  tree = renderCard();

  // ③ 保存按钮启用条件与往返（判据 5/8）：无改动 ⇒ 保存禁用；改动 ⇒ 恰一次 mutate。
  assert.equal(buttonByLabel(tree, 'save|').props.disabled, true, '无改动时保存必须禁用（!dirty）');
  inputById(tree, 'plugin-config-jobKind').props.onChange({ target: { value: 'my-kind' } });
  tree = renderCard();
  assert.equal(buttonByLabel(tree, 'save|').props.disabled, false, '有改动时保存可用');
  await buttonByLabel(tree, 'save|').props.onClick();
  assert.equal(mutateCalls.length, 1, '保存必须恰一次 mutate（判据 8）');
  assert.deepEqual(mutateCalls[0].ops, [{ op: 'set', path: ['settings', 'jobKind'], value: 'my-kind' }],
    '保存必须只发用户真的改过的字段（模型只遍历被暂存的字段；路径带 settings 前缀＝嵌套形状线上契约）');
  assert.equal(mutateCalls[0].rev, 7, '写入必须带暂存开始时的 revision（revision 栅栏）');
  // 成功：快照换新（宿主写进新值）⇒ 字段回到生效值、按钮重新禁用（成功不弹文案）。
  replace(snapshot(8, { jobKind: 'my-kind' }, { jobKind: 'my-kind' }));
  tree = renderCard();
  assert.equal(inputById(tree, 'plugin-config-jobKind').props.value, 'my-kind',
    '成功后字段由活 section 值回填（回到生效值——谎报成功没有藏身处）');
  assert.equal(buttonByLabel(tree, 'save|').props.disabled, true, '成功后草稿清空 ⇒ 无改动禁用');

  // ④ 非法草稿（判据 4）：数字字段填非数字 → 保存禁用 + aria-invalid + 错误文案。
  inputById(tree, 'plugin-config-pollIntervalMs').props.onChange({ target: { value: 'not-a-number' } });
  tree = renderCard();
  const badInput = inputById(tree, 'plugin-config-pollIntervalMs');
  assert.equal(buttonByLabel(tree, 'save|').props.disabled, true, '非法草稿必须挡下保存（!invalid）');
  assert.equal(badInput.props['aria-invalid'], true, '非法草稿的控件必须带 aria-invalid');
  assert.match(String(findNode(tree, (node) => node.type === 'p' && node.props.id === 'plugin-config-pollIntervalMs-invalid').props.children),
    /invalidNumber\|/, '非法原因行（-invalid）必须给出原因文案');
  assert.equal(poll().eff, 'readout.current|0.5 s',
    '非法态常驻说明行（-message）不得被原因行顶掉——生效段仍在（需求 §5.4 回归钉）');
  assert.equal(poll().input, 'readout.unsaved|—', '非法态常驻行的输入段照常给 — 占位');
  assert.equal(badInput.props['aria-describedby'],
    'plugin-config-pollIntervalMs-invalid plugin-config-pollIntervalMs-message',
    '非法态 aria-describedby 先指原因行、仍并指常驻说明行');
  // 丢弃非法草稿（改回合法值）恢复可用。
  inputById(tree, 'plugin-config-pollIntervalMs').props.onChange({ target: { value: '4321' } });
  tree = renderCard();
  assert.equal(buttonByLabel(tree, 'save|').props.disabled, false, '草稿回到合法值后保存必须恢复可用');

  // ⑤ 失败路径（判据 6）：宿主拒绝（mutate 回 false）→ 页脚失败文案 + 草稿保留。
  mutateOk = false;
  await buttonByLabel(tree, 'save|').props.onClick();
  tree = renderCard();
  assert.equal(mutateCalls.length, 2, '失败的保存也是一次 mutate（驱动必须真的走到保存路径）');
  assert.ok(textOf(tree).join('').includes('saveFailed|'), '页脚必须出现官方失败文案（.failed 行）');
  assert.equal(inputById(tree, 'plugin-config-pollIntervalMs').props.value, '4321',
    '失败的保存必须保留草稿（使用者改得动而不是重打）');
  // 草稿回到合法的新值再保存（宿主这次接受）：失败文案必须退场。
  mutateOk = true;
  inputById(tree, 'plugin-config-pollIntervalMs').props.onChange({ target: { value: '600' } });
  tree = renderCard();
  assert.ok(!textOf(tree).join('').includes('saveFailed|'), '新的暂存必须清掉 failed 态（stage 清 failed）');
  await buttonByLabel(tree, 'save|').props.onClick();
  assert.equal(mutateCalls.length, 3, '第三次保存也是恰一次 mutate');
  replace(snapshot(9, { pollIntervalMs: 600 }, { pollIntervalMs: 600, jobKind: 'my-kind' }));
  tree = renderCard();
  assert.ok(!textOf(tree).join('').includes('saveFailed|'), '成功路径不得再显示失败文案');
  assert.equal(inputById(tree, 'plugin-config-pollIntervalMs').props.value, '600',
    '成功后字段由活 section 值回填');

  // ⑥ 覆盖徽标与「恢复默认」（判据 3）：user 层在场 ⇒ Tag + 恢复按钮；点击只暂存。
  //    本相位的 user 层只有 jobKind 一个键，所以"全树恰一枚徽标/恰一个恢复按钮"
  //    就是按身份定位（多一枚就是别的字段冒出了覆盖态）。
  replace(snapshot(10, { jobKind: 'external-kind' }, { pollIntervalMs: 600, jobKind: 'external-kind' }));
  tree = renderCard();
  const jobKindField = findNode(tree, (node) => node.type === 'label' && node.props.htmlFor === 'plugin-config-jobKind');
  assert.ok(jobKindField !== undefined, 'jobKind 的 label 必须仍以 for=<id> 绑定（覆盖态不破坏结构）');
  const badges = collectByType(tree, 'span').filter((node) => node.props['data-tone'] === 'neutral');
  assert.deepEqual(badges.map((node) => textOf(node).join('')), ['overridden|'],
    '覆盖态必须显示官方 Tag 徽标（tone=neutral；且 user 层只有 jobKind ⇒ 恰一枚）');
  const resetButtons = collectByType(tree, 'button').filter((node) => textOf(node).join('') === 'reset|');
  assert.equal(resetButtons.length, 1, '覆盖态必须有且只有 jobKind 的「恢复默认」按钮');
  const resetButton = resetButtons[0];
  const beforeReset = mutateCalls.length;
  resetButton.props.onClick();
  tree = renderCard();
  assert.equal(mutateCalls.length, beforeReset, '恢复默认只暂存，不得直接发写（判据 3 保存前半）');
  await buttonByLabel(tree, 'save|').props.onClick();
  const lastCall = mutateCalls[mutateCalls.length - 1];
  assert.deepEqual(lastCall.ops, [{ op: 'unset', path: ['settings', 'jobKind'] }],
    '保存把「恢复默认」做成 unset op（清除用户层覆盖；路径带 settings 前缀）');

  // ⑥-b 来源变化标记（READOUT-01 021 附带修，设计 §8.3）：用户层 pollIntervalMs
  //      与出厂同值 500 ⇒ 点「清除自定义值」后 plan 出 unset——标记行必须渲染
  //      （修前 planEntries 记 "staged"、判定 "unset" 永不成立）；读数两段，
  //      待保存＝按钮回填的 base 格式化值（0.5 s），组头「有未保存修改」同现。
  //      键入空文本走另一条清除路径（无回填文本）：同样出标记、待保存为 —。
  const withOverrides = snapshot(20, { pollIntervalMs: 500 }, { pollIntervalMs: 500, jobKind: 'settled' });
  withOverrides.base = { settings: { pollIntervalMs: 500 } };
  replace(withOverrides);
  tree = renderCard();
  const pollReset = collectByType(tree, 'button').filter((node) => textOf(node).join('') === 'reset|');
  assert.equal(pollReset.length, 1, 'pollIntervalMs 用户层在场 ⇒ 恰一个「清除自定义值」按钮');
  pollReset[0].props.onClick();
  tree = renderCard();
  const stagedPoll = readoutOf(tree, 'pollIntervalMs');
  assert.equal(stagedPoll.eff, 'readout.current|0.5 s', '暂存清除后生效段仍是运行时值');
  assert.equal(stagedPoll.dot, ' · ', 'plan 含 unset 条目：读数两段并列');
  assert.equal(stagedPoll.input, 'readout.unsaved|0.5 s',
    '按钮路径的待保存段＝base 值的格式化结果（不是 —）');
  assert.ok(textOf(tree).join('').includes('resetStagedNote|'),
    '暂存清除的来源变化标记必须在场（修前：planEntries 记 staged、resetStaged 判 unset ⇒ 从不渲染）');
  assert.ok(textOf(groupToggleOf(tree, 'budget')).join('').includes('group.unsaved|'),
    '同一 unset 也算未保存修改：组头标记在场（修前 fieldDirty/planEntries 判定不成立）');
  inputById(tree, 'plugin-config-pollIntervalMs').props.onChange({ target: { value: '' } });
  tree = renderCard();
  const emptiedPoll = readoutOf(tree, 'pollIntervalMs');
  assert.equal(emptiedPoll.input, 'readout.unsaved|—', '键入空文本：待保存段为 — 占位');
  assert.ok(!emptiedPoll.inClass.includes('ats-sec-invalid'), '键入空文本不是非法');
  assert.ok(textOf(tree).join('').includes('resetStagedNote|'), '键入空文本路径同样出标记行');
  // 去掉开关/枚举排除（设计 §8.3：官方模型对 resetField 同样产生 unset）：布尔
  // 开关点「清除自定义值」也要出标记——用户层有该键才成立。
  const withFlag = snapshot(21, { silentFailureGuard: true }, { silentFailureGuard: true });
  withFlag.base = { settings: { silentFailureGuard: false } };
  replace(withFlag);
  tree = renderCard();
  const flagReset = collectByType(tree, 'button').filter((node) => textOf(node).join('') === 'reset|');
  assert.equal(flagReset.length, 1, '布尔字段有用户层覆盖 ⇒ 一个清除按钮');
  flagReset[0].props.onClick();
  tree = renderCard();
  assert.ok(textOf(tree).join('').includes('resetStagedNote|'),
    '布尔字段的暂存清除同样出标记（不再按字段类型排除）');

  // ⑦ 卸载丢弃（判据 9）：① 接线侧——SettingsForm 收到的 onDiscard 必须真的是模型的
  //    discard（清得掉暂存；换成 noop 这条就红）；② 观察侧——改字段不保存 → 卸载 →
  //    重新挂载后字段回到生效值、不再 dirty。
  replace(snapshot(11, { pollIntervalMs: 600 }, { pollIntervalMs: 600, jobKind: 'settled' }));
  tree = renderCard();
  inputById(tree, 'plugin-config-jobKind').props.onChange({ target: { value: 'unsaved-draft' } });
  tree = renderCard();
  assert.equal(buttonByLabel(tree, 'save|').props.disabled, false, '丢弃前必须有暂存（驱动必须真的改过）');
  // 只展开卡片一层，拿 SettingsForm 元素上的 onDiscard（官方表单卸载时调的就是它）。
  begin(Card);
  const formElement = Card({ view: 'page', t });
  flush();
  const onDiscard = formElement.props.onDiscard;
  assert.equal(typeof onDiscard, 'function', 'SettingsForm 必须接到 onDiscard（卸载丢弃的接线）');
  onDiscard();
  tree = renderCard();
  assert.equal(inputById(tree, 'plugin-config-jobKind').props.value, 'settled',
    '接线的 onDiscard 必须真的清得掉暂存（noop 接线这条就红）');
  assert.equal(buttonByLabel(tree, 'save|').props.disabled, true, '丢弃后无改动');
  // 观察侧：再次暂存 → 整树卸载 → 重新挂载。
  inputById(tree, 'plugin-config-jobKind').props.onChange({ target: { value: 'left-behind' } });
  tree = renderCard();
  assert.equal(buttonByLabel(tree, 'save|').props.disabled, false, '卸载前必须有暂存');
  unmount();
  tree = renderCard();
  // 重新挂载＝全新组件实例：开合回到默认（presets/ask/lang 开，余组收）——
  // 草稿丢弃判据看的是**模型**，先把组重新撑开再验控件值。
  toggleAllOpen();
  assert.equal(inputById(tree, 'plugin-config-jobKind').props.value, 'settled',
    '卸载（离开页面）必须丢弃草稿——字段回到生效值，不保存就不留痕');
  assert.equal(buttonByLabel(tree, 'save|').props.disabled, true, '重新挂载后无改动');

  // ⑦-b 只读态（判据 11）：部署只读 → 控件禁用、只读提示在场，**两段读数仍在位**
  //     （读数不是控件，禁用它没有理由；隐藏会让"值是多少"在只读部署里不可见）。
  replace(snapshot(12, {}, { pollIntervalMs: 600 }));
  const savedSnapshot = current;
  current = { ...savedSnapshot, writable: false };
  for (const listener of listeners) listener();
  tree = renderCard();
  assert.ok(inputById(tree, 'plugin-config-jobKind').props.disabled === true
    || inputById(tree, 'plugin-config-jobKind').props.readOnly === true,
    '只读部署下控件必须禁用');
  assert.ok(textOf(tree).join('').includes('readOnly|'), '只读态必须显示官方只读提示（labels.readOnly）');
  const ro = readoutOf(tree, 'defaultYieldMs');
  assert.equal(ro.eff, 'readout.current|20 s',
    '只读态生效段必须仍在位（判据 11：读数不随 writable 消失）');
  assert.equal(ro.input, undefined, '只读态无草稿：不出现「待保存」段');
  assert.equal(ro.dot, undefined, '只读态无草稿：不渲染分隔符');
  assert.ok(ro.hasBr, '只读态读数仍与字段说明换行');
  current = savedSnapshot;
  for (const listener of listeners) listener();
  tree = renderCard();

  // ⑧ 订阅纪律：挂载时恰好两个 scope 订阅（卡片 + ask 模型），卸载解掉、重挂
  //    再建（不累积）。
  assert.equal(listeners.length, 2,
    '订阅必须只建立一次（卡片与 ask 各一）——每次渲染都重订阅会在真机上累积监听器（泄漏）');
});

test('T18p（READOUT-01 021 附带修，设计 §8.3）：来源变化标记——plan 的 unset 条目＋用户层有键即显示「保存后将移除自定义值」，数值相同也成立；非法草稿组头两标记并存', async () => {
  const { react, begin, flush, unmount } = makeReactShim();
  const { makePrimitivesDouble } = await import('./_primitives-double.mjs');
  const double = makePrimitivesDouble(react);
  const source = readFileSync(resolve(ROOT, 'client.js'), 'utf8');
  let loaded;
  new Function('window', source)({ __ModuleLoader__: { load: (spec) => { loaded = spec; } } });
  const product = loaded.factory((name) => (name === 'react' ? react : double));
  const DEFAULTS = {
    defaultYieldMs: 20000, minYieldMs: 20000, maxYieldMs: 600000,
    defaultWaitMs: 30000, minWaitMs: 20000, maxWaitMs: 600000,
    pollIntervalMs: 500, maxResultChars: 12000,
    jobKind: 'async-command', subagentProvider: '', uiLang: 'auto', agentLang: 'en',
    silentFailureGuard: false, askTakeover: false, askTimeoutMs: 60000,
    askExtendMs: 60000, askUiSeat: 'sidebar', boundPresets: ['dsh-async']
  };
  /** 控制器快照：value 是 describe 持久值；用户层 pollIntervalMs 与出厂同值。 */
  const snapshot = () => ({
    status: 'ready', revision: 7, writable: true, mode: 'host',
    value: { settings: { ...DEFAULTS } },
    user: { settings: { pollIntervalMs: 500 } },
    base: { settings: { pollIntervalMs: 500 } }
  });
  let current = snapshot();
  const listeners = [];
  const controller = {
    getSnapshot: () => current,
    subscribe: (listener) => {
      listeners.push(listener);
      return () => {
        const at = listeners.indexOf(listener);
        if (at >= 0) listeners.splice(at, 1);
      };
    },
    mutate: async () => true
  };
  const runtime = product.createSettingsRuntime();
  runtime.attach({
    state: () => Promise.resolve({ ok: true, value: { settings: { ...DEFAULTS }, degraded: 'none' } })
  });
  await new Promise((resolveTick) => { setTimeout(resolveTick, 0); });
  const Card = product.makeBundleCard(
    { configForms: { get: () => controller } },
    product.createPresetCatalog(),
    product.createGoalStatus(),
    runtime
  );
  const t = (key) => ({
    'readout.current': 'readout.current|{值}',
    'readout.unsaved': 'readout.unsaved|{值}',
    'readout.secondsUnit': '{数值} s',
    'readout.subSecond': '< 0.01 s'
  }[key] ?? `${key}|`);
  const expand = (node) => {
    if (node === null || node === undefined || typeof node !== 'object') return node;
    if (Array.isArray(node)) return node.map(expand);
    if (typeof node.type === 'function') {
      const component = node.type;
      begin(component, node.props?.key);
      const rendered = component(node.props ?? {});
      flush();
      return expand(rendered);
    }
    const children = node.props?.children;
    if (children !== undefined) {
      const expanded = expand(children);
      if (expanded !== children) return { ...node, props: { ...node.props, children: expanded } };
    }
    return node;
  };
  let tree = expand({ type: Card, props: { view: 'page', t } });
  const groupToggleOf = (aTree, groupId) => findNode(aTree,
    (node) => node.type === 'button' && node.props.id === `plugin-config-group-${groupId}-toggle`);
  groupToggleOf(tree, 'budget').props.onClick();
  tree = expand({ type: Card, props: { view: 'page', t } });
  const inputById = (aTree, id) => findNode(aTree,
    (node) => (node.type === 'input' || node.type === 'select') && node.props.id === id);
  const messageNode = (aTree, key) => findNode(aTree,
    (node) => node.type === 'p' && node.props.id === `plugin-config-${key}-message`);
  const readoutOf = (aTree, key) => {
    const message = messageNode(aTree, key);
    const children = Array.isArray(message.props.children) ? message.props.children : [message.props.children];
    const spans = children.filter((child) => child !== null && typeof child === 'object' && child.type === 'span');
    const textIn = (span) => (Array.isArray(span.props.children) ? span.props.children.join('') : String(span.props.children));
    return {
      eff: spans[0] === undefined ? undefined : textIn(spans[0]),
      input: spans[1] === undefined ? undefined : textIn(spans[1]),
      dot: children.includes(' · '),
      inClass: spans[1] === undefined ? '' : String(spans[1].props.className)
    };
  };
  const resetButtonOf = (aTree, key) => {
    const field = findNode(aTree, (node) => node.type === 'div'
      && node.props.className === 'ats-enum-field'
      && findNode(node, (inner) => inner.type === 'label' && inner.props.htmlFor === `plugin-config-${key}`) !== undefined);
    return field === undefined ? undefined : findNode(field, (node) => node.type === 'button'
      && textOf(node).join('') === 'reset|');
  };
  const markerText = () => textOf(tree).join('');

  // 前置：用户层覆盖让清除按钮在场；点按钮＝resetField（文本回填 base 值）。
  const resetButton = resetButtonOf(tree, 'pollIntervalMs');
  assert.ok(resetButton !== undefined, '前置：pollIntervalMs 用户层在场 ⇒ 「清除自定义值」按钮在场');
  resetButton.props.onClick();
  tree = expand({ type: Card, props: { view: 'page', t } });
  let readout = readoutOf(tree, 'pollIntervalMs');
  assert.equal(readout.eff, 'readout.current|0.5 s', '生效段取运行时值');
  assert.equal(readout.dot, true, '有 unset 草稿：两段并列');
  assert.equal(readout.input, 'readout.unsaved|0.5 s',
    '按钮路径的待保存段＝base 值（与生效值相同也显示——数值相同、来源不同）');
  assert.ok(markerText().includes('resetStagedNote|'),
    '暂存清除的来源标记必须渲染（修前 planEntries 记 "staged"、判定 "unset" ⇒ 恒不成立）');
  assert.ok(textOf(groupToggleOf(tree, 'budget')).join('').includes('group.unsaved|'),
    'plan 的 unset 条目同时算「有未保存修改」');

  // 键入空文本（另一条清除路径）：标记仍出，待保存为 — 且不标非法。
  inputById(tree, 'plugin-config-pollIntervalMs').props.onChange({ target: { value: '' } });
  tree = expand({ type: Card, props: { view: 'page', t } });
  readout = readoutOf(tree, 'pollIntervalMs');
  assert.equal(readout.input, 'readout.unsaved|—', '空文本 → 待保存段 — 占位');
  assert.ok(!readout.inClass.includes('ats-sec-invalid'), '空文本不是非法');
  assert.ok(markerText().includes('resetStagedNote|'), '键入空文本路径同样出标记行');

  // 仅非法草稿：组头「有未保存修改」与「有设置需要修正」并存（plan 的 invalid
  // 条目同时属于两条腿；未保存判定若退回 set／unset 才真，非法腿就丢）。
  inputById(tree, 'plugin-config-pollIntervalMs').props.onChange({ target: { value: 'abc' } });
  tree = expand({ type: Card, props: { view: 'page', t } });
  const budgetMarkers = textOf(groupToggleOf(tree, 'budget')).join('');
  assert.ok(budgetMarkers.includes('group.unsaved|') && budgetMarkers.includes('group.error|'),
    '非法草稿：组头两标记并存（groupMarkersOf 的 invalid 腿保留）');
  unmount();
});

test('T18r（READOUT-01·设计 §4.2–§4.5）：运行时设置状态通道——生效值只取运行时快照、无草稿单段、重读不闪未知、降级行、保存结局重读、服务缺席与读失败恢复', async () => {
  const { react, begin, flush, unmount } = makeReactShim();
  const { makePrimitivesDouble } = await import('./_primitives-double.mjs');
  const double = makePrimitivesDouble(react);
  const source = readFileSync(resolve(ROOT, 'client.js'), 'utf8');
  const errors = [];
  let loaded;
  new Function('window', source)({
    __ModuleLoader__: { load: (spec) => { loaded = spec; } },
    console: { error: (...args) => errors.push(args) }
  });
  const product = loaded.factory((name) => (name === 'react' ? react : double));
  const { resolveConfig } = await import('../lib/config.js');
  const SCHEMA_DEFAULTS = resolveConfig({});

  // 可控运行时状态服务：hold＝下一次读取挂起；failNext＝下一次回 `{ok:false}`。
  let runtimeSettings = { ...SCHEMA_DEFAULTS };
  let runtimeDegraded = 'none';
  let hold = false;
  let failNext = false;
  let runtimeCalls = 0;
  const held = [];
  const settingsService = {
    state: () => {
      runtimeCalls += 1;
      if (hold) {
        hold = false;
        return new Promise((resolveRead) => { held.push(resolveRead); });
      }
      if (failNext) {
        failNext = false;
        return Promise.resolve({ ok: false, error: { code: 'gateway/unavailable', message: 'read rejected' } });
      }
      return Promise.resolve({ ok: true, value: { settings: { ...runtimeSettings }, degraded: runtimeDegraded } });
    }
  };
  hold = true; // 首读挂起：断言未 ready 时读数「未知」，回执落定后才有数值。

  const snapshot = (revision, user, overrides, base) => ({
    status: 'ready', revision, writable: true, mode: 'host',
    value: { settings: { ...SCHEMA_DEFAULTS, ...overrides } },
    user: { settings: user ?? {} },
    base: base ?? {}
  });
  let current = snapshot(7, {});
  const listeners = [];
  const mutateCalls = [];
  let mutateImpl = async () => true;
  const controller = {
    getSnapshot: () => current,
    subscribe: (listener) => {
      listeners.push(listener);
      return () => {
        const at = listeners.indexOf(listener);
        if (at >= 0) listeners.splice(at, 1);
      };
    },
    mutate: async (ops, rev) => { mutateCalls.push({ ops, rev }); return mutateImpl(ops, rev); }
  };
  const replace = (next) => { current = next; for (const listener of listeners) listener(); };
  const noticeSubs = [];
  const registrations = [];
  product.apply({
    locale: { register: () => () => {} },
    configForms: { whileServed: (ids, load) => load(), get: () => controller },
    remote: {
      $mount: () => Promise.resolve(() => {}),
      $on: (event, listener) => { noticeSubs.push({ event, listener }); return () => {}; }
    },
    on: (event, listener) => { noticeSubs.push({ event, listener }); return () => {}; },
    uiWorkspace: { openSession: () => {} },
    inject: (list, fn) => fn({ remote: {
      'async-tools-ask': {},
      'async-tools-goal': { state: () => Promise.resolve({ ok: true, value: { status: 'disabled', generation: 1, revision: 1 } }) },
      'async-tools-settings': settingsService,
      agentPresets: { list: () => Promise.resolve({ ok: true, value: { presets: [] } }) }
    } }),
    slots: {
      inject: (slotName, load) => load(),
      register: (options, Component) => { registrations.push(Component); }
    },
    effect: (fn) => fn()
  });
  await new Promise((resolveTick) => { setTimeout(resolveTick, 0); });
  const Card = registrations[0];
  const t = (key) => ({
    'readout.current': 'readout.current|{值}',
    'readout.unsaved': 'readout.unsaved|{值}',
    'readout.secondsUnit': '{数值} s',
    'readout.subSecond': '< 0.01 s'
  }[key] ?? `${key}|`);
  const expand = (node) => {
    if (node === null || node === undefined || typeof node !== 'object') return node;
    if (Array.isArray(node)) return node.map(expand);
    if (typeof node.type === 'function') {
      const component = node.type;
      begin(component, node.props?.key);
      const rendered = component(node.props ?? {});
      flush();
      return expand(rendered);
    }
    const children = node.props?.children;
    if (children !== undefined) {
      const expanded = expand(children);
      if (expanded !== children) return { ...node, props: { ...node.props, children: expanded } };
    }
    return node;
  };
  let tree = expand({ type: Card, props: { view: 'page', t } });
  const settle = () => new Promise((resolveTick) => { setTimeout(resolveTick, 0); });
  const fire = (event, ...args) => {
    for (const entry of noticeSubs) if (entry.event === event) entry.listener(...args);
  };
  const groupToggleOf = (aTree, groupId) => findNode(aTree,
    (node) => node.type === 'button' && node.props.id === `plugin-config-group-${groupId}-toggle`);
  const inputById = (aTree, id) => findNode(aTree,
    (node) => (node.type === 'input' || node.type === 'select') && node.props.id === id);
  const messageNode = (aTree, key) => findNode(aTree,
    (node) => node.type === 'p' && node.props.id === `plugin-config-${key}-message`);
  const readoutOf = (aTree, key) => {
    const message = messageNode(aTree, key);
    const children = Array.isArray(message.props.children) ? message.props.children : [message.props.children];
    const spans = children.filter((child) => child !== null && typeof child === 'object' && child.type === 'span');
    const textIn = (span) => (Array.isArray(span.props.children) ? span.props.children.join('') : String(span.props.children));
    return {
      eff: spans[0] === undefined ? undefined : textIn(spans[0]),
      input: spans[1] === undefined ? undefined : textIn(spans[1]),
      dot: children.includes(' · ')
    };
  };
  const degradedNodes = (aTree) => collectByType(aTree, 'p')
    .filter((node) => node.props && node.props.role === 'status'
      && typeof node.props.className === 'string'
      && node.props.className.split(' ').includes('ats-group-note'));
  const buttonByLabel = (aTree, label) => findNode(aTree,
    (node) => node.type === 'button' && textOf(node).join('') === label);
  // 毫秒字段在「命令与等待」组（默认收起）：先展开再读读数行。
  const ensureGroupOpen = (groupId) => {
    const toggle = groupToggleOf(tree, groupId);
    if (toggle !== undefined && toggle.props['aria-expanded'] !== 'true') {
      toggle.props.onClick();
      tree = expand({ type: Card, props: { view: 'page', t } });
    }
  };
  ensureGroupOpen('budget');

  // ① 首读未返回（loading）：读数「未知」；无降级行。
  const unknownRow = product.composeHint(t, { key: 'pollIntervalMs', ms: true }, undefined, '500', false);
  const unknownSpan = unknownRow.find((node) => node !== null && typeof node === 'object' && node.type === 'span');
  assert.equal(unknownSpan.props.children, 'readout.current|readout.unknown|',
    '前置：未 ready 的有效值段为未知');
  let poll = readoutOf(tree, 'pollIntervalMs');
  assert.equal(poll.eff, 'readout.current|readout.unknown|', '首读未返回：读数显示未知（不拿 describe 持久值冒充）');
  assert.equal(poll.input, undefined, '无草稿：未返回时也只有生效段');
  assert.deepEqual(degradedNodes(tree), [], '未 ready：不得凭通道缺失判断降级');

  // ② 回执落定：生效段取运行时值；describe 持久值故意不同（999 ≠ 500）——
  //    修前用 describe 会显示 0.999 s。
  held.shift()({ ok: true, value: { settings: { ...SCHEMA_DEFAULTS, pollIntervalMs: 500 }, degraded: 'none' } });
  await settle();
  replace(snapshot(8, {}, { pollIntervalMs: 999 }));
  tree = expand({ type: Card, props: { view: 'page', t } });
  poll = readoutOf(tree, 'pollIntervalMs');
  assert.equal(poll.eff, 'readout.current|0.5 s', '生效段取运行时快照（describe 的 999 不冒充生效值）');
  assert.equal(poll.input, undefined, '无草稿：只显示一个生效值');
  assert.equal(poll.dot, false, '无草稿：不渲染分隔符');

  // ③ 降级全局行：startup 可写/只读两档、runtime 不随可写性、none 与非 ready 缺席；
  //    位置在卸载风险之后、第一个分组之前（role=status）。
  const formNode = (aTree) => findNode(aTree, (node) => node.type === 'div' && node.props.className === 'form');
  const groupIndex = (aTree) => {
    const form = formNode(aTree);
    const kids = Array.isArray(form.props.children) ? form.props.children : [form.props.children];
    return {
      kids,
      degraded: kids.findIndex((node) => node !== null && node.type === 'p' && node.props.role === 'status'
        && String(node.props.className ?? '').split(' ').includes('ats-group-note')),
      firstGroup: kids.findIndex((node) => node !== null && node.type === 'section'
        && String(node.props.className ?? '').split(' ').includes('ats-group-card'))
    };
  };
  runtimeDegraded = 'startup';
  fire('settings/document-updated', 'async-tools-host');
  await settle();
  tree = expand({ type: Card, props: { view: 'page', t } });
  let degraded = degradedNodes(tree);
  assert.equal(degraded.length, 1, 'startup 降级：恰一条 role=status 的全局说明行');
  assert.equal(textOf(degraded[0]).join(''), 'degraded.startup|', '可写时显示「使用出厂默认值」原文');
  let order = groupIndex(tree);
  assert.ok(order.degraded >= 0 && order.firstGroup > order.degraded,
    '降级说明必须位于第一个分组之前（5.7.4「先于字段显示」）');
  current = { ...current, writable: false };
  for (const listener of listeners) listener();
  tree = expand({ type: Card, props: { view: 'page', t } });
  assert.equal(textOf(degradedNodes(tree)[0]).join(''), 'degraded.startupReadonly|',
    'startup＋只读：换成只读降级说明');
  runtimeDegraded = 'runtime';
  fire('settings/document-updated', 'async-tools-host');
  await settle();
  tree = expand({ type: Card, props: { view: 'page', t } });
  assert.equal(textOf(degradedNodes(tree)[0]).join(''), 'degraded.runtimeRejected|',
    'runtime＋只读：仍是运行中拒绝说明（只读替换只对出厂值成立）');
  current = { ...current, writable: true };
  for (const listener of listeners) listener();
  runtimeDegraded = 'none';
  fire('settings/document-updated', 'async-tools-host');
  await settle();
  tree = expand({ type: Card, props: { view: 'page', t } });
  assert.deepEqual(degradedNodes(tree), [], 'degraded=none：说明行退场');
  // 非 ready 不是降级证明：即使上一份合法读数之后服务报错，也不得凭旧 degraded
  // 值画说明行（判定必须有 status === 'ready' 门槛）。
  runtimeDegraded = 'startup';
  failNext = true;
  fire('connection/reset');
  await settle();
  tree = expand({ type: Card, props: { view: 'page', t } });
  assert.deepEqual(degradedNodes(tree), [], '读失败（非 ready）：不得显示降级说明');
  runtimeDegraded = 'none';
  fire('connection/reset');
  await settle();
  tree = expand({ type: Card, props: { view: 'page', t } });
  assert.equal(readoutOf(tree, 'pollIntervalMs').eff, 'readout.current|0.5 s', '读失败后重连恢复读数');

  // ④ 启动降级（跨字段非法）：describe raw 保留原非法值，运行时 settings＝出厂
  //    默认——读数只显示实际采用的 20 秒；输入框仍是 30000，-invalid 行照常，
  //    保存禁用。键入 20000 后两段并列（真正的待保存修复）。
  runtimeSettings = { ...SCHEMA_DEFAULTS };
  held.length = 0;
  runtimeDegraded = 'none';
  replace(snapshot(9, {}, { minWaitMs: 30000, defaultWaitMs: 20000 }));
  tree = expand({ type: Card, props: { view: 'page', t } });
  ensureGroupOpen('budget');
  let readout = readoutOf(tree, 'minWaitMs');
  assert.equal(readout.eff, 'readout.current|20 s', '启动降级：读数＝运行时出厂默认，不是 describe 的 30000');
  assert.equal(readout.input, undefined, '原非法值不是草稿：不显示「待保存」段');
  assert.equal(inputById(tree, 'plugin-config-minWaitMs').props.value, '30000',
    '原值保留在输入框供修复（5.7.4「原值保留供修复」）');
  const invalidLine = findNode(tree,
    (node) => node.type === 'p' && node.props.id === 'plugin-config-minWaitMs-invalid');
  assert.ok(invalidLine !== undefined && textOf(invalidLine).join('').includes('invalidPair.minWaitMs'),
    '-invalid 原因行照常标出跨字段违例');
  assert.equal(buttonByLabel(tree, 'save|').props.disabled, true, '仅预填原非法值：保存禁用（无暂存）');
  inputById(tree, 'plugin-config-minWaitMs').props.onChange({ target: { value: '20000' } });
  tree = expand({ type: Card, props: { view: 'page', t } });
  readout = readoutOf(tree, 'minWaitMs');
  assert.equal(readout.dot, true, '键入修复值：两段并列');
  assert.equal(readout.input, 'readout.unsaved|20 s', '待保存段显示键入的修复值');
  assert.equal(buttonByLabel(tree, 'save|').props.disabled, false, '修复值可保存');

  // ⑤ 保存成功：保存结局触发一次重读；新建档读回 degraded=none 与新值，
  //    降级行退场、读数换新（保存结果与降级说明独立又同步）。
  runtimeDegraded = 'startup';
  fire('settings/document-updated', 'async-tools-host');
  await settle();
  tree = expand({ type: Card, props: { view: 'page', t } });
  assert.equal(degradedNodes(tree).length, 1, '保存前：启动降级行在场');
  mutateImpl = async () => {
    runtimeSettings = { ...SCHEMA_DEFAULTS };
    runtimeDegraded = 'none';
    return true;
  };
  const callsBeforeSave = runtimeCalls;
  await buttonByLabel(tree, 'save|').props.onClick();
  await settle();
  assert.equal(runtimeCalls, callsBeforeSave + 1, '保存结局落定：恰重读一次运行时状态');
  tree = expand({ type: Card, props: { view: 'page', t } });
  assert.deepEqual(degradedNodes(tree), [], '修复保存后：降级行退场');
  readout = readoutOf(tree, 'minWaitMs');
  assert.equal(readout.eff, 'readout.current|20 s', '修复后读数仍取运行时值');
  assert.equal(readout.input, undefined, '保存后无草稿：回到单段');

  // ⑥ 重读不清值：ready 后 load 在途期间保留上一份读数与降级行；在途再 load
  //    不并发发两次 RPC（只置待重读），回执落定后兑成恰一次重读。
  runtimeSettings = { ...SCHEMA_DEFAULTS, pollIntervalMs: 600 };
  fire('settings/document-updated', 'async-tools-host');
  await settle();
  tree = expand({ type: Card, props: { view: 'page', t } });
  assert.equal(readoutOf(tree, 'pollIntervalMs').eff, 'readout.current|0.6 s', '前置：读数已到 0.6 s');
  let callsBeforeReread = runtimeCalls;
  hold = true;
  fire('settings/document-updated', 'async-tools-host');
  await settle();
  tree = expand({ type: Card, props: { view: 'page', t } });
  assert.equal(readoutOf(tree, 'pollIntervalMs').eff, 'readout.current|0.6 s',
    '在途重读：保留上一份读数，不闪「未知」');
  assert.equal(runtimeCalls, callsBeforeReread + 1, '在途期间只发出一次 RPC');
  fire('connection/reset');
  await settle();
  assert.equal(runtimeCalls, callsBeforeReread + 1, '在途再 load：不并发另起（只置待重读）');
  runtimeSettings = { ...SCHEMA_DEFAULTS, pollIntervalMs: 700 };
  held.shift()({ ok: true, value: { settings: { ...runtimeSettings }, degraded: 'none' } });
  await settle();
  tree = expand({ type: Card, props: { view: 'page', t } });
  assert.equal(readoutOf(tree, 'pollIntervalMs').eff, 'readout.current|0.7 s', '首回执落定即换新值');
  assert.equal(runtimeCalls, callsBeforeReread + 2, '待重读兑成恰一次补读');
  await settle();
  tree = expand({ type: Card, props: { view: 'page', t } });
  assert.equal(readoutOf(tree, 'pollIntervalMs').eff, 'readout.current|0.7 s', '补读落定仍为新值');

  // ⑦ 保存进行中：读数与降级行不变（shell.saving 不影响读数来源）。
  ensureGroupOpen('advanced');
  runtimeSettings = { ...SCHEMA_DEFAULTS, pollIntervalMs: 800 };
  fire('settings/document-updated', 'async-tools-host');
  await settle();
  tree = expand({ type: Card, props: { view: 'page', t } });
  assert.equal(readoutOf(tree, 'pollIntervalMs').eff, 'readout.current|0.8 s', '前置：0.8 s');
  let releaseMutate;
  mutateImpl = () => new Promise((resolveMutate) => { releaseMutate = resolveMutate; });
  inputById(tree, 'plugin-config-jobKind').props.onChange({ target: { value: 'slow-kind' } });
  tree = expand({ type: Card, props: { view: 'page', t } });
  const pendingSave = buttonByLabel(tree, 'save|').props.onClick();
  await settle();
  tree = expand({ type: Card, props: { view: 'page', t } });
  assert.ok(buttonByLabel(tree, 'saving|') !== undefined, '保存进行中：页脚显示 saving 文案');
  assert.equal(readoutOf(tree, 'pollIntervalMs').eff, 'readout.current|0.8 s', '保存进行中读数不变');
  assert.deepEqual(degradedNodes(tree), [], '保存进行中降级行不变（仍无）');
  releaseMutate(false);
  await pendingSave;
  await settle();

  // ⑧ 保存结局三档的重读：确认拒绝与未确认（异常）也各重读一次。
  mutateImpl = async () => false;
  inputById(tree, 'plugin-config-jobKind').props.onChange({ target: { value: 'rejected-kind' } });
  tree = expand({ type: Card, props: { view: 'page', t } });
  let beforeOutcome = runtimeCalls;
  await buttonByLabel(tree, 'save|').props.onClick();
  await settle();
  assert.equal(runtimeCalls, beforeOutcome + 1, '确认拒绝：保存结局重读一次');
  mutateImpl = async () => { throw new Error('transport reset'); };
  inputById(tree, 'plugin-config-jobKind').props.onChange({ target: { value: 'unconfirmed-kind' } });
  tree = expand({ type: Card, props: { view: 'page', t } });
  beforeOutcome = runtimeCalls;
  await buttonByLabel(tree, 'save|').props.onClick();
  await settle();
  assert.equal(runtimeCalls, beforeOutcome + 1, '结果未确认（mutate 抛错）：同样重读一次');

  // ⑨ 读失败：回 `{ok:false}` → 读数未知；控制台留一行诊断；重连后恢复。
  const errorsBefore = errors.length;
  failNext = true;
  fire('connection/reset');
  await settle();
  tree = expand({ type: Card, props: { view: 'page', t } });
  assert.equal(readoutOf(tree, 'pollIntervalMs').eff, 'readout.current|readout.unknown|',
    '读失败：生效值未知（不回退 describe 值）');
  assert.ok(errors.slice(errorsBefore).some((args) => String(args[0]).includes('settings runtime state read failed')),
    '读失败必须留控制台诊断');
  fire('connection/reset');
  await settle();
  tree = expand({ type: Card, props: { view: 'page', t } });
  assert.equal(readoutOf(tree, 'pollIntervalMs').eff, 'readout.current|0.8 s', '重连重读成功即恢复读数');

  // ⑩ 服务缺席与模型三档（idle／loading／error）＋无方法诊断：服务缺席时
  //     attach 即 error、读数未知、控制台恰一行；缺 state 方法另给专属诊断。
  const errors2 = [];
  const shim2 = makeReactShim();
  const double2 = makePrimitivesDouble(shim2.react);
  let loaded2;
  new Function('window', source)({
    __ModuleLoader__: { load: (spec) => { loaded2 = spec; } },
    console: { error: (...args) => errors2.push(args) }
  });
  const product2 = loaded2.factory((name) => (name === 'react' ? shim2.react : double2));
  const absentRuntime = product2.createSettingsRuntime();
  assert.equal(absentRuntime.store.getSnapshot().status, 'idle', '模型初态：idle（尚未读取）');
  const stuck = { state: () => new Promise(() => {}) };
  absentRuntime.attach(stuck);
  assert.equal(absentRuntime.store.getSnapshot().status, 'loading', 'attach 后首读在途：loading');
  assert.equal(absentRuntime.store.getSnapshot().settings, null, 'loading：无旧值');
  absentRuntime.detach();
  assert.equal(absentRuntime.store.getSnapshot().status, 'error', 'detach：未知档（清值）');
  assert.equal(absentRuntime.store.getSnapshot().settings, null, 'detach：设置值一并清空');
  const logsBeforeAbsent = errors2.length;
  absentRuntime.attach(undefined);
  await settle();
  assert.equal(absentRuntime.store.getSnapshot().status, 'error', '服务缺席：error 态');
  assert.equal(errors2.length, logsBeforeAbsent + 1, '服务缺席：控制台恰一行');
  assert.equal(String(errors2[logsBeforeAbsent][0]), '[dsh-async-tools] settings runtime state unavailable');
  assert.equal(String(errors2[logsBeforeAbsent][1]), 'service not attached', '缺席诊断带原因');
  absentRuntime.attach({});
  await settle();
  assert.equal(String(errors2[errors2.length - 1][1]), 'state is not a function', '缺 state 方法的诊断');
  // 渲染：缺席时读数未知（用独立组件实例，不复用第一棵树的 hook 槽）。
  const absentTree = (() => {
    const expand2 = (node) => {
      if (node === null || node === undefined || typeof node !== 'object') return node;
      if (Array.isArray(node)) return node.map(expand2);
      if (typeof node.type === 'function') {
        shim2.begin(node.type, node.props?.key);
        const rendered = node.type(node.props ?? {});
        shim2.flush();
        return expand2(rendered);
      }
      const children = node.props?.children;
      if (children !== undefined) {
        const expanded = expand2(children);
        if (expanded !== children) return { ...node, props: { ...node.props, children: expanded } };
      }
      return node;
    };
    const CardAbsent = product2.makeBundleCard(
      { configForms: { get: () => controller } },
      product2.createPresetCatalog(),
      product2.createGoalStatus(),
      absentRuntime
    );
    let full = expand2({ type: CardAbsent, props: { view: 'page', t } });
    const budgetToggle = findNode(full,
      (node) => node.type === 'button' && node.props.id === 'plugin-config-group-budget-toggle');
    if (budgetToggle !== undefined && budgetToggle.props['aria-expanded'] !== 'true') {
      budgetToggle.props.onClick();
      full = expand2({ type: CardAbsent, props: { view: 'page', t } });
    }
    return full;
  })();
  const absentMessage = messageNode(absentTree, 'pollIntervalMs');
  const absentSpans = (Array.isArray(absentMessage.props.children) ? absentMessage.props.children : [absentMessage.props.children])
    .filter((child) => child !== null && typeof child === 'object' && child.type === 'span');
  assert.equal(absentSpans.length, 1, '服务缺席：只有生效段');
  assert.equal(String(absentSpans[0].props.children), 'readout.current|readout.unknown|',
    '服务缺席：生效值为未知');
  shim2.unmount();
  unmount();
});

test('T18h（R24/R27·设计 §5.5）：字段帮助——问号按钮、开合、无副作用、三态可读、缺键回退', async () => {
  const { react, begin, flush, unmount } = makeReactShim();
  const { makePrimitivesDouble } = await import('./_primitives-double.mjs');
  const double = makePrimitivesDouble(react);
  const source = readFileSync(resolve(ROOT, 'client.js'), 'utf8');
  let loaded;
  new Function('window', source)({ __ModuleLoader__: { load: (spec) => { loaded = spec; } } });
  const product = loaded.factory((name) => (name === 'react' ? react : double));

  const DEFAULTS = {
    defaultYieldMs: 20000, minYieldMs: 20000, maxYieldMs: 600000,
    defaultWaitMs: 30000, minWaitMs: 20000, maxWaitMs: 600000,
    pollIntervalMs: 500, maxResultChars: 12000,
    jobKind: 'async-command', subagentProvider: '', uiLang: 'zh', agentLang: 'en',
    silentFailureGuard: false,
    askTakeover: false, askTimeoutMs: 60000, askExtendMs: 60000, askUiSeat: 'sidebar',
    boundPresets: ['dsh-async', 'dsh-async-create']
  };
  const snapshot = (revision, user, overrides) => ({
    status: 'ready', value: { settings: { ...DEFAULTS, ...overrides } }, base: {},
    user: { settings: user }, revision, writable: true, mode: 'host'
  });
  let current = snapshot(7, {});
  let mutateOk = () => new Promise(() => {});
  const listeners = [];
  const mutateCalls = [];
  const controller = {
    getSnapshot: () => current,
    subscribe: (listener) => { listeners.push(listener); return () => {
      const at = listeners.indexOf(listener); if (at >= 0) listeners.splice(at, 1);
    }; },
    mutate: async (ops, rev) => { mutateCalls.push({ ops, rev }); return mutateOk(); }
  };
  const registrations = [];
  product.apply({
    locale: { register: () => () => {} },
    configForms: { whileServed: (ids, load) => load(), get: () => controller },
    remote: { $mount: () => Promise.resolve(() => {}), $on: () => () => {} },
    on: () => () => {},
    uiWorkspace: { openSession: () => {} },
    inject: (list, fn) => fn({ remote: {
      'async-tools-ask': {},
      agentPresets: { list: () => Promise.resolve({ ok: true, value: { presets: [
        { id: 'dsh-async' }, { id: 'dsh-async-create' }
      ] } }) }
    } }),
    slots: { inject: (slotName, load) => load(), register: (options, Component) => { registrations.push(Component); } },
    effect: (fn) => fn()
  });
  await Promise.resolve();
  await Promise.resolve();
  const Card = registrations[0];
  // 真词典（zh）：帮助可访问名、展开正文、说明行全部走产品词典，不落桩词典。
  const t = product.makeTranslator('zh', (key) => key);

  const expand = (node) => {
    if (node === null || node === undefined || typeof node !== 'object') return node;
    if (Array.isArray(node)) return node.map(expand);
    if (typeof node.type === 'function') {
      const component = node.type;
      begin(component, node.props?.key);
      const rendered = component(node.props ?? {});
      flush();
      return expand(rendered);
    }
    const children = node.props?.children;
    if (children !== undefined) {
      const expanded = expand(children);
      if (expanded !== children) return { ...node, props: { ...node.props, children: expanded } };
    }
    return node;
  };
  const renderCard = () => expand({ type: Card, props: { view: 'page', t } });
  const replace = (next) => { current = next; for (const listener of listeners) listener(); };
  const helpButtons = (tree) => collectByType(tree, 'button')
    .filter((node) => node.props.className === 'ats-help-button');
  const regionOf = (tree, key) =>
    findNode(tree, (node) => node.type === 'div' && node.props.role === 'region'
      && node.props.id === `plugin-config-${key}-help`);
  const helpButtonOf = (tree, key) =>
    findNode(tree, (node) => node.type === 'button' && node.props.className === 'ats-help-button'
      && node.props['aria-controls'] === `plugin-config-${key}-help`);

  // ① 帮助按钮的在场形态（设计 §5.5/§5.6）：字段级问号按钮只在有实质帮助正文的
  //    8 个可编辑项（7 个字段，其中 boundPresets 的帮助由绑定块承载；四「—」字段
  //    不设）；只有配置键行的字段不设空帮助（5.6「无额外信息时不强行配一段帮助」；
  //    UI-HELP-EMPTY-01）。组级帮助按钮另设五个组（语言组不设）。先把六组全部撑开
  //    （收起组的字段不在 DOM——开合走真实组头按钮路径），再数。
  let tree = renderCard();
  const groupToggleOf = (aTree, groupId) => findNode(aTree,
    (node) => node.type === 'button' && node.props.id === `plugin-config-group-${groupId}-toggle`);
  for (const groupId of ['budget', 'agentContent', 'advanced', 'askTimes']) {
    const toggle = groupToggleOf(tree, groupId);
    if (toggle !== undefined && toggle.props['aria-expanded'] === 'false') toggle.props.onClick();
  }
  const presetEntry = findNode(tree, (node) => node.type === 'button'
    && node.props.id === 'plugin-config-boundPresets-entry');
  if (presetEntry !== undefined && presetEntry.props['aria-expanded'] === 'false') presetEntry.props.onClick();  tree = renderCard();
  const fieldHelpButtons = helpButtons(tree).filter((node) =>
    /^plugin-config-[a-zA-Z]+-help$/.test(String(node.props['aria-controls'] ?? '')));
  assert.equal(fieldHelpButtons.length, 8,
    '8 个可编辑项（7 个有实质帮助的普通字段 + 绑定块 boundPresets，其帮助由绑定块承载）各有帮助按钮——只有配置键行的字段与四「—」字段不设（需求 5.6／5.7.5；UI-HELP-EMPTY-01）');
  for (const bare of ['askTakeover', 'askUiSeat', 'askTimeoutMs', 'askExtendMs',
    'defaultYieldMs', 'subagentProvider', 'uiLang', 'agentLang']) {
    assert.equal(helpButtonOf(tree, bare), undefined,
      `${bare} 只有配置键、没有实质说明 ⇒ 不设空帮助按钮（UI-HELP-EMPTY-01）`);
  }
  const groupHelpButtons = helpButtons(tree).filter((node) =>
    String(node.props['aria-controls'] ?? '').endsWith('-help-body'));
  assert.equal(groupHelpButtons.length, 5, '五个组设组级帮助按钮（语言组不设，设计 §5.6）');
  for (const button of [...fieldHelpButtons, ...groupHelpButtons]) {
    assert.equal(button.props.type, 'button', '帮助按钮必须 type=button（不提交表单）');
    assert.ok(typeof button.props['aria-controls'] === 'string'
      && (button.props['aria-controls'].endsWith('-help') || button.props['aria-controls'].endsWith('-help-body')),
      'aria-controls 必须指向帮助区 id');
    // 需求 5.5：命令与等待组帮助默认展开；其余帮助默认收起。
    const expected = button.props.id === 'plugin-config-group-budget-help' ? true : false;
    assert.equal(button.props['aria-expanded'], expected, '帮助默认开合（budget 组默认展开）');
    assert.ok(button.props['aria-label'].endsWith('的说明'),
      `可访问名必须来自 help.a11yName 模板（实得 ${String(button.props['aria-label'])}）`);
    assert.ok(findNode(button, (node) => node.type === 'svg'
      && node.props['data-icon'] === 'question-outline-regular') !== undefined,
      '按钮图标必须是替身的 IconQuestionOutlineRegular（带圈问号）');
  }
  assert.equal(helpButtonOf(tree, 'jobKind').props['aria-label'],
    '命令作业类型标识的说明', '可访问名必须含字段名称（help.a11yName 模板 {名称}的说明）');
  const askGroupHelpButton = groupHelpButtons.find((node) => node.props.id === 'plugin-config-group-ask-help');
  assert.equal(askGroupHelpButton?.props['aria-label'], '待答问题的说明',
    '组级帮助的可访问名 = 组标题显示名（group.ask）');

  // ② 点击展开 region#<id>-help（role=region、分段渲染），再点收起；开合只影响本字段
  //    （替身 hook 槽按组件＋元素 key 分槽——同函数各实例互踩时这条必红）。
  helpButtonOf(tree, 'jobKind').props.onClick();
  tree = renderCard();
  let region = regionOf(tree, 'jobKind');
  assert.ok(region !== undefined, '点击后必须渲染展开区 div#<id>-help');
  assert.equal(region.props.role, 'region', '展开区必须带 role=region');
  assert.equal(region.props['aria-label'], '命令作业类型标识的说明',
    '展开区 aria-label 与按钮可访问名同名');
  const paragraphs = (region.props.children || []).filter((child) => child.type === 'p');
  assert.equal(paragraphs.length, 1, `普通帮助只有原文一段、不含配置键行（实得 ${String(paragraphs.length)} 段）`);
  assert.deepEqual(paragraphs.map((paragraph) => textOf(paragraph).join('')),
    product.DICTIONARIES.zh['help.jobKind'].split('\n\n'),
    '字段级帮助逐段等于词典 help.<键>（需求 5.7.5 原文，普通帮助不显示配置键）');
  assert.equal(helpButtonOf(tree, 'jobKind').props['aria-expanded'], true, '展开后 aria-expanded=true');
  assert.ok(regionOf(tree, 'maxResultChars') === undefined,
    '开合只影响本字段——同函数其他实例的帮助区不得跟着出现（组件＋key 分槽的红判据）');
  assert.ok(helpButtonOf(tree, 'minYieldMs') === undefined,
    '「—」字段不设帮助按钮（5.7.5 第一表说明列 — ⇒ 无 help.<键>）');
  assert.equal(helpButtonOf(tree, 'maxResultChars').props['aria-expanded'], false,
    '其他字段的按钮保持收起');

  // ②-b 组级帮助（设计 §5.6）：点击待答组帮助按钮 → 展开 region（组帮助键的
  //    段落逐字来自词典），收起不渲染；开合同样只影响本组（组件＋key 分槽）。
  findNode(tree, (node) => node.type === 'button' && node.props.id === 'plugin-config-group-ask-help')
    .props.onClick();
  tree = renderCard();
  let groupRegion = findNode(tree, (node) => node.type === 'div' && node.props.role === 'region'
    && node.props.id === 'plugin-config-group-ask-help-body');
  assert.ok(groupRegion !== undefined, '点击后必须渲染组级展开区 div#<组>-help-body');
  assert.equal(groupRegion.props['aria-label'], '待答问题的说明', '组级展开区 aria-label 与按钮可访问名同名');
  const groupHelpText = textOf(groupRegion).join('');
  // 需求 5.5：命令与等待组帮助默认展开；待答组的开合不影响它（各组件局部 state）。
  const budgetRegionOf = (aTree) => findNode(aTree, (node) => node.type === 'div'
    && node.props.role === 'region' && node.props.id === 'plugin-config-group-budget-help-body');
  const budgetSectionOf = (aTree) => findNode(aTree,
    (node) => node.type === 'section' && node.props.id === 'plugin-config-group-budget');
  const budgetToggleOf = (aTree) => findNode(aTree,
    (node) => node.type === 'button' && node.props.id === 'plugin-config-group-budget-toggle');
  assert.ok(budgetRegionOf(tree) !== undefined, '命令与等待组帮助默认展开，不因开合他组而收起');
  assert.equal(groupHelpText, product.DICTIONARIES.zh['groupHelp.ask.lateAnswer'],
    '组级帮助正文逐字来自词典 groupHelp.<组>.<条目>（5.7.5 第二表原文）');
  findNode(tree, (node) => node.type === 'button' && node.props.id === 'plugin-config-group-ask-help')
    .props.onClick();
  tree = renderCard();
  assert.ok(findNode(tree, (node) => node.type === 'div' && node.props.role === 'region'
    && node.props.id === 'plugin-config-group-ask-help-body') === undefined, '再点收起——组级展开区不渲染');
  assert.ok(budgetRegionOf(tree) !== undefined, '收起待答组帮助不影响命令与等待组的默认展开');
  // 问号收起后同屏无重复说明：收掉 budget 组自己的帮助 → 该组内不再有任何
  // 「同一组说明」文本（常驻 groupHint.* 已退场，需求 5.5）。
  const budgetOpenBeforeHelp = budgetToggleOf(tree).props['aria-expanded'];
  findNode(tree, (node) => node.type === 'button' && node.props.id === 'plugin-config-group-budget-help')
    .props.onClick();
  tree = renderCard();
  assert.ok(budgetRegionOf(tree) === undefined, '再点收起——budget 组帮助区不渲染');
  assert.ok(!textOf(budgetSectionOf(tree)).join('').includes('groupHint.'),
    '问号收起后组内不再显示常驻的同一组说明');
  assert.equal(budgetToggleOf(tree).props['aria-expanded'], budgetOpenBeforeHelp,
    '问号开合不改变设置项开合（组仍保持原开合态）');

  // ③ aria-describedby：展开时并入帮助区 id（官方控件同形），收起时只有说明行。
  helpButtonOf(tree, 'defaultWaitMs').props.onClick();
  tree = renderCard();
  const waitInput = findNode(tree, (node) => node.type === 'input'
    && node.props.id === 'plugin-config-defaultWaitMs');
  assert.equal(waitInput.props['aria-describedby'],
    'plugin-config-defaultWaitMs-message plugin-config-defaultWaitMs-help',
    '展开时 aria-describedby = 说明行 id + 帮助区 id（空格连接）');
  helpButtonOf(tree, 'defaultWaitMs').props.onClick();
  tree = renderCard();
  assert.ok(regionOf(tree, 'defaultWaitMs') === undefined, '再点收起——展开区节点不渲染');
  assert.equal(findNode(tree, (node) => node.type === 'input'
    && node.props.id === 'plugin-config-defaultWaitMs').props['aria-describedby'],
    'plugin-config-defaultWaitMs-message', '收起时 aria-describedby 回到只有说明行 id');

  // ④ 开合无副作用（需求 §5.6）：模型零写（mutate/edit 落不到盘上）、草稿文本、
  //    读数与 dirty/invalid 状态不变。
  const dirtyBefore = findNode(tree, (node) => node.type === 'button'
    && textOf(node).join('') === '保存')?.props.disabled;
  helpButtonOf(tree, 'defaultWaitMs').props.onClick();
  tree = renderCard();
  helpButtonOf(tree, 'defaultWaitMs').props.onClick();
  tree = renderCard();
  assert.equal(mutateCalls.length, 0, '开合帮助绝不能触发写（mutate 零调用）');
  assert.equal(findNode(tree, (node) => node.type === 'button'
    && textOf(node).join('') === '保存')?.props.disabled, dirtyBefore,
    '开合不得改变 dirty/invalid（保存按钮启用状态不变）');

  // ⑤ 三态可读（需求 §5.6）：只读、非法草稿、保存中——按钮可用、说明与错误仍在。
  //    只读：
  replace({ ...snapshot(8, {}), writable: false });
  tree = renderCard();
  const roInput = findNode(tree, (node) => node.type === 'input'
    && node.props.id === 'plugin-config-defaultWaitMs');
  assert.equal(roInput.props.disabled, true, '只读态控件禁用');
  const roButton = helpButtonOf(tree, 'defaultWaitMs');
  assert.notEqual(roButton.props.disabled, true, '只读态帮助按钮从不设 disabled');
  roButton.props.onClick();
  tree = renderCard();
  assert.ok(regionOf(tree, 'defaultWaitMs') !== undefined, '只读态帮助照常可开');
  assert.ok(findNode(tree, (node) => node.type === 'p'
    && node.props.id === 'plugin-config-defaultWaitMs-message') !== undefined,
    '只读态说明行（含读数）仍在');
  //    非法草稿：
  replace(snapshot(9, {}));
  tree = renderCard();
  findNode(tree, (node) => node.type === 'input'
    && node.props.id === 'plugin-config-defaultWaitMs').props.onChange({ target: { value: 'abc' } });
  tree = renderCard();
  const invalidMessage = findNode(tree, (node) => node.type === 'p'
    && node.props.id === 'plugin-config-defaultWaitMs-message');
  assert.ok(invalidMessage !== undefined, '非法草稿时常驻说明行仍在（不被原因行顶掉）');
  const invalidReason = findNode(tree, (node) => node.type === 'p'
    && node.props.id === 'plugin-config-defaultWaitMs-invalid');
  assert.ok(textOf(invalidReason).join('').includes('请输入有效数字'),
    '原因行（-invalid）显示非法原因而不是消失（需求 §5.4 口径：两行并存）');
  const invalidButton = helpButtonOf(tree, 'defaultWaitMs');
  assert.notEqual(invalidButton.props.disabled, true, '非法草稿态帮助按钮可用');
  // 相位净位：上一阶段（只读）可能已把同一字段的开合态留在 true——先收再开，
  // 断言才是「非法草稿态下开得了」而不是「上阶段开过」。
  if (invalidButton.props['aria-expanded'] === true) {
    invalidButton.props.onClick();
    tree = renderCard();
  }
  helpButtonOf(tree, 'defaultWaitMs').props.onClick();
  tree = renderCard();
  assert.ok(regionOf(tree, 'defaultWaitMs') !== undefined, '非法草稿态帮助照常可开');
  //    保存中（saving=true 进程内断言——真机保存窗口短、抓拍不可靠，设计 §8.2）：
  //    相位净位：把上一阶段的非法草稿改回合法值（官方 save 对含非法项的 plan 直接
  //    早退，saving 不会置位——那正是保存禁用的因果链，别在本相位挡路）。
  replace(snapshot(9, {}));
  tree = renderCard();
  findNode(tree, (node) => node.type === 'input'
    && node.props.id === 'plugin-config-defaultWaitMs').props.onChange({ target: { value: '30000' } });
  tree = renderCard();
  findNode(tree, (node) => node.type === 'input'
    && node.props.id === 'plugin-config-jobKind').props.onChange({ target: { value: 'draft-kind' } });
  tree = renderCard();
  // 保存挂起相位：本测试的 mutate 故意永不落定（`new Promise(() => {})`——
  // 真机保存窗口短、抓拍不可靠，设计 §8.2），因此**不 await** 保存承诺（包装
  // save 会等到 mutate 落定才 resolve）；点击后推进数轮微任务让 saving=true
  // 落定进 shell，即可抓拍保存中态。
  findNode(tree, (node) => node.type === 'button'
    && textOf(node).join('') === '保存').props.onClick();
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  tree = renderCard();
  assert.ok(textOf(tree).join('').includes('正在保存'), '前提：保存挂起时页脚在保存中态（5.7.4 saving＝正在保存…）');
  const savingMessage = findNode(tree, (node) => node.type === 'p'
    && node.props.id === 'plugin-config-jobKind-message');
  assert.ok(savingMessage !== undefined, '保存中说明行仍在（三态可读）');
  const savingButton = helpButtonOf(tree, 'fullCommandEcho');
  assert.notEqual(savingButton.props.disabled, true, '保存中帮助按钮可用');
  savingButton.props.onClick();
  tree = renderCard();
  assert.ok(regionOf(tree, 'fullCommandEcho') !== undefined, '保存中帮助照常可开合');

  // ⑥ 缺键回退（设计 §5.5）：help.<键> 缺席 → 按钮退场；hint.<键> 缺席 → 说明行
  //    （含毫秒读数）整体退场。缺键模拟走 uiLang=auto 的宿主翻译函数路径（zh/en 档
  //    词典优先，包不住宿主 t；auto 档 translator 就是宿主 t 本身）——宿主对缺失键
  //    返回键名本身（裸键名），resolveCopy 按缺席处理。
  const baseT = (key) => product.DICTIONARIES.zh[key] ?? key;
  const tMissingHelp = (key) => (key === 'help.jobKind' ? key : baseT(key));
  const tMissingHint = (key) => (key === 'hint.jobKind' ? key : baseT(key));
  replace(snapshot(11, {}, { uiLang: 'auto' }));
  tree = expand({ type: Card, props: { view: 'page', t: tMissingHelp } });
  assert.ok(helpButtonOf(tree, 'jobKind') === undefined,
    'help.<键> 缺席（裸键名）→ 不渲染帮助按钮，不开空区域');
  assert.ok(helpButtonOf(tree, 'defaultWaitMs') !== undefined, '其余字段不受缺键影响');
  tree = expand({ type: Card, props: { view: 'page', t: tMissingHint } });
  assert.ok(findNode(tree, (node) => node.type === 'p'
    && node.props.id === 'plugin-config-jobKind-message') === undefined,
    'hint.<键> 缺席 → 说明行退场，不渲染空段');

  // ⑦ 座位默认与显式保留（需求 §5.2/设计 §4.3）：无覆盖显示 sidebar；显式 overlay
  //    保留（value 层是宿主的合成生效层，user 层是覆盖徽标的事实源——两层都给）。
  replace(snapshot(12, { askUiSeat: 'overlay' }, { askUiSeat: 'overlay', uiLang: 'zh' }));
  tree = renderCard();
  assert.equal(findNode(tree, (node) => node.type === 'select'
    && node.props.id === 'plugin-config-askUiSeat').props.value, 'overlay',
    '显式 overlay 保留原值（不被清洗回默认）');
  unmount();
});

/**
 * 启动坏值呈现装置（T18t 系列，设计 §5.1–§5.8）。与 T18r 同形的控制器与运行时
 * 状态服务替身，差别有三：回执可控 `issues`／`fixLocations`；`mutate` 可注入拒绝
 * 原因对象；文案取真实 zh 词典（批准原文按字面断言，词典外键回 `键|`）。另建一个
 * 与卡片共用控制器和运行时状态的探针模型，直接读投影（`blocking`／`nextValue`）。
 * @param {object} [options] - `{ runtime, current, service }`：`runtime` 是首读的
 *   运行时状态（`degraded`／`issues`／`fixLocations`，`settings` 缺省为出厂默认）；
 *   `current` 是 describe 快照参数；`service === false` 时不注入运行时状态服务。
 * @returns {Promise<object>} 装置句柄。
 */
async function makeBadConfigRig(options = {}) {
  const { react, begin, flush, unmount } = makeReactShim();
  const { makePrimitivesDouble } = await import('./_primitives-double.mjs');
  const double = makePrimitivesDouble(react);
  const errors = [];
  let loaded;
  new Function('window', readFileSync(resolve(ROOT, 'client.js'), 'utf8'))({
    __ModuleLoader__: { load: (spec) => { loaded = spec; } },
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    console: { error: (...args) => errors.push(args) }
  });
  const product = loaded.factory((name) => (name === 'react' ? react : double));
  const { resolveConfig } = await import('../lib/config.js');
  const defaults = resolveConfig({});
  const runtime = { settings: { ...defaults }, degraded: 'none', ...(options.runtime ?? {}) };
  /** describe 快照：`settings` 给值层整体（整体损坏用），缺省＝出厂默认＋`overrides`。 */
  const snapshot = (revision, { user = {}, overrides = {}, base = {}, settings } = {}) => ({
    status: 'ready', revision, writable: true, mode: 'host',
    value: { settings: settings === undefined ? { ...defaults, ...overrides } : settings },
    user: { settings: user },
    base
  });
  let current = snapshot(7, options.current ?? {});
  const listeners = [];
  const mutateCalls = [];
  let mutateImpl = async () => true;
  let runtimeCalls = 0;
  const controller = {
    getSnapshot: () => current,
    subscribe: (listener) => {
      listeners.push(listener);
      return () => {
        const at = listeners.indexOf(listener);
        if (at >= 0) listeners.splice(at, 1);
      };
    },
    mutate: async (ops, rev) => { mutateCalls.push({ ops, rev }); return mutateImpl(ops, rev); }
  };
  const settingsService = {
    state: () => {
      runtimeCalls += 1;
      const value = { settings: { ...runtime.settings }, degraded: runtime.degraded };
      if (runtime.issues !== undefined) value.issues = runtime.issues.map((issue) => ({ ...issue }));
      if (runtime.fixLocations !== undefined) value.fixLocations = JSON.parse(JSON.stringify(runtime.fixLocations));
      return Promise.resolve({ ok: true, value });
    }
  };
  const remote = {
    'async-tools-ask': {},
    'async-tools-goal': { state: () => Promise.resolve({ ok: true, value: { status: 'disabled', generation: 1, revision: 1 } }) },
    agentPresets: { list: () => Promise.resolve({ ok: true, value: { presets: [
      { id: 'dsh-async', name: '异步工具' }, { id: 'dsh-async-create', name: '异步工具（新建会话）' }
    ] } }) }
  };
  if (options.service !== false) remote['async-tools-settings'] = settingsService;
  const noticeSubs = [];
  const registrations = [];
  product.apply({
    locale: { register: () => () => {} },
    configForms: { whileServed: (ids, load) => load(), get: () => controller },
    remote: {
      $mount: () => Promise.resolve(() => {}),
      $on: (event, listener) => { noticeSubs.push({ event, listener }); return () => {}; }
    },
    on: (event, listener) => { noticeSubs.push({ event, listener }); return () => {}; },
    uiWorkspace: { openSession: () => {} },
    inject: (list, fn) => fn({ remote }),
    slots: { inject: (slotName, load) => load(), register: (o, Component) => { registrations.push(Component); } },
    effect: (fn) => fn()
  });
  const probeRuntime = product.createSettingsRuntime();
  if (options.service !== false) probeRuntime.attach(settingsService);
  const probe = product.createCardModel({ configForms: { get: () => controller } }, probeRuntime);
  await new Promise((resolveTick) => { setTimeout(resolveTick, 0); });
  const Card = registrations[0];
  const t = product.makeTranslator('zh', (key) => `${key}|`);
  const expand = (node) => {
    if (node === null || node === undefined || typeof node !== 'object') return node;
    if (Array.isArray(node)) return node.map(expand);
    if (typeof node.type === 'function') {
      const component = node.type;
      begin(component, node.props?.key);
      const rendered = component(node.props ?? {});
      flush();
      return expand(rendered);
    }
    const children = node.props?.children;
    if (children !== undefined) {
      const expanded = expand(children);
      if (expanded !== children) return { ...node, props: { ...node.props, children: expanded } };
    }
    return node;
  };
  const settle = () => new Promise((resolveTick) => { setTimeout(resolveTick, 0); });
  let tree = expand({ type: Card, props: { view: 'page', t } });
  const render = () => { tree = expand({ type: Card, props: { view: 'page', t } }); return tree; };
  /** 卸载后重挂（官方表单在卸载时丢弃草稿；开合状态回到默认）。 */
  const remount = () => { unmount(); return render(); };
  const fire = (event, ...args) => {
    for (const entry of noticeSubs) if (entry.event === event) entry.listener(...args);
  };
  const replace = (next) => { current = next; for (const listener of listeners) listener(); };
  /** 换运行时状态后让卡片与探针各重读一次（真机上由文档事件与保存结局触发）。 */
  const reload = async () => { probeRuntime.load(); fire('settings/document-updated', 'async-tools-host'); await settle(); };
  const groupToggleOf = (aTree, groupId) => findNode(aTree,
    (node) => node.type === 'button' && node.props.id === `plugin-config-group-${groupId}-toggle`);
  const nodeById = (aTree, id) => findNode(aTree,
    (node) => node.props !== null && node.props !== undefined && node.props.id === id);
  const saveBlockedNodesOf = (aTree) => collectByType(aTree, 'p')
    .filter((node) => typeof node.props.className === 'string'
      && node.props.className.split(' ').includes('ats-save-blocked'));
  const blockedLinesOf = (aTree) => saveBlockedNodesOf(aTree).map((node) => textOf(node).join(''));
  const codesOf = (node) => (node === undefined ? undefined
    : collectByType(node, 'code').map((code) => textOf(code).join('')));
  const formKidsOf = (aTree) => {
    const form = findNode(aTree, (node) => node.type === 'div' && node.props.className === 'form');
    return form === undefined ? [] : (Array.isArray(form.props.children) ? form.props.children : [form.props.children]);
  };
  const buttonByLabel = (aTree, label) => findNode(aTree,
    (node) => node.type === 'button' && textOf(node).join('') === label);
  /** 把组开合拨到目标态（必要时点一次折叠按钮并重渲）。 */
  const setGroupOpen = (aTree, groupId, open) => {
    const toggle = groupToggleOf(aTree, groupId);
    if (toggle !== undefined && (toggle.props['aria-expanded'] === 'true') !== open) {
      toggle.props.onClick();
      return render();
    }
    return aTree;
  };
  const readoutOf = (aTree, key) => {
    const message = nodeById(aTree, `plugin-config-${key}-message`);
    const children = Array.isArray(message.props.children) ? message.props.children : [message.props.children];
    const spans = children.filter((child) => child !== null && typeof child === 'object' && child.type === 'span');
    const textIn = (span) => (Array.isArray(span.props.children) ? span.props.children.join('') : String(span.props.children));
    return {
      eff: spans[0] === undefined ? undefined : textIn(spans[0]),
      input: spans[1] === undefined ? undefined : textIn(spans[1]),
      dot: children.includes(' · ')
    };
  };
  const degradedNodes = (aTree) => collectByType(aTree, 'p')
    .filter((node) => node.props && node.props.role === 'status'
      && typeof node.props.className === 'string'
      && node.props.className.split(' ').includes('ats-group-note'));
  return {
    product, defaults, runtime, errors, t, snapshot, mutateCalls,
    probe, render, remount, settle, replace, reload,
    runtimeCalls: () => runtimeCalls,
    setMutate: (impl) => { mutateImpl = impl; },
    groupToggleOf, nodeById, buttonByLabel, setGroupOpen, readoutOf, degradedNodes,
    saveBlockedNodesOf, blockedLinesOf, codesOf, formKidsOf,
    dispose: () => { probe.dispose(); unmount(); }
  };
}

test('T18t（UI-SETTINGS-STARTUP-RECOVERY-01·设计 §5.2–§5.4）：启动坏值呈现——服务端 issue 驱动的字段标记、批准原因、技术事实行与降级期读数；双坏值时草稿原因优先；修复保存后自愈', async () => {
  const rig = await makeBadConfigRig({
    runtime: {
      degraded: 'startup',
      issues: [{ key: 'pollIntervalMs', kind: 'range', raw: -5, rawReadable: true,
        message: 'pollIntervalMs=-5 is outside the allowed range [1, 2147483647]' }]
    },
    current: { user: { pollIntervalMs: -5 }, overrides: { pollIntervalMs: -5 } }
  });
  const { t, defaults, runtime } = rig;
  const pollId = 'plugin-config-pollIntervalMs';
  let tree = rig.setGroupOpen(rig.render(), 'budget', true);

  // ① 未编辑的持久坏值：字段标出、批准原因、技术事实行、读数、清单与保存禁用。
  assert.equal(rig.degradedNodes(tree).length, 1, '启动降级：全局说明行在场');
  assert.equal(rig.nodeById(tree, pollId).props.value, '-5', '原值保留在输入框供修复');
  assert.equal(rig.nodeById(tree, pollId).props['aria-invalid'], true, '未编辑的持久坏值同样标出');
  assert.equal(rig.nodeById(tree, pollId).props['aria-describedby'],
    `${pollId}-invalid ${pollId}-message ${pollId}-fact`,
    'described 顺序：错误行 → 说明行 → 技术事实行');
  assert.equal(textOf(rig.nodeById(tree, `${pollId}-invalid`)).join(''), '不能小于 1 毫秒。',
    '原因行＝范围下界的批准原文（边界值带输入单位）');
  const fact = rig.nodeById(tree, `${pollId}-fact`);
  assert.ok(fact !== undefined && fact.props.className === 'ats-field-fact', '技术事实行在场');
  assert.deepEqual(rig.codesOf(fact), ['-5'], '事实行的原值段＝JSON 原文');
  assert.ok(textOf(fact).join('').includes(t('pollIntervalMs')), '事实行带字段显示名');
  assert.ok(textOf(fact).join('').includes('生效：0.5 秒'), '事实行带运行时实际采用值');
  const readout = rig.readoutOf(tree, 'pollIntervalMs');
  assert.equal(readout.eff, '生效：0.5 秒', '读数只取运行时实际采用值（出厂默认），不取 describe 的 -5');
  assert.equal(readout.input, undefined, '原值不是草稿：不显示「待保存」段');
  assert.deepEqual(rig.blockedLinesOf(tree), [`${t('pollIntervalMs')}：不能小于 1 毫秒。`],
    '保存区清单＝字段显示名＋冒号＋与字段行逐字一致的原因');
  assert.ok(textOf(tree).join('').includes(t('saveArea.fixFirst')), '清单前有「请先修正这些设置。」');
  assert.equal(rig.buttonByLabel(tree, t('save')).props.disabled, true, '持久坏值未修：保存禁用');
  const budgetHead = rig.groupToggleOf(tree, 'budget');
  assert.ok(findNode(budgetHead, (node) => node.type === 'span' && node.props['data-tone'] === 'warning') !== undefined,
    '所在组标「有设置需要修正」');

  // ② 双坏值：持久 -5 之上键入非法草稿 abc——草稿原因优先，清单同步；事实行仍在。
  rig.nodeById(tree, pollId).props.onChange({ target: { value: 'abc' } });
  tree = rig.render();
  assert.equal(textOf(rig.nodeById(tree, `${pollId}-invalid`)).join(''), '请输入有效数字。',
    '双坏值：原因行是草稿的「请输入有效数字。」，不是持久原因');
  assert.deepEqual(rig.blockedLinesOf(tree), [`${t('pollIntervalMs')}：请输入有效数字。`],
    '清单与字段行逐字一致');
  assert.equal(rig.buttonByLabel(tree, t('save')).props.disabled, true, '草稿非法：保存禁用');
  assert.deepEqual(rig.codesOf(rig.nodeById(tree, `${pollId}-fact`)), ['-5'], '技术事实行继续给出持久原值');

  // ③ 草稿改成合法值 500：原因行退场、字段不再标出、保存启用；保存前事实行仍在。
  rig.nodeById(tree, pollId).props.onChange({ target: { value: '500' } });
  tree = rig.render();
  assert.equal(rig.nodeById(tree, `${pollId}-invalid`), undefined, '合法草稿：原因行退场');
  assert.equal(rig.nodeById(tree, pollId).props['aria-invalid'], undefined, '合法草稿：字段不再标出');
  assert.equal(rig.nodeById(tree, pollId).props['aria-describedby'], `${pollId}-message ${pollId}-fact`,
    'described 不再引用已退场的原因行');
  assert.deepEqual(rig.codesOf(rig.nodeById(tree, `${pollId}-fact`)), ['-5'], '保存前技术事实行仍在');
  assert.deepEqual(rig.blockedLinesOf(tree), [], '清单清空');
  assert.ok(!textOf(tree).join('').includes(t('saveArea.fixFirst')), '清单前的提示随清单退场');
  assert.equal(rig.buttonByLabel(tree, t('save')).props.disabled, false, '保存启用');

  // ④ 保存落定：文档换新、服务端自愈（degraded none、issues 清空）→ 全局行与事实行退场。
  rig.setMutate(async () => {
    rig.replace(rig.snapshot(9, { overrides: { pollIntervalMs: 500 } }));
    Object.assign(runtime, { settings: { ...defaults, pollIntervalMs: 500 }, degraded: 'none', issues: [] });
    return true;
  });
  const callsBefore = rig.runtimeCalls();
  await rig.buttonByLabel(tree, t('save')).props.onClick();
  await rig.settle();
  assert.equal(rig.runtimeCalls(), callsBefore + 1, '保存结局：恰重读一次运行时状态');
  tree = rig.render();
  assert.deepEqual(rig.degradedNodes(tree), [], '自愈：全局行退场');
  assert.equal(rig.nodeById(tree, `${pollId}-fact`), undefined, '自愈：技术事实行随 issue 退场');
  assert.equal(rig.nodeById(tree, pollId).props.value, '500', '保存后输入框读回新值');
  assert.equal(rig.readoutOf(tree, 'pollIntervalMs').eff, '生效：0.5 秒', '读数读回新保存的值');
  assert.ok(textOf(tree).join('').includes(t('saveArea.saved')), '保存成功回执行在场');
  rig.dispose();
});

test('T18t-b（设计 §5.2／§5.6）：阻止清单＝草稿非法 ∪ 持久坏值（FIELDS 序，「转到第一个错误」同序）＋清除锚——下一值按层位回退', async () => {
  const rig = await makeBadConfigRig({
    runtime: { degraded: 'startup', issues: [
      { key: 'pollIntervalMs', kind: 'range', raw: -5, rawReadable: true, message: 'range' },
      { key: 'askTakeover', kind: 'type', raw: 'not-a-boolean', rawReadable: true, message: 'type' }
    ] },
    current: {
      user: { pollIntervalMs: -5, askTakeover: 'not-a-boolean' },
      overrides: { pollIntervalMs: -5, askTakeover: 'not-a-boolean' }
    }
  });
  const { product, t, defaults } = rig;
  const fieldOf = (key) => product.FIELDS.find((field) => field.key === key);
  const probe = () => rig.probe.store.getSnapshot();
  const groupIdOf = (key) => product.GROUPS.find((group) => group.fields.includes(key)).id;
  const resetButtonsOf = (aTree) => collectByType(aTree, 'button')
    .filter((node) => textOf(node).join('') === t('reset'));

  // ① 两个持久坏值同时列出（FIELDS 序）；条目取自服务端回执，成员判定取自页面侧
  //    对下一值的判定（修好字段后清单才会清空）。
  let state = probe();
  assert.deepEqual(state.blocking, ['askTakeover', 'pollIntervalMs'], '清单按 FIELDS 序列出两个持久坏值');
  assert.equal(state.issuesSource, 'server', '回执就绪：条目以服务端为准');
  assert.deepEqual(state.issues.map((issue) => [issue.key, issue.kind]),
    [['pollIntervalMs', 'range'], ['askTakeover', 'type']], '服务端条目原样进投影');
  assert.deepEqual(state.clientIssues.map((issue) => [issue.key, issue.kind]),
    [['pollIntervalMs', 'range'], ['askTakeover', 'type']], '页面侧对下一值同判');
  // 并集：另一个字段的非法草稿插入 FIELDS 序的对应位置，同一字段只列一次。
  rig.probe.actions.edit('maxResultChars', 'abc');
  assert.deepEqual(probe().blocking, ['askTakeover', 'pollIntervalMs', 'maxResultChars'],
    '草稿非法与持久坏值并集，FIELDS 序');
  assert.equal(probe().blocking.filter((key) => key === 'maxResultChars').length, 1, '同一字段只列一次');
  rig.probe.actions.edit('maxResultChars', '12000');
  assert.deepEqual(probe().blocking, ['askTakeover', 'pollIntervalMs'], '草稿修好即退出，持久坏值仍在');
  rig.probe.actions.discard();

  // 渲染侧：没有批准原文的布尔坏值只列字段名；「转到第一个错误」定位 FIELDS 序第一个。
  let tree = rig.render();
  tree = rig.setGroupOpen(tree, groupIdOf('askTakeover'), false);
  tree = rig.setGroupOpen(tree, groupIdOf('pollIntervalMs'), false);
  assert.deepEqual(rig.blockedLinesOf(tree), [t('askTakeover'), `${t('pollIntervalMs')}：不能小于 1 毫秒。`],
    '布尔坏值无批准原文：只列字段名，不带冒号');
  rig.buttonByLabel(tree, t('saveArea.goToFirstError')).props.onClick();
  tree = rig.render();
  assert.equal(rig.groupToggleOf(tree, groupIdOf('askTakeover')).props['aria-expanded'], 'true',
    '定位 FIELDS 序第一个（askTakeover 所在组展开）');
  assert.equal(rig.groupToggleOf(tree, groupIdOf('pollIntervalMs')).props['aria-expanded'], 'false',
    '其后的坏字段所在组不展开');
  // ② 修好 pollIntervalMs：立即退出清单，另一持久坏值仍在，定位随之转移。
  tree = rig.setGroupOpen(tree, groupIdOf('pollIntervalMs'), true);
  rig.nodeById(tree, 'plugin-config-pollIntervalMs').props.onChange({ target: { value: '500' } });
  tree = rig.render();
  assert.deepEqual(rig.blockedLinesOf(tree), [t('askTakeover')], '修好的字段立即退出清单');
  tree = rig.setGroupOpen(tree, groupIdOf('pollIntervalMs'), false);
  tree = rig.setGroupOpen(tree, groupIdOf('askTakeover'), false);
  rig.buttonByLabel(tree, t('saveArea.goToFirstError')).props.onClick();
  tree = rig.render();
  assert.equal(rig.groupToggleOf(tree, groupIdOf('askTakeover')).props['aria-expanded'], 'true',
    '定位转移到仍在清单里的字段');
  assert.equal(rig.groupToggleOf(tree, groupIdOf('pollIntervalMs')).props['aria-expanded'], 'false',
    '已修好的字段所在组不再被定位');
  // 卡片草稿经卸载丢弃（官方表单语义）；以下各腿都从「未编辑」起步。
  rig.remount();

  // ③-a 继承层坏＋用户层坏：清除自定义值 → unset → 下一值取继承层的坏值 → 仍阻止。
  const baseWith = (overrides) => ({ settings: { ...defaults, ...overrides } });
  rig.replace(rig.snapshot(10, { user: { pollIntervalMs: -5 }, overrides: { pollIntervalMs: -5 }, base: baseWith({ pollIntervalMs: -5 }) }));
  tree = rig.setGroupOpen(rig.render(), groupIdOf('pollIntervalMs'), true);
  assert.equal(resetButtonsOf(tree).length, 1, '用户层有该键：「清除自定义值」按钮在场');
  state = probe();
  assert.deepEqual(state.blocking, ['pollIntervalMs'], '未改即阻止');
  assert.equal(state.fields.pollIntervalMs.overridden, true, '覆盖徽标的判据＝用户层有该键');
  rig.probe.actions.resetField('pollIntervalMs');
  state = probe();
  assert.deepEqual(state.planOps.pollIntervalMs, { op: 'unset', path: ['pollIntervalMs'] }, 'resetField 产生 unset');
  assert.equal(state.nextValue.pollIntervalMs, -5, '下一值回退到继承层的坏值');
  assert.deepEqual(state.blocking, ['pollIntervalMs'], '回退到坏值：仍阻止保存');
  assert.equal(product.invalidLabelOf(state, fieldOf('pollIntervalMs'), t), '不能小于 1 毫秒。', '空草稿回退到坏值：给出持久原因');
  rig.probe.actions.discard();

  // ③-b 仅继承层坏（用户层无该键）：无清除按钮、未修即阻止；resetField 不产生条目。
  rig.replace(rig.snapshot(11, { overrides: { pollIntervalMs: -5 }, base: baseWith({ pollIntervalMs: -5 }) }));
  tree = rig.setGroupOpen(rig.render(), groupIdOf('pollIntervalMs'), true);
  assert.equal(resetButtonsOf(tree).length, 0, '用户层无该键：没有「清除自定义值」按钮');
  state = probe();
  assert.equal(state.userHas.pollIntervalMs, false, 'userHas 记用户层键存在性');
  assert.deepEqual(state.blocking, ['pollIntervalMs'], '未修即阻止');
  rig.probe.actions.resetField('pollIntervalMs');
  state = probe();
  assert.equal(state.planOps.pollIntervalMs, undefined, '用户层无键：resetField 不产生 unset');
  assert.equal(state.fields.pollIntervalMs.text, '-5', '草稿回填继承层的原值');
  assert.deepEqual(state.blocking, ['pollIntervalMs'], '仍阻止');
  rig.probe.actions.discard();

  // ③-c 键入空文本：无条件 unset。继承层坏 → 回到坏值仍阻止；坏值在用户层 →
  //      回到继承层的合法值，退出清单且无原因（两腿分别断言，不混判层位）。
  rig.probe.actions.edit('pollIntervalMs', '');
  state = probe();
  assert.deepEqual(state.planOps.pollIntervalMs, { op: 'unset', path: ['pollIntervalMs'] }, '键入空文本产生 unset');
  assert.equal(state.nextValue.pollIntervalMs, -5, '下一值回到继承层的坏值');
  assert.deepEqual(state.blocking, ['pollIntervalMs'], '仍阻止');
  assert.equal(product.invalidLabelOf(state, fieldOf('pollIntervalMs'), t), '不能小于 1 毫秒。', '持久原因照给');
  rig.probe.actions.discard();
  rig.replace(rig.snapshot(12, { user: { pollIntervalMs: -5 }, overrides: { pollIntervalMs: -5 } }));
  state = probe();
  assert.deepEqual(state.blocking, ['pollIntervalMs'], '对照腿前置：坏值在用户层、未改即阻止');
  rig.probe.actions.edit('pollIntervalMs', '');
  state = probe();
  assert.deepEqual(state.planOps.pollIntervalMs, { op: 'unset', path: ['pollIntervalMs'] }, '同样产生 unset');
  assert.equal(state.nextValue.pollIntervalMs, 500, '下一值回到继承层（缺键＝出厂默认）');
  assert.deepEqual(state.blocking, [], '对照腿：清空后退出清单');
  assert.equal(product.invalidLabelOf(state, fieldOf('pollIntervalMs'), t), undefined, '对照腿：没有原因可给');
  rig.probe.actions.discard();

  // ③-d 继承层是合法的非默认值：清除后放行。
  rig.replace(rig.snapshot(13, { user: { pollIntervalMs: -5 }, overrides: { pollIntervalMs: -5 }, base: baseWith({ pollIntervalMs: 700 }) }));
  state = probe();
  assert.deepEqual(state.blocking, ['pollIntervalMs'], '前置：用户层坏值未改即阻止');
  rig.probe.actions.resetField('pollIntervalMs');
  state = probe();
  assert.equal(state.nextValue.pollIntervalMs, 700, '下一值取继承层的合法值');
  assert.deepEqual(state.blocking, [], 'base 合法时清除后放行');
  rig.probe.actions.discard();

  // ③-e 继承层同键为 null：按坏值参与判定（不是「缺键取默认」）。
  rig.replace(rig.snapshot(14, { user: { pollIntervalMs: 500 }, overrides: { pollIntervalMs: 500 }, base: baseWith({ pollIntervalMs: null }) }));
  state = probe();
  assert.equal(state.base.pollIntervalMs, null, 'base 的 null 原样进投影');
  assert.deepEqual(state.blocking, [], '用户层合法值仍在：不阻止');
  rig.probe.actions.resetField('pollIntervalMs');
  state = probe();
  assert.equal(state.fields.pollIntervalMs.text, '', '回填继承层的 null 得到空文本');
  assert.equal(state.nextValue.pollIntervalMs, null, '下一值取继承层的 null');
  assert.deepEqual(state.blocking, ['pollIntervalMs'], 'null 按坏值阻止');
  assert.equal(product.invalidLabelOf(state, fieldOf('pollIntervalMs'), t), '请输入有效数字。', '原因＝数值类型档');
  rig.dispose();
});

test('T18t-c（设计 §5.3／§5.5／§5.6／§5.8）：整体损坏的卡级事实行与整份重建；布尔坏值态；名单块与枚举原值选项；无回执时的页面侧检测', async () => {
  const corruptIssue = (raw) => ({ key: null, kind: 'corrupt', raw, rawReadable: true, message: 'settings must be an object' });
  const rig = await makeBadConfigRig({
    runtime: { degraded: 'startup', issues: [corruptIssue('foo')] },
    current: { user: 'foo', settings: 'foo' }
  });
  const { product, t, defaults, runtime } = rig;
  const groupIdOf = (key) => product.GROUPS.find((group) => group.fields.includes(key)).id;

  // ① 整体损坏（字符串）：卡级事实行在全局行之后、首组之前；每组都标需修正；
  //    没有字段阻止项、「转到第一个错误」缺席；字段空值、读数为出厂值。
  let tree = rig.render();
  const cardFact = rig.nodeById(tree, 'plugin-config-settings-fact');
  assert.ok(cardFact !== undefined && cardFact.props.className === 'ats-card-fact', '卡级技术事实行在场');
  assert.deepEqual(rig.codesOf(cardFact), ['"foo"'], '整份原文（JSON，字符串带引号）');
  assert.ok(textOf(cardFact).join('').startsWith(t('title')), '卡片显示名打头');
  const kids = rig.formKidsOf(tree);
  const degradedAt = kids.findIndex((node) => node !== null && node !== undefined && node.type === 'p' && node.props.role === 'status');
  const factAt = kids.indexOf(cardFact);
  const firstGroupAt = kids.findIndex((node) => node !== null && node !== undefined && node.type === 'section');
  assert.ok(degradedAt >= 0 && degradedAt < factAt && factAt < firstGroupAt,
    '位置：全局降级行之后、第一个分组之前');
  assert.equal(collectByType(tree, 'span').filter((node) => node.props['data-tone'] === 'warning').length,
    product.GROUPS.length, '每一组都标「有设置需要修正」（整体损坏没有字段可挂）');
  assert.equal(rig.buttonByLabel(tree, t('saveArea.goToFirstError')), undefined, '无字段可定位：「转到第一个错误」缺席');
  assert.deepEqual(rig.blockedLinesOf(tree), [], '保存区没有字段阻止项');
  assert.equal(rig.buttonByLabel(tree, t('save')).props.disabled, true, '没有草稿：保存仍禁用');
  tree = rig.setGroupOpen(tree, groupIdOf('pollIntervalMs'), true);
  assert.equal(rig.nodeById(tree, 'plugin-config-pollIntervalMs').props.value, '', '值层没有可取的字段：输入框为空');
  assert.equal(rig.nodeById(tree, 'plugin-config-pollIntervalMs').props['aria-invalid'], undefined,
    '没有字段被阻止：不逐字段标 aria-invalid');
  assert.equal(rig.readoutOf(tree, 'pollIntervalMs').eff, '生效：0.5 秒', '读数为出厂值');
  let state = rig.probe.store.getSnapshot();
  assert.equal(state.corrupt, true, '投影按原始值层判整体损坏');
  assert.equal(state.issuesSource, 'server', '回执就绪：整体损坏条目取自服务端');
  assert.deepEqual(state.issues.map((issue) => [issue.key, issue.kind]), [[null, 'corrupt']], '恰一条 key:null');
  assert.deepEqual(product.clientIssues(state.nextValue), [], '下一值＝出厂默认→继承层→草稿，全部合法');
  assert.equal(Object.keys(state.nextValue).length, product.FIELDS.length, '下一值是完整的 21 键对象');
  assert.ok(Object.values(state.nextValue).every((value) => value !== undefined), '未编辑字段不得是 undefined');
  assert.deepEqual(state.blocking, [], 'blocking 为空');

  // ② 编辑任一字段 → 保存启用；mutate 恰收到一次 `set ['settings']`，值＝继承层＋草稿。
  rig.nodeById(tree, 'plugin-config-askTakeover').props.onClick();
  tree = rig.render();
  assert.equal(rig.buttonByLabel(tree, t('save')).props.disabled, false, '编辑任一字段后保存启用');
  await rig.buttonByLabel(tree, t('save')).props.onClick();
  await rig.settle();
  assert.equal(rig.mutateCalls.length, 1, '恰一次 mutate');
  assert.deepEqual(rig.mutateCalls[0].ops,
    [{ op: 'set', path: ['settings'], value: { ...defaults, askTakeover: true } }],
    'op 是一次整份 set（路径不再加 settings 前缀），值为完整对象');

  // ③ 数组形态＋继承层：整份值＝出厂默认→继承层→草稿，继承值不丢。
  rig.replace(rig.snapshot(20, {
    user: [1, 2], settings: [1, 2], base: { settings: { ...defaults, maxResultChars: 50000 } }
  }));
  Object.assign(runtime, { issues: [corruptIssue([1, 2])] });
  await rig.reload();
  tree = rig.render();
  assert.deepEqual(rig.codesOf(rig.nodeById(tree, 'plugin-config-settings-fact')), ['[1,2]'], '数组形态同样给整份原文');
  state = rig.probe.store.getSnapshot();
  assert.equal(state.nextValue.maxResultChars, 50000, '整体损坏的下一值取继承层值');
  assert.deepEqual(product.corruptSettingsValue({ settings: { jobKind: 'base-kind' } },
    [{ op: 'set', path: ['askTakeover'], value: true }, { op: 'unset', path: ['maxResultChars'] }]),
  { ...defaults, jobKind: 'base-kind', askTakeover: true }, '整份重写＝出厂默认→继承层→草稿（unset 取继承层）');
  assert.deepEqual(product.corruptSettingsValue(null, []), { ...defaults }, '继承层不可得时为出厂默认全表');
  rig.nodeById(tree, 'plugin-config-askTakeover').props.onClick();
  tree = rig.render();
  await rig.buttonByLabel(tree, t('save')).props.onClick();
  await rig.settle();
  assert.deepEqual(rig.mutateCalls.at(-1).ops,
    [{ op: 'set', path: ['settings'], value: { ...defaults, maxResultChars: 50000, askTakeover: true } }],
    '数组形态同样一次整份 set，继承值不丢');
  rig.dispose();

  // ④ 布尔坏值态：aria-checked 取生效值、不出现 mixed、从生效值出发切换；format 三态。
  const badBoolean = {
    runtime: { degraded: 'startup', issues: [{ key: 'askTakeover', kind: 'type', raw: 'not-a-boolean', rawReadable: true, message: 'type' }] },
    current: { user: { askTakeover: 'not-a-boolean' }, overrides: { askTakeover: 'not-a-boolean' } }
  };
  const rig2 = await makeBadConfigRig(badBoolean);
  const switchId = 'plugin-config-askTakeover';
  let tree2 = rig2.render();
  const switchNode = () => rig2.nodeById(tree2, switchId);
  assert.equal(switchNode().props.role, 'switch', '角色不变');
  assert.equal(switchNode().props['aria-checked'], false, 'aria-checked＝生效值（出厂默认 false）');
  assert.notEqual(switchNode().props['aria-checked'], 'mixed', 'ARIA 1.2 的 switch 不用 mixed');
  assert.equal(switchNode().props['data-bad'], 'true', '坏值态样式钩子');
  assert.equal(switchNode().props['aria-invalid'], true, '布尔坏值同样标出');
  assert.equal(switchNode().props['aria-describedby'], `${switchId}-message ${switchId}-fact`,
    '没有批准原文：无原因行，described＝说明行＋事实行');
  const fact2 = rig2.nodeById(tree2, `${switchId}-fact`);
  assert.deepEqual(rig2.codesOf(fact2), ['"not-a-boolean"'], '事实行带原值');
  assert.ok(textOf(fact2).join('').includes('生效：false'), '事实行带生效值');
  assert.equal(rig2.nodeById(tree2, `${switchId}-invalid`), undefined, '布尔坏值没有批准原文：不出原因行');
  assert.equal(rig2.readoutOf(tree2, 'askTakeover').eff, '生效：false', '降级期非毫秒字段同样带读数行');
  assert.deepEqual(rig2.blockedLinesOf(tree2), [t('askTakeover')], '清单只列字段名');
  switchNode().props.onClick();
  tree2 = rig2.render();
  assert.equal(switchNode().props['aria-checked'], true, '点击后草稿为开');
  assert.equal(switchNode().props['data-bad'], undefined, '有草稿后不再是坏值态');
  assert.equal(rig2.buttonByLabel(tree2, t('save')).props.disabled, false, '保存启用');
  await rig2.buttonByLabel(tree2, t('save')).props.onClick();
  await rig2.settle();
  assert.deepEqual(rig2.mutateCalls.at(-1).ops, [{ op: 'set', path: ['settings', 'askTakeover'], value: true }],
    '坏值态的第一次点击写 true（基线文本为空，与基线不同）');
  // 装置不改值层：保存后仍是坏值态。再点两次＝先开后关——修复到「关」同样可保存。
  tree2 = rig2.render();
  assert.equal(switchNode().props['data-bad'], 'true', '保存没有改变值层：仍是坏值态');
  switchNode().props.onClick();
  tree2 = rig2.render();
  switchNode().props.onClick();
  tree2 = rig2.render();
  assert.equal(switchNode().props['aria-checked'], false, '第二次点击：草稿为关');
  assert.equal(rig2.buttonByLabel(tree2, t('save')).props.disabled, false, '修复到「关」也可保存');
  await rig2.buttonByLabel(tree2, t('save')).props.onClick();
  await rig2.settle();
  assert.deepEqual(rig2.mutateCalls.at(-1).ops, [{ op: 'set', path: ['settings', 'askTakeover'], value: false }],
    '两次点击落到 false');
  rig2.dispose();
  const rig3 = await makeBadConfigRig({
    ...badBoolean,
    runtime: { ...badBoolean.runtime, settings: { ...defaults, askTakeover: true } }
  });
  let tree3 = rig3.render();
  assert.equal(rig3.nodeById(tree3, switchId).props['aria-checked'], true, '生效值为 true 时 aria-checked 跟随');
  rig3.nodeById(tree3, switchId).props.onClick();
  tree3 = rig3.render();
  assert.equal(rig3.nodeById(tree3, switchId).props['aria-checked'], false, '生效 true → 草稿为 false');
  await rig3.buttonByLabel(tree3, t('save')).props.onClick();
  await rig3.settle();
  assert.deepEqual(rig3.mutateCalls.at(-1).ops, [{ op: 'set', path: ['settings', 'askTakeover'], value: false }],
    '生效 true → 写 false');
  rig3.dispose();
  const flagSpec = product.makeSpecs().find((spec) => spec.field === 'askTakeover');
  assert.deepEqual([true, false, 'not-a-boolean', null, undefined].map((value) => flagSpec.format(value)),
    ['true', 'false', '', '', ''], '布尔 format 三态：true／false／其余为空');

  // ⑤ 名单块与枚举坏值；非有限数（经网关后为 null）的事实行没有原值段。
  const rig5 = await makeBadConfigRig({
    runtime: { degraded: 'startup', issues: [
      { key: 'boundPresets', kind: 'list', raw: 'oops', rawReadable: true, message: 'list' },
      { key: 'maxWaitMs', kind: 'type', rawReadable: false, message: 'type' },
      { key: 'uiLang', kind: 'type', raw: 'fr', rawReadable: true, message: 'type' }
    ] },
    current: {
      user: { boundPresets: 'oops', maxWaitMs: null, uiLang: 'fr' },
      overrides: { boundPresets: 'oops', maxWaitMs: null, uiLang: 'fr' }
    }
  });
  let tree5 = rig5.render();
  const blockId = 'plugin-config-boundPresets';
  const block = rig5.nodeById(tree5, blockId);
  assert.equal(block.props['aria-invalid'], true, '名单块容器挂 aria-invalid');
  assert.equal(block.props['aria-describedby'], `${blockId}-invalid ${blockId}-message ${blockId}-fact`,
    '块容器的 described 并入原因行与事实行');
  assert.equal(textOf(rig5.nodeById(tree5, `${blockId}-invalid`)).join(''), '此设置需要一份预设 ID 列表。', '非数组名单有批准原文');
  const listFact = rig5.nodeById(tree5, `${blockId}-fact`);
  assert.deepEqual(rig5.codesOf(listFact), ['"oops"'], '事实行带原值 JSON');
  assert.ok(textOf(listFact).join('').includes('生效：["dsh-async","dsh-async-create"]'), '生效名单取运行时快照');
  assert.equal(rig5.nodeById(tree5, `${blockId}-entry`).props['aria-expanded'], 'false', '「选择预设」入口契约不变（默认收起）');
  rig5.nodeById(tree5, `${blockId}-entry`).props.onClick();
  tree5 = rig5.render();
  assert.equal(rig5.nodeById(tree5, `${blockId}-entry`).props['aria-expanded'], 'true', '入口照常展开');
  assert.ok(rig5.nodeById(tree5, `${blockId}-list`) !== undefined, '目录区在场（UI-PRESET-CHOOSER-021 不回归）');
  const select = rig5.nodeById(tree5, 'plugin-config-uiLang');
  assert.equal(select.props.value, '', '枚举坏值的基线文本为空');
  assert.equal(select.props['aria-invalid'], true, '枚举坏值同样标出');
  assert.deepEqual(select.props.children.slice(0, 1).map((option) => [option.props.value, option.props.disabled, textOf(option).join('')]),
    [['', true, 'fr']], '下拉追加禁用选项（value=""）显示原值');
  const langFact = rig5.nodeById(tree5, 'plugin-config-uiLang-fact');
  assert.deepEqual(rig5.codesOf(langFact), ['"fr"'], '枚举事实行带原值');
  assert.ok(textOf(langFact).join('').includes('生效：跟随 DSH'), '生效值取选项文案');
  assert.equal(rig5.nodeById(tree5, 'plugin-config-uiLang-invalid'), undefined, '枚举坏值没有批准原文：不出原因行');
  tree5 = rig5.setGroupOpen(tree5, groupIdOf('maxWaitMs'), true);
  const maxFact = rig5.nodeById(tree5, 'plugin-config-maxWaitMs-fact');
  assert.deepEqual(rig5.codesOf(maxFact), [], '原值不可读：事实行没有原值段');
  assert.ok(textOf(maxFact).join('').includes(`${t('maxWaitMs')}生效：600 秒`), '只留显示名与生效段');
  assert.equal(rig5.nodeById(tree5, 'plugin-config-maxWaitMs').props.value, '', '输入框为空');
  assert.equal(textOf(rig5.nodeById(tree5, 'plugin-config-maxWaitMs-invalid')).join(''), '请输入有效数字。', '数值类型档的原因');
  assert.deepEqual(rig5.blockedLinesOf(tree5), [
    `${t('boundPresets')}：此设置需要一份预设 ID 列表。`,
    `${t('maxWaitMs')}：请输入有效数字。`,
    t('uiLang')
  ], '清单按 FIELDS 序；有原文的带原因、没有的只列字段名');
  rig5.dispose();

  // ⑥ 无运行时回执（服务缺席）：页面侧按值层检出，事实行生效段为「未知」。
  const rig6 = await makeBadConfigRig({
    service: false,
    current: {
      user: { askTakeover: 'not-a-boolean', uiLang: 'fr' },
      overrides: { askTakeover: 'not-a-boolean', uiLang: 'fr' }
    }
  });
  let tree6 = rig6.render();
  const state6 = rig6.probe.store.getSnapshot();
  assert.equal(state6.issuesSource, 'page', '无回执：页面侧检测');
  assert.deepEqual(state6.issues.map((issue) => [issue.key, issue.kind]), [['uiLang', 'type'], ['askTakeover', 'type']],
    '页面侧检出两个坏值');
  assert.deepEqual(state6.blocking, ['askTakeover', 'uiLang'], '清单照常');
  assert.equal(rig6.nodeById(tree6, 'plugin-config-askTakeover').props['aria-invalid'], true, '无回执时同样标出');
  const fact6 = rig6.nodeById(tree6, 'plugin-config-askTakeover-fact');
  assert.deepEqual(rig6.codesOf(fact6), ['"not-a-boolean"'], '事实行带原值');
  assert.ok(textOf(fact6).join('').includes('生效：未知'), '运行值无法核实：生效段为未知');
  assert.deepEqual(rig6.degradedNodes(tree6), [], '无降级证明：不出全局降级行');
  rig6.dispose();
});

test('T18t-g（BLIND-SETTINGS-021 (b)·设计 §5.7）：保存失败详情＝说明位在前、修复位置行成组在后——路径行不先于人读行', async () => {
  // 形态：启动降级态下坏值来自更高优先级的补丁层，页面改好再保存被挡回，
  // 保存区只有 profilePatch／homePatch／cliPatches 三行技术路径。「保存被更高优先级
  // 层挡回」的用户可读说明行尚无批准原文（交需求负责人）；本锚只固定结构：修复
  // 位置行成组排在说明行之后，核准后的说明行落进前面的说明位。
  const locations = { profilePatch: '/p/cordis.patch.yml', homePatch: '/h/cordis.patch.yml', cliPatches: ['/c/a.yml'] };
  const rig = await makeBadConfigRig({
    runtime: {
      degraded: 'startup',
      issues: [{ key: 'pollIntervalMs', kind: 'range', raw: -5, rawReadable: true, message: 'range' }],
      fixLocations: locations
    },
    current: { user: { pollIntervalMs: -5 }, overrides: { pollIntervalMs: -5 } }
  });
  const { product, t } = rig;
  const paths = [locations.profilePatch, locations.homePatch, ...locations.cliPatches];
  const saveArea = (aTree) => findNode(aTree, (node) => node.type === 'div' && node.props.className === 'ats-save-area');
  /** 保存区里保存失败详情的子节点（到「有未保存修改」提示为止）：人读行记文本，位置组记组内路径。 */
  const failureShape = (aTree) => {
    const kids = (Array.isArray(saveArea(aTree).props.children) ? saveArea(aTree).props.children : [saveArea(aTree).props.children])
      .filter((child) => child !== null && child !== undefined);
    const warnAt = kids.findIndex((child) => child.type === 'p'
      && String(child.props.className).split(' ').includes('ats-save-warn'));
    return kids.slice(0, warnAt === -1 ? kids.length : warnAt).map((child) => (
      child.type === 'div' && child.props.className === 'ats-save-detail'
        ? { detail: collectByType(child, 'code').map((code) => textOf(code).join('')) }
        : { note: textOf(child).join('') }));
  };
  const stageJob = (aTree, value) => {
    rig.nodeById(aTree, 'plugin-config-jobKind').props.onChange({ target: { value } });
    return rig.render();
  };
  const saveWith = async (aTree, impl) => {
    rig.setMutate(impl);
    await rig.buttonByLabel(aTree, t('save')).props.onClick();
    await rig.settle();
    return rig.render();
  };
  try {
    let tree = rig.setGroupOpen(rig.setGroupOpen(rig.render(), 'budget', true), 'advanced', true);
    // 把持久坏值改合法，留一处草稿让保存可点。
    rig.nodeById(tree, 'plugin-config-pollIntervalMs').props.onChange({ target: { value: '500' } });
    tree = stageJob(tree, 'slow-kind');
    // ① 确认拒绝（宿主只回 false，原因对象缺席）：位置组成组；说明位在其前，没有批准原文时不渲染。
    tree = await saveWith(tree, async () => false);
    assert.ok(textOf(tree).join('').includes(t('saveFailed')), '通用失败行仍是需求 5.7.4 的原文');
    assert.deepEqual(failureShape(tree), [{ detail: paths }],
      '确认拒绝：路径行成组（ats-save-detail）；说明位在其前，没有批准原文时不渲染');
    // ② 宿主拒绝原文在场：说明行在前，位置组在后。
    tree = stageJob(tree, 'slow-kind-2');
    tree = await saveWith(tree, async () => {
      throw Object.assign(
        new Error('Configuration for "async-tools-host" is overridden by a home patch or command-line overlay'),
        { code: 'CONFIG_OVERRIDDEN' });
    });
    assert.deepEqual(failureShape(tree), [
      { note: 'Configuration for "async-tools-host" is overridden by a home patch or command-line overlay' },
      { detail: paths }
    ], '宿主原文行在前，路径组在后');
    // ③ 组件层同一结构；没有修复位置就没有位置组。
    const grouped = product.saveFailureNodesOf(
      { nextValue: { pollIntervalMs: -5 }, runtime: { fixLocations: locations } }, new Error('host text'), t);
    assert.deepEqual(grouped.map((node) => node.type === 'div' && node.props.className === 'ats-save-detail'),
      [true], '下一值不合法却没有 issues：只有位置组，不冒充宿主原文');
    assert.deepEqual(collectByType(grouped[0], 'code').map((code) => textOf(code).join('')), paths, '组内路径用 code 元素');
    assert.deepEqual(product.saveFailureNodesOf(
      { nextValue: { pollIntervalMs: 5 }, runtime: { fixLocations: undefined } }, null, t), [],
      '没有原因也没有修复位置：不编造任何行');
    // ④ 位置组内的行距与成组前相同（保存区行距 4px）。
    const rule = /([^{}]+)\{([^{}]*)\}/g;
    let decls;
    for (let match = rule.exec(product.ENUM_CSS); match !== null; match = rule.exec(product.ENUM_CSS)) {
      if (match[1].trim() === '.ats-save-detail') decls = match[2];
    }
    assert.equal(decls, 'display:flex;flex-direction:column;gap:4px', '位置组沿用保存区的行距');
  } finally {
    rig.dispose();
  }
});

test('T18t-h（BLIND-SETTINGS-021 (a) 复核·需求 5.7.6）：页面默认态的范围摘要用目录显示名——不写预设 ID', async () => {
  // 摘要按目录显示名渲染（P20）：这里用
  // 整卡（apply → inject 接线 → 目录就绪）与真实中文词典原文核一次默认态——
  // 不需要用户先展开「选择预设」；该口径已有实现，本锚只做复核。
  const rig = await makeBadConfigRig();
  const zh = rig.product.DICTIONARIES.zh;
  try {
    const text = textOf(rig.render()).join('');
    assert.ok(text.includes(zh['preset.effectiveList'].replace('{预设列表}', '异步工具, 异步工具（新建会话）')),
      '「当前适用」写宿主目录的显示名');
    assert.equal(text.includes(zh['preset.effectiveList'].replace('{预设列表}', 'dsh-async, dsh-async-create')), false,
      '「当前适用」不写预设 ID');
  } finally {
    rig.dispose();
  }
});

test('T18t-d（设计 §5.7／§4.5／§5.6）：保存失败三档与修复位置（不依赖启动降级）＋回执缺省规则＋页面侧判据名单四档＋默认表与常量三方对账', async () => {
  const locations = {
    profilePatch: '/home/ws/profiles/default/cordis.patch.yml',
    homePatch: '/home/ws/cordis.patch.yml',
    cliPatches: ['/tmp/one.patch.yml', '/tmp/two.patch.yml']
  };
  const rig = await makeBadConfigRig({ runtime: { degraded: 'none', fixLocations: locations } });
  const { product, t, runtime } = rig;
  const jobId = 'plugin-config-jobKind';
  let tree = rig.setGroupOpen(rig.render(), 'advanced', true);
  const stageJob = (aTree, value) => {
    rig.nodeById(aTree, jobId).props.onChange({ target: { value } });
    return rig.render();
  };
  const saveWith = async (aTree, impl) => {
    rig.setMutate(impl);
    await rig.buttonByLabel(aTree, t('save')).props.onClick();
    await rig.settle();
    return rig.render();
  };
  // 页面未降级：第③档照样成立（fixLocations 随回执常驻）。
  assert.deepEqual(rig.degradedNodes(tree), [], '前置：页面未降级');

  // ① 修订冲突（code 或消息任一命中）：只留通用失败行；下一次编辑清掉失败态。
  tree = stageJob(tree, 'slow-kind');
  tree = await saveWith(tree, async () => {
    throw Object.assign(new Error('settings namespace "async-tools-host" changed since it was read (expected revision 7, now 8)'),
      { code: 'SETTINGS_CONFLICT' });
  });
  assert.ok(textOf(tree).join('').includes(t('saveFailed')), '通用失败行由官方页脚显示');
  assert.deepEqual(rig.blockedLinesOf(tree), [], '修订冲突：不列原因、不列路径');
  tree = stageJob(tree, 'slow-kind-2');
  assert.ok(!textOf(tree).join('').includes(t('saveFailed')), '新的暂存清掉失败态');
  tree = await saveWith(tree, async () => {
    throw new Error('settings namespace "async-tools-host" changed since it was read (expected revision 8, now 9)');
  });
  assert.deepEqual(rig.blockedLinesOf(tree), [], '只有消息命中修订冲突：同样只留通用失败行');

  // ② 判据拒绝（error.issues）：按批准原文列原因；没有原文的只列字段名；key:null 不列。
  tree = stageJob(tree, 'slow-kind-3');
  tree = await saveWith(tree, async () => {
    throw Object.assign(new Error('[async-tools] type violation: …'), { issues: [
      { key: 'pollIntervalMs', kind: 'range', raw: 0, rawReadable: true, message: 'range' },
      { key: 'maxWaitMs', kind: 'range', raw: 2147483648, rawReadable: true, message: 'range' },
      { key: 'maxResultChars', kind: 'type', raw: 1.5, rawReadable: true, message: 'type' },
      { key: 'uiLang', kind: 'type', raw: 'fr', rawReadable: true, message: 'type' },
      { key: null, kind: 'corrupt', raw: 'x', rawReadable: true, message: 'corrupt' }
    ] });
  });
  assert.deepEqual(rig.blockedLinesOf(tree), [
    `${t('pollIntervalMs')}：不能小于 1 毫秒。`,
    `${t('maxWaitMs')}：不能大于 2147483647 毫秒。`,
    `${t('maxResultChars')}：请输入正整数。`,
    t('uiLang')
  ], '原因行按条目顺序；范围两端、整数性与字段名各自对上批准原文');

  // ③ 宿主拒绝且下一值合法：宿主原文＋修复位置（技术键名作前导、路径用 code）。
  const hostError = () => Object.assign(
    new Error('Configuration for "async-tools-host" is overridden by a home patch or command-line overlay'),
    { code: 'CONFIG_OVERRIDDEN' });
  tree = stageJob(tree, 'slow-kind-4');
  tree = await saveWith(tree, async () => { throw hostError(); });
  assert.deepEqual(rig.blockedLinesOf(tree), [
    'Configuration for "async-tools-host" is overridden by a home patch or command-line overlay',
    `profilePatch ${locations.profilePatch}`,
    `homePatch ${locations.homePatch}`,
    `cliPatches ${locations.cliPatches[0]}`,
    `cliPatches ${locations.cliPatches[1]}`
  ], '宿主拒绝原文原样显示，后随三项修复位置');
  const pathNodes = rig.saveBlockedNodesOf(tree).slice(1);
  assert.deepEqual(pathNodes.map((node) => node.props.children[0]), ['profilePatch ', 'homePatch ', 'cliPatches ', 'cliPatches '],
    '技术键名作前导');
  assert.deepEqual(pathNodes.map((node) => textOf(node.props.children[1]).join('')),
    [locations.profilePatch, locations.homePatch, ...locations.cliPatches], '路径用 code 元素');
  assert.deepEqual(rig.degradedNodes(tree), [], '第③档不以启动降级为前提');

  // ④ fixLocations 缺席：只显示宿主原文；原因对象缺席：只有通用失败行；同步抛错同路。
  delete runtime.fixLocations;
  await rig.reload();
  tree = rig.render();
  assert.deepEqual(rig.blockedLinesOf(tree),
    ['Configuration for "async-tools-host" is overridden by a home patch or command-line overlay'],
    'fixLocations 缺席：只显示宿主原文');
  tree = stageJob(tree, 'slow-kind-5');
  tree = await saveWith(tree, async () => false);
  assert.ok(textOf(tree).join('').includes(t('saveFailed')), '确认拒绝：通用失败行在场');
  assert.deepEqual(rig.blockedLinesOf(tree), [], '原因对象缺席（折成布尔）：不猜测原因，也不编造路径');
  tree = stageJob(tree, 'slow-kind-6');
  tree = await saveWith(tree, () => { throw hostError(); });
  assert.deepEqual(rig.blockedLinesOf(tree),
    ['Configuration for "async-tools-host" is overridden by a home patch or command-line overlay'],
    'mutate 同步抛错同样转交原因对象');
  const strayHost = product.saveFailureNodesOf(
    { nextValue: { pollIntervalMs: -5 }, runtime: { fixLocations: locations } }, new Error('host text'), t);
  assert.deepEqual(strayHost.map((node) => textOf(node).join('')),
    [`profilePatch ${locations.profilePatch}homePatch ${locations.homePatch}`
      + `cliPatches ${locations.cliPatches[0]}cliPatches ${locations.cliPatches[1]}`],
    '下一值不合法却没有 issues（两份判据分叉的信号）：不冒充宿主原文，只给路径（四行成一组，排在说明位之后——结构见 T18t-g）');
  rig.dispose();

  // ⑤ 回执缺省规则：issues 缺席按 []、在场则校验（不合法归形状错）；fixLocations 同理。
  const runtimeModel = product.createSettingsRuntime();
  let receipt = { ok: true, value: { settings: {}, degraded: 'none' } };
  runtimeModel.attach({ state: () => Promise.resolve(receipt) });
  await new Promise((resolveTick) => { setTimeout(resolveTick, 0); });
  assert.equal(runtimeModel.store.getSnapshot().status, 'ready', '旧回执（无 issues／fixLocations）照常就绪');
  assert.deepEqual(runtimeModel.store.getSnapshot().issues, [], 'issues 缺席按 []');
  assert.equal('fixLocations' in runtimeModel.store.getSnapshot(), false, 'fixLocations 缺席即不带键');
  const readAgain = async (value) => {
    receipt = { ok: true, value };
    runtimeModel.load();
    await new Promise((resolveTick) => { setTimeout(resolveTick, 0); });
    return runtimeModel.store.getSnapshot();
  };
  let snap = await readAgain({ settings: {}, degraded: 'startup', issues: [
    { key: 'pollIntervalMs', kind: 'range', raw: -5, rawReadable: true, message: 'm', extra: 'dropped' },
    { key: null, kind: 'corrupt', rawReadable: false, message: 'm', raw: 'not copied' }
  ], fixLocations: { profilePatch: '/p', homePatch: '/h', cliPatches: ['/c'], futureKey: 'not shown' } });
  assert.deepEqual(snap.issues, [
    { key: 'pollIntervalMs', kind: 'range', rawReadable: true, message: 'm', raw: -5 },
    { key: null, kind: 'corrupt', rawReadable: false, message: 'm' }
  ], '条目按白名单复制，raw 只在可读时带');
  assert.deepEqual(snap.fixLocations, { profilePatch: '/p', homePatch: '/h', cliPatches: ['/c'] },
    '修复位置只收已知三项（未知键不透传）');
  const badShapes = [
    ['issues 非数组', { issues: 'x' }],
    ['条目缺 rawReadable', { issues: [{ key: 'a', kind: 'type', message: 'm' }] }],
    ['key 既非字符串也非 null', { issues: [{ key: 5, kind: 'type', rawReadable: true, message: 'm' }] }],
    ['peers 非字符串数组', { issues: [{ key: 'a', kind: 'conflict', rawReadable: true, message: 'm', peers: [1] }] }],
    ['fixLocations 值类型错', { fixLocations: 5 }],
    ['fixLocations 路径非字符串', { fixLocations: { profilePatch: 7 } }],
    ['fixLocations 未知键的值不是字符串', { fixLocations: { profilePatch: '/p', futureKey: 5 } }]
  ];
  for (const [label, patch] of badShapes) {
    snap = await readAgain({ settings: {}, degraded: 'none', ...patch });
    assert.equal(snap.status, 'error', `${label}：在场但不合法归形状错`);
    assert.deepEqual(snap.issues, [], '错误档不带条目');
  }
  runtimeModel.detach();

  // ⑥ 页面侧名单四档（直接传数组，不抛错）。
  const listIssues = (boundPresets) => product.clientIssues({ ...rig.defaults, boundPresets });
  assert.deepEqual(listIssues('oops').map((issue) => issue.kind), ['list'], '非数组 → list');
  assert.deepEqual(listIssues(['a', '']).map((issue) => issue.kind), ['emptyId'], '含空 ID → emptyId');
  assert.deepEqual(listIssues(['a', 'a']).map((issue) => issue.kind), ['duplicateId'], '重复 → duplicateId');
  assert.deepEqual(listIssues([]), [], '空数组合法');
  assert.deepEqual(product.clientIssues([1, 2]), [{ key: null, kind: 'corrupt', raw: [1, 2], rawReadable: true }],
    '直接传数组：整体损坏一条，不抛错');
  for (const [label, odd] of [['undefined', undefined], ['null', null], ['数字', 5], ['字符串', 'x'],
    ['空数组', []], ['函数', () => {}], ['无原型对象', Object.create(null)]]) {
    assert.doesNotThrow(() => product.clientIssues(odd), `clientIssues 对任意形态不抛错（${label}）`);
  }

  // ⑦ 默认表与常量三方对账（直接读判据源文本里的内联值，不调用模块函数）。
  assert.deepEqual({ ...product.FIELD_DEFAULTS }, { ...rig.defaults }, 'FIELD_DEFAULTS 与 resolveConfig({}) 逐键相等');
  assert.deepEqual(Object.keys(product.FIELD_DEFAULTS), product.FIELDS.map((field) => field.key), '默认表的键序＝FIELDS');
  const { SETTINGS_CHECK_SOURCE } = await import('../lib/config.js');
  const inline = (name) => {
    const head = `var ${name} = `;
    const start = SETTINGS_CHECK_SOURCE.indexOf(head) + head.length;
    return Function(`return ${SETTINGS_CHECK_SOURCE.slice(start, SETTINGS_CHECK_SOURCE.indexOf(';', start))}`)();
  };
  assert.deepEqual(inline('CONFLICT_SPECS'), product.CONFLICT_SPECS, '跨字段不等式表：判据源＝页面内联');
  assert.deepEqual(inline('NUMERIC_SPECS'),
    product.NUMERIC_KEYS.map((key) => [key, product.FIELD_MIN[key], product.FIELD_MAX[key], product.INTEGER_FIELDS[key] === true]),
    '数值字段的上下界与整数性：判据源＝页面内联');
  assert.deepEqual(inline('ENUM_SPECS'), product.ENUM_KEYS.map((key) => [key, product.FIELD_BY_KEY[key].options]),
    '枚举值域：判据源＝字段表');
  assert.deepEqual(inline('BOOL_KEYS'), product.FLAG_KEYS, '布尔键：判据源＝页面内联');
  // 下一值的取值规则（直接调用）。
  const full = product.FIELD_DEFAULTS;
  let next = product.nextValueOf({ pollIntervalMs: -5, jobKind: 'k' }, full,
    { pollIntervalMs: { op: 'unset', path: ['pollIntervalMs'] }, maxResultChars: { op: 'set', path: ['maxResultChars'], value: 50 } }, false);
  assert.deepEqual([next.pollIntervalMs, next.maxResultChars, next.jobKind, next.uiLang], [500, 50, 'k', 'auto'],
    'set 取操作值、unset 取继承层（缺键取默认）、无条目取值层');
  next = product.nextValueOf({}, { pollIntervalMs: 'x' }, { pollIntervalMs: { op: 'unset', path: ['pollIntervalMs'] } }, false);
  assert.equal(next.pollIntervalMs, 'x', '继承层的坏值原样成为下一值（不被默认掩盖）');
  next = product.nextValueOf({}, { pollIntervalMs: null }, { pollIntervalMs: { op: 'unset', path: ['pollIntervalMs'] } }, false);
  assert.equal(next.pollIntervalMs, null, '继承层的 null 同样原样');
  next = product.nextValueOf({ pollIntervalMs: -5 }, { ...full, pollIntervalMs: 700 }, {}, true);
  assert.equal(next.pollIntervalMs, 700, '整体损坏：值层不可取，改走继承层');
  assert.ok(Object.values(next).every((value) => value !== undefined), '整体损坏的下一值没有 undefined');

  // ⑧ 两份判据不分叉：同一输入下「页面判为合法」⇒「服务端放行」（设计 §8.1 的守卫
  //    方向）；对象里的 null 经 schema 物化成出厂默认（真实链的值层与继承层都是
  //    schema 之后的值，页面见不到 null，见 config.test.mjs 的进程内用例），按同一
  //    物化对账后两侧条目逐条一致。
  const { resolveConfig } = await import('../lib/config.js');
  const signatureOf = (issues) => issues.map((issue) => `${String(issue.key)}:${issue.kind}`
    + (Array.isArray(issue.peers) ? `[${[...issue.peers].sort()}]` : '')).sort();
  const poolOf = (field) => {
    if (field.binding === true) return [[], ['dsh-async'], ['a', ''], ['a', 'a'], 'oops', null, [1], ['a', 1]];
    if (field.flag === true) return [true, false, 'true', null, 0];
    if (field.options !== undefined) return [...field.options, 'fr', '', null, 5];
    if (field.key === 'maxResultChars') return [null, 0, 1, 12000, 1000000, 1000001, 1.5, 2147483648, 'x'];
    if (field.key === 'jobKind') return ['async-command', '', ' ', null, 5];
    if (field.key === 'subagentProvider') return ['spawn', '', ' ', null, 5];
    return [null, -5, 0, 1, 250, 20000, 30000, 60000, 600000, 2147483647, 2147483648, 1.5, NaN, Infinity, '500'];
  };
  let seed = 20261204;
  const nextRandom = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  let disagreements = 0;
  for (let round = 0; round < 400; round += 1) {
    const value = {};
    for (const field of product.FIELDS) value[field.key] = poolOf(field)[Math.floor(nextRandom() * poolOf(field).length)];
    let thrown = null;
    try { resolveConfig(value); } catch (error) { thrown = error; }
    const pageIssues = product.clientIssues(value);
    assert.ok(pageIssues.length > 0 || thrown === null,
      `第 ${round} 轮：页面判为合法、服务端却拒绝（两份判据分叉）：${JSON.stringify(value)}`);
    const materialized = { ...value };
    for (const field of product.FIELDS) {
      if (materialized[field.key] === null) materialized[field.key] = product.FIELD_DEFAULTS[field.key];
    }
    const aligned = product.clientIssues(materialized);
    if (aligned.length !== pageIssues.length) disagreements += 1;
    assert.equal(aligned.length > 0, thrown !== null,
      `第 ${round} 轮（null 物化后）：页面判为${aligned.length ? '非法' : '合法'}，服务端却${thrown ? '拒绝' : '放行'}（${JSON.stringify(value)}）`);
    if (thrown !== null) {
      assert.deepEqual(signatureOf(aligned), signatureOf(thrown.issues), `第 ${round} 轮：两侧条目不一致（${JSON.stringify(value)}）`);
    }
  }
  assert.ok(disagreements > 0, '样本里有「原始 null 被页面按坏值报、物化后不报」的轮次（上面的物化对账不是空转）');
});

test('T18t-i（VERIFY-SETTINGS-SAVE-021）：保存调用自身抛错（服务端可能已处理、回执丢失）——回执 unconfirmed、不自动重试；草稿与最近确认的值层都在，后续编辑清除未确认', async () => {
  const rig = await makeBadConfigRig();
  try {
    // 前置：有一个可保存的草稿。探针与页面各建一个卡片模型，这里只验证模型层
    // 回执与草稿；页面把 unconfirmed 渲染成 saveArea.unconfirmed 的连接点见
    // SaveArea 的 receipt 分支，真实页面的可见结果仍需冷启动/断连复验。
    rig.probe.actions.edit('askTakeover', 'true');
    assert.deepEqual(rig.probe.store.getSnapshot().planOps.askTakeover,
      { op: 'set', path: ['askTakeover'], value: true }, '前置：草稿在计划里');
    let saves = 0;
    rig.probe.model.save = () => { saves += 1; throw new Error('receipt lost after server handled'); };
    await rig.probe.actions.save();
    await rig.settle();
    assert.equal(saves, 1, '保存调用恰一次（异常后不自动重试）');
    assert.deepEqual(rig.probe.receiptStore.getSnapshot(), { kind: 'unconfirmed' },
      '回执丢失＝unconfirmed，不冒充 saved 或 failed');
    const after = rig.probe.store.getSnapshot();
    assert.deepEqual(after.planOps.askTakeover,
      { op: 'set', path: ['askTakeover'], value: true }, '草稿仍在（未被回执丢失清掉）');
    assert.equal(after.base.askTakeover, false, '最近确认的值层仍是出厂 false（未被草稿冒充）');
    rig.probe.actions.edit('askTakeover', 'false');
    assert.deepEqual(rig.probe.receiptStore.getSnapshot(), { kind: 'none' },
      '后续编辑清除未确认提示，再次保存前先由用户对账');
  } finally {
    rig.dispose();
  }
});

test('T18t-e（设计 §5.4／需求 5.7.5）：说明行的空行分段在非降级、启动降级与运行中降级下一致——目标继续的「已知限制」独占一行，降级期读数接在其后', async () => {
  // `hint.agentManageGoal` 是唯一含空行分段的两段说明。降级期非毫秒字段的说明以
  // children 数组交给字段壳（说明、换行、生效段），分段必须在三种状态下同样成立——
  // 否则两段并成一个文本节点，HTML 把空行折叠成空格，已知限制失去独立段落。
  const goalId = 'plugin-config-agentManageGoal';
  const shapeOf = (aTree, key = 'agentManageGoal') => {
    const message = rig.nodeById(aTree, `plugin-config-${key}-message`);
    const children = Array.isArray(message.props.children) ? message.props.children : [message.props.children];
    return children.map((child) => {
      if (typeof child === 'string') return { text: child };
      const shape = { type: child.type };
      if (child.props.className !== undefined) shape.className = child.props.className;
      const text = textOf(child).join('');
      if (text !== '') shape.text = text;
      return shape;
    });
  };
  const rig = await makeBadConfigRig();
  const [first, limitation] = rig.t('hint.agentManageGoal').split('\n\n');
  assert.ok(first !== undefined && limitation.startsWith('已知限制：'), '夹具：说明确为两段');
  const plain = [{ text: first }, { type: 'br' }, { text: limitation }];
  const withReadout = (value) => plain.concat([
    { type: 'br' }, { type: 'span', className: 'ats-sec-effective', text: `生效：${value}` }
  ]);
  const noRawNewline = (shape) => shape.every((part) => part.text === undefined || !part.text.includes('\n'));
  const describedHasMessage = (aTree) => rig.nodeById(aTree, goalId).props['aria-describedby']
    .split(' ').includes(`${goalId}-message`);

  // ① 非降级：首段、换行、已知限制。
  let tree = rig.render();
  assert.deepEqual(rig.degradedNodes(tree), [], '夹具：非降级态');
  assert.deepEqual(shapeOf(tree), plain, '非降级：已知限制独占一行');
  assert.ok(describedHasMessage(tree), '非降级：开关的 described 指向说明行');

  // ② 启动降级（坏值在别的字段）：首段、换行、已知限制、换行、生效段。
  Object.assign(rig.runtime, {
    degraded: 'startup',
    issues: [{ key: 'pollIntervalMs', kind: 'range', raw: -5, rawReadable: true, message: 'pollIntervalMs=-5' }]
  });
  await rig.reload();
  tree = rig.render();
  assert.equal(rig.degradedNodes(tree).length, 1, '夹具：启动降级态');
  assert.deepEqual(shapeOf(tree), withReadout('false'),
    '启动降级：说明两段各自独立，读数段接在已知限制之后');
  assert.ok(describedHasMessage(tree), '启动降级：开关的 described 仍指向说明行');
  // ②-b 同一状态下的对照：单段说明的毫秒字段仍是「说明、换行、生效段」。
  //     没有字段说明的纯读数行（换行在首）由 T18h 的真实词典装置覆盖。
  tree = rig.setGroupOpen(tree, 'budget', true);
  const singleHint = shapeOf(tree, 'defaultYieldMs');
  assert.equal(singleHint[0].text, rig.t('hint.defaultYieldMs'), '单段说明仍是首个文本节点');
  assert.deepEqual(singleHint.slice(1).map((part) => part.type), ['br', 'span'], '单段说明后依次是换行与生效段');

  // ③ 运行中降级（保留上一合法快照）：同一结构，读数取上一合法值。
  Object.assign(rig.runtime, { degraded: 'runtime', issues: undefined, settings: { ...rig.defaults, agentManageGoal: true } });
  await rig.reload();
  tree = rig.render();
  assert.equal(rig.degradedNodes(tree).length, 1, '夹具：运行中降级态');
  const runtimeShape = shapeOf(tree);
  assert.deepEqual(runtimeShape, withReadout('true'),
    '运行中降级：说明两段各自独立，读数段接在已知限制之后');
  assert.ok(noRawNewline(runtimeShape), '任何文本节点里都不残留换行');
  assert.ok(describedHasMessage(tree), '运行中降级：开关的 described 仍指向说明行');
  rig.dispose();
});

test('T18i（R24·设计 §5.3/§5.4）：保存区清单与字段行逐字一致＋纯浏览动作零模型写入＋收起重开草稿保留', async () => {
  const { react, begin, flush, unmount } = makeReactShim();
  const { makePrimitivesDouble } = await import('./_primitives-double.mjs');
  const double = makePrimitivesDouble(react);
  const source = readFileSync(resolve(ROOT, 'client.js'), 'utf8');
  let loaded;
  new Function('window', source)({ __ModuleLoader__: { load: (spec) => { loaded = spec; } } });
  const product = loaded.factory((name) => (name === 'react' ? react : double));
  const DEFAULTS = {
    defaultYieldMs: 20000, minYieldMs: 20000, maxYieldMs: 600000,
    defaultWaitMs: 30000, minWaitMs: 20000, maxWaitMs: 600000,
    pollIntervalMs: 500, maxResultChars: 12000,
    jobKind: 'async-command', subagentProvider: '', uiLang: 'auto', agentLang: 'en',
    silentFailureGuard: false,
    askTakeover: false, askTimeoutMs: 60000, askExtendMs: 60000, askUiSeat: 'sidebar',
    boundPresets: ['dsh-async', 'dsh-async-create']
  };
  const snapshot = (revision, overrides) => ({
    status: 'ready',
    value: { settings: { ...DEFAULTS, ...overrides } },
    base: {},
    user: { settings: {} },
    revision,
    writable: true,
    mode: 'host'
  });
  let current = snapshot(7, {});
  const listeners = [];
  const mutateCalls = [];
  const controller = {
    getSnapshot: () => current,
    subscribe: (listener) => {
      listeners.push(listener);
      return () => {
        const at = listeners.indexOf(listener); if (at >= 0) listeners.splice(at, 1);
      };
    },
    mutate: async (ops, rev) => { mutateCalls.push({ ops, rev }); return true; }
  };
  const registrations = [];
  product.apply({
    locale: { register: () => () => {} },
    configForms: { whileServed: (ids, load) => load(), get: () => controller },
    remote: { $mount: () => Promise.resolve(() => {}), $on: () => () => {} },
    on: () => () => {},
    uiWorkspace: { openSession: () => {} },
    inject: (list, fn) => fn({ remote: {
      'async-tools-ask': {},
      agentPresets: { list: () => Promise.resolve({ ok: true, value: { presets: [
        { id: 'dsh-async' }, { id: 'dsh-async-create' }
      ] } }) }
    } }),
    slots: { inject: (slotName, load) => load(), register: (options, Component) => { registrations.push(Component); } },
    effect: (fn) => fn()
  });
  await Promise.resolve();
  await Promise.resolve();
  const Card = registrations[0];
  const t = (key) => ({
    'readout.current': 'readout.current|{值}',
    'readout.unsaved': 'readout.unsaved|{值}',
    'readout.secondsUnit': '{数值} s',
    'readout.subSecond': '< 0.01 s'
  }[key] ?? `${key}|`);
  const expand = (node) => {
    if (node === null || node === undefined || typeof node !== 'object') return node;
    if (Array.isArray(node)) return node.map(expand);
    if (typeof node.type === 'function') {
      const component = node.type;
      begin(component, node.props?.key);
      const rendered = component(node.props ?? {});
      flush();
      return expand(rendered);
    }
    const children = node.props?.children;
    if (children !== undefined) {
      const expanded = expand(children);
      if (expanded !== children) return { ...node, props: { ...node.props, children: expanded } };
    }
    return node;
  };
  const renderCard = () => expand({ type: Card, props: { view: 'page', t } });
  const settle = () => new Promise((resolveTick) => { setTimeout(resolveTick, 0); });
  await settle(); // 预设目录首读落定
  const groupToggleOf = (aTree, groupId) => findNode(aTree,
    (node) => node.type === 'button' && node.props.id === `plugin-config-group-${groupId}-toggle`);

  // ① 撑开收起组，制造「一合法草稿＋一非法草稿」：defaultWaitMs=300（staged）、
  //    defaultYieldMs=abc（invalidNumber 档；jobKind 空串是合法 clear，不当非法用）。
  let tree = renderCard();
  // 组级帮助按钮的渲染门控（需求 5.6「可点击展开／收起」）：帮助按钮在组头恒
  // 在场，默认收起的组点「?」也必须渲染出 aria-controls 指向的区域。修前门控
  // 多一个 props.open ⇒ 收起组里 aria-expanded=true 却没有任何节点（死按钮）。
  const collapsedHelpButton = findNode(tree, (node) => node.type === 'button'
    && node.props.id === 'plugin-config-group-advanced-help');
  assert.ok(collapsedHelpButton !== undefined, '收起组的组级帮助按钮必须在场');
  assert.equal(collapsedHelpButton.props['aria-controls'], 'plugin-config-group-advanced-help-body',
    '组级帮助按钮 aria-controls 指向帮助区 id');
  assert.equal(collapsedHelpButton.props['aria-expanded'], false, '默认收起的组帮助初始收起');
  collapsedHelpButton.props.onClick();
  tree = renderCard();
  const collapsedHelpRegion = findNode(tree, (node) => node.type === 'div'
    && node.props.id === 'plugin-config-group-advanced-help-body');
  assert.ok(collapsedHelpRegion !== undefined,
    '收起组点「?」必须渲染帮助区（aria-controls 指向的节点真实存在）');
  assert.equal(collapsedHelpRegion.props.role, 'region', '组级帮助区必须是 role=region');
  assert.equal(findNode(tree, (node) => node.type === 'button'
    && node.props.id === 'plugin-config-group-advanced-help').props['aria-expanded'], true,
  '收起组点「?」后 aria-expanded=true 且区域在场（不是有 aria 无节点的死按钮）');
  assert.equal(findNode(tree, (node) => node.type === 'div'
    && node.props.id === 'plugin-config-group-advanced-body'), undefined,
  '此时 advanced 组体仍未展开——帮助区不依赖组体渲染');
  findNode(tree, (node) => node.type === 'button'
    && node.props.id === 'plugin-config-group-budget-help').props.onClick();
  tree = renderCard();
  assert.ok(findNode(tree, (node) => node.type === 'div'
    && node.props.id === 'plugin-config-group-budget-help-body') === undefined,
  '再点「?」收起：帮助区不渲染');
  for (const groupId of ['budget', 'advanced']) {
    groupToggleOf(tree, groupId).props.onClick();
  }
  tree = renderCard();
  findNode(tree, (node) => node.type === 'input'
    && node.props.id === 'plugin-config-defaultWaitMs').props.onChange({ target: { value: '300' } });
  tree = renderCard();
  findNode(tree, (node) => node.type === 'input'
    && node.props.id === 'plugin-config-defaultYieldMs').props.onChange({ target: { value: 'abc' } });
  tree = renderCard();
  // ② 保存区阻止清单行（§5.4）：「字段名＋冒号＋原因」与字段行自己的原因行
  //    **逐字一致**（同一 invalidLabelOf 单点产出——两处措辞漂移即红）。
  const fieldReason = findNode(tree, (node) => node.type === 'p'
    && node.props.id === 'plugin-config-defaultYieldMs-invalid');
  const blockedLine = findNode(tree, (node) => node.type === 'p'
    && node.props.className === 'ats-save-blocked');
  assert.ok(fieldReason !== undefined && blockedLine !== undefined, '字段原因行与保存区阻止行都在场');
  const fieldReasonText = textOf(fieldReason).join('');
  const blockedText = textOf(blockedLine).join('');
  assert.ok(blockedText.startsWith('defaultYieldMs|:'), '阻止行＝字段名＋冒号（labelColon 随读数键语言派生）');
  assert.ok(blockedText.endsWith(fieldReasonText),
    `阻止行原因段与字段行逐字一致（共用 invalidLabelOf；实得「${blockedText}」vs「${fieldReasonText}」）`);
  assert.ok(textOf(tree).join('').includes('saveArea.unsavedWarning|'), '有未保存修改 ⇒ 离页后果提示在场');
  // ③ 组级标记共存（§5.3）：budget 组同时带「未保存」与「需修正」两枚标记
  //    （合法草稿与非法草稿并存时两类标记互不吞并）。
  const budgetHead = findNode(tree, (node) => node.type === 'button'
    && node.props.id === 'plugin-config-group-budget-toggle');
  assert.ok(findNode(budgetHead, (node) => node.type === 'span'
    && textOf(node).join('') === 'group.unsaved|') !== undefined, 'budget 组：未保存标记在场');
  assert.ok(findNode(budgetHead, (node) => node.type === 'span'
    && textOf(node).join('') === 'group.error|') !== undefined, 'budget 组：需修正标记在场（与未保存标记共存）');
  // 折叠返修 D2（设计 §4.1／§4.3）：两枚组头标记改用宿主 P.Tag（data-tone），
  // 不再自绘纯文本；修前（02a4c09）两枚都是 span.ats-group-mark、没有 data-tone。
  assert.ok(findNode(budgetHead, (node) => node.type === 'span'
    && node.props['data-tone'] === 'neutral') !== undefined,
  'budget 组：未保存标记是宿主 Tag（data-tone=neutral）');
  assert.ok(findNode(budgetHead, (node) => node.type === 'span'
    && node.props['data-tone'] === 'warning') !== undefined,
  'budget 组：需修正标记是宿主 Tag（data-tone=warning）');
  // ④ 纯浏览动作零模型写入（设计 §5.3 开合/切语言/刷新目录都不碰模型）：
  //    收起再展开 budget、开合「选择预设」入口、目录刷新、语言档切换——
  //    mutate 全程零调用。
  groupToggleOf(tree, 'budget').props.onClick();
  tree = renderCard();
  assert.ok(findNode(tree, (node) => node.type === 'input'
    && node.props.id === 'plugin-config-defaultYieldMs') === undefined, '收起后组体区不渲染');
  assert.ok(findNode(findNode(tree, (node) => node.type === 'button'
    && node.props.id === 'plugin-config-group-budget-toggle'), (node) => node.type === 'span'
    && node.props['data-tone'] === 'warning') !== undefined,
  '收起态：需修正 Tag 仍在组头（标记不随组体退场）');
  groupToggleOf(tree, 'budget').props.onClick();
  tree = renderCard();
  // ⑤ 收起再展开：草稿原样（合法草稿在输入框、非法草稿与原因行仍在）。
  assert.equal(findNode(tree, (node) => node.type === 'input'
    && node.props.id === 'plugin-config-defaultYieldMs').props.value, 'abc', '收起重开：非法草稿保留');
  assert.equal(findNode(tree, (node) => node.type === 'input'
    && node.props.id === 'plugin-config-defaultWaitMs').props.value, '300', '收起重开：合法草稿保留');
  assert.ok(findNode(tree, (node) => node.type === 'p'
    && node.props.id === 'plugin-config-defaultYieldMs-invalid') !== undefined, '收起重开：原因行仍在');
  findNode(tree, (node) => node.type === 'button'
    && node.props.id === 'plugin-config-boundPresets-entry').props.onClick();
  tree = renderCard();
  findNode(tree, (node) => node.type === 'button'
    && node.props.id === 'plugin-config-boundPresets-entry').props.onClick();
  tree = renderCard();
  const refreshButton = findNode(tree, (node) => node.type === 'button'
    && textOf(node).join('') === 'preset.refresh|');
  refreshButton.props.onClick();
  await settle();
  tree = renderCard();
  current = snapshot(8, { uiLang: 'zh' });
  for (const listener of listeners) listener();
  tree = renderCard();
  assert.equal(mutateCalls.length, 0,
    '组开合/入口开合/目录刷新/语言切换全部零 mutate（开合态与目录是界面态，不是持久设置）');
  // ⑥ 草稿在收起-展开与语言切换后仍在（切换语言不清模型草稿）。
  assert.equal(findNode(tree, (node) => node.type === 'input'
    && node.props.id === 'plugin-config-defaultWaitMs').props.value, '300', '语言切换后草稿保留');
  unmount();
});

test('T23（PRESET-BIND-01·需求 9.4.2）：预设绑定块——目录四态/broken/缺席/刷新零副作用/保存 ops/无障碍', async () => {
  const { react, begin, flush, unmount } = makeReactShim();
  const { makePrimitivesDouble } = await import('./_primitives-double.mjs');
  const double = makePrimitivesDouble(react);
  const source = readFileSync(resolve(ROOT, 'client.js'), 'utf8');
  let loaded;
  new Function('window', source)({ __ModuleLoader__: { load: (spec) => { loaded = spec; } } });
  const product = loaded.factory((name) => (name === 'react' ? react : double));

  const DEFAULTS = {
    defaultYieldMs: 20000, minYieldMs: 20000, maxYieldMs: 600000,
    defaultWaitMs: 30000, minWaitMs: 20000, maxWaitMs: 600000,
    pollIntervalMs: 500, maxResultChars: 12000,
    jobKind: 'async-command', subagentProvider: '', uiLang: 'auto', agentLang: 'en',
    silentFailureGuard: false,
    askTakeover: false, askTimeoutMs: 60000, askExtendMs: 60000, askUiSeat: 'sidebar',
    // 生效名单含一个目录里没有的 ID（ghost-absent——P18 缺席保留的道具）。
    boundPresets: ['dsh-async', 'dsh-async-create', 'ghost-absent']
  };
  const snapshot = (revision, user, overrides) => ({
    status: 'ready',
    value: { settings: { ...DEFAULTS, ...overrides } },
    base: {},
    user: { settings: user },
    revision,
    writable: true,
    mode: 'host'
  });
  let current = snapshot(7, {});
  const listeners = [];
  const mutateCalls = [];
  const controller = {
    getSnapshot: () => current,
    subscribe: (listener) => { listeners.push(listener); return () => {
      const at = listeners.indexOf(listener); if (at >= 0) listeners.splice(at, 1);
    }; },
    mutate: async (ops, rev) => { mutateCalls.push({ ops, rev }); return true; }
  };
  // 可控目录服务：每次 list() 一枚手动解开的 promise（loading 态可驻留）。
  const pendingLists = [];
  let listCalls = 0;
  const fakeAgentPresets = {
    list: () => {
      listCalls += 1;
      return new Promise((resolveList) => { pendingLists.push(resolveList); });
    }
  };
  const registrations = [];
  const noticeSubs = [];
  product.apply({
    locale: { register: () => () => {} },
    configForms: { whileServed: (ids, load) => load(), get: () => controller },
    remote: { $mount: () => Promise.resolve(() => {}), $on: (event, listener) => { noticeSubs.push({ event, listener }); return () => {}; } },
    on: (event, listener) => { noticeSubs.push({ event, listener }); return () => {}; },
    uiWorkspace: { openSession: () => {} },
    inject: (list, fn) => fn({ remote: { 'async-tools-ask': {}, agentPresets: fakeAgentPresets } }),
    slots: { inject: (slotName, load) => load(), register: (options, Component) => { registrations.push(Component); } },
    effect: (fn) => fn()
  });
  await Promise.resolve();
  await Promise.resolve();
  const Card = registrations[0];
  // 桩词典约定同 T18；带占位的键（reasonLabel 的 {原因}、effectiveList/draftList
  // 的 {预设列表}）单列——实现用 replace 填值，桩里没有占位会让"值没填进去"漏过。
  const t = (key) => ({
    'preset.reasonLabel': 'preset.reasonLabel|{原因}',
    'preset.effectiveList': 'preset.effectiveList|{预设列表}',
    'preset.draftList': 'preset.draftList|{预设列表}'
  }[key] ?? `${key}|`);

  const expand = (node) => {
    if (node === null || node === undefined || typeof node !== 'object') return node;
    if (Array.isArray(node)) return node.map(expand);
    if (typeof node.type === 'function') {
      const component = node.type;
      begin(component, node.props?.key);
      const rendered = component(node.props ?? {});
      flush();
      return expand(rendered);
    }
    const children = node.props?.children;
    if (children !== undefined) {
      const expanded = expand(children);
      if (expanded !== children) return { ...node, props: { ...node.props, children: expanded } };
    }
    return node;
  };
  const renderCard = () => expand({ type: Card, props: { view: 'page', t } });
  // 宏任务一轮：排空全部在途微任务（then 链的跳数不固定，按轮数等不可靠）。
  const settle = () => new Promise((resolveTick) => { setTimeout(resolveTick, 0); });
  const replace = (next) => { current = next; for (const listener of listeners) listener(); };
  const buttonByLabel = (aTree, label) =>
    findNode(aTree, (node) => node.type === 'button' && textOf(node).join('') === label);
  const checkboxOf = (aTree, presetId) =>
    findNode(aTree, (node) => node.type === 'input' && node.props.type === 'checkbox'
      && node.props.id === `plugin-config-boundPresets-${presetId}`);
  const noteOf = (aTree, presetId) =>
    findNode(aTree, (node) => node.type === 'li' && node.props.key === presetId
      && findNode(node, (child) => child.type === 'input'
        && child.props.id === `plugin-config-boundPresets-${presetId}`) !== undefined);

  // ── P16·loading：apply 即装载，未解开的 promise ⇒ 装载中文案；刷新钮禁用。
  //    「选择预设」入口默认收起（设计 §5.3）：先点开入口（真实按钮路径），目录
  //    状态行与条目区才渲染；摘要行（生效范围）不依赖入口——收起时也在场。
  let tree = renderCard();
  const entryButton = () => findNode(tree, (node) => node.type === 'button'
    && node.props.id === 'plugin-config-boundPresets-entry');
  assert.equal(entryButton()?.props['aria-expanded'], 'false', '「选择预设」入口默认收起');
  assert.ok(textOf(tree).join('').includes('preset.effectiveList|dsh-async, dsh-async-create, ghost-absent'),
    '摘要行恒在（入口收起时也显示已保存范围；目录未就绪 ⇒ 缺名用 ID）');
  entryButton().props.onClick();
  tree = renderCard();
  assert.ok(textOf(tree).join('').includes('preset.loading|'), '目录装载中 ⇒ loading 文案在场');
  assert.ok(textOf(tree).join('').includes('preset.partialOnly|'),
    '读取中且无目录数据 ⇒ 「只显示已有选择和未保存的修改」说明在场（5.7.6）');
  assert.equal(buttonByLabel(tree, 'preset.refresh|').props.disabled, true, '装载中「刷新」禁用');

  // ── ready：四目录项 + 一个生效名单里的缺席 ID（P18）。broken 用**宿主真实
  //    形状**（RA-BIND-BROKEN）：agentPresets.list 的 broken 是诊断字符串。
  await settle(); // attach→load 的 list() 在微任务里入队
  pendingLists.shift()({ ok: true, value: { presets: [
    { id: 'dsh-async', name: '异步增强（演示）' },
    { id: 'dsh-async-create' },
    { id: 'rwkv-selfbuilt', name: 'RWKV 自建', broken: 'preset row missing required service: workflowEngine' },
    { id: 'third-ok' }
  ] } });
  await settle(); // then 链全部排空后目录状态落定
  tree = renderCard();
  const group = findNode(tree, (node) => node.type === 'ul' && node.props.role === 'group');
  assert.ok(group !== undefined, '条目区必须以 role=group 的列表在场（P22）');
  // RA-BIND-LABEL：组名 = 可见标题（aria-labelledby 指向真实标题元素）——
  // 不再留指向不存在控件的 label htmlFor，也不另立 aria-label 文案。
  assert.equal(group.props['aria-labelledby'], 'plugin-config-boundPresets-title',
    'group 经 aria-labelledby 指向块头标题（组标题语义，块头不再是"伪控件 label"）');
  const groupTitle = findNode(tree, (node) => node.type === 'span'
    && node.props.id === 'plugin-config-boundPresets-title');
  assert.ok(groupTitle !== undefined && textOf(groupTitle).join('').includes('boundPresets|'),
    '块头标题元素在场、带 id 且渲染词典标签');
  const strayBlockLabels = collectByType(tree, 'label')
    .filter((node) => node.props.htmlFor === 'plugin-config-boundPresets');
  assert.equal(strayBlockLabels.length, 0, '块头不得再有指向无控件 id 的 label htmlFor（各条目 label for 保留）');
  const checkboxes = collectByType(tree, 'input').filter((node) => node.props.type === 'checkbox');
  assert.equal(checkboxes.length, 5, '目录四项 + 缺席保留一项 ⇒ 5 个原生 checkbox');
  // P22：原生 checkbox（键盘 Tab/空格天然可操作）+ label for 绑定。
  for (const node of checkboxes) {
    assert.equal(node.props.type, 'checkbox', '条目控件必须是原生 checkbox');
    assert.ok(node.props.id.startsWith('plugin-config-boundPresets-'), 'checkbox id = 块 id + 预设 ID');
    const bound = findNode(tree, (labelNode) => labelNode.type === 'label'
      && labelNode.props.htmlFor === node.props.id);
    assert.ok(bound !== undefined, `checkbox ${String(node.props.id)} 必须有 label for 绑定`);
  }
  // 初稿＝生效名单（官方模型 format 种子）：三个已绑定全勾上。
  for (const id of ['dsh-async', 'dsh-async-create', 'ghost-absent']) {
    assert.equal(checkboxOf(tree, id).props.checked, true, `生效名单内的 ${id} 初始勾选`);
  }
  assert.equal(checkboxOf(tree, 'third-ok').props.checked, false, '目录内未绑定项初始不勾');
  // 宿主显示名称原样（不由本包翻译）；name≠id 时附 ID 小字。
  const dshAsyncLabel = findNode(tree, (node) => node.type === 'label'
    && node.props.htmlFor === 'plugin-config-boundPresets-dsh-async');
  assert.ok(textOf(dshAsyncLabel).join('').includes('异步增强（演示）'), '宿主预设显示名称原样渲染');
  assert.ok(findNode(dshAsyncLabel, (node) => node.type === 'span'
    && node.props.className === 'ats-preset-id') !== undefined, 'name≠id ⇒ ID 小字在场');

  // ── P17·broken（RA-BIND-BROKEN）：宿主真实形状是诊断字符串——truthy 即异常。
  //    未绑定的 broken 项禁选；注记 = 可操作的「查看详情」入口（UI-PRESET-
  //    DIAGNOSIS-01：原生按钮、aria 指向详情区），点开在本行下方看诊断原文。
  const brokenBox = checkboxOf(tree, 'rwkv-selfbuilt');
  assert.equal(brokenBox.props.disabled, true, 'broken（诊断字符串）且未绑定 ⇒ 禁选（不给勾一个装不上的预设）');
  const mutateCallsBeforeDetail = mutateCalls.length;
  const brokenItem = noteOf(tree, 'rwkv-selfbuilt');
  const detailToggleOf = (aTree, presetId) => findNode(aTree, (node) => node.type === 'button'
    && node.props.className === 'ats-enum-reset ats-preset-detail-toggle'
    && node.props['aria-controls'] === `plugin-config-boundPresets-${presetId}-detail`);
  const detailToggle = detailToggleOf(brokenItem, 'rwkv-selfbuilt');
  assert.ok(detailToggle !== undefined, '「查看详情」是原生按钮（修前红：只是拼在原因前的纯文本，无可点入口）');
  assert.equal(detailToggle.type, 'button', 'Enter/Space 可用');
  assert.equal(detailToggle.props['aria-expanded'], false, '默认收起');
  assert.ok(!textOf(brokenItem).join('').includes('preset row missing required service'),
    '默认不展开时诊断原文不在文本流（入口点开才看）');
  detailToggle.props.onClick();
  tree = renderCard();
  const openedItem = noteOf(tree, 'rwkv-selfbuilt');
  assert.equal(detailToggleOf(openedItem, 'rwkv-selfbuilt').props['aria-expanded'], true, '点开后 aria-expanded=true');
  const detailRegion = findNode(openedItem, (node) => node.type === 'span'
    && node.props.id === 'plugin-config-boundPresets-rwkv-selfbuilt-detail');
  assert.ok(detailRegion !== undefined, '详情区在场（aria-controls 指向它）');
  assert.equal(textOf(detailRegion).join(''), 'preset.reasonLabel|preset row missing required service: workflowEngine',
    '诊断字符串原样透传到详情（原因：{原因}，5.7.6——不再是仅认布尔 true 的静默放行）');
  detailToggleOf(openedItem, 'rwkv-selfbuilt').props.onClick();
  tree = renderCard();
  assert.equal(detailToggleOf(noteOf(tree, 'rwkv-selfbuilt'), 'rwkv-selfbuilt').props['aria-expanded'], false, '再点收起');
  // 布尔 true 的 broken（无诊断可给）：只显标记行、不出入口。
  assert.equal(mutateCalls.length, mutateCallsBeforeDetail, '查看详情开合零保存（界面态）');
  // ── P18·缺席：生效名单里、目录外 ⇒ 保留条目 + 注记 + 可取消。
  const ghostBox = checkboxOf(tree, 'ghost-absent');
  assert.ok(ghostBox !== undefined && ghostBox.props.checked === true, '缺席 ID 保留条目且维持勾选');
  assert.ok(textOf(noteOf(tree, 'ghost-absent')).join('').includes('preset.absent|'),
    '缺席条目带 preset.absent 注记');
  assert.notEqual(ghostBox.props.disabled, true, '缺席条目可取消（目录只发现，不锁死绑定）');

  // ── P19·刷新零副作用：点击只重读目录——mutate 零调用、勾选集合不变。
  const checkedBefore = checkboxes.filter((node) => node.props.checked).map((node) => node.props.id).sort();
  const listCallsBefore = listCalls;
  buttonByLabel(tree, 'preset.refresh|').props.onClick();
  await settle(); // load 的 list() 在微任务里入队
  assert.equal(listCalls, listCallsBefore + 1, '刷新只触发一次 list 重读');
  tree = renderCard();
  assert.ok(textOf(tree).join('').includes('preset.loading|'), '重读期间回到 loading 文案');
  pendingLists.shift()({ ok: true, value: { presets: [
    { id: 'dsh-async', name: '异步增强（演示）' },
    { id: 'dsh-async-create' },
    // 兼容形状（RA-BIND-BROKEN）：布尔 true 同样判异常——无诊断可附时只显标记。
    { id: 'rwkv-selfbuilt', name: 'RWKV 自建', broken: true },
    { id: 'third-ok' }
  ] } });
  await settle(); // 状态落定
  tree = renderCard();
  const checkedAfter = collectByType(tree, 'input').filter((node) => node.props.type === 'checkbox'
    && node.props.checked).map((node) => node.props.id).sort();
  assert.deepEqual(checkedAfter, checkedBefore, '刷新前后草稿勾选集合不变（刷新不碰草稿）');
  assert.equal(mutateCalls.length, 0, '刷新绝不能触发写（mutate 零调用）');
  // RA-BIND-BROKEN 第二形状：布尔 broken ⇒ 同样禁选；注记走 preset.broken
  //（无原因可附，不得出现 reasonLabel 键或 {原因} 残留）。
  assert.equal(checkboxOf(tree, 'rwkv-selfbuilt').props.disabled, true, '布尔 broken 未绑定 ⇒ 同样禁选');
  const brokenBoolNote = textOf(noteOf(tree, 'rwkv-selfbuilt')).join('');
  assert.ok(brokenBoolNote.includes('preset.broken|'),
    '布尔 broken ⇒ preset.broken 注记（异常标记仍在）');
  assert.ok(!brokenBoolNote.includes('preset.reasonLabel|') && !brokenBoolNote.includes('{原因}'),
    '布尔 broken 无诊断可附 ⇒ 不出现原因键或未替换的占位');

  // ── P20·保存 ops：数组整组写入；空数组合法；恢复默认＝unset。
  // ① 取消缺席项 + 勾选 third-ok ⇒ 保存发整组 set（草稿序：过滤＋追加）。
  //    摘要行在暂存后显示草稿名单（draftList 的 {预设列表}＝保存后将用的名单，
  //    真实显示名优先——目录就绪时用宿主名称，5.7.6）。
  checkboxOf(tree, 'ghost-absent').props.onChange({ target: { checked: false } });
  tree = renderCard();
  const summaryText = textOf(tree).join('');
  assert.ok(summaryText.includes('preset.effectiveList|异步增强（演示）, dsh-async-create, ghost-absent'),
    '目录就绪后摘要行用真实显示名（缺名用 ID：dsh-async ⇒ 宿主名称）');
  assert.ok(summaryText.includes('preset.draftList|异步增强（演示）, dsh-async-create'),
    '有勾选草稿 ⇒ 摘要另起一行「保存后适用」名单（未保存的勾选不冒充生效；名单＝取消缺席项后的草稿）');
  checkboxOf(tree, 'third-ok').props.onChange({ target: { checked: true } });
  tree = renderCard();
  await buttonByLabel(tree, 'save|').props.onClick();
  assert.equal(mutateCalls.length, 1, '保存恰一次 mutate');
  assert.deepEqual(mutateCalls[0].ops,
    [{ op: 'set', path: ['settings', 'boundPresets'], value: ['dsh-async', 'dsh-async-create', 'third-ok'] }],
    '绑定名单整组写入 settings.boundPresets（JSON 草稿 → 数组 op；缺席项随取消移除）');
  replace(snapshot(8, { boundPresets: ['dsh-async', 'dsh-async-create', 'third-ok'] },
    { boundPresets: ['dsh-async', 'dsh-async-create', 'third-ok'] }));
  tree = renderCard();
  // ② 全部取消 ⇒ 显式空数组合法保存（解除全部绑定，9.4.3）。
  for (const id of ['dsh-async', 'dsh-async-create', 'third-ok']) {
    checkboxOf(tree, id).props.onChange({ target: { checked: false } });
    tree = renderCard();
  }
  await buttonByLabel(tree, 'save|').props.onClick();
  assert.deepEqual(mutateCalls[1].ops,
    [{ op: 'set', path: ['settings', 'boundPresets'], value: [] }],
    '显式空数组是合法保存（= 解除全部绑定，不是 unset）');
  replace(snapshot(9, { boundPresets: ['rwkv-selfbuilt'] }, { boundPresets: ['rwkv-selfbuilt'] }));
  tree = renderCard();
  // ③ 覆盖徽标 + 恢复默认 ⇒ unset（回 schema 默认两预设）；broken 已绑定项可取消。
  const bindBadges = collectByType(tree, 'span').filter((node) => node.props['data-tone'] === 'neutral');
  assert.deepEqual(badges(bindBadges), ['overridden|'], 'user 层覆盖 ⇒ 绑定块显示官方 Tag 徽标');
  const rwkvBound = checkboxOf(tree, 'rwkv-selfbuilt');
  assert.equal(rwkvBound.props.checked, true, 'broken 已绑定 ⇒ 勾选显示');
  assert.notEqual(rwkvBound.props.disabled, true, 'broken 已绑定 ⇒ 可取消（P17 正面）');
  buttonByLabel(tree, 'reset|').props.onClick();
  tree = renderCard();
  await buttonByLabel(tree, 'save|').props.onClick();
  assert.deepEqual(mutateCalls[2].ops,
    [{ op: 'unset', path: ['settings', 'boundPresets'] }],
    '恢复默认 ⇒ unset op（清除用户层覆盖，回 schema 默认两预设）');

  // ── P16·empty：目录空（与失败区分）——有已存绑定 ⇒ 条目退回绑定（空≠失败、
  //    不显示为空列表）；绑定也为空 ⇒ preset.empty 文案、零条目。
  replace(snapshot(10, { boundPresets: ['dsh-async', 'dsh-async-create', 'rwkv-selfbuilt'] },
    { boundPresets: ['dsh-async', 'dsh-async-create', 'rwkv-selfbuilt'] }));
  tree = renderCard();
  buttonByLabel(tree, 'preset.refresh|').props.onClick();
  await settle();
  pendingLists.shift()({ ok: true, value: { presets: [] } });
  await settle();
  tree = renderCard();
  const fullTextEmpty = textOf(tree).join('');
  assert.ok(!fullTextEmpty.includes('preset.failed|') && !fullTextEmpty.includes('preset.loading|'),
    '目录空不是失败、也不是装载中（error≠empty 分形）');
  const emptyBoxes = collectByType(tree, 'input').filter((node) => node.props.type === 'checkbox');
  assert.deepEqual(emptyBoxes.map((node) => node.props.id).sort(),
    ['plugin-config-boundPresets-dsh-async', 'plugin-config-boundPresets-dsh-async-create', 'plugin-config-boundPresets-rwkv-selfbuilt'].sort(),
    '空目录态条目区 = 已存绑定（草稿种子；失败不显示为空列表）');
  // 绑定也为空 ⇒ 真正的空态文案 + 零条目。
  replace(snapshot(11, { boundPresets: [] }, { boundPresets: [] }));
  tree = renderCard();
  buttonByLabel(tree, 'preset.refresh|').props.onClick();
  await settle();
  pendingLists.shift()({ ok: true, value: { presets: [] } });
  await settle();
  tree = renderCard();
  assert.ok(textOf(tree).join('').includes('preset.empty|'), '目录空 ⇒ preset.empty 文案（不是失败文案）');
  assert.equal(collectByType(tree, 'input').filter((node) => node.props.type === 'checkbox').length, 0,
    '空目录 + 空绑定 ⇒ 零条目');

  // ── P16·error：list 拒绝 ⇒ 失败文案带原因 + 重试钮；条目区退回已存绑定。
  replace(snapshot(12, { boundPresets: ['dsh-async', 'dsh-async-create', 'rwkv-selfbuilt'] },
    { boundPresets: ['dsh-async', 'dsh-async-create', 'rwkv-selfbuilt'] }));
  tree = renderCard();
  buttonByLabel(tree, 'preset.refresh|').props.onClick();
  await settle();
  pendingLists.shift()({ ok: false, error: { code: 'registry/broken', message: 'boom' } });
  await settle();
  tree = renderCard();
  assert.ok(textOf(tree).join('').includes('preset.failed|'),
    '失败文案在场（5.7.6：无法读取预设列表——原因经异常条目的「原因：{原因}」句给，不拼进失败行）');
  assert.ok(textOf(tree).join('').includes('preset.partialOnly|'),
    '失败且无目录数据 ⇒ 只显示已有选择与未保存修改的说明在场');
  assert.ok(buttonByLabel(tree, 'preset.retry|') !== undefined, '失败态提供重试按钮');
  const errorBoxes = collectByType(tree, 'input').filter((node) => node.props.type === 'checkbox');
  assert.equal(errorBoxes.length, 3, '失败态条目区退回已保存绑定（value 层），不是空列表');
  assert.notEqual(errorBoxes[0].props.disabled, true, '失败态仍可取消已保存绑定');

  // ── P16·unavailable：gateway/invocation-unavailable ⇒ 专属文案（与一般失败区分）。
  buttonByLabel(tree, 'preset.refresh|').props.onClick();
  await settle();
  pendingLists.shift()({ ok: false, error: { code: 'gateway/invocation-unavailable', message: 'x' } });
  await settle();
  tree = renderCard();
  assert.ok(textOf(tree).join('').includes('preset.unavailable|'),
    '宿主网关不可用 ⇒ preset.unavailable 专属文案');
  // ── P16·malformed（UI-PRESET-DIAGNOSIS-01）：回执不是预设清单 ⇒ 「目录内容无效」
  //    与「服务暂不可用」分述；修前两档同显 preset.unavailable，用户分不清是
  //    服务没起来还是目录坏了。重试按钮照常在场。
  assert.ok(!textOf(tree).join('').includes('preset.malformed|'), '前置：服务不可用档不出「目录内容无效」');
  buttonByLabel(tree, 'preset.refresh|').props.onClick();
  await settle();
  pendingLists.shift()({ ok: true, value: { notPresets: [] } });
  await settle();
  tree = renderCard();
  assert.ok(textOf(tree).join('').includes('preset.malformed|'),
    '目录内容无效 ⇒ preset.malformed 专属文案（修前红：同显 preset.unavailable）');
  assert.ok(!textOf(tree).join('').includes('preset.unavailable|'),
    '目录内容无效档不再冒称「服务暂不可用」');
  assert.ok(!textOf(tree).join('').includes('preset.failed|'), '也不落一般读取失败档');
  assert.ok(buttonByLabel(tree, 'preset.retry|') !== undefined, '目录无效仍可重试');
  // 通知接线在场（宿主无专门预设事件——文档更新/连接重置两通知，设计 §5.5）。
  // 0.2.1 目标继续行与运行时设置状态（READOUT-01）后每事件恰三订阅：预设目录一份
  // ＋目标继续状态流一份＋设置运行时状态一份（失效通知与重连回退）。
  const noticeEvents = noticeSubs.map((entry) => entry.event).sort();
  assert.deepEqual(noticeEvents,
    ['connection/reset', 'connection/reset', 'connection/reset',
      'settings/document-updated', 'settings/document-updated', 'settings/document-updated'],
    '刷新通知 = settings/document-updated + connection/reset（目录、目标继续、设置状态各一对，恰三对不多不少）');
  unmount();
});

// ── T-BIND-DRAFT（验收 F04／UI-02；设计 §10.1 绑定目录草稿可见）──
// 目录 loading／error 态的条目区＝生效名单 ∪ 草稿已勾选：ready 期间新勾的
// 预设在目录重读期间保持可见、可直接取消（草稿内部从未丢，但藏在草稿文本
// 里的条目等于不能操作——修前红＝loading/error 只画生效名单，新勾选条目
// 消失且无法取消）。缺席注记只在 ready 态标（SETTINGS-PRESET-STATE-01）：
// loading／error 都是「目录未知」——注记只能是已证实的事实，读错另有目录态
// 错误注记，不冒充「未在当前预设列表中发现」。
test('T-BIND-DRAFT（F04）：目录 loading／error 态条目区＝生效∪草稿——新勾选可见可取消；缺席注记只在 ready 态标（SETTINGS-PRESET-STATE-01）', async () => {
  const { react, begin, flush, unmount } = makeReactShim();
  const { makePrimitivesDouble } = await import('./_primitives-double.mjs');
  const double = makePrimitivesDouble(react);
  const source = readFileSync(resolve(ROOT, 'client.js'), 'utf8');
  let loaded;
  new Function('window', source)({ __ModuleLoader__: { load: (spec) => { loaded = spec; } } });
  const product = loaded.factory((name) => (name === 'react' ? react : double));

  const DEFAULTS = {
    defaultYieldMs: 20000, minYieldMs: 20000, maxYieldMs: 600000,
    defaultWaitMs: 30000, minWaitMs: 20000, maxWaitMs: 600000,
    pollIntervalMs: 500, maxResultChars: 12000,
    jobKind: 'async-command', subagentProvider: '', uiLang: 'auto', agentLang: 'en',
    silentFailureGuard: false, workflowProgressLog: false, fullCommandEcho: false,
    askTakeover: false, askTimeoutMs: 60000, askExtendMs: 60000, askUiSeat: 'sidebar',
    // 生效名单只有一项；目录里另有 third-ok 可勾（制造「草稿新勾、目录外无」形态）。
    boundPresets: ['dsh-async']
  };
  const snapshot = (revision, user, overrides) => ({
    status: 'ready',
    value: { settings: { ...DEFAULTS, ...overrides } },
    base: {},
    user: { settings: user },
    revision,
    writable: true,
    mode: 'host'
  });
  let current = snapshot(3, {});
  const listeners = [];
  const mutateCalls = [];
  const controller = {
    getSnapshot: () => current,
    subscribe: (listener) => { listeners.push(listener); return () => {
      const at = listeners.indexOf(listener); if (at >= 0) listeners.splice(at, 1);
    }; },
    mutate: async (ops, rev) => { mutateCalls.push({ ops, rev }); return true; }
  };
  const pendingLists = [];
  const fakeAgentPresets = {
    list: () => new Promise((resolveList) => { pendingLists.push(resolveList); })
  };
  const registrations = [];
  product.apply({
    locale: { register: () => () => {} },
    configForms: { whileServed: (ids, load) => load(), get: () => controller },
    remote: { $mount: () => Promise.resolve(() => {}), $on: () => () => {} },
    on: () => () => {},
    uiWorkspace: { openSession: () => {} },
    inject: (list, fn) => fn({ remote: { 'async-tools-ask': {}, agentPresets: fakeAgentPresets } }),
    slots: { inject: (slotName, load) => load(), register: (options, Component) => { registrations.push(Component); } },
    effect: (fn) => fn()
  });
  await Promise.resolve();
  await Promise.resolve();
  const Card = registrations[0];
  const t = (key) => ({
    'preset.reasonLabel': 'preset.reasonLabel|{原因}',
    'preset.effectiveList': 'preset.effectiveList|{预设列表}',
    'preset.draftList': 'preset.draftList|{预设列表}'
  }[key] ?? `${key}|`);
  const expand = (node) => {
    if (node === null || node === undefined || typeof node !== 'object') return node;
    if (Array.isArray(node)) return node.map(expand);
    if (typeof node.type === 'function') {
      const component = node.type;
      begin(component, node.props?.key);
      const rendered = component(node.props ?? {});
      flush();
      return expand(rendered);
    }
    const children = node.props?.children;
    if (children !== undefined) {
      const expanded = expand(children);
      if (expanded !== children) return { ...node, props: { ...node.props, children: expanded } };
    }
    return node;
  };
  const renderCard = () => expand({ type: Card, props: { view: 'page', t } });
  const settle = () => new Promise((resolveTick) => { setTimeout(resolveTick, 0); });
  const buttonByLabel = (aTree, label) =>
    findNode(aTree, (node) => node.type === 'button' && textOf(node).join('') === label);
  const checkboxOf = (aTree, presetId) =>
    findNode(aTree, (node) => node.type === 'input' && node.props.type === 'checkbox'
      && node.props.id === `plugin-config-boundPresets-${presetId}`);
  const noteOf = (aTree, presetId) =>
    findNode(aTree, (node) => node.type === 'li' && node.props.key === presetId
      && findNode(node, (child) => child.type === 'input'
        && child.props.id === `plugin-config-boundPresets-${presetId}`) !== undefined);

  // ready：勾上 third-ok（草稿＝生效 dsh-async ∪ 新勾 third-ok）。「选择预设」
  // 入口默认收起——先点开（真实按钮路径），条目区才渲染。
  await settle();
  pendingLists.shift()({ ok: true, value: { presets: [
    { id: 'dsh-async', name: '异步增强（演示）' },
    { id: 'third-ok' }
  ] } });
  await settle();
  let tree = renderCard();
  findNode(tree, (node) => node.type === 'button'
    && node.props.id === 'plugin-config-boundPresets-entry').props.onClick();
  tree = renderCard();
  checkboxOf(tree, 'third-ok').props.onChange({ target: { checked: true } });
  tree = renderCard();
  assert.equal(checkboxOf(tree, 'third-ok').props.checked, true, '前置：ready 态勾上新预设（进草稿）');

  // loading（刷新重读、promise 未解）：草稿新勾的 third-ok 行仍在场、可取消；
  // 生效与草稿行都不标 preset.absent（目录回来前未知——loading 不声称
  // 「未在当前预设列表中发现」）。修前红＝非 ready 态只画生效名单，
  // third-ok 行消失。
  buttonByLabel(tree, 'preset.refresh|').props.onClick();
  await settle();
  tree = renderCard();
  const loadingThird = checkboxOf(tree, 'third-ok');
  assert.ok(loadingThird !== undefined && loadingThird.props.checked === true,
    'loading 态草稿新勾条目保持可见且维持勾选（修前红＝只画生效名单、行消失）');
  assert.notEqual(loadingThird.props.disabled, true, 'loading 态草稿条目可取消（不经保存即可撤回新勾）');
  assert.ok(!textOf(noteOf(tree, 'third-ok')).join('').includes('preset.absent|'),
    'loading 态不标缺席注记（目录未读出前不声称「未在列表中发现」）');
  assert.ok(!textOf(noteOf(tree, 'dsh-async')).join('').includes('preset.absent|'),
    'loading 态生效名单行同样不标缺席注记');

  // error（重读失败）：行集合仍是 生效∪草稿；同样不标 absent（SETTINGS-
  // PRESET-STATE-01：缺席注记只在 ready 态标——读错＝目录未知，注记只能是
  // 已证实的事实；读错本身另有目录态错误注记，不冒充「未在列表中发现」）。
  pendingLists.shift()({ ok: false, error: { code: 'registry/broken', message: 'boom' } });
  await settle();
  tree = renderCard();
  const errorThird = checkboxOf(tree, 'third-ok');
  assert.ok(errorThird !== undefined && errorThird.props.checked === true,
    'error 态草稿新勾条目仍可见、维持勾选（可不经保存直接取消）');
  assert.ok(!textOf(noteOf(tree, 'third-ok')).join('').includes('preset.absent|'),
    'error 态草稿条目不标缺席注记（目录读错＝未知，不声称「未在列表中发现」）');
  assert.ok(!textOf(noteOf(tree, 'dsh-async')).join('').includes('preset.absent|'),
    'error 态生效名单行同样不标缺席注记（注记只认 ready 世代的完整目录）');

  // 取消路径：error 态直接取消 third-ok —— 行随之消失（草稿移除、不在生效
  // 名单——「可直接取消」的完整判据）。
  errorThird.props.onChange({ target: { checked: false } });
  tree = renderCard();
  assert.equal(checkboxOf(tree, 'third-ok'), undefined,
    '取消后草稿条目行消失（新勾选不经保存即可完全撤回）');
  assert.ok(checkboxOf(tree, 'dsh-async') !== undefined, '生效名单行不受草稿取消影响');
  assert.equal(mutateCalls.length, 0, '全程零保存（可见性是渲染层修复，不是写操作）');
  unmount();
});

test('T23p（UI-PRESET-CHOOSER-021）：开合 Hook 无条件调用——非页面视图先渲染再切页面视图，「选择预设」入口仍可开、目录可勾选、重渲染间开合态保持', async () => {
  // 修前：卡片组件把开合 state 的 useState 放在「非页面视图只回标题」的提前返回
  // 之后——宿主先以 summary/chip 视图、再以 page 视图渲染同一实例时 Hook 数变化，
  // 开合槽位错位：入口点开后列表随即收起、目录不出。静态锚钉住 Hook 次序；行为锚
  // 走同一 shim 实例先非页面再页面渲染。
  const source = readFileSync(resolve(ROOT, 'client.js'), 'utf8');
  const cardStart = source.indexOf('function makeBundleCard(ctx, catalog, goalStatus, settingsRuntime) {');
  const cardEnd = source.indexOf('\n}\n', cardStart);
  const cardSource = source.slice(cardStart, cardEnd);
  const hookAt = cardSource.indexOf('React.useState(initialOpenState)');
  const earlyReturnAt = cardSource.indexOf('if (props.view !== "page") return props.t("title");');
  assert.ok(hookAt > 0 && earlyReturnAt > 0, '前置：开合 useState 与非页面提前返回都在卡片组件内');
  assert.ok(hookAt < earlyReturnAt,
    '开合 useState 必须在非页面提前返回之前（无条件调用 Hook；修前红：在其后）');

  const { react, begin, flush, unmount } = makeReactShim();
  const { makePrimitivesDouble } = await import('./_primitives-double.mjs');
  const double = makePrimitivesDouble(react);
  let loaded;
  new Function('window', source)({ __ModuleLoader__: { load: (spec) => { loaded = spec; } } });
  const product = loaded.factory((name) => (name === 'react' ? react : double));
  const DEFAULTS = {
    defaultYieldMs: 20000, minYieldMs: 20000, maxYieldMs: 600000,
    defaultWaitMs: 30000, minWaitMs: 20000, maxWaitMs: 600000,
    pollIntervalMs: 500, maxResultChars: 12000,
    jobKind: 'async-command', subagentProvider: '', uiLang: 'auto', agentLang: 'en',
    silentFailureGuard: false, askTakeover: false, askTimeoutMs: 60000,
    askExtendMs: 60000, askUiSeat: 'sidebar', boundPresets: ['dsh-async']
  };
  let current = {
    status: 'ready', revision: 7, writable: true, mode: 'host',
    value: { settings: { ...DEFAULTS } }, base: {}, user: { settings: {} }
  };
  const listeners = [];
  const controller = {
    getSnapshot: () => current,
    subscribe: (listener) => { listeners.push(listener); return () => {
      const at = listeners.indexOf(listener); if (at >= 0) listeners.splice(at, 1);
    }; },
    mutate: async () => true
  };
  const fakeAgentPresets = {
    list: async () => ({ ok: true, value: { presets: [
      { id: 'dsh-async', name: '异步增强（演示）' },
      { id: 'team-flow', name: 'Team Flow' }
    ] } })
  };
  const registrations = [];
  product.apply({
    locale: { register: () => () => {} },
    configForms: { whileServed: (ids, load) => load(), get: () => controller },
    remote: { $mount: () => Promise.resolve(() => {}), $on: () => () => {} },
    on: () => () => {},
    uiWorkspace: { openSession: () => {} },
    inject: (list, fn) => fn({ remote: { 'async-tools-ask': {}, agentPresets: fakeAgentPresets } }),
    slots: { inject: (slotName, load) => load(), register: (options, Component) => { registrations.push(Component); } },
    effect: (fn) => fn()
  });
  await Promise.resolve();
  await Promise.resolve();
  const Card = registrations[0];
  const t = (key) => key.endsWith('}') || key.includes('{') ? `${key.split('|')[0]}|` : `${key}|`;
  const expand = (node) => {
    if (node === null || node === undefined || typeof node !== 'object') return node;
    if (Array.isArray(node)) return node.map(expand);
    if (typeof node.type === 'function') {
      const component = node.type;
      begin(component, node.props?.key);
      const rendered = component(node.props ?? {});
      flush();
      return expand(rendered);
    }
    const children = node.props?.children;
    if (children !== undefined) {
      const expanded = expand(children);
      if (expanded !== children) return { ...node, props: { ...node.props, children: expanded } };
    }
    return node;
  };
  const settle = () => new Promise((resolveTick) => { setTimeout(resolveTick, 0); });
  // ① 先以非页面视图渲染同一实例（宿主列表/摘要位），再切页面视图。
  const summary = expand({ type: Card, props: { view: 'summary', t } });
  assert.equal(summary, 'title|', '非页面视图只回设置区标题');
  let tree = expand({ type: Card, props: { view: 'page', t } });
  const entryButton = () => findNode(tree, (node) => node.type === 'button'
    && node.props.id === 'plugin-config-boundPresets-entry');
  assert.equal(entryButton()?.props['aria-expanded'], 'false', '切到页面视图：入口默认收起、可点');
  entryButton().props.onClick();
  tree = expand({ type: Card, props: { view: 'page', t } });
  assert.equal(entryButton().props['aria-expanded'], 'true', '入口点开后保持展开（修前红：随即收起）');
  await settle();
  tree = expand({ type: Card, props: { view: 'page', t } });
  const checkboxOf = (presetId) => findNode(tree, (node) => node.type === 'input' && node.props.type === 'checkbox'
    && node.props.id === `plugin-config-boundPresets-${presetId}`);
  assert.ok(checkboxOf('team-flow') !== undefined, '目录就绪后列表条目在场、可勾选');
  assert.equal(entryButton().props['aria-expanded'], 'true', '目录就绪重渲染后入口仍展开');
  checkboxOf('team-flow').props.onChange({ target: { checked: true } });
  tree = expand({ type: Card, props: { view: 'page', t } });
  assert.equal(checkboxOf('team-flow').props.checked, true, '勾选草稿落地（未保存，不冒充生效）');
  assert.equal(entryButton().props['aria-expanded'], 'true', '勾选重渲染后入口仍展开');
  // ② 再切一次非页面视图再切回：开合态与草稿仍在（同一实例、Hook 次序稳定）。
  expand({ type: Card, props: { view: 'summary', t } });
  tree = expand({ type: Card, props: { view: 'page', t } });
  assert.equal(entryButton().props['aria-expanded'], 'true', '往返非页面视图后入口展开态保持');
  assert.equal(checkboxOf('team-flow').props.checked, true, '勾选草稿保持');
  unmount();
});

test('T23q（UI-PRESET-ERROR-FOCUS-021）：名单坏值时「转到第一个错误」展开预设组与选择入口，并把焦点落到可操作的入口按钮', async () => {
  // 名单字段本身是容器、不可聚焦；只展开组不够——用户还要点开「选择预设」才能
  // 取消非法项。修前焦点落在 plugin-config-boundPresets 容器上，focus() 无效果。
  const badList = ['dsh-async', 'dsh-async'];
  const rig = await makeBadConfigRig({
    current: { user: { boundPresets: badList }, overrides: { boundPresets: badList } }
  });
  const previousDocument = globalThis.document;
  const focused = [];
  try {
    let tree = rig.render();
    assert.equal(rig.nodeById(tree, 'plugin-config-boundPresets-entry').props['aria-expanded'], 'false',
      '前置：选择入口默认收起');
    tree = rig.setGroupOpen(tree, 'presets', false);
    assert.equal(rig.nodeById(tree, 'plugin-config-boundPresets-entry'), undefined,
      '前置：预设组收起后入口不在 DOM');
    assert.ok(rig.blockedLinesOf(tree).some((line) => line.includes(rig.t('boundPresets'))),
      '前置：名单坏值进入阻止清单');
    globalThis.document = {
      getElementById(id) {
        focused.push(id);
        return { focus() {}, scrollIntoView() {} };
      }
    };
    rig.buttonByLabel(tree, rig.t('saveArea.goToFirstError')).props.onClick();
    tree = rig.render();
    assert.equal(rig.groupToggleOf(tree, 'presets').props['aria-expanded'], 'true',
      '定位展开预设组');
    assert.equal(rig.nodeById(tree, 'plugin-config-boundPresets-entry').props['aria-expanded'], 'true',
      '定位同时展开「选择预设」入口');
    assert.ok(rig.nodeById(tree, 'plugin-config-boundPresets-list') !== undefined, '目录区在场、可直接操作');
    await new Promise((resolveTick) => { setTimeout(resolveTick, 10); });
    assert.deepEqual(focused, ['plugin-config-boundPresets-entry'],
      '焦点落在入口按钮上，而不是不可聚焦的名单容器');
  } finally {
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
    rig.dispose();
  }
});

test('T24（VIS-INPUT-01/VIS-BADGE-01/VIS-ACTION-TIER-01，设计 §8.2.5）：待答面板两档字号、命中区档位与徽标几何', async () => {
  // 布局级判据：从样式表原文解析可计算尺寸（两档字号、命中区档位、槽宽、
  // 面板避让公式）。这不替代真机渲染测量——真实浏览器合成、触屏命中与
  // 非 Windows 布局的结论由视觉验收另行安排（设计 §8.2.5 末段）。
  const { makePrimitivesDouble } = await import('./_primitives-double.mjs');
  const reactStub = {
    createElement: () => undefined, useState: () => [undefined, () => {}],
    useEffect: () => {}, useRef: (v) => ({ current: v })
  };
  const double = makePrimitivesDouble(reactStub);
  let loaded;
  new Function('window', readFileSync(resolve(ROOT, 'client.js'), 'utf8'))(
    { __ModuleLoader__: { load: (spec) => { loaded = spec; } } });
  const product = loaded.factory((name) => (name === 'react' ? reactStub : double));
  const css = product.ASK_CSS;
  assert.ok(typeof css === 'string' && css.length > 0, 'ASK_CSS 必须导出（浏览器外可判的样式原文）');

  // ── 分区解析（设计 §8.2.5）：先切 @media 块、条件串原样保留，块内块外
  // 各自成表——扁平全文匹配会被「后写覆盖」把媒体块降档吞进基础档读数，
  // 分区才能分别断言两档。规则按「选择器清单＋声明表」解析；选择器匹配按
  // 子串进行（复合选择器与逗号清单同样命中），不得收窄成精确全串匹配。
  const segments = [];
  {
    let cursor = 0;
    for (;;) {
      const at = css.indexOf('@media', cursor);
      if (at === -1) {
        segments.push({ media: null, start: cursor, end: css.length });
        break;
      }
      const open = css.indexOf('{', at);
      const condition = css.slice(at + '@media'.length, open).trim();
      let depth = 1;
      let end = open + 1;
      while (depth > 0 && end < css.length) {
        if (css[end] === '{') depth += 1;
        else if (css[end] === '}') depth -= 1;
        end += 1;
      }
      segments.push({ media: null, start: cursor, end: at });
      segments.push({ media: condition, start: open + 1, end: end - 1 });
      cursor = end;
    }
  }
  const allRules = [];
  for (const segment of segments) {
    const re = /([^{}]+)\{([^{}]*)\}/g;
    const text = css.slice(segment.start, segment.end);
    let match;
    while ((match = re.exec(text)) !== null) {
      const decls = {};
      for (const decl of match[2].split(';')) {
        const colon = decl.indexOf(':');
        if (colon > 0) decls[decl.slice(0, colon).trim()] = decl.slice(colon + 1).trim();
      }
      allRules.push({ media: segment.media, selector: match[1], decls, index: segment.start + match.index });
    }
  }
  /** 取某选择器（恰为该单选择器的规则）在指定分区（null=媒体块外）的声明表；同名后写覆盖先写。 */
  const rule = (selector, media = null) => {
    const found = {};
    for (const r of allRules) {
      if (r.media !== media || r.selector !== selector) continue;
      Object.assign(found, r.decls);
    }
    return found;
  };
  const px = (value) => Number.parseFloat(value);

  // ① VIS-INPUT-01 两档字号（默认安全档＋细指针可悬停降档）。
  const baseInput = rule('.ats-ask-input', null);
  assert.ok(px(baseInput['font-size']) >= 16,
    `基础档（媒体块外）待答输入字号必须 ≥16px（当前 ${String(baseInput['font-size'])}）——VIS-INPUT-01 默认安全档`);
  // ASK-ACTION-FEEDBACK-01 起 ASK_CSS 恰两个 @media 块、条件串逐字钉死：字号降
  // 档一个、等待图标旋转一个（设计 §3.8）。再多一块即是更宽媒体查询绕开安全
  // 默认档，少一块或条件改动则两档机制或减弱动态效果的处置失效。
  const mediaSegments = segments.filter((s) => s.media !== null);
  assert.deepEqual(mediaSegments.map((s) => s.media),
    ['(pointer:fine) and (hover:hover)', '(prefers-reduced-motion:no-preference)'],
    'ASK_CSS 恰两个 @media 块且条件串逐字不变（字号降档在前、等待图标旋转在后）');
  const mediaInput = rule('.ats-ask-input', mediaSegments[0].media);
  assert.equal(mediaInput['font-size'], '13px',
    `降档分区（媒体块内）待答输入字号必须 =13px（当前 ${String(mediaInput['font-size'])}）`);
  // 媒体块位置断言：分区解析不查先后，另设断言——媒体块须晚于块外基础规则，
  // 置于其前则浏览器层叠不生效、运行时降档失效而静态断言仍绿。
  const mediaInputRule = allRules.find((r) => r.media !== null && r.selector === '.ats-ask-input');
  const baseInputRule = allRules.find((r) => r.media === null && r.selector === '.ats-ask-input');
  assert.ok(mediaInputRule !== undefined && baseInputRule !== undefined
    && mediaInputRule.index > baseInputRule.index,
    '媒体块在样式表中的位置必须晚于块外基础 .ats-ask-input 规则（层叠生效前提）');
  // 防绕档：两区之外不得再有作用于该输入的任何 font-size 声明——扫描范围
  // 含复合选择器（如 .ats-ask-custom .ats-ask-input，特异性更高会压过两档）；
  // 逗号清单拆分后按子串判断。
  const touchesInput = (selectorList) => selectorList.split(',')
    .some((item) => item.includes('.ats-ask-input'));
  const extra = allRules.filter((r) => touchesInput(r.selector)
    && Object.prototype.hasOwnProperty.call(r.decls, 'font-size')
    && !(r.media === null && r.selector === '.ats-ask-input')
    && !(r.media === mediaSegments[0].media && r.selector === '.ats-ask-input'));
  assert.equal(extra.length, 0,
    `除基础档与降档两处外不得再有待答输入的 font-size 声明（发现：${extra.map((r) => `${r.selector}@${r.media ?? '无媒体块'}`).join('；')}）`);

  // ② 24px 辅助档（不同排、不同档的辅助按钮维持 24；徽标与「不答」分别归
  //    ④/③ 专属档，不在本组）。
  for (const selector of ['.ats-ask-opt', '.ats-ask-optctl', '.ats-ask-extend', '.ats-ask-jump',
    '.ats-ask-dismiss']) {
    const box = rule(selector);
    assert.ok(Number.isFinite(px(box['min-height'])) && px(box['min-height']) >= 24,
      `${selector} 必须显式 min-height ≥24px（24px 辅助档）`);
    assert.equal(box['box-sizing'], 'border-box', `${selector} 命中区按外框计（border-box）`);
  }

  // ③ 44px 操作档：提交与不答同排同高——min-height 数值相等且 ≥44（不以缩
  //    小提交点击区换取外观一致，同档抬升；issues.md ASK-ACTION-SIZE 边界）。
  const submit = rule('.ats-ask-submit');
  const skip = rule('.ats-ask-skip');
  assert.ok(px(submit['min-height']) >= 44, '提交必须 min-height ≥44px（44px 操作档）');
  assert.equal(submit['box-sizing'], 'border-box', '提交 44px 量的是外框高度（border-box）');
  assert.ok(px(skip['min-height']) >= 44, '不答必须 min-height ≥44px（44px 操作档）');
  assert.equal(skip['box-sizing'], 'border-box', '不答 44px 量的是外框高度（border-box）');
  assert.equal(submit['min-height'], skip['min-height'], '提交与不答必须同档同高（min-height 数值相等）');

  // ④ 徽标（VIS-BADGE-01 宿主化形态）：固定 50px 盒（≤52px 窄列）、28px 与
  //    底栏同排等高、无边框、内联组居中；计数泡内联含于盒内（无绝对定位）。
  const badge = rule('.ats-ask-badge');
  assert.ok(badge.width !== undefined && px(badge.width) <= 52,
    `徽标盒宽必须为固定值 ≤52px（当前 ${String(badge.width)}）——超出即窄列内裁切`);
  assert.ok(px(badge['min-height']) >= 28, '徽标同排等高 min-height ≥28px（含计数泡在内的整钮即点击区）');
  assert.equal(badge.border, 'none', '徽标无外框（宿主底栏控件视觉语言）');
  assert.equal(badge['justify-content'], 'center', '内联组在固定盒内居中（防图标偏左回归——该形态可过其余断言与真机判据 A）');
  assert.equal(badge.padding, '0', '徽标盒内边距为 0（固定盒宽度语义）');
  assert.ok(Number.isFinite(px(badge.gap)) && px(badge.gap) === 3, '图标与计数泡间距 3px（999 组宽 ≤50 的验算前提）');
  const count = rule('.ats-ask-count');
  for (const absent of ['position', 'top', 'right', 'left', 'bottom']) {
    assert.equal(count[absent], undefined, `计数泡不得再有 ${absent} 声明（内联形态，防绝对定位回归）`);
  }
  assert.equal(count['font-size'], '12px', '计数数字 12px（与侧栏文字同级可辨）');
  assert.ok(px(count['min-width']) >= 18, '计数泡 min-width ≥18px');
  assert.equal(count.padding, '0 3px', '计数泡内边距 0 3px（999 组宽 ≤50 的验算前提）');
  assert.equal(rule('.ats-ask-badge svg').width, '16px', '徽标图标 16px');

  // ④′ 三行可见锚（VIS-INPUT-01）：自定义输入 min-height 以 em 计且 ≥5.5em
  //    （实现 6em：13px 档 78−13=65 ≥ 3×19.5=58.5、16px 档 96−13=83 ≥ 72）。
  const customInput = rule('.ats-ask-custom .ats-ask-input');
  const emMatch = String(customInput['min-height']).match(/^([\d.]+)em$/);
  assert.ok(emMatch !== null && Number.parseFloat(emMatch[1]) >= 5.5,
    `自定义输入 min-height 须为 em 单位且 ≥5.5em（当前 ${String(customInput['min-height'])}）`);

  // ⑤ 窄视口（约 360px 宽）面板避让：sidebar 座位宽度公式 min(340px, 100vw − 76px)
  //    + 右锚 16px ⇒ 面板左缘恒 ≥60px，躲开实测约 56px 的侧栏收起列（+4px 净空）。
  //    公式常数与避让边界都断言——改坏公式（如回到固定 340px）这里必红。
  const panel = rule('.ats-ask-panel');
  const sidebar = rule('.ats-ask-panel--sidebar');
  const widthMatch = sidebar.width.match(/^min\(340px,calc\(100vw - (\d+)px\)\)$/);
  assert.ok(widthMatch !== null, `sidebar 座位宽度公式必须是 min(340px, calc(100vw - Npx))（当前：${String(sidebar.width)}）`);
  const reserve = Number(widthMatch[1]);
  assert.equal(px(panel.right), 16, '面板右锚 16px（宽度公式避让的前提）');
  const viewport = 360;
  const panelWidth = Math.min(340, viewport - reserve);
  const leftEdge = viewport - px(panel.right) - panelWidth;
  assert.ok(leftEdge >= 56 + 4,
    `360px 视口下面板左缘必须 ≥60px（当前 ${String(leftEdge)}px）——不得滑进侧栏收起列`);

  // ⑥ 不禁止页面缩放：禁缩放（maximum-scale / user-scalable）不是放大命中区
  //    的替代手段——代码零残留（注释里说明这两词不算，clientCode() 去注释）。
  assert.doesNotMatch(clientCode(), /maximum-scale|user-scalable/,
    '代码不得出现 maximum-scale / user-scalable 限制（VIS-INPUT-01：页面缩放不设限）');

  // ⑦ ASK-ACTION-FEEDBACK-01 布局不变（设计 §3.8 静态层）：等待图标落在三个
  //    按钮现有的起始内边距里、不占流内宽度；没有随 data-waiting 的声明；减弱
  //    动态效果的环境里图标不转。回归时的表现：.ats-ask-wait 选择器不存在、「增加等待
  //    时间」起始内边距为 8 px。实页三阶段量测另行安排，这里是防回归的代理指标。
  //    ASK-FEEDBACK-ACCESS-01：起始内边距改为 20 px——图标右缘 11 px 与文字起点
  //    之间留 9 px（修前 1 px 贴挤）；基线跨阶段一致，等待图标出现不改尺寸。
  for (const [selector, baseline] of [['.ats-ask-submit', '4px 12px 4px 20px'], ['.ats-ask-skip', '4px 12px 4px 20px'],
    ['.ats-ask-extend', '2px 12px']]) {
    const box = rule(selector);
    assert.equal(box.padding, baseline,
      `${selector} 内边距为新基线 ${baseline}（起始 20 px 容纳图标并留间距，其余内边距不变）`);
    assert.equal(box.position, 'relative', `${selector} 相对定位（绝对定位图标的定位基准）`);
  }
  assert.equal(rule('.ats-ask-label')['white-space'], 'nowrap', '标签节点 white-space:nowrap（等待不换行）');
  const waitIcon = rule('.ats-ask-wait', null);
  assert.equal(waitIcon.position, 'absolute', '.ats-ask-wait 绝对定位（不参与流内宽度）');
  assert.equal(px(waitIcon.width), 10, '.ats-ask-wait 宽 10px');
  assert.equal(px(waitIcon.height), 10, '.ats-ask-wait 高 10px');
  assert.equal(px(waitIcon.left), 1, '.ats-ask-wait 距按钮内缘 1px');
  assert.equal(waitIcon.animation, undefined, '媒体块外 .ats-ask-wait 没有 animation（减弱动态效果时静止）');
  const motionRules = allRules.filter((r) => r.selector.split(',').some((item) => item.trim() === '.ats-ask-wait')
    && Object.prototype.hasOwnProperty.call(r.decls, 'animation'));
  assert.equal(motionRules.length, 1, '旋转声明只有一处');
  assert.equal(motionRules[0].media, '(prefers-reduced-motion:no-preference)',
    '旋转只在未要求减弱动态效果的媒体块内');
  const waitingRules = allRules.filter((r) => r.selector.includes('data-waiting'));
  assert.equal(waitingRules.length, 0,
    '不存在随 data-waiting 的声明（静默、等待、提示三阶段之间按钮宽度、高度、内边距与标签位置不变）');

  // ⑧ ASK-ACTION-FEEDBACK-01 锁定的两种呈现（设计 §3.5）：在途锁在静默阶段外观
  //    与可用态相同，样式表里没有随 aria-disabled 的声明；「已停止核对」的锁不会
  //    自行解除，按 data-locked='stopped' 降为半透明并显示禁用光标——只改不透明度
  //    与光标，不改尺寸。回归时的表现：没有任何 [data-locked] 规则。实页两主题的可辨
  //    度另行核对，这里是防回归的代理指标。
  const ariaRules = allRules.filter((r) => r.selector.includes('aria-disabled'));
  assert.equal(ariaRules.length, 0, '在途锁不随 aria-disabled 改外观（静默阶段与可用态相同）');
  const stoppedRules = allRules.filter((r) => r.selector.includes('data-locked'));
  const stoppedSelectors = stoppedRules.flatMap((r) => r.selector.split(',').map((item) => item.trim()));
  for (const selector of ['.ats-ask-submit', '.ats-ask-skip']) {
    assert.ok(stoppedSelectors.includes(selector + "[data-locked='stopped']"),
      `${selector} 的已停止核对锁有视觉表达`);
  }
  for (const r of stoppedRules) {
    assert.equal(r.media, null, '锁定表达不在媒体块内');
    assert.deepEqual(Object.keys(r.decls).filter((prop) => !['opacity', 'cursor'].includes(prop)), [],
      '锁定表达只改不透明度与光标，不改布局');
    assert.ok(px(r.decls.opacity) > 0 && px(r.decls.opacity) < 1, '半透明');
    assert.equal(r.decls.cursor, 'not-allowed', '禁用光标');
  }
});

function badges(nodes) {
  return nodes.map((node) => textOf(node).join(''));
}

test('T18c（R24/R25·设计 §5.6）：界面文案对账——5.7.4–5.7.7 逐字夹具（双语）＋拆句复原＋删除键负向锚＋键集白名单', async () => {
  const source = readFileSync(resolve(ROOT, 'client.js'), 'utf8');
  let loaded;
  new Function('window', source)({ __ModuleLoader__: { load: (spec) => { loaded = spec; } } });
  const product = loaded.factory(() => ({
    createElement: () => undefined, useState: () => [undefined, () => {}], useEffect: () => {}
  }));
  const DICT = product.DICTIONARIES;
  const { FIXTURE, DELETED_KEYS, JOINED_CELLS } = await import('./_settings-copy-fixture.mjs');

  // ① 逐字对账：夹具＝需求 5.7.4–5.7.7 表格的逐行转写（一词之差即红；改需求
  //    表必须同步改夹具）。四「—」字段的 hint/help 键在两档词典都不存在——
  //    键集白名单（③）一并钉住缺席。
  for (const [lang, fixture] of [['zh', FIXTURE.zh], ['en', FIXTURE.en]]) {
    for (const [key, value] of Object.entries(fixture)) {
      assert.equal(DICT[lang][key], value, `${lang} 档 ${key} 必须逐字等于需求表转写`);
    }
  }
  // ② 拆句复原：需求表中同格多句（「；」分句）的行，按键序拼接必须复原整格
  //    ——键拆分不得丢句、改句序或把分句符写进句内。
  for (const { lang, keys, sep, cell } of JOINED_CELLS) {
    assert.equal(keys.map((key) => DICT[lang][key]).join(sep ?? ''), cell,
      `${lang} 档 ${keys.join(' + ')} 拼接必须复原需求表整格`);
  }
  // ③ 键集白名单（两向）：词典键恰为夹具键集——表外私货键红、漏行键红
  //    （zh/en 键集互相相等由 T21 守；这里守「夹具＝需求表全集」）。
  assert.deepEqual(Object.keys(DICT.zh).sort(), Object.keys(FIXTURE.zh).sort(),
    'zh 词典键集必须恰等于夹具键集（需求表外新增键必须先入夹具）');
  assert.deepEqual(Object.keys(DICT.en).sort(), Object.keys(FIXTURE.en).sort(),
    'en 词典键集必须恰等于夹具键集');
  // ④ 删除键负向锚（设计 §5.6 删除类）：旧词典键零残留——含四「—」字段的
  //    hint/help 旧长文与 ask 面板旧失败族（键差由映射表吸收，见
  //    ASK_ANSWER_REJECTION_KEYS）。
  for (const key of DELETED_KEYS) {
    assert.ok(!(key in DICT.zh) && !(key in DICT.en),
      `设计 §5.6 删除类键 ${key} 不得残留于任一语言档`);
  }
  // ⑤b 降级说明的渲染入口（READOUT-01）：三句 5.7.4 原文在实现里各有引用点。
  //    修前它们是死键（词典定义之外零引用）——只测词典逐字不够，必须钉住有人渲染。
  const renderCode = stripComments(source);
  for (const key of ['degraded.startup', 'degraded.startupReadonly', 'degraded.runtimeRejected']) {
    assert.ok(renderCode.includes(`t("${key}")`),
      `降级说明键 ${key} 必须被渲染入口引用（修前是死键）`);
  }

  // ⑤ 术语不回潮锚：词典里不得再出现旧术语措辞（换血后由新键承接语义）。
  const zhAll = Object.values(DICT.zh).join('\n');
  // 需求 5.7.5 第 731 行的 en 原文本身含「first-wait request」——旧术语锚只覆盖
  // 该组帮助以外的键（批准原文优先于旧措辞禁令，不为了过锚改写需求原文）。
  const enAll = Object.entries(DICT.en)
    .filter(([key]) => !key.startsWith('groupHelp.budget.'))
    .map(([, value]) => value).join('\n');
  for (const stale of ['让出', '预算字段', '首等', 'job id', 'yield_ms']) {
    assert.ok(!zhAll.includes(stale), `zh 词典不得残留旧术语「${stale}」`);
  }
  for (const stale of ['job id', 'yield_ms', 'first-wait', 'Overridden', 'Effective:']) {
    assert.ok(!enAll.includes(stale), `en 词典不得残留旧术语「${stale}」`);
  }
  // ⑥ 模型侧术语锚（lib/text.js 不参与界面文案改动，只钉界面/模型两侧不串档）：
  //    模型侧 zh 的「作业编号」在场（服务端仍用），界面侧同词在场（hint 用）。
  const { TEXT } = await import('../lib/text.js');
  const zhModel = Object.values(TEXT.zh ?? {}).join('\n');
  assert.ok(zhModel.includes('作业编号') || Object.keys(TEXT).length === 0,
    '模型侧 zh 文案统一术语「作业编号」在场（lib/text.js 不在界面文案改动范围内）');
  // ⑦ 帮助不显示配置键（UI-HELP-EMPTY-01，需求 5.6／5.7）：help.*／hint.*／
  //    groupHelp.* 的正文里不得出现任何字段键名——键名只留在手动配置参考；
  //    空帮助的问号由 resolveCopy 缺键回退承担（渲染入口 `help === undefined`
  //    即不出按钮，见 FieldShell）。两语同判。字段键名取 camelCase 形态的词典
  //    顶层键（排除 save／reset 等普通按钮词）。
  const fieldKeys = Object.keys(DICT.zh).filter((key) => !key.includes('.') && /[a-z][A-Z]/.test(key));
  for (const lang of ['zh', 'en']) {
    for (const [key, text] of Object.entries(DICT[lang])) {
      if (!/^(help|hint|groupHelp)\./.test(key)) continue;
      for (const fieldKey of fieldKeys) {
        assert.ok(!String(text).includes(fieldKey),
          `${lang} 帮助文案 ${key} 不得出现字段键名「${fieldKey}」（修前红：问号里只显示配置键）`);
      }
    }
  }
});

test('T18c-g（目标继续文案）：开关标签、常驻说明、已知限制与授权未知行按需求 5.7.4／5.7.5 逐字', async () => {
  // 旧版「本版不提供插件工具、请使用 DSH 目标栏」变体已撤：设置页说明必须与
  // 已批准原文一致，且已知限制紧跟常驻说明显示（需求 5.7.5 的 agentManageGoal
  // 两行；授权未知行按 5.7.4）。逐字由 T18c 夹具钉，这里钉两段结构与旧变体缺席。
  const source = readFileSync(resolve(ROOT, 'client.js'), 'utf8');
  let loaded;
  new Function('window', source)({ __ModuleLoader__: { load: (spec) => { loaded = spec; } } });
  const DICT = loaded.factory(() => ({
    createElement: () => undefined, useState: () => [undefined, () => {}], useEffect: () => {}
  })).DICTIONARIES;
  assert.equal(DICT.zh.agentManageGoal, '允许 Agent 继续已暂停的目标', 'zh 标签逐字');
  assert.equal(DICT.en.agentManageGoal, 'Let the agent resume a paused goal', 'en 标签逐字');
  const zh = DICT.zh['hint.agentManageGoal'];
  const en = DICT.en['hint.agentManageGoal'];
  assert.equal(zh, '这个功能默认关闭。打开后，Agent 可以在原来的会话里接着做已经暂停的目标，不用再请用户确认。内置预设和自建预设都按同一规则适用。例如，在自建预设的会话里暂停目标后，回到该会话即可让 Agent 继续；其他会话里的目标不会被这次继续带到。模型套餐额度和 DSH 目标的轮次是两回事：套餐额度用完可能让 Agent 停止运行，目标轮次由 DSH 自己的限制决定；打开开关或继续目标都不会增加轮次，也不会恢复套餐额度。打开开关不会自动启动任务，已经用掉的轮次也不会清零。Agent 不能用这个功能继续被 DSH 标为「受阻」的目标。\n\n已知限制：即使是用户手动暂停的，开启这个功能后 Agent 也能继续。',
    'zh 常驻说明＋已知限制两段逐字');
  assert.equal(en, 'This feature is off by default. When enabled, the agent can resume a paused goal in the original session without asking for confirmation again. The same rule applies to built-in and custom presets. For example, after pausing a goal in a session that uses a custom preset, returning to that session lets the agent resume it; goals in other sessions are not resumed by that action. A model plan quota and a DSH goal’s rounds are different things: running out of quota may stop the agent, while the goal’s rounds follow DSH’s own limits. Turning this on or resuming a goal adds no rounds and restores no quota. Turning it on doesn’t start work or reset the rounds already used. The agent can’t use this feature to resume a goal that DSH marks as blocked.\n\nKnown limitation: With this feature on, the agent can resume a goal even if you paused it yourself.',
    'en 常驻说明＋已知限制两段逐字');
  // GOAL-HELP-FOLLOWUP：两条常驻说明各自补的事实必须在场——自建预设与不同
  // 会话的适用范围、模型套餐额度与 DSH 目标轮次的区别（需求 §3.5）。
  assert.match(zh, /内置预设和自建预设都按同一规则适用。例如，在自建预设的会话里暂停目标后，回到该会话即可让 Agent 继续；其他会话里的目标不会被这次继续带到/,
    'zh：自建预设与不同会话适用范围在场（带示例）');
  assert.match(zh, /模型套餐额度和 DSH 目标的轮次是两回事[\s\S]*都不会增加轮次，也不会恢复套餐额度/,
    'zh：套餐额度与目标轮次分开说明');
  assert.match(en, /built-in and custom presets\. For example, after pausing a goal in a session that uses a custom preset, returning to that session lets the agent resume it; goals in other sessions are not resumed by that action/,
    'en：自建预设与不同会话适用范围在场（带示例）');
  assert.match(en, /model plan quota and a DSH goal’s rounds are different things[\s\S]*adds no rounds and restores no quota/,
    'en：套餐额度与目标轮次分开说明');
  assert.equal(DICT.zh['goal.authorizationUnknown'], '暂时无法确认目标继续设置。现在准备的模型请求不能使用本插件继续目标。DSH 原有权限不变。',
    'zh 授权无法确认行逐字');
  assert.equal(DICT.en['goal.authorizationUnknown'], 'The goal continuation setting couldn’t be verified. Model requests prepared now can’t use this plugin to resume a goal. Existing DSH permissions are unchanged.',
    'en 授权无法确认行逐字');
  assert.ok(!/本版不提供|不会启用它|请使用 DSH 的目标栏/.test(zh), 'zh 不残留旧停供文案');
  assert.ok(!/doesn’t offer the plugin|won’t make it available|goal bar/.test(en), 'en 不残留旧停供文案');
});

test('T18d（ASK-ONE-PLACEHOLDER）：zh 单数计数变体恰 1 题时不渲染字面 {题数} 占位符', async () => {
  // 词典侧按锁定原文逐字入表（T18c 夹具钉住 zh ask.countOne 含 {题数} 占位——
  // en 档单复数变体无占位），占位替换只发生在使用点。恰 1 题时 zh 若漏 .replace
  // 会把「{题数} 题待答」整串渲染给用户（盲审 D2：三处使用点曾全部漏替换）。
  // 渲染侧用记录型 React 替身驱动真实 AskList（useSyncExternalStore 直读快照），
  // 静态侧钉使用点形状——两层合起来既测行为也防挪位后静默回退。
  const { makePrimitivesDouble } = await import('./_primitives-double.mjs');
  const made = [];
  const reactRecord = {
    createElement: (type, props, ...children) => {
      const element = { type, props: props ?? {}, children };
      made.push(element);
      return element;
    },
    useState: () => [undefined, () => {}], useEffect: () => {}, useRef: (v) => ({ current: v }),
    useSyncExternalStore: (_subscribe, getSnapshot) => getSnapshot()
  };
  const double = makePrimitivesDouble(reactRecord);
  let loaded;
  new Function('window', readFileSync(resolve(ROOT, 'client.js'), 'utf8'))(
    { __ModuleLoader__: { load: (spec) => { loaded = spec; } } });
  const product = loaded.factory((name) => (name === 'react' ? reactRecord : double));

  const renderAskList = (state) => {
    made.length = 0;
    const ask = { store: { subscribe() {}, getSnapshot: () => state }, actions: {}, locale: undefined };
    product.AskList({ ask });
    const title = made.find((node) => node.props.className === 'ats-ask-title');
    assert.ok(title !== undefined, '面板标题元素必须在场');
    return title;
  };
  const oneItem = [{ batchId: 'b1', questionId: 'q1', sessionId: 'session-aaa111', question: 'q' }];

  // ① zh 档、恰 1 题（读取成功）：标题与 aria-label 都是「待答问题 · 1 题待答」，
  //    不得含字面 {题数}。lastConfirmedCount 非 null 才走当前计数分支。
  const zhOne = renderAskList({
    uiLang: 'zh', items: oneItem, lastConfirmedCount: 1, callFailed: null,
    undelivered: [], unconfirmed: [], lostAnswers: []
  });
  assert.equal(zhOne.children[0], '待答问题 · 1 题待答',
    'zh 恰 1 题的可见标题必须把 {题数} 替换成 1（不得渲染字面占位符）');
  assert.equal(zhOne.props['aria-label'], '待答问题 · 1 题待答',
    '标题 aria-label 与可见文本同源同值');

  // ② zh 档、读取失败但上次证实恰 1 题：lastRefreshCountOne 单数变体同样替换。
  const zhLastOne = renderAskList({
    uiLang: 'zh', items: oneItem, lastConfirmedCount: 1, callFailed: 'state',
    undelivered: [], unconfirmed: [], lostAnswers: []
  });
  assert.equal(zhLastOne.children[0], '待答问题 · 上次刷新时有 1 题待答。',
    'zh 读取失败＋上次恰 1 题必须渲染「上次刷新时有 1 题待答。」');

  // ③ zh 档、多题对照：count 变体照常替换（既有行为不回归）。
  const zhMany = renderAskList({
    uiLang: 'zh', items: [
      { batchId: 'b1', questionId: 'q1', sessionId: 'session-aaa111', question: 'q' },
      { batchId: 'b2', questionId: 'q2', sessionId: 'session-aaa111', question: 'q' }
    ], lastConfirmedCount: 2, callFailed: null,
    undelivered: [], unconfirmed: [], lostAnswers: []
  });
  assert.equal(zhMany.children[0], '待答问题 · 2 题待答', 'zh 多题计数照常替换');

  // ④ en 档、恰 1 题：单数变体无占位（replace 为 no-op），值原样。
  const enOne = renderAskList({
    uiLang: 'en', items: oneItem, lastConfirmedCount: 1, callFailed: null,
    undelivered: [], unconfirmed: [], lostAnswers: []
  });
  assert.equal(enOne.children[0], 'Pending questions · 1 question pending',
    'en 单数变体原样渲染（无占位符）');

  // ⑤ 静态使用点锚：三处单数使用点都必须带 .replace("{题数}", "1")——
  //    countOne 两处（面板标题＋徽标 aria）＋lastRefreshCountOne 一处；裸调用
  //    （不接 replace）零残留。
  const code = clientCode();
  const withReplace = code.match(/t\("ask\.(?:countOne|lastRefreshCountOne)"\)\.replace\("\{题数\}", "1"\)/g) ?? [];
  assert.equal(withReplace.length, 3, '单数变体的三处使用点必须各带 {题数}→"1" 替换（面板标题两键＋徽标 aria）');
  const bare = code.match(/t\("ask\.(?:countOne|lastRefreshCountOne)"\)(?!\.replace)/g) ?? [];
  assert.equal(bare.length, 0, '单数变体不得有不带替换的裸调用（zh 恰 1 题会渲染字面占位符）');
});
test('T22（R25）：改语言后刷新必须整段换文案——正文、尾部摘要与每个参数说明一起换', async (t) => {
  // 描述刷新是"整段重建"（不就地改数字），语言与数字走同一条路。
  // 这条钉两件事：①换语言真的换的是**整段**（只换数字不算）；②换语言不会把"数字跟着设置走"
  // 弄丢——zh 档下的区间同样必须更新。宿主侧判据见 `verify/probe-lang-independence.mjs`。
  const hostIndex = await loadOfflineSafe('../lib/index.js');
  if (hostIndex === undefined) { t.skip(HOST_SKIP_REASON); return; }
  const { createRunTool } = await import('../lib/jobs.js');
  const { refreshToolDescriptions } = hostIndex;
  let current = {
    toolName: 'async_run',
    uiLang: 'auto',
    agentLang: 'en',
    defaultYieldMs: 20000,
    minYieldMs: 20000,
    maxYieldMs: 600000,
    defaultWaitMs: 30000,
    minWaitMs: 20000,
    maxWaitMs: 600000,
    maxResultChars: 12000,
    jobKind: 'async-command',
    pollIntervalMs: 500
  };
  const view = new Proxy({}, { get: (_target, key) => current[key] });
  const ctx = { logger: { info() {}, warn() {}, debug() {} }, get: () => undefined };
  const tool = createRunTool(ctx, view);
  const CJK = /[\u4e00-\u9fff]/;
  const paramText = () => String(tool.parameters.properties.yield_ms.description);

  const enDescription = tool.description;
  assert.doesNotMatch(enDescription, CJK, 'en 档正文不许有 CJK');
  assert.doesNotMatch(paramText(), CJK, 'en 档参数说明不许有 CJK');

  current = { ...current, agentLang: 'zh' };
  refreshToolDescriptions(tool, view);
  assert.notEqual(tool.description, enDescription, '刷新必须换掉整段文案（只换数字不算换语言）');
  assert.match(tool.description, CJK, 'zh 档正文必须含中文');
  assert.match(paramText(), CJK, 'zh 档参数说明必须一起换（参数集合不能留在英文）');

  // 数字链不能因为换语言断掉：zh 档下正文与参数说明的区间都要跟着快照更新。
  current = { ...current, maxYieldMs: 120000 };
  refreshToolDescriptions(tool, view);
  assert.match(tool.description, /20000–120000 ms/, 'zh 档正文里的让出区间仍要跟着设置更新');
  assert.match(paramText(), /20000-120000/, 'zh 档参数说明里的区间仍要跟着设置更新');

  // 展示侧开关与模型侧无关：改 `uiLang` 不得动描述（互不牵连的单元侧最小证据）。
  const zhDescription = tool.description;
  current = { ...current, uiLang: 'en' };
  refreshToolDescriptions(tool, view);
  assert.equal(tool.description, zhDescription, '改 uiLang 不得影响模型侧描述');
});

test('T19（R21/R24/R25）：字段表单一来源——FIELDS 与 lib/config.js 键集相等＋七组结构', async () => {
  // 钉"字段集合"的**单一来源**：界面判据拿 `BUDGET_FIELD_KEYS` + `LANG_FIELD_KEYS` 去核对页面
  // （`judgeConfigForm` 的字段身份那一条），而页面渲染哪些字段、哪几个带读数由 `client.js` 的
  // `FIELDS` 决定。两侧漂移时，"字段缺项 / 读数挂错字段"永远抓不到——判据会与被测实现一起错。
  // 设计 §5.6：顺序不再与 lib 七组拼接对账（页面顺序由七组结构定义），改为**键集相等**。
  const { MS_FIELD_KEYS, BUDGET_FIELD_KEYS, LANG_FIELD_KEYS, FLAG_FIELD_KEYS, DISPLAY_FIELD_KEYS, ASK_FIELD_KEYS, PRESET_FIELD_KEYS, GOAL_FIELD_KEYS } = await import('../lib/config.js');
  let loaded;
  new Function('window', clientCode())({ __ModuleLoader__: { load: (spec) => { loaded = spec; } } });
  const product = loaded.factory(() => ({ createElement: () => undefined, useState: () => [undefined, () => {}], useEffect: () => {} }));

  const libKeys = [...BUDGET_FIELD_KEYS, ...LANG_FIELD_KEYS, ...FLAG_FIELD_KEYS, ...DISPLAY_FIELD_KEYS, ...ASK_FIELD_KEYS, ...PRESET_FIELD_KEYS, ...GOAL_FIELD_KEYS];
  assert.deepEqual(product.FIELDS.map((field) => field.key).sort(), libKeys.slice().sort(),
    'client.js 的字段键集必须与 lib/config.js 七组键的并集相等（21 项，无缺无多）');
  assert.equal(product.FIELDS.length, 21, '字段恰 21 项（七组结构的全部可编辑字段）');
  assert.equal(new Set(product.FIELDS.map((field) => field.key)).size, 21, '字段键不得重复');
  assert.deepEqual(product.LANG_KEYS, [...LANG_FIELD_KEYS], 'client.js 的语言键表必须与 LANG_FIELD_KEYS 一致');

  // 七组结构（设计 §5.3）：组序＝分组标题行顺序；组成员无缺无重；默认开合四开三收；
  // 待答子组「等待与加时」默认收起；组级展开帮助只设在五个组、目标继续与语言组不设（§5.6）。
  const groups = product.GROUPS;
  assert.deepEqual(groups.map((group) => group.id),
    ['presets', 'ask', 'budget', 'agentContent', 'goalContinuation', 'advanced', 'lang'],
    '七组组序：适用预设 → 待答问题 → 命令与等待 → 发送给 Agent 的内容 → 目标继续 → 高级设置 → 语言');
  const groupKeys = groups.flatMap((group) => group.fields.concat(group.subgroup ? group.subgroup.fields : []));
  assert.deepEqual(groupKeys.slice().sort(), libKeys.slice().sort(), '七组成员＝全部 21 字段，无缺无重');
  assert.deepEqual(product.GROUPS.find((group) => group.id === 'ask').subgroup.fields,
    ['askTimeoutMs', 'askExtendMs'], '待答子组「等待与加时」＝askTimeoutMs + askExtendMs');
  assert.deepEqual(product.GROUPS.find((group) => group.id === 'goalContinuation').fields,
    ['agentManageGoal'], '目标继续组＝agentManageGoal 单字段（需求 §3.5/5.5）');
  assert.deepEqual(groups.map((group) => group.open), [true, true, false, false, true, false, true],
    '默认开合：适用预设/待答问题/目标继续/语言展开，命令与等待/发送给 Agent 的内容/高级设置收起');
  assert.equal(product.GROUPS.find((group) => group.id === 'ask').subgroup.open, false, '待答子组默认收起');
  assert.deepEqual(Object.keys(product.GROUP_HELP_KEYS).sort(),
    ['advanced', 'agentContent', 'ask', 'budget', 'presets'],
    '组级展开帮助只设在五个组（目标继续与语言组不设，设计 §5.6）');

  const declared = [...clientCode().matchAll(/key: "([A-Za-z]+)", label: "[A-Za-z]+", ms: true/g)]
    .map((m) => m[1]);
  assert.deepEqual(declared.slice().sort(), [...MS_FIELD_KEYS].sort(),
    'client.js 里 `ms: true` 的字段必须与 MS_FIELD_KEYS 键集一致（呈现顺序由七组结构定义）');
  assert.ok(MS_FIELD_KEYS.length > 0 && MS_FIELD_KEYS.length < BUDGET_FIELD_KEYS.length,
    '毫秒字段必须是非空真子集：等于全集时"读数挂错字段"这条判据恒真');
});

test('T21（R25）：展示范围语言开关——auto 跟随宿主、zh/en 用本包词典、缺键回退宿主', () => {
  let loaded;
  new Function('window', clientCode())({ __ModuleLoader__: { load: (spec) => { loaded = spec; } } });
  const product = loaded.factory(() => ({ createElement: () => undefined, useState: () => [undefined, () => {}], useEffect: () => {} }));

  // 宿主翻译函数充当"auto"档与缺键回退：真机上它就是槽位传进来的 `props.t`。
  const host = (key) => `host:${key}`;
  assert.equal(product.makeTranslator('auto', host)('save'), 'host:save', 'auto 档必须用宿主 locale');
  assert.equal(product.makeTranslator('zh', host)('save'), '保存', 'zh 档必须用本包中文词典');
  assert.equal(product.makeTranslator('en', host)('save'), 'Save', 'en 档必须用本包英文词典');
  assert.equal(product.makeTranslator('zh', host)('不存在的键'), 'host:不存在的键',
    '缺键必须回退宿主 t（漏加词条不该渲染成空白）');

  // 两个开关各自的取值范围：选项集就是契约（写错一个值 → 宿主 fail-fast，见 lib/config.js）。
  const byKey = Object.fromEntries(product.FIELDS.map((field) => [field.key, field]));
  assert.deepEqual(byKey.uiLang.options, ['auto', 'zh', 'en'], 'uiLang 的选项集');
  assert.deepEqual(byKey.agentLang.options, ['en', 'zh'], 'agentLang 的选项集（模型侧只有两档）');

  // 生效值的判定：用户层优先，其次实时值，未知值当 auto（不把脏值当语言用）。
  // 生产形态是 describe 的嵌套值层（settings 键下，设计 §5.1）；平铺输入是
  // settingsLayerOf 的防御回退（值层整体缺席的部署形态不抛错），一并钉住。
  assert.equal(product.uiLangOf({ user: { settings: { uiLang: 'en' } }, value: { settings: { uiLang: 'zh' } } }), 'en', '用户层优先（嵌套）');
  assert.equal(product.uiLangOf({ user: { settings: {} }, value: { settings: { uiLang: 'zh' } } }), 'zh', '其次实时解析值（嵌套）');
  assert.equal(product.uiLangOf({ user: { settings: {} }, value: { settings: {} } }), 'auto', '都没有 → auto（嵌套）');
  assert.equal(product.uiLangOf({ user: { settings: { uiLang: 'fr' } }, value: { settings: {} } }), 'auto', '未知取值 → auto（不猜）');
  assert.equal(product.uiLangOf({ user: { uiLang: 'en' }, value: { uiLang: 'zh' } }), 'en', '用户层优先（平铺回退）');
  assert.equal(product.uiLangOf({ user: {}, value: { uiLang: 'zh' } }), 'zh', '其次实时解析值（平铺回退）');
  assert.equal(product.uiLangOf({ user: {}, value: {} }), 'auto', '都没有 → auto（平铺回退）');
  assert.equal(product.uiLangOf({ user: { uiLang: 'fr' }, value: {} }), 'auto', '未知取值 → auto（平铺回退，不猜）');

  // 两档词典的键集必须相等：少一个键就是少一句界面文案（与模型侧表的同一条纪律）。
  assert.deepEqual(Object.keys(product.DICTIONARIES.zh).sort(), Object.keys(product.DICTIONARIES.en).sort(),
    'zh/en 词典键集必须相等');
});

test('T17（R10·复审 Z4）：预算默认值本身也要钉住——改错一个只会静默改变工具行为', async () => {
  // 改错一个默认值的后果是静默的行为改变：默认首次等待、轮询间隔、
  // 输出上限全变了，而"跑一遍测试"什么也不说。
  //
  // 判据取**期望值表**而不是"断言非空"：非空对 `999` 与 `500` 一样成立。
  const { resolveConfig } = await import('../lib/config.js');
  const resolved = resolveConfig({ toolName: 'async_run' });
  const EXPECTED_DEFAULTS = {
    maxResultChars: 12000,
    defaultYieldMs: 20000,
    minYieldMs: 20000,
    maxYieldMs: 600000,
    defaultWaitMs: 30000,
    minWaitMs: 20000,
    maxWaitMs: 600000,
    pollIntervalMs: 500,
    jobKind: 'async-command',
    // async_agent 的子代理后端默认值（加字段必须
    // 同步往期望表加行，不是把字段挪出解析范围消红）。
    subagentProvider: 'spawn',
    // 两个语言字段的出厂默认值（uiLang 跟随宿主；agentLang 英文为默认档）。
    uiLang: 'auto',
    agentLang: 'en',
    // 静默失败防线开关出厂**默认关**——默认值翻成 true 等于未经用户
    // 同意就给所有会话注入纪律段（判据 13 的缺省方向在这里钉死）。
    silentFailureGuard: false,
    // 提问接管四件出厂默认——总开关**默认关**（关时零行为是硬性边界）；
    // 窗口 60000 ms；延长步长 60000 ms；座位 sidebar（需求 §5.2：默认标记位在
    // 「侧边栏底栏徽标」）。默认值翻成 true 等于未经用户同意就劫持提问通道。
    askTakeover: false,
    // 两个展示开关出厂**默认关**（需求 9.3.4）：开启会改变模型上下文的展示面，
    // 默认不注入进度行与命令原文。
    workflowProgressLog: false,
    fullCommandEcho: false,
    askTimeoutMs: 60000,
    askExtendMs: 60000,
    askUiSeat: 'sidebar',
    // 预设绑定名单出厂默认 = 两内置预设（需求 9.4.3：默认即维持现行为——
    // 两内置预设天然在名单内，升级不改行为）。名单是冻结数组，逐项对。
    boundPresets: ['dsh-async', 'dsh-async-create'],
    // 目标继续授权出厂**默认关**（需求 §3.5 零可见硬性边界）：默认值翻成 true
    // 等于未经用户同意就装配 async_goal 工具（判据 13 的缺省方向在此钉死）。
    agentManageGoal: false
  };
  for (const [key, want] of Object.entries(EXPECTED_DEFAULTS)) {
    if (key === 'boundPresets') {
      assert.deepEqual(resolved[key], want, '`boundPresets` 的默认值必须是两内置预设名单');
      continue;
    }
    assert.equal(resolved[key], want,
      `\`${key}\` 的默认值必须是 ${JSON.stringify(want)}——`
      + `改错它不会让任何行为报错，只会静默改变工具行为（复审 Z4：30000→99999 曾全绿逃逸）`);
  }
  assert.deepEqual(Object.keys(EXPECTED_DEFAULTS).sort(), Object.keys(resolved).filter((key) => key !== 'toolName').sort(),
    '期望值表必须覆盖**每一个**预算字段——漏掉一个就等于那个字段的默认值没人守');
});

test('T20（R25）：agentLang 双档——en 零 CJK、zh 换语言、参数集合不变、缺译抛错', async (tc) => {
  // 工具在两档下各构建一次；判据是**行为差异**（构建产物逐项对比），
  // 不是"源码里出现了某个词"。工厂里 jobs、wait、agent
  // 与 descriptions 都是宿主链模块（→ dsh-tools），离线形态缺席即跳过（交给 test:inproc）。
  const jobsModule = await loadOfflineSafe('../lib/jobs.js');
  const waitModule = await loadOfflineSafe('../lib/wait.js');
  const agentModule = await loadOfflineSafe('../lib/agent.js');
  const descriptionsModule = await loadOfflineSafe('../lib/descriptions.js');
  if (
    jobsModule === undefined || waitModule === undefined
    || agentModule === undefined || descriptionsModule === undefined
  ) {
    tc.skip(HOST_SKIP_REASON);
    return;
  }
  const { resolveConfig } = await import('../lib/config.js');
  const { createRunTool } = jobsModule;
  const { createWaitTool } = waitModule;
  const { createAgentTool } = agentModule;
  const { t } = await import('../lib/text.js');
  const { buildToolText } = descriptionsModule;

  const CJK = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;
  const ctx = { shell: { sandboxMode: 'workspace-write' } };
  const factories = {
    async_run: createRunTool,
    async_wait: createWaitTool,
    async_agent: createAgentTool
  };
  const tools = {};
  for (const agentLang of ['en', 'zh']) {
    tools[agentLang] = {};
    for (const [name, factory] of Object.entries(factories)) {
      tools[agentLang][name] = factory(ctx, resolveConfig({ toolName: name, agentLang }));
    }
  }

  for (const [name, tool] of Object.entries(tools.en)) {
    // ① en 档：主描述与全部参数说明零 CJK。
    assert.doesNotMatch(tool.description, CJK, `${name} 的 en 主描述必须零 CJK`);
    for (const [param, spec] of Object.entries(tool.parameters.properties)) {
      assert.doesNotMatch(String(spec.description), CJK, `${name}.${param} 的 en 参数说明必须零 CJK`);
    }
    // ② zh 档：主描述含 CJK 且与 en 不同（语言开关真的换到了描述）。
    const zhTool = tools.zh[name];
    assert.match(zhTool.description, CJK, `${name} 的 zh 主描述必须含中文`);
    assert.notEqual(zhTool.description, tool.description, `${name} 两档主描述必须不同`);
    // ③ 语言只换文案，不改参数集合：两档的参数键集合相同。
    assert.deepEqual(
      Object.keys(zhTool.parameters.properties).sort(),
      Object.keys(tool.parameters.properties).sort(),
      `${name} 两档的参数键集合必须相同（语言不改参数集合）`
    );
  }

  // ④ 未知键必须抛错：静默返回空串会让缺译看不见。
  assert.throws(() => t('zh', 'no.such.key'), /missing text key/,
    't() 对未知键必须抛错——缺译要当场红，不能静默空串');
  // 构建器同样吃这条纪律（未知工具名是同类缺陷）。
  assert.throws(() => buildToolText('not_a_tool', { agentLang: 'en' }), /unknown tool name/);
});

// ---------------------------------------------------------------------------
// 安全/健壮性/异常处理的缺陷防御判据：上界拒绝与
// 卡片层拒绝 + 内联常量对账 + settings 悬空 import 防线。
// ---------------------------------------------------------------------------

test('T7c（R29-d·判据 8）：预算上界越界必须被 resolveConfig 拒绝，且报错带上界数字', async () => {
  const { resolveConfig } = await import('../lib/config.js');
  const base = {
    defaultYieldMs: 5, minYieldMs: 1, maxYieldMs: 10,
    defaultWaitMs: 5, minWaitMs: 1, maxWaitMs: 10, pollIntervalMs: 5
  };
  // 宿主 setTimeout 对 >2^31-1 的定值按 1ms 立即触发——毫秒字段必须挡住
  // 2^31 这个量级。撤掉 .max 咬合 → 本用例整组红。
  const overLimit = [
    ['defaultYieldMs', 2 ** 31],
    ['maxYieldMs', 2 ** 31],
    ['defaultWaitMs', 2 ** 31],
    ['maxWaitMs', 2 ** 31],
    ['pollIntervalMs', 2 ** 31],
    ['maxResultChars', 1000001]
  ];
  for (const [key, value] of overLimit) {
    // 启动坏值恢复（设计 §4.2）之后 `resolveConfig` 的拒绝走判据源：抛错按固定
    // 组序只带**首个非空组**的正文（毫秒字段越 2^31 同时越过链式上界时，先报
    // 跨字段冲突），上界数字住在结构化条目里——`error.issues` 必含该键的
    // `range` 条目，条目正文带上界；不参与链式不等式的 maxResultChars 首组即
    // range，抛错正文本身也带上界。
    assert.throws(
      () => resolveConfig({ ...base, [key]: value }),
      (error) => Array.isArray(error.issues) && error.issues.some((issue) => issue.key === key
        && issue.kind === 'range' && /2147483647|1000000/.test(issue.message))
        && (key !== 'maxResultChars' || /2147483647|1000000/.test(error.message)),
      `${key}=${String(value)} 必须被拒，且报错要带上界数字（range 条目）`
    );
  }
  // 边界内侧必须放行（上界本身合法）。
  assert.doesNotThrow(() => resolveConfig({ ...base, maxWaitMs: 2147483647, pollIntervalMs: 2147483647, defaultWaitMs: 10, minWaitMs: 1 }));
});

test('T23（R29-d·判据 14）：卡片层单字段上界——boundedNumberSpec 走官方 parse 通道拒绝', async () => {
  // 挂法关键：宿主 SettingsForm 的保存禁用**只认** spec.parse 聚合出的
  // `state.invalid`（字段 props 的 invalid 是纯显示层，不回流 shell）。所以单字段
  // 上界必须包在 spec.parse 里返回 undefined——撤掉包裹（改回 settingsNumberField
  // 裸用）→ 下面的 undefined 断言红。
  const { makePrimitivesDouble } = await import('./_primitives-double.mjs');
  const reactStub = { createElement: () => undefined, useState: () => [undefined, () => {}], useEffect: () => {}, useRef: (v) => ({ current: v }) };
  const double = makePrimitivesDouble(reactStub);
  let loaded;
  new Function('window', readFileSync(resolve(ROOT, 'client.js'), 'utf8'))({ __ModuleLoader__: { load: (spec) => { loaded = spec; } } });
  const product = loaded.factory((name) => (name === 'react' ? reactStub : double));

  const spec = Object.fromEntries(product.makeSpecs().map((entry) => [entry.field, entry]));

  // 越上界：parse 返回 undefined（官方非法通道 → plan.invalid → 保存按钮禁用）。
  assert.equal(spec.maxWaitMs.parse('2147483648'), undefined, '2147483648 越上界 → parse undefined');
  assert.equal(spec.pollIntervalMs.parse('2147483648'), undefined, 'pollIntervalMs 同上界');
  assert.equal(spec.maxResultChars.parse('1000001'), undefined, 'maxResultChars 上界 1000000');
  // 上界内侧与既有语义不得被包裹改变。
  assert.deepEqual(spec.maxWaitMs.parse('600000'), { kind: 'set', value: 600000 }, '内侧值照常 set');
  assert.deepEqual(spec.maxWaitMs.parse(' 600000 '), { kind: 'set', value: 600000 }, '两侧空白照常 trim');
  assert.deepEqual(spec.maxWaitMs.parse(''), { kind: 'clear' }, '空草稿照常 clear');
  assert.equal(spec.maxWaitMs.parse('abc'), undefined, '非数字仍非法（官方语义）');
  assert.equal(spec.maxWaitMs.format(600000), '600000', 'format 原样透传');
});

test('T23d（正整数体系）：maxResultChars 非整数草稿 parse 拒绝＋invalidInteger 档＋服务端整数校验', async () => {
  const { makePrimitivesDouble } = await import('./_primitives-double.mjs');
  const reactStub = { createElement: () => undefined, useState: () => [undefined, () => {}], useEffect: () => {}, useRef: (v) => ({ current: v }) };
  const double = makePrimitivesDouble(reactStub);
  let loaded;
  new Function('window', readFileSync(resolve(ROOT, 'client.js'), 'utf8'))({ __ModuleLoader__: { load: (spec) => { loaded = spec; } } });
  const product = loaded.factory((name) => (name === 'react' ? reactStub : double));

  const spec = Object.fromEntries(product.makeSpecs().map((entry) => [entry.field, entry]));

  // ① parse 层：非整数草稿 → undefined（官方非法通道 → 保存禁用）。
  assert.equal(spec.maxResultChars.parse('30000.7'), undefined, 'maxResultChars 小数草稿必须被拒（正整数，需求 §5.2）');
  assert.equal(spec.maxResultChars.parse('0.5'), undefined, '小于 1 的小数同样被拒');
  assert.deepEqual(spec.maxResultChars.parse('30000'), { kind: 'set', value: 30000 }, '整数字面值照常 set');
  assert.deepEqual(spec.maxResultChars.parse('30000.0'), { kind: 'set', value: 30000 }, '整数值的小数写法（.0）数值上是整数，照常 set');
  // ② 整数档只作用于 maxResultChars：毫秒预算字段的小数草稿不受整数档影响
  //    （各自仍走上下界校验；300.5 在 250..600000 内侧 → set）。
  assert.deepEqual(spec.maxWaitMs.parse('300.5'), { kind: 'set', value: 300.5 }, '毫秒字段无整数约束（需求只对 maxResultChars 要求正整数）');

  // ③ 显示层分档：非整数档优先于越界档，文案键 invalidInteger——原因句现由
  //    invalidLabelOf 单点产出（字段行与保存区清单共用，逐字一致）。
  const code = clientCode();
  assert.match(code, /if \(notInteger\) return t\("invalidInteger"\);/,
    '非整数草稿必须给出 invalidInteger 档的原因文案（invalidLabelOf 内）');
  assert.match(code, /INTEGER_FIELDS = \{ maxResultChars: true \}/, '整数字段表只登记 maxResultChars');

  // ④ 词典两档都带 invalidInteger 键（zh/en 键集一致由本文件 T21 的键集相等
  //    断言守，这里守内容）。
  assert.ok(product.DICTIONARIES.zh.invalidInteger.length > 0, 'zh invalidInteger 在场');
  assert.ok(product.DICTIONARIES.en.invalidInteger.length > 0, 'en invalidInteger 在场');
  assert.match(product.DICTIONARIES.zh.invalidInteger, /整数/, 'zh 文案必须说"整数"');

  // ⑤ 服务端第二层：整数性住在判据源（设计 §4.2）——`SETTINGS_CHECK_SOURCE`
  //    内联的 maxResultChars 行第四元为 true（下界 1、上界 1000000 同为内联值），
  //    非整数报 `must be an integer`；武装态 schema 与 resolveConfig 同走这份
  //    判据，运行时对小数 fail-fast。
  const configCode = readFileSync(resolve(ROOT, 'lib/config.js'), 'utf8');
  assert.match(configCode, /const SETTINGS_CHECK_SOURCE = `/, '服务端判据源在场（武装态与 resolveConfig 共用）');
  const { SETTINGS_CHECK_SOURCE, resolveConfig } = await import('../lib/config.js');
  assert.match(SETTINGS_CHECK_SOURCE, /\["maxResultChars",1,1000000,true\]/,
    '判据源的 maxResultChars 行必须登记整数性（第四元 true）并内联上下界');
  assert.match(SETTINGS_CHECK_SOURCE, /must be an integer/, '判据源对非整数给出整数性报错');
  assert.throws(
    () => resolveConfig({ toolName: 'async_run', maxResultChars: 30000.7 }),
    'resolveConfig 必须拒绝小数 maxResultChars（fail-fast，不夹紧）'
  );
  assert.equal(resolveConfig({ toolName: 'async_run', maxResultChars: 12345 }).maxResultChars, 12345, '整数照常通过');
});

test('T23b（R29-d·判据 14）：卡片层跨字段配对——pollIntervalMs 草稿 > maxWaitMs 草稿', async () => {
  const { makePrimitivesDouble } = await import('./_primitives-double.mjs');
  const reactStub = { createElement: () => undefined, useState: () => [undefined, () => {}], useEffect: () => {}, useRef: (v) => ({ current: v }) };
  const double = makePrimitivesDouble(reactStub);
  let loaded;
  new Function('window', readFileSync(resolve(ROOT, 'client.js'), 'utf8'))({ __ModuleLoader__: { load: (spec) => { loaded = spec; } } });
  const product = loaded.factory((name) => (name === 'react' ? reactStub : double));

  const fields = (poll, max) => ({
    fields: { pollIntervalMs: { text: poll }, maxWaitMs: { text: max } }
  });
  assert.equal(product.pairViolated(fields('600000', '500000')), true, 'poll > max → 违例');
  assert.equal(product.pairViolated(fields('500000', '500000')), false, '相等不违例');
  assert.equal(product.pairViolated(fields('', '500000')), false, '一侧空草稿不参与比较');
  assert.equal(product.pairViolated(fields('abc', '500000')), false, '非数字草稿不参与比较');
  assert.equal(product.pairViolated({ fields: {} }), false, '字段缺席不炸');

  // 壳层叠加挂法：配对违例必须叠加进传给 SettingsForm 的 state.invalid，
  // 而不是包 save——这是宿主保存禁用唯一认的因果链。静态钉住（撤掉叠加 → 红）。
  // 阻止清单（`state.blocking`＝草稿非法 ∪ 持久坏值未修，设计 §5.6）同列：只改
  // 另一个合法字段不能带着坏值保存。
  const code = clientCode();
  assert.match(code, /state: \{ \.\.\.state\.shell, invalid: state\.shell\.invalid === true \|\| pairViolated\(state\) \|\| state\.blocking\.length > 0 \}/,
    'makeBundleCard 必须把配对违例与阻止清单叠加进 SettingsForm 的 state.invalid');
  // 字段显示层：pollIntervalMs 的非法原因文案（invalidRange/invalidPair 分档）。
  // 非法标记统一走 `fieldBlocked`（草稿层问题或下一值仍不合法）：返回值必须
  // 归一为布尔——`chainHitOf` 命中时返回的是**字符串**（参照字段键），而
  // FieldShell 全部消费点（非法原因行渲染、aria-invalid、described 顺序）都是
  // 严格 `=== true` 判定，字符串原样传下去会让红框与原因文案全灭、只剩保存
  // 按钮变灰（需求 §5.4 字段原因不可达的失效形态）。
  assert.match(code, /invalid: fieldBlocked\(state, field\)/,
    'pollIntervalMs 字节必须叠加 pairHit 显示，且归一为布尔（字符串 pairHit 过不了 FieldShell 的严格 === true 判定）');
  assert.match(code, /function fieldBlocked\(state, field\) \{\s*return fieldHasProblem\(state, field\)\s*\|\| \(state\.blockedKeys !== undefined && state\.blockedKeys\[field\.key\] === true\);\s*\}/,
    'fieldBlocked＝草稿层问题 ∪ 持久坏值未修，两支都归一为布尔');
  assert.match(code, /t\("invalidRange"\)/, '越上界要有带 {最大值} 的原因文案');
  // 配对违例文案按字段键动态拼（五对链式共用一条分档路径），两侧字段显示名经
  // 词典键插值（5.7.4 跨字段行：「{较小字段}」不能大于「{较大字段}」——键名
  // 不进界面；较大侧＝参照字段 pairHit 的标签键）。
  assert.match(code, /t\("invalidPair\." \+ field\.key\)/,
    '配对违例要有专用文案（按字段键拼 invalidPair.键）');
  assert.match(code, /\.replace\("\{较小字段\}", t\(field\.key\)\)\s*\n\s*\.replace\("\{较大字段\}", t\(pairHit\)\)/,
    '配对违例两侧插值＝当前字段名与参照字段名（invalidLabelOf 单点产出，字段行与保存区清单共用）');

  // 词典两语言键集成对（词典纪律：zh/en 键集一致由本文件 T21 的键集相等断言
  // 守，这里守新增键的内容）。
  assert.ok(product.DICTIONARIES.zh['invalidPair.pollIntervalMs'].length > 0, 'zh 配对文案在场');
  assert.ok(product.DICTIONARIES.en['invalidPair.pollIntervalMs'].length > 0, 'en 配对文案在场');
  assert.match(product.DICTIONARIES.zh.invalidRange, /\{最大值\}/, 'zh invalidRange 必须带 {最大值} 插位');
  assert.match(product.DICTIONARIES.en.invalidRange, /\{最大值\}/, 'en invalidRange 必须带 {最大值} 插位');
});

test('T23c（R29-d）：client 内联上界与 lib/budget-limits.js 逐条比对——只改一处必红', async () => {
  const { makePrimitivesDouble } = await import('./_primitives-double.mjs');
  const reactStub = { createElement: () => undefined, useState: () => [undefined, () => {}], useEffect: () => {}, useRef: (v) => ({ current: v }) };
  const double = makePrimitivesDouble(reactStub);
  let loaded;
  new Function('window', readFileSync(resolve(ROOT, 'client.js'), 'utf8'))({ __ModuleLoader__: { load: (spec) => { loaded = spec; } } });
  const product = loaded.factory((name) => (name === 'react' ? reactStub : double));
  const limits = await import('../lib/budget-limits.js');

  // 客户端模块图只投递平名包，client.js 引不到 lib/ 文件——上界只能内联同值。
  // 这条对账断言钉住"内联的一份"与"权威的一份"相等，漂移当场红。
  assert.equal(product.MS_FIELD_LIMIT, limits.MS_FIELD_LIMIT, 'MS_FIELD_LIMIT 两处同值');
  assert.equal(product.RESULT_CHARS_LIMIT, limits.RESULT_CHARS_LIMIT, 'RESULT_CHARS_LIMIT 两处同值');
  assert.deepEqual(product.FIELD_MAX, limits.FIELD_MAX, 'FIELD_MAX 逐键同值');
  // 提问窗口上界三处同值（lib 权威 + client 内联 + 词汇常量；下界 10000 由
  // FIELD_MIN 单侧持有——宿主 schema 与 client 解析侧各查一次，T-ask 系列验行为）。
  assert.equal(product.FIELD_MAX.askTimeoutMs, limits.ASK_TIMEOUT_LIMIT, 'askTimeoutMs 上界 = ASK_TIMEOUT_LIMIT（600000）');
  assert.equal(product.ASK_TIMEOUT_LIMIT, limits.ASK_TIMEOUT_LIMIT, 'client 的 ASK_TIMEOUT_LIMIT 常量同值');
  assert.equal(product.FIELD_MIN.askTimeoutMs, 10000, 'client 下界 10000（与宿主 schema min 同值）');
  assert.equal(product.ASK_EXTEND_LIMIT, limits.ASK_EXTEND_LIMIT, 'client 的 ASK_EXTEND_LIMIT 常量同值');
  assert.deepEqual(product.FIELD_MIN, limits.FIELD_MIN, 'FIELD_MIN 逐键同值（含 askTimeoutMs=10000、askExtendMs=1 与九个 1）');
  assert.deepEqual(limits.ORDERED_PAIRS.map((pair) => pair.join('=')), ['minYieldMs=maxYieldMs', 'minWaitMs=maxWaitMs', 'pollIntervalMs=maxWaitMs'],
    '配对表内容钉住（增删配对必须连本断言一起改）');
  // §5.4 链式不等式五对（CHAIN_INEQUALITIES 的客户端内联同值对账——只改一处必红）。
  assert.deepEqual(product.CHAIN_PAIRS, limits.CHAIN_INEQUALITIES, '五对链式不等式两处逐对同值');
  assert.deepEqual(product.CHAIN_PAIRS.map((pair) => pair.join('≤')), [
    'minYieldMs≤defaultYieldMs', 'defaultYieldMs≤maxYieldMs', 'minWaitMs≤defaultWaitMs',
    'defaultWaitMs≤maxWaitMs', 'pollIntervalMs≤maxWaitMs'
  ], '链式键集钉住（增删链对必须连本断言一起改）');
  // client 的 pairViolated 消费全部五对链（宿主 resolveConfig 在保存期守同组不等式；
  // 卡片层单字段解析通道做不了跨字段，两层各守一半）。
  assert.match(clientCode(), /var CHAIN_PAIRS = \[[\s\S]*?pollIntervalMs[\s\S]*?maxWaitMs/, '链式判定常量在场（以 CHAIN_PAIRS 为唯一键源）');
});

test('T23e（R29-d·判据 14·设计 §5.4／UI-CLEAR-03）：链式候选三档——有效草稿优先、清覆盖按 userHas 位取 base 回退值（继承层缺键取出厂默认后照常参与比较，回退值不是有限数才不比较）、无改动走生效值；判定不经字段级 overridden 预演位（官方完整投影修前红：清 min 并调低 default 的合法保存被旧生效快照误拦）', async () => {
  const { makePrimitivesDouble } = await import('./_primitives-double.mjs');
  const reactStub = { createElement: () => undefined, useState: () => [undefined, () => {}], useEffect: () => {}, useRef: (v) => ({ current: v }) };
  const double = makePrimitivesDouble(reactStub);
  let loaded;
  new Function('window', readFileSync(resolve(ROOT, 'client.js'), 'utf8'))({ __ModuleLoader__: { load: (spec) => { loaded = spec; } } });
  const product = loaded.factory((name) => (name === 'react' ? reactStub : double));

  const state = (fields, effective, userHas, base) => ({ fields, effective, userHas, base });
  // ① 有效草稿 → 草稿值：只判一侧草稿会把「把上限改小」漏成可保存——两侧任意
  //    组合都以草稿为准（覆盖与否不影响草稿优先）。
  assert.equal(product.chainNumber(
    state({ defaultWaitMs: { text: '40000' } }, { defaultWaitMs: 30000 }), 'defaultWaitMs'),
    40000, '草稿在场 ⇒ 候选＝草稿值');
  assert.equal(product.chainNumber(
    state({ defaultWaitMs: { text: ' 40000 ' } }, { defaultWaitMs: 30000 }), 'defaultWaitMs'),
    40000, '草稿首尾空白照常解析');
  // ② 无草稿条目 / 空草稿且原始用户层无键 → 生效值（无改动；userHas 缺席的
  //    旧形态投影同样走此档）。
  assert.equal(product.chainNumber(state({}, { defaultWaitMs: 30000 }), 'defaultWaitMs'),
    30000, '无草稿条目 ⇒ 候选＝生效值');
  assert.equal(product.chainNumber(
    state({ defaultWaitMs: { text: '   ' } }, { defaultWaitMs: 30000 }), 'defaultWaitMs'),
    30000, '空草稿且无覆盖 ⇒ 候选＝生效值');
  // ③ 清覆盖形态（userHas 位＝原始用户层键存在性）→ 候选＝base 层回退值
  //    （清字段后按 5.1 优先级重取的组合层＝恢复默认将写入的真实值）。不经
  //    字段级 overridden 标志：暂存清除后该预演位翻转 false，而用户键仍在场。
  assert.equal(product.chainNumber(
    state({ defaultWaitMs: { text: '', overridden: false } }, { defaultWaitMs: 900000 },
      { defaultWaitMs: true }, { defaultWaitMs: 30000 }), 'defaultWaitMs'),
    30000, 'userHas ∧ base 在场 ⇒ 候选＝base 回退值（不拿旧生效快照 900000 比较）');
  // ③-b 清覆盖时继承层缺键：取出厂默认后照常参与比较——unset 的落点就是
  //     默认，下一值同理，没有「候选未知、交服务端」的缺键档。
  assert.equal(product.chainNumber(
    state({ maxWaitMs: { text: '', overridden: false } }, { maxWaitMs: 900000 },
      { maxWaitMs: true }, {}), 'maxWaitMs'), product.FIELD_DEFAULTS.maxWaitMs,
    'userHas ∧ base 缺键 ⇒ 候选＝出厂默认（不拿旧生效快照 900000 比较）');
  assert.equal(product.chainNumber(
    state({ maxWaitMs: { text: '' } }, { maxWaitMs: 900000 }, { maxWaitMs: true }), 'maxWaitMs'),
    product.FIELD_DEFAULTS.maxWaitMs, '投影整层缺席 base 同样取出厂默认');
  assert.equal(product.chainNumber(
    state({ maxWaitMs: { text: '' } }, { maxWaitMs: 900000 }, { maxWaitMs: true },
      { maxWaitMs: 'oops' }), 'maxWaitMs') === product.CHAIN_UNKNOWN, true,
    'userHas ∧ 回退值不是有限数 ⇒ 该侧不比较的哨兵（坏值本身由下一值判定报出，见 T18t-b）');
  // ④ 非法草稿 → null（单字段档缺席：非法性由单字段校验报出，链式不叠加）。
  assert.equal(product.chainNumber(state({ defaultWaitMs: { text: 'abc' } }, {}), 'defaultWaitMs'),
    null, '非法草稿 ⇒ 链式候选缺席');
  assert.equal(product.chainComparable(null), false, 'null 不参与链式比较');
  assert.equal(product.chainComparable(product.CHAIN_UNKNOWN), false, 'UNKNOWN 不参与链式比较');
  // ⑤ 缺键默认参与比较：两侧各验一次——缺键若按「不可知」跳过该链，会漏判。
  assert.equal(product.pairViolated(state(
    { defaultWaitMs: { text: '' }, maxWaitMs: { text: '1' } },
    { defaultWaitMs: 900000, maxWaitMs: 600000 },
    { defaultWaitMs: true }, {})), true,
    '左值回退到出厂默认 30000 > 右值草稿 1 ⇒ 违例（修前：缺键跳过 ⇒ 漏判）');
  assert.equal(product.pairViolated(state(
    { defaultWaitMs: { text: '9999999' }, maxWaitMs: { text: '' } },
    { defaultWaitMs: 30000, maxWaitMs: 600000 },
    { maxWaitMs: true }, {})), true,
    '右值回退到出厂默认 600000 < 左值草稿 ⇒ 违例（修前：缺键跳过 ⇒ 漏判）');
  assert.equal(product.chainHitOf(state(
    { defaultWaitMs: { text: '' }, maxWaitMs: { text: '1' } },
    { defaultWaitMs: 900000 }, { defaultWaitMs: true }, {}), 'defaultWaitMs'), 'maxWaitMs',
    '缺键默认参与比较后，链式原因挂在左值字段并指明参照字段');
  // ⑥ 回退值不是有限数的一侧不比较：不折算成违例，也不挂原因（坏值由下一值判定报出）。
  assert.equal(product.pairViolated(state(
    { defaultWaitMs: { text: '' }, maxWaitMs: { text: '1' } },
    { defaultWaitMs: 900000, maxWaitMs: 600000 },
    { defaultWaitMs: true }, { defaultWaitMs: 'oops' })), false,
    '左值回退值不可比 ⇒ 跳过该链（不折算成违例）');
  assert.equal(product.chainHitOf(state(
    { defaultWaitMs: { text: '' }, maxWaitMs: { text: '1' } },
    { defaultWaitMs: 900000 }, { defaultWaitMs: true }, { defaultWaitMs: 'oops' }), 'defaultWaitMs'), null,
    '不可比的一侧不挂链式原因文案');
  // ⑦ 有效比较照常：纯生效值对（两侧无改动）与双侧草稿对（改小上限的形态）。
  assert.equal(product.pairViolated(state({}, { defaultWaitMs: 700000, maxWaitMs: 600000 })), true,
    '纯生效值对违例照常判出（快照本身越界的可见性不因三档丢失）');
  assert.equal(product.pairViolated(state(
    { defaultWaitMs: { text: '500000' }, maxWaitMs: { text: '400000' } }, {})), true,
    '双侧草稿改到越界 ⇒ 违例（只判一侧草稿会漏「把上限改小」形态）');
  // ⑧ 官方完整投影下的清覆盖场景（UI-CLEAR-03，忠实适配器装置）：
  //    旧覆盖 minWaitMs=50000／defaultWaitMs=60000（user 层在场），本次保存
  //    清空 minWaitMs 草稿（edit 空串：plan 走 unset → 字段级 overridden 预演
  //    位翻转 false）并把 defaultWaitMs 调至 30000。恢复默认写入的真实值是
  //    base 层组合层（min 250）——合法组合。修前据 overridden 预演位判
  //    「无覆盖」、拿旧生效快照 50000 与草稿 30000 比较 ⇒ 误判违例、误禁合法
  //    保存（红）；修正后按 userHas 位取 base 回退值 250 比较 ⇒ 无违例。
  const scope = {
    getSnapshot: () => ({
      status: 'ready', writable: true, revision: 7,
      value: { minWaitMs: 50000, defaultWaitMs: 60000 },
      user: { minWaitMs: 50000, defaultWaitMs: 60000 },
      base: { minWaitMs: 250, defaultWaitMs: 30000 }
    }),
    subscribe: () => () => {},
    mutate: async () => true
  };
  // 装置：全部字段的 spec 经卡片层 boundedNumberSpec 造（投影只消费
  // format/parse 通道，非数值字段不被断言、仅要求 spec 在场）。
  const allSpecs = product.FIELDS.map((one) => product.boundedNumberSpec(one.key));
  const model = new double.SettingsFormModel(scope, allSpecs);
  const actions = model.actions();
  // 清除手势＝清空草稿（edit 空串）：text 为空、plan 走 unset。不用 resetField
  // ——它把草稿回填成 base 格式化值「250」，旧实现对回填形态同样走有效草稿
  // 优先、修前并不误拦（旧 pair=false），锚钉不住缺陷；空草稿＋预演位翻转
  // false 才是误拦形态（旧实现落回生效快照比较）。
  actions.edit('minWaitMs', '');
  actions.edit('defaultWaitMs', '30000');
  const fieldMin = model.field('minWaitMs');
  assert.equal(fieldMin.text, '', '前置：清除形态＝空草稿（空 text，plan 走 unset）');
  assert.equal(fieldMin.overridden, false,
    '前置：官方模型预演位已翻转（暂存清除 ⇒ overridden=false——据它判「无覆盖」即缺陷形态）');
  const projected = product.projectCardState(model, scope);
  assert.equal(projected.userHas.minWaitMs, true,
    '投影按原始用户层键存在性判覆盖（保存落定前 unset 未发生，键仍在场）');
  assert.equal(projected.base.minWaitMs, 250, 'base 回退值随投影在场');
  assert.equal(product.pairViolated(projected), false,
    '清 min（回退 250）∧ 调低 default（30000）的合法保存不被误拦（修前：空草稿落回生效 50000 与草稿 30000 比较 ⇒ 违例＝红）');
  assert.equal(product.chainHitOf(projected, 'minWaitMs'), null,
    '该链不挂左值原因文案（minWaitMs ≤ defaultWaitMs 成立）');
  assert.equal(model.shell().invalid, false,
    '表单计划全为合法 op（unset min＋set default）⇒ 保存不被单字段层误禁（链式误拦排除后无禁用来源）');
  // 同装置对照组：不清覆盖、只把 default 调到低于现行 min 时仍照常判出。
  const model2 = new double.SettingsFormModel(scope, allSpecs);
  model2.actions().edit('defaultWaitMs', '40000');
  assert.equal(product.pairViolated(product.projectCardState(model2, scope)), true,
    '未清覆盖时拿生效 min 50000 比较 ⇒ 50000 > 40000 违例照常（不因修正放松）');
});

// ── 预设目录模型（§10.1 CAT 系列）：通知触发的重读合并、stale 回执零写入、
// attach 首读不被旧在途挡。目录只读写自身快照——设置草稿存于表单模型，重读/
// 失败/重试期间原样保留（草稿锚在 T23 系列，本系列锚目录自身的不变量）。──

test('T-CAT-1（CAT-REREAD）：loading 期间到达的读取请求不并发另起——在途回执落定后自动补恰一次重读', async () => {
  const { makePrimitivesDouble } = await import('./_primitives-double.mjs');
  const reactStub = { createElement: () => undefined, useState: () => [undefined, () => {}], useEffect: () => {}, useRef: (v) => ({ current: v }) };
  const double = makePrimitivesDouble(reactStub);
  let loaded;
  new Function('window', readFileSync(resolve(ROOT, 'client.js'), 'utf8'))({ __ModuleLoader__: { load: (spec) => { loaded = spec; } } });
  const product = loaded.factory((name) => (name === 'react' ? reactStub : double));

  const flush = () => new Promise((resolve) => { setTimeout(resolve, 0); });
  const catalog = product.createPresetCatalog();
  const gate = [];
  catalog.attach({ list: () => new Promise((resolve) => { gate.push(resolve); }) });
  assert.equal(catalog.store.getSnapshot().status, 'loading', 'attach 即首读（loading）');
  await flush(); // list 在微任务里被调（快照先入 loading，服务调用随后）
  assert.equal(gate.length, 1, '前置：首读恰一次 list 在途');
  // 在途期间通知触发两次 load：不并发另起（list 恰一次），只置待重读标记。
  catalog.load();
  catalog.load();
  assert.equal(gate.length, 1, '在途期间的读取请求不另起第二次 list（防重入）');
  // 首回执落定：ready 先行落写，随后**恰一次**补读自动发起（loading 再现）。
  gate[0]({ ok: true, value: { presets: [{ id: 'p-first' }] } });
  await flush();
  assert.equal(gate.length, 2, '在途回执落定后恰补一次重读（两次 load 合并不双读）');
  assert.equal(catalog.store.getSnapshot().status, 'loading', '补读在途（loading 再现，条目区等待新回执）');
  // 补读回执落定 → ready；此后无新请求 ⇒ 无更多读取（无自旋）。
  gate[1]({ ok: true, value: { presets: [{ id: 'p-second' }] } });
  await flush();
  await flush();
  const settled = catalog.store.getSnapshot();
  assert.equal(settled.status, 'ready', '补读落定 → ready');
  assert.deepEqual(settled.items, [{ id: 'p-second' }], '条目＝最新回执（非首回执残影）');
  assert.equal(gate.length, 2, '无新请求时不自旋重读');
});

test('T-CAT-2（CAT-STALE）：stale 回执零写入——attach 换代理/detach 撤代理后，旧代理上的在途回执不落写（items/error/status 一概不动）', async () => {
  const { makePrimitivesDouble } = await import('./_primitives-double.mjs');
  const reactStub = { createElement: () => undefined, useState: () => [undefined, () => {}], useEffect: () => {}, useRef: (v) => ({ current: v }) };
  const double = makePrimitivesDouble(reactStub);
  let loaded;
  new Function('window', readFileSync(resolve(ROOT, 'client.js'), 'utf8'))({ __ModuleLoader__: { load: (spec) => { loaded = spec; } } });
  const product = loaded.factory((name) => (name === 'react' ? reactStub : double));

  const flush = () => new Promise((resolve) => { setTimeout(resolve, 0); });
  const catalog = product.createPresetCatalog();
  // 旧代理在途（回执将迟到）：attach 换代理 ⇒ 代际推进＋即时首读。
  let staleResolve;
  catalog.attach({ list: () => new Promise((resolve) => { staleResolve = resolve; }) });
  await flush(); // 旧代理的 list 进入在途
  catalog.attach({ list: () => Promise.resolve({ ok: true, value: { presets: [{ id: 'fresh' }] } }) });
  assert.equal(catalog.store.getSnapshot().status, 'loading', 'attach 首读即时发起（不被旧在途的 loading 挡）');
  await flush();
  const before = catalog.store.getSnapshot();
  assert.equal(before.status, 'ready', '新代理首读落定 → ready');
  // 旧代理回执迟到（携带旧代际）：零写入——不得把旧代理结果冒充新代理结果。
  staleResolve({ ok: true, value: { presets: [{ id: 'stale-gen' }] } });
  await flush();
  assert.deepStrictEqual(catalog.store.getSnapshot(), before,
    '旧代际回执零写入：items/status/error 一概不动（成功回执不冒充新代理结果）');
  // detach 撤代理：代际再进——被撤代理上的在途回执零写入（items 不落 ghost）；
  // detach 即刻把 loading 折进可重试错误态、不悬挂（UI-CATALOG-02-A；同步
  // 即刻的判据由 T-CAT-5 钉，修前仅推进世代、loading 悬挂）。
  let detachedResolve;
  catalog.attach({ list: () => new Promise((resolve) => { detachedResolve = resolve; }) });
  await flush(); // 让该读真正进入在途（list 已调）
  catalog.detach();
  detachedResolve({ ok: true, value: { presets: [{ id: 'ghost' }] } });
  await flush();
  const closed = catalog.store.getSnapshot();
  assert.equal(closed.status, 'error',
    '被撤代理的回执零写入（不伪落定为 ready），落定后收尾为可重试错误态——loading 不悬挂');
  assert.equal(closed.unavailable, true, '收尾态带 unavailable 标记（绑定块服务缺席同口径）');
  assert.deepEqual(closed.items, [], '旧回执零写入（items 一概不动，ghost 不落条目）');
});

test('T-CAT-3（CAT-ATTACH）：服务缺席走可重试 error 态；attach 即首读、attach 自身满足在途期间的待重读意图（不双读）', async () => {
  const { makePrimitivesDouble } = await import('./_primitives-double.mjs');
  const reactStub = { createElement: () => undefined, useState: () => [undefined, () => {}], useEffect: () => {}, useRef: (v) => ({ current: v }) };
  const double = makePrimitivesDouble(reactStub);
  let loaded;
  new Function('window', readFileSync(resolve(ROOT, 'client.js'), 'utf8'))({ __ModuleLoader__: { load: (spec) => { loaded = spec; } } });
  const product = loaded.factory((name) => (name === 'react' ? reactStub : double));

  const flush = () => new Promise((resolve) => { setTimeout(resolve, 0); });
  const catalog = product.createPresetCatalog();
  assert.equal(catalog.store.getSnapshot().status, 'idle', '初始态 idle（非 loading——loading 会被防重入守卫吞掉 attach 首读）');
  // 服务未注入的读取尝试：可重试的服务缺席 error 态（不是空目录、不是静默）。
  catalog.load();
  const absent = catalog.store.getSnapshot();
  assert.equal(absent.status, 'error', '服务缺席 ⇒ error 态');
  assert.equal(absent.unavailable, true, '服务缺席带 unavailable 标记（可重试文案由渲染层给）');
  assert.deepEqual(absent.items, [], '缺席态条目为空（不冒充空目录成功态）');
  // 注入即首读：error 态不被守卫挡（守卫只挡 loading），重试路径成立。
  const gate = [];
  catalog.attach({ list: () => new Promise((resolve) => { gate.push(resolve); }) });
  assert.equal(catalog.store.getSnapshot().status, 'loading', 'attach 即时首读（error 态可重试）');
  await flush(); // list 在微任务里被调
  // 在途期间 load 置待重读标记；再次 attach（fiber 重挂形态）自身就是新读——
  // 标记随 attach 作废（意图已满足），落定后不双读。
  catalog.load();
  const gate2 = [];
  catalog.attach({ list: () => new Promise((resolve) => { gate2.push(resolve); }) });
  await flush(); // 新代理的 list 进入在途（旧代理的在途回执此后到达即 stale）
  gate[0]({ ok: true, value: { presets: [{ id: 'old-agent' }] } });
  await flush();
  assert.equal(catalog.store.getSnapshot().status, 'loading', '旧代理回执零写入（新读的 loading 不被打断）');
  assert.equal(gate2.length, 1, 'attach 后新代理恰一次 list');
  assert.equal(gate.length, 1, '旧代理无第二次 list（attach 满足待重读意图，不双读）');
  gate2[0]({ ok: true, value: { presets: [{ id: 'new-agent' }] } });
  await flush();
  const settled = catalog.store.getSnapshot();
  assert.equal(settled.status, 'ready', '新代理回执落定 → ready');
  assert.deepEqual(settled.items.map((one) => one.id), ['new-agent'], '条目＝新代理结果');
});

test('T-CAT-4（CAT-DETACH-CLOSE／UI-CATALOG-02-A）：在途 detach 的状态收尾——detach 即刻把 loading 折进可重试错误态、旧代际在途回执零写入；手动刷新服务缺席立即交回错误态、不排补读（待补读标记＝服务在场时的重读意图）；新服务到场 attach 首读照常（修前红：仅推进世代、loading 悬挂、刷新只排补读）', async () => {
  const { makePrimitivesDouble } = await import('./_primitives-double.mjs');
  const reactStub = { createElement: () => undefined, useState: () => [undefined, () => {}], useEffect: () => {}, useRef: (v) => ({ current: v }) };
  const double = makePrimitivesDouble(reactStub);
  let loaded;
  new Function('window', readFileSync(resolve(ROOT, 'client.js'), 'utf8'))({ __ModuleLoader__: { load: (spec) => { loaded = spec; } } });
  const product = loaded.factory((name) => (name === 'react' ? reactStub : double));

  const flush = () => new Promise((resolve) => { setTimeout(resolve, 0); });
  const catalog = product.createPresetCatalog();
  const gate = [];
  catalog.attach({ list: () => new Promise((resolve) => { gate.push(resolve); }) });
  await flush();
  assert.equal(catalog.store.getSnapshot().status, 'loading', '前置：读取在途');
  assert.equal(gate.length, 1, '前置：恰一次 list 在途');
  // 在途期间一次通知触发的 load（置待重读标记）——detach 后该意图随服务
  // 撤下作废，不把补读排到无服务的将来。
  catalog.load();
  // 服务撤下且无替代（卸载／行停服务／断线不重连的注入清理形态）：已知
  // 撤下事实立即收尾（T-CAT-5 同判据）——loading 同步折进可重试错误态。
  catalog.detach();
  assert.equal(catalog.store.getSnapshot().status, 'error',
    'detach 即刻收尾为可重试错误态（修前仅推进世代、loading 悬挂＝红）');
  assert.equal(catalog.store.getSnapshot().unavailable, true, '与绑定块服务缺席 error 态同口径（unavailable 标记）');
  // 在途回执落定（携带旧代际）：零写入——不伪落定 ready、不回滚已收尾的
  // 错误态（收尾发生在 detach 时点，回执迟到只经代际失配自弃）。
  gate[0]({ ok: true, value: { presets: [{ id: 'ghost' }] } });
  await flush();
  const closed = catalog.store.getSnapshot();
  assert.equal(closed.status, 'error', '旧代际回执零写入（不覆盖已收尾的错误态）');
  assert.deepEqual(closed.items, [], '收尾不落旧回执条目（ghost 不入 items）');
  assert.equal(gate.length, 1, '收尾不发新读取（旧服务已撤，无 list 可调）');
  // 手动刷新（服务仍缺席）：立即交回错误态——不排补读（修前：loading 期间
  // 只置待重读标记、永无落定消费＝红）。
  catalog.load();
  const refreshed = catalog.store.getSnapshot();
  assert.equal(refreshed.status, 'error', '手动刷新服务缺席 ⇒ 立即错误态（不悬挂、不排队）');
  assert.equal(refreshed.unavailable, true, '刷新后的错误态同样可重试');
  assert.equal(gate.length, 1, '刷新不产生任何 list 调用（不把补读排到无服务的将来）');
  // 新服务到场：attach 首读照常——收尾态可重试、后续生命周期不受损伤。
  const gate2 = [];
  catalog.attach({ list: () => new Promise((resolve) => { gate2.push(resolve); }) });
  assert.equal(catalog.store.getSnapshot().status, 'loading', 'attach 即首读（error 态可重试）');
  await flush();
  assert.equal(gate2.length, 1, '新服务恰一次 list');
  gate2[0]({ ok: true, value: { presets: [{ id: 'back' }] } });
  await flush();
  const settled = catalog.store.getSnapshot();
  assert.equal(settled.status, 'ready', '新服务回执照常落定');
  assert.deepEqual(settled.items.map((one) => one.id), ['back'], '条目＝新服务结果');
  // 目录只读写自身快照（收尾/刷新不触表单模型）：结构上 store 不持模型引用，
  // 草稿不受影响由 T23 系列守，此处不重复装置。
});

test('T-CAT-5（CAT-DETACH-NOW）：detach 即刻收尾——撤下事实已知时同步折进可重试错误态，不等在途回执、不悬挂（修前红：loading 悬挂到回执落定，回执永不来＝永久 loading）', async () => {
  const { makePrimitivesDouble } = await import('./_primitives-double.mjs');
  const reactStub = { createElement: () => undefined, useState: () => [undefined, () => {}], useEffect: () => {}, useRef: (v) => ({ current: v }) };
  const double = makePrimitivesDouble(reactStub);
  let loaded;
  new Function('window', readFileSync(resolve(ROOT, 'client.js'), 'utf8'))({ __ModuleLoader__: { load: (spec) => { loaded = spec; } } });
  const product = loaded.factory((name) => (name === 'react' ? reactStub : double));

  const flush = () => new Promise((resolve) => { setTimeout(resolve, 0); });
  const catalog = product.createPresetCatalog();
  const gate = [];
  catalog.attach({ list: () => new Promise((resolve) => { gate.push(resolve); }) });
  await flush();
  assert.equal(catalog.store.getSnapshot().status, 'loading', '前置：读取在途');
  // 撤下事实已知：detach 返回后**不 flush、不解回执**直接取快照——收尾必须
  // 已同步发生（等待在途回执落定的收尾没有可等的证据，回执永不来时 loading
  // 永久悬挂；修前红＝此处仍 loading）。
  catalog.detach();
  const closed = catalog.store.getSnapshot();
  assert.equal(closed.status, 'error', 'detach 返回时快照已收尾（同步收尾，不等在途回执）');
  assert.equal(closed.unavailable, true, '可重试错误态带 unavailable 标记（绑定块服务缺席同口径）');
  assert.deepEqual(closed.items, [], '条目为空（不冒充 ready）');
  assert.equal(gate.length, 1, '收尾不发新读取（旧服务已撤，无 list 可调）');
  // 在途回执永不来也不悬挂；迟到的旧代际回执零写入（不覆盖已收尾的错误态）。
  gate[0]({ ok: true, value: { presets: [{ id: 'ghost' }] } });
  await flush();
  const after = catalog.store.getSnapshot();
  assert.equal(after.status, 'error', '迟到回执零写入（错误态不被旧回执覆盖）');
  assert.deepEqual(after.items, [], 'ghost 不入 items');
});

test('T8b（R29-a·判据 15 附）：settings 的悬空动态 import 必须 .catch——快照已落，广播失败不得杀实例', () => {
  const code = stripComments(read('lib/settings.js'));
  assert.match(code, /import\('\.\/refresh-bus\.js'\)[\s\S]{0,160}\.catch\(/,
    'refresh-bus 动态 import 链上必须有 .catch（这条 promise 只可能 reject，无人接住 = 整实例退出）');
});

// ═════════════════════════════════════════════════════════════════════
// W-MIGRATE（MIGRATE-01）：0.2.5 平铺行 config 的迁移警告。
//
// 机制事实（丢失点归因与对照示例见 `CHANGELOG.md`「从 0.2.5 形态的行配置迁移」
// 节——公开仓档案，随版本保留；装载警告实现见 `lib/index.js` applyWith）：
// 平铺键经 schemastery object resolve 的 merge 透传与 cordis internal/config
// waterfall 原样到达 apply；本包 normalizeConfigInput 的 `settings` 缺省 `{}`
// 短路使预置值回落默认——静默。装载警告是**尽力提示非保证**（宿主改 strict
// 丢弃时入口 config 通道消失，警告缺席不证明正形）。
//
// 装置：真 cordis Context + 假九服务（index.test.mjs 的 makeContext 形态），
// 经真 `apply` 通道装载工具行；console.warn 收集警告（警告恰一行、键名在场）。
// 三个用例的平铺形态互不重叠（模块级去重 Set 是进程级单例，形态撞车会互相
// 吞警告）。
// ═════════════════════════════════════════════════════════════════════

/** cordis 的 `FiberState.ACTIVE`（`@deepseek-ai/cordis` 4.0.4，const enum，ACTIVE = 2）。 */
const ACTIVE = 2;

/**
 * 最小装载装置：真 Context、假九服务、真 `apply`（ctx.plugin → fiber 激活）。
 * 返回注册表探针与警告收集器（用完调 `restore()` 复原 console.warn）。
 */
async function makeApplyRig(t, rawConfig) {
  const hostIndex = await loadOfflineSafe('../lib/index.js');
  const cordis = await loadOfflineSafe('@deepseek-ai/cordis');
  if (hostIndex === undefined || cordis === undefined) {
    t.skip(HOST_SKIP_REASON);
    return undefined;
  }
  const warnings = [];
  const originalWarn = console.warn;
  console.warn = (...args) => { warnings.push(args.join(' ')); };
  const registered = [];
  const ctx = new cordis.Context();
  ctx.provide('tools', {
    register(definition) {
      registered.push(definition);
      return () => {
        const index = registered.indexOf(definition);
        if (index >= 0) registered.splice(index, 1);
      };
    }
  });
  ctx.provide('jobs', { start: () => 'async-command-1', get: () => ({ status: 'running' }), read: () => ({ text: '' }), wait: async () => ({ status: 'running' }), kill: () => 'requested' });
  ctx.provide('shell', { resolve: (request) => request, start: () => { throw new Error('迁移测试不该启动进程'); } });
  ctx.provide('shellEnv', { collect: () => Object.freeze({ DSH_HOME: 'x' }) });
  ctx.provide('subagents', { listChildren: async () => [], interrupt: () => {}, getProvider: () => undefined });
  ctx.provide('timer', { timeout: () => () => {}, interval: () => () => {} });
  ctx.provide('sessionProjections', { stateOf: () => null });
  ctx.provide('agents', { get: () => undefined });
  ctx.provide('workingDirectory', { ensure: async () => 'D:\\work' });
  const fork = ctx.plugin(
    { name: hostIndex.name, inject: hostIndex.inject, Config: hostIndex.Config, apply: hostIndex.apply },
    rawConfig
  );
  for (let turn = 0; turn < 64 && fork.state !== ACTIVE; turn += 1) await Promise.resolve();
  assert.equal(fork.state, ACTIVE, '插件 fiber 未在有限个微任务内激活（apply 没跑？）');
  return {
    registered,
    warnings,
    restore: async () => { console.warn = originalWarn; await fork.dispose(); }
  };
}

test('W-MIGRATE-A：0.2.5 平铺（toolName 行）→apply 触发一行 stderr 警告（键名在场）、行为不变', async (t) => {
  const rig = await makeApplyRig(t, { toolName: 'async_wait', agentLang: 'zh', defaultYieldMs: 30000 });
  if (rig === undefined) return;
  try {
    assert.deepEqual(rig.registered.map((definition) => definition.name), ['async_wait'],
      '行为不变：平铺行照常注册该工具（警告不抛错、不阻断装载）');
    const flat = rig.warnings.filter((line) => line.includes('flat settings keys'));
    assert.equal(flat.length, 1, '恰一行平铺迁移警告');
    assert.match(flat[0], /agentLang/, '警告列出误平铺键名（agentLang）');
    assert.match(flat[0], /defaultYieldMs/, '警告列出误平铺键名（defaultYieldMs）');
    assert.match(flat[0], /settings/, '警告指出正形（包进 settings 子树）');
  } finally {
    await rig.restore();
  }
});

test('W-MIGRATE-B：正形静默；嵌套＋根层混合→警告；未知根层键不误报', async (t) => {
  {
    const rig = await makeApplyRig(t, { toolName: 'async_wait', settings: { agentLang: 'zh' } });
    if (rig === undefined) return;
    try {
      assert.equal(rig.registered.length, 1, '正形照常注册');
      assert.equal(rig.warnings.filter((line) => line.includes('flat settings keys')).length, 0,
        '正形（设置在 settings 子树）零警告——误报会把所有正形用户推进迁移文档');
    } finally {
      await rig.restore();
    }
  }
  {
    // 嵌套＋根层混合：settings 在场不豁免根层平铺键（丢失点正是「settings 缺省
    // 短路＋根层残留」的组合形态）。
    const rig = await makeApplyRig(t, { toolName: 'async_wait', settings: { agentLang: 'zh' }, minWaitMs: 5000 });
    if (rig === undefined) return;
    try {
      const flat = rig.warnings.filter((line) => line.includes('flat settings keys'));
      assert.equal(flat.length, 1, '混合形态仍警告');
      assert.match(flat[0], /minWaitMs/, '警告列出根层残留键名');
    } finally {
      await rig.restore();
    }
  }
  {
    const rig = await makeApplyRig(t, { toolName: 'async_wait', someUnknownKey: 1 });
    if (rig === undefined) return;
    try {
      assert.equal(rig.warnings.filter((line) => line.includes('flat settings keys')).length, 0,
        '未知根层键不是设置字段名——不误报（判定源是 SETTING_FIELD_KEYS 交集，不是「任何根层键」）');
    } finally {
      await rig.restore();
    }
  }
});

test('W-MIGRATE-C：同形态重复装载→每进程至多一行（键序去重不刷屏）', async (t) => {
  const first = await makeApplyRig(t, { toolName: 'async_workflow', jobKind: 'x' });
  if (first === undefined) return;
  let totalFlat;
  try {
    assert.equal(first.warnings.filter((line) => line.includes('flat settings keys')).length, 1,
      '首次装载警告一行');
    totalFlat = first.warnings.filter((line) => line.includes('flat settings keys')).length;
  } finally {
    await first.restore();
  }
  const second = await makeApplyRig(t, { toolName: 'async_workflow', jobKind: 'x' });
  try {
    totalFlat += second.warnings.filter((line) => line.includes('flat settings keys')).length;
    assert.equal(totalFlat, 1, '同形态重复装载不再刷屏（「行身份＋有序键集」每进程去重一次）');
    assert.equal(second.registered.length, 1, '重复装载行为不变（注册照常）');
  } finally {
    await second.restore();
  }
});

test('W-MIGRATE-D：宿主行平铺（无 toolName 的 0.2.5 生产 patch 形态）→同样触发一行警告（盲测 F1 回归）', async (t) => {
  // 0.2.5 生产 patch 把平铺设置键写在宿主行（无 toolName）——CHANGELOG 迁移节的
  // 对照示例正是该形态。警告若只检工具行，照抄示例的部署升级后静默回落、零提示
  //（隔离实例盲测 F1 实跑复现）；本测锁死宿主行分支的检测。
  const rig = await makeApplyRig(t, { agentLang: 'zh' });
  if (rig === undefined) return;
  try {
    const flat = rig.warnings.filter((line) => line.includes('flat settings keys'));
    assert.equal(flat.length, 1, '宿主行平铺恰一行迁移警告（漏检形态＝0 警告，必红）');
    assert.match(flat[0], /agentLang/, '警告列出误平铺键名（agentLang）');
    assert.match(flat[0], /settings/, '警告指出正形（包进 settings 子树）');
  } finally {
    await rig.restore();
  }
});
