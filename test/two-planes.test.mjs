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
  // 措辞要准：**"可见"不等于"每个预设都会用"**——每个预设都有自己的工具列表，
  // 使用者可以取舍。被禁的是"**不经选择地默认塞给所有预设**"，差别在**同意**，不在功能取舍。
  // 判据收窄到 `tools.register`（注册）：Token 优化纪律段的适用性求值需要**只读**
  // 的 `ctx.tools.definitions(scope, toolSet)` 取当步实际准入集（需求 §3.6.1，
  // 设计 §3.8.1——只读取证不是注册，不把工具塞进任何预设）；注册禁令维持原样。
  assert.doesNotMatch(
    code,
    /tools\.register/,
    'lib/host.js 不得注册工具：宿主侧注册的工具会进全局工具层，于是**每个预设都默认带上它们**，不需要也无法拒绝'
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

  // ④ 宿主行**只有一行**、平名、**不得带 `toolName`**——带了就会把这一行变成
  // 工具行，宿主侧的工具进全局工具层（需求 §3.2）。注释里的字样不算（先剥掉 YAML 注释行再查）。
  const patchCode = read('cordis.patch.yml')
    .split('\n')
    .filter((line) => !/^\s*#/.test(line))
    .join('\n');
  const insertCount = (patchCode.match(/-\s*id:/g) ?? []).length;
  assert.equal(insertCount, 1, `宿主 patch 必须只插一行，实际 ${String(insertCount)} 行`);
  assert.match(patchCode, /id:\s*async-tools-host/, '宿主行 id 必须是 async-tools-host');
  assert.match(patchCode, /name:\s*dsh-async-tools\s*$/m, '宿主行名必须是平名 dsh-async-tools');
  assert.doesNotMatch(patchCode, /toolName/, '宿主行不得带 toolName——带了就变成工具行，工具会泄漏进全局工具层（R4）');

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

test('T7（R10）：校验只有一套判据 —— 非法值必须在 schema 层被拒', () => {
  // 缺陷形态：`Config` 的数值字段若没有下界约束，则
  // ① 设置页放行 `-1` / `0` / 空串；② 运行时 `resolveConfig` 才抛错并被吞掉。
  // 修法是把约束放进 schema —— 它同时就是设置页逐字段校验用的那份 schema
  //（字段校验住进 settings 子树，设计 §5.1）。
  return import('../lib/config.js').then(({ Config }) => {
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
  });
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
  const { updateVolatile, volatileEntries } = cosmokitModule;
  clearSnapshot();

  const registeredTools = new Map();
  const services = {
    tools: { register: (definition) => { registeredTools.set(definition.name, definition); return () => registeredTools.delete(definition.name); } },
    jobs: { list: () => [], get: () => undefined, start: () => 'j', wait: async () => ({}), read: () => ({ chunks: [] }) },
    shell: { resolve: (resource) => resource, async execute() { throw new Error('unused'); } },
    shellEnv: { collect: () => Object.freeze({}) },
    subagents: { listChildren: async () => [], listDescendants: async () => [] },
    timer: { timeout: () => () => {}, interval: () => () => {} },
    // 模型选择的第七服务：挂载级假件只需"无 policy"初值形态。
    sessionProjections: { stateOf: () => null },
    // 第十服务（rc.1 新增，静态等待）：会话预设目录——挂载级假件只需
    // "无预设"形态（readSessionPreset 的域读入口 presetForSession）。
    agentPresets: { presetForSession: () => null },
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

  // ③ volatile 提交：照 loader `_commitVolatile` 的同款步骤（rc.1 形态，
  //    cordis-plugin-loader/lib/index.js）——活 Ref 住在 fiber.effectiveConfig
  //    （= apply 第二参的同一对象；fiber.config 只是原始输入），提交＝
  //    `fiber.rawConfig = 新raw` → `candidate = fiber.resolveConfig(raw)`
  //    （waterfall + schema 解析，settings 解析回 volatile Ref）→
  //    `updateVolatile(ref, candidate.settings)` 原地改 Ref → 在 fiber 自己的
  //    ctx 上派发事件（cordis 事件向上冒泡，从根 ctx 派发到不了 fiber 的监听）
  //    ——快照必须重播、描述必须就地刷新。
  const settingsEntry = volatileEntries(hostFork.effectiveConfig)
    .find(({ path }) => path.join('.') === 'settings');
  assert.ok(settingsEntry !== undefined,
    'fiber.effectiveConfig 的 settings 子树必须是活 Ref（Schema.resolve 包的 createVolatile）——不是的话就地提交链不成立');
  const before = tool.description;
  const nextSettings = {
    ...settingsEntry.ref.get(),
    maxWaitMs: 130000,
    defaultYieldMs: 5000,
    // 出厂 minYieldMs=20000 会把 defaultYieldMs=5000 顶爆组合校验（快照重播
    // 拒绝、保旧值）——显式给出合法下限，测的仍是「提交→重播→描述刷新」链。
    minYieldMs: 1000
  };
  hostFork.rawConfig = { settings: nextSettings };
  const candidate = hostFork.resolveConfig(hostFork.rawConfig);
  updateVolatile(settingsEntry.ref, candidate.settings);
  hostFork.ctx.emit('loader/volatile-update', [['settings']]);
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

test('T13：静态 inject 十项服务；设置链不引入任何服务依赖', () => {
  // 唯一的静态 `inject` 在 `lib/index.js`（工具角色的十项固定依赖，宿主行共用；
  // `sessionProjections` 是模型选择的白名单读取，`workingDirectory` 是 async_run
  // 的会话当前有效目录，`agentPresets` 是 rc.1 宿主核心提供的会话预设目录
  // （0.2.2 起静态等待——预设读取的三消费点都要它，与 sessions 同级的核心
  // 服务，缺席即宿主形态不完整，整行不激活是正确口径）。
  // `settings` 不得出现在其中：写了就等于要求"这个部署必须有它们"，缺一个
  // 就让整行不激活 → 升级成 dsh 启动失败。设置快照链**不依赖任何服务**
  // （宿主行的活配置经 apply 的第二参取得——cordis 没有 `ctx.config` 访问口，
  // volatile 提交监听挂在宿主行自己的 ctx 上），所以这个名字没有存在的理由。
  const code = stripComments(read('lib/index.js'));
  const injectMatch = code.match(/export const inject\s*=\s*(\[[^\]]*\])/);
  assert.ok(injectMatch !== null, '入口必须显式声明 inject');
  const declared = JSON.parse(injectMatch[1].replace(/'/g, '"'));
  assert.equal(declared.includes('settings'), false,
    '静态 inject 不得包含 settings：缺该服务的部署会让整行不激活，升级成 dsh 启动失败');
  for (const name of ['tools', 'jobs', 'shell', 'shellEnv', 'subagents', 'timer', 'sessionProjections', 'agentPresets', 'agents', 'workingDirectory']) {
    assert.ok(declared.includes(name), `静态 inject 必须包含 ${name}`);
  }
  // 宿主半边没有 `ctx.get`（设置快照不查服务）、也不等任何服务；有
  // 运行时 `ctx.inject`：纪律段只等 systemPrompt（预设过滤两服务经
  // `ctx.get` 在 text 内**组稿期现读**——需求 §6.3：c 防线按目标会话实际预设
  // 过滤；不进等待名单，服务缺席 ⇒ 空串 ⇒ 段不出现，失效安全 = 关）与提问接线的
  // 三服务段（ask 批次登记要读会话/预设目录/子代理）。静态 inject 列表依旧不动、
  // 快照链依旧零服务依赖。除此之外的任何服务等待仍然禁止——`settings`
  // 那类"缺服务整行不激活"的等待形态没有回潮的理由。
  const hostCode = stripComments(read('lib/host.js'));
  const hostInjects = [...hostCode.matchAll(/ctx\.inject\(\s*(\[[^\]]*\])/g)].map((m) => m[1]);
  assert.deepEqual(hostInjects,
    ["['systemPrompt']", "['sessions', 'agentPresets', 'agents']"],
    '宿主半边只允许 R28 纪律段与 R30 提问接线两个运行时注入；其余服务等待仍禁止（快照链零服务依赖）');
  // 宿主半边的 `ctx.get` 只服务于纪律段 text 的预设过滤（sessions/agentPresets
  // 两服务的现读，各一处）——设置快照链（`attachSnapshotSource`）依旧零服务读取，
  // 其它任何服务探测都没有存在的理由。
  const hostGets = [...hostCode.matchAll(/ctx\.get\(\s*'([^']+)'\s*\)/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(hostGets)].sort(), ['agentPresets', 'sessions'],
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
  assert.match(code, /var hint = composeHint\(t, field, state\.effective\[field\.key\], fieldState\.text\);/,
    '说明行必须由 composeHint 以（生效值, 暂存文本）两输入拼出——输入段才有数据源');

  // ③ formatSeconds 行为（浏览器外可验证；本轮本地化——秒文本与亚秒短句走词典键，
  //    缺 t 的模块内路径回退内置英文档）：整数秒不带小数，小数保留两位，亚 10 ms
  //    显示「小于 0.01 秒」档（值只写秒文本——毫秒原值输入框里
  //    本来就有；正数不得读成 0 s——逐位键入时不给"读数归零"的错觉）。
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
  assert.equal(typeof product.formatSeconds, 'function', 'formatSeconds 必须导出（浏览器外判据）');
  const zhT = (key) => ({ 'readout.seconds': '{数值} 秒', 'readout.subSecond': '小于 0.01 秒' }[key]);
  assert.equal(product.formatSeconds(20000, zhT), '20 秒', '20000 ms → "20 秒"（zh 词典档）');
  assert.equal(product.formatSeconds(20000), '20 s', '缺 t 的模块内路径回退内置英文档');
  assert.equal(product.formatSeconds(1500, zhT), '1.5 秒', '1500 ms → "1.5 秒"');
  assert.equal(product.formatSeconds(250, zhT), '0.25 秒', '250 ms → "0.25 秒"');
  assert.equal(product.formatSeconds(4, zhT), '小于 0.01 秒', '4 ms → 亚 10 ms 短句（不得读成 0）');
  assert.equal(product.formatSeconds(9, zhT), '小于 0.01 秒', '9 ms → 亚 10 ms 上界内侧');
  assert.equal(product.formatSeconds(10, zhT), '0.01 秒', '10 ms → "0.01 秒"（恰好可表示）');
  assert.equal(product.formatSeconds(999, zhT), '1 秒', '999 ms → "1 秒"（两位舍入进位，不带拖零）');
  assert.equal(product.formatSeconds(0, zhT), '', '0 不得显示读数（不是有效的时长）');
  assert.equal(product.formatSeconds(-5, zhT), '', '负数不得显示读数');
  assert.equal(product.formatSeconds('x', zhT), '', '非数字不得显示读数');

  // ③-b composeHint 行为（两段形状、换行、分隔符、秒文本值、空姿态）：
  //    测试词典 `t` 的约定：键 + '|'；读数键带 `{值}` 占位（实现用 replace 填值——
  //    没有占位的桩会让"值没填进去"漏过）；秒/亚秒/未知键给可读桩。非毫秒字段
  //    无读数；两段相等也不隐藏；生效段不可核实时显示「未知」文字。
  assert.equal(typeof product.composeHint, 'function', 'composeHint 必须导出（读数拼接的浏览器外判据）');
  assert.equal(typeof product.draftReadout, 'function', 'draftReadout 必须导出（输入段姿态的浏览器外判据）');
  const tt = (key) => ({
    'readout.effective': 'readout.effective|{值}',
    'readout.input': 'readout.input|{值}',
    'readout.seconds': 'S:{数值}',
    'readout.subSecond': 'SUB',
    'readout.unknown': 'UNK'
  }[key] ?? `${key}|`);
  const msField = { key: 'defaultYieldMs', ms: true };
  const plainField = { key: 'jobKind' };
  /** 说明行 children → {desc, hasBr, eff, effClass, input, inClass}（结构读数，非字符串比对）。 */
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
      dot: list[3],
      eff: spans[0] === undefined ? undefined : textOf(spans[0]),
      effClass: spans[0] === undefined ? '' : String(spans[0].props.className),
      input: spans[1] === undefined ? undefined : textOf(spans[1]),
      inClass: spans[1] === undefined ? '' : String(spans[1].props.className)
    };
  };
  assert.equal(product.composeHint(tt, plainField, 20000, 'my-kind'),
    'hint.jobKind|', '非毫秒字段不得有任何读数段');
  let shape = shapeOf(product.composeHint(tt, msField, 20000, '20000'));
  assert.ok(shape.desc === 'hint.defaultYieldMs|' && shape.hasBr && shape.dot === ' · ',
    '毫秒字段的说明行 = 字段说明 + 换行 + 两段读数（行首不带点，与字段说明分行）');
  assert.equal(shape.eff, 'readout.effective|S:20', '生效段 = 标签 + 本地化秒文本（无毫秒、无等号）');
  assert.equal(shape.input, 'readout.input|S:20', '无草稿时输入段也在场（两段相等也不隐藏）');
  assert.ok(!shape.inClass.includes('ats-sec-invalid'), '合法草稿不得带非法标记');
  shape = shapeOf(product.composeHint(tt, msField, 500, '04321'));
  assert.equal(shape.eff, 'readout.effective|S:0.5');
  assert.equal(shape.input, 'readout.input|S:4.32', '输入段取解析值的换算（04321 → 4.32），未保存就反映键入');
  shape = shapeOf(product.composeHint(tt, msField, 500, '4'));
  assert.equal(shape.eff, 'readout.effective|S:0.5', '生效段不动');
  assert.equal(shape.input, 'readout.input|SUB', '逐位键入的中间态给亚 10 ms 读数（不得 0 s、不得消失）');
  shape = shapeOf(product.composeHint(tt, msField, 500, ''));
  assert.equal(shape.eff, 'readout.effective|S:0.5', '空草稿：生效段仍在');
  assert.equal(shape.input, 'readout.input|—', '空文本 → 输入段 — 占位（不残留旧读数、不给秒数）');
  assert.ok(!shape.inClass.includes('ats-sec-invalid'), '空草稿不是非法（清除覆盖的意图），不得标红');
  shape = shapeOf(product.composeHint(tt, msField, 500, '  '));
  assert.equal(shape.input, 'readout.input|—', '纯空白等同空文本（按 trim 后判空）');
  for (const bad of ['abc', '0', '-3']) {
    shape = shapeOf(product.composeHint(tt, msField, 500, bad));
    assert.equal(shape.input, 'readout.input|—', `${bad} → 输入段 — 占位`);
    assert.ok(shape.inClass.includes('ats-sec-invalid'), `${bad} → 输入段带非法标记（颜色侧走 state-error）`);
    assert.equal(shape.eff, 'readout.effective|S:0.5', `${bad} → 生效段仍在`);
  }
  // 生效值不可核实（undefined/非法）→「未知」文字（需求 5.7.4），不以 — 冒充；
  // 四「—」字段 hint 缺席（resolveCopy 对裸键名按缺席处理）时读数行独立在场
  //（说明文字退场、换行不出现）。桩词典对 hint.minYieldMs 返回裸键名模拟缺键。
  const ttNoHint = (key) => (key === 'hint.minYieldMs' ? key : tt(key));
  shape = shapeOf(product.composeHint(ttNoHint, { key: 'minYieldMs', ms: true }, undefined, '20000'));
  assert.equal(shape.eff, 'readout.effective|UNK', '生效值不可核实 → 未知文字（readout.unknown）');
  assert.ok(!shape.hasBr, '说明缺席时无换行（读数行独立在场）');
  assert.deepEqual(product.draftReadout(tt, '4321'), { fill: 'S:4.32', invalid: false }, 'draftReadout：正数 → 秒文本');
  assert.deepEqual(product.draftReadout(tt, ''), { fill: '—', invalid: false }, 'draftReadout：空 → — 不标非法');
  assert.deepEqual(product.draftReadout(tt, 'abc'), { fill: '—', invalid: true }, 'draftReadout：非数字 → — 标非法');
  assert.equal(product.ENTRY, 'async-tools-host', 'ENTRY 导出必须等于宿主行 id（三同串）');

  // ④ 槽位注册的**运行期**判据：静态 grep 只能证明"源码里出现过某个词"，
  //    证明不了"注册真的发生、键真的等于包名、绑定的是本包词典"。这一条同时就是
  //    可推翻对照：删掉卡片注册 → registrations 为空；改错槽键 → 键比对变红。
  const registrations = [];
  const published = [];
  const fakeCtx = {
    locale: { register: function () { return function () {}; } },
    configForms: {
      whileServed: function (ids, load) { return load(); },
      get: function () {
        return { getSnapshot: () => ({ status: 'ready', value: {}, user: {} }), subscribe: () => () => {}, mutate: async () => true };
      }
    },
    // ask 接线的 effect 需要 remote（$mount 挂命名空间）；本轮起不再注入
    // uiWorkspace（面板随会话渲染，跳转动作随座位一并退役）。
    remote: { $mount: function () { return Promise.resolve(function () {}); }, $on: function () { return function () {}; } },
    // connection/reset 是预设目录刷新通知的宿主接口（PRESET-BIND-01）。
    on: function () { return function () {}; },
    // uiSession 待回答域（设计 §4.3）：registerPendingInteraction 返回 publish。
    uiSession: {
      registerPendingInteraction: function () {
        return function (interaction, delegate) {
          published.push({ interaction, delegate });
          return function () {};
        };
      }
    },
    // ask 面板在 $mount 生效后经**动态** ctx.inject(['remote.async-tools-ask'])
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
  // ask 面板在 $mount promise 的微任务之后注册（真机同款顺序）——冲两轮微任务再数。
  await Promise.resolve();
  await Promise.resolve();
  // apply() 注册**两**个槽位：设置卡 + conversation.input.dock 独立槽 entry（ask
  // 面板随会话视图常驻渲染；座位与徽标已随 askUiSeat 退役）。
  assert.equal(registrations.length, 2, 'apply() 注册一张设置卡 + 一个 input.dock 槽 entry');
  const registered = registrations[0].options;
  assert.equal(registered.name, 'plugins.bundle.config', '槽位名必须是 plugins.bundle.config（bundle 页槽）');
  assert.equal(registered.key, 'dsh-async-tools', 'bundle 槽的键必须是被配置的包名');
  assert.equal(registered.key, product.PACKAGE_NAME, '槽键必须等于包名常量（不是 `<包名>#<行 id>`）');
  assert.equal(product.SLOT_NAME, 'plugins.bundle.config', 'SLOT_NAME 导出必须与注册的槽一致');
  assert.equal(registered.locale, 'settings.async-tools', '卡片必须绑本插件的词典命名空间');
  assert.equal(typeof registrations[0].Component, 'function', '注册的必须是卡片组件');
  // input.dock 独立槽 entry（设计 §4.3，ASK-APPROVAL-VISIBILITY-01）：会话列表
  // 槽——面板常驻会话视图、不与原生待回答互斥；inject 递 ask 模型。list 槽以
  // `id` 作条目身份、`order` 参与同列排序（宿主 SlotCore.register 合约；以 key
  // 登记会被拒，见 ask-takeover 的 DOCK-REG）。
  const entry = registrations[1].options;
  assert.equal(entry.name, 'conversation.input.dock', 'ask 面板 = conversation.input.dock 独立槽 entry');
  assert.equal(entry.id, 'dsh-async-tools', 'dock entry 条目身份 = 包名');
  assert.equal(entry.order, 30, 'dock entry 排在宿主 todo 0／forge 5／goal 10／queue 20 之后');
  assert.equal(typeof entry.inject, 'function', 'entry 必须带 inject（把 ask 模型递进组件）');
  assert.equal(typeof registrations[1].Component, 'function', 'entry 注册的是 AskPanel 组件');
  const carrier = new product.AtsAskInteraction('session-x', 'question');
  assert.equal(carrier.key, 'dsh-async-tools-ask:session-x', '载体 key 按会话命名空间化');
  assert.equal(carrier.kind, 'question', '载体 kind 恒 question（待回答只反映在等题，优先级固定 -1）');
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
  // 嵌套形状（真机 describe 把 22 字段展平在 `settings` 键下——毫秒说明行的读数
  // 才有东西可换算；client.js 经 makeSettingsScopeView 适配官方模型的平铺寻址）。
  const DEFAULTS = {
    defaultYieldMs: 20000, minYieldMs: 20000, maxYieldMs: 600000,
    defaultWaitMs: 30000, minWaitMs: 20000, maxWaitMs: 600000,
    pollIntervalMs: 500, maxResultChars: 12000,
    jobKind: 'async-command', subagentProvider: '', uiLang: 'auto', agentLang: 'en',
    silentFailureGuard: false,
    askTakeover: false, askTimeoutMs: 60000, askExtendMs: 60000, askUiSeat: 'sidebar',
    boundPresets: ['dsh-async', 'dsh-async-create'],
    tokenOptimization: false, tokenPresetChoices: {}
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
  let mutateOk = true;
  let mutateRejects = false; // ⑤b：传输层断连形态（无可确认的保存结果）
  const controller = {
    getSnapshot: () => current,
    subscribe: (listener) => {
      listeners.push(listener);
      return () => {
        const at = listeners.indexOf(listener);
        if (at >= 0) listeners.splice(at, 1);
      };
    },
    mutate: async (ops, rev) => {
      mutateCalls.push({ ops, rev });
      if (mutateRejects) throw new Error('transport cut');
      return mutateOk;
    }
  };
  const asked = [];
  const registrations = [];
  product.apply({
    locale: { register: () => () => {} },
    configForms: {
      whileServed: (ids, load) => load(),
      get: (id) => { asked.push(id); return controller; }
    },
    // ask 接线需要 remote（$mount）与 uiSession（待回答域）。$on/on 是预设目录
    // 刷新通知的宿主接口（PRESET-BIND-01）。本轮起不再注入 uiWorkspace。
    remote: { $mount: () => Promise.resolve(() => {}), $on: () => () => {} },
    on: () => () => {},
    uiSession: {
      registerPendingInteraction: () => () => () => {}
    },
    // ask 座位经 $mount 后的动态 ctx.inject 装配（注入即回调）；预设目录服务
    //（remote.agentPresets）同形态注入——目录里放两个预设供绑定块渲染。
    inject: (list, fn) => fn({ remote: {
      'async-tools-ask': {},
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
  const Card = registrations[0];
  // 测试词典约定：键 + '|'；读数键带 `{值}` 占位（实现用 replace 填值——没有占位的桩
  // 会让"值没填进去"漏过）；秒/亚秒/未知键给可读桩。真机上 props.t 是宿主翻译函数，
  // 语义相同。
  const t = (key) => ({
    'readout.effective': 'readout.effective|{值}',
    'readout.input': 'readout.input|{值}',
    'readout.seconds': 'S:{数值}',
    'readout.subSecond': 'SUB',
    'readout.unknown': 'UNK'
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

  // ① 渲染本身：**props 里没有 `form`**（bundle 槽不传）。值必须来自控制器。
  //    判据 1：六组全部字段逐项在场，id = `plugin-config-<键>`。渐进披露（设计
  //    §5.5）：默认开 = 适用预设/待答问题/语言，默认收 = 命令与等待/发送给
  //    Agent 的内容/高级设置＋「等待与加时」子组——先断默认开合，再展开收起组
  //    做全字段断言（开合是纯显示，不碰草稿）。
  let tree = renderCard();
  // `configForms.get` 被调**两次**：ask 模型在 apply 期取一次（待答界面），
  // 卡片模型在挂载期取一次——两次都必须按 entry id（不是按包名）。
  assert.deepEqual(asked, ['async-tools-host', 'async-tools-host'], 'ask 模型与卡片都必须按 entry id 向 configForms 取控制器（不是按包名）');
  assert.equal(listeners.length, 2, '卡片模型与 ask 模型各订阅控制器恰好一次（bind 一次 + 订阅一次）');
  const groupHead = (aTree, key) => findNode(aTree, (node) =>
    node.type === 'button' && node.props['aria-controls'] === `ats-group-${key}`);
  const GROUP_KEYS = ['presets', 'ask', 'askTimed', 'commands', 'agentContent', 'tokenOptimization', 'goalManagement', 'advanced', 'language'];
  for (const key of GROUP_KEYS) {
    assert.ok(groupHead(tree, key) !== undefined, `组 ${key} 的折叠头必须在场（aria-controls 关联组 region）`);
  }
  assert.equal(groupHead(tree, 'presets').props['aria-expanded'], 'true', '适用预设组默认展开');
  assert.equal(groupHead(tree, 'ask').props['aria-expanded'], 'true', '待答问题组默认展开');
  assert.equal(groupHead(tree, 'language').props['aria-expanded'], 'true', '语言组默认展开');
  assert.equal(groupHead(tree, 'tokenOptimization').props['aria-expanded'], 'true', 'Token 优化组默认展开（总开关直接可查，设计 §5.5）');
  assert.equal(groupHead(tree, 'goalManagement').props['aria-expanded'], 'true', '目标继续组默认展开（单开关直接可查，需求 5.5/§3.5）');
  assert.equal(groupHead(tree, 'askTimed').props['aria-expanded'], 'false', '等待与加时子组默认收起');
  assert.equal(groupHead(tree, 'commands').props['aria-expanded'], 'false', '命令与等待组默认收起');
  assert.equal(groupHead(tree, 'agentContent').props['aria-expanded'], 'false', '发送给 Agent 的内容组默认收起');
  assert.equal(groupHead(tree, 'advanced').props['aria-expanded'], 'false', '高级设置组默认收起');
  // 折叠视觉锚（设计 §4.1/§4.2；B1 与 S1/S2 的实现审查）：组卡 data-open 与组头
  // aria-expanded 同值；收起组的组体不在 DOM；组头首个子元素是前导 12px 箭头
  //（aria-hidden，开合语义只由按钮的 aria-expanded 承担），标题在箭头之后；
  // 展开组组体同时挂 ats-group-region 与 ats-group-body（B1 的级联前提）。
  const groupSection = (aTree, key) => findNode(aTree, (node) =>
    node.type === 'section' && typeof node.props.className === 'string'
    && node.props.className.split(' ').includes('ats-group-card')
    && findNode(node, (inner) => inner.type === 'button'
      && inner.props['aria-controls'] === `ats-group-${key}`) !== undefined);
  const headChildren = (aTree, key) => {
    const children = groupHead(aTree, key).props.children;
    return Array.isArray(children) ? children : [children];
  };
  for (const key of GROUP_KEYS) {
    const head = groupHead(tree, key);
    const chevron = headChildren(tree, key)[0];
    assert.equal(chevron?.props?.className, 'ats-group-chevron',
      `组 ${key} 的首个子元素必须是前导箭头（标题之前）`);
    assert.equal(chevron.props['aria-hidden'], 'true', '箭头 aria-hidden（开合语义由按钮承担）');
    assert.equal(chevron.props.children?.type, 'svg', '箭头内是 svg');
    assert.deepEqual([chevron.props.children.props.width, chevron.props.children.props.height],
      [12, 12], '箭头几何 12×12（宿主设置组同档）');
    const titleAt = headChildren(tree, key).findIndex((node) =>
      node !== null && node.type === 'span'
      && (node.props.className === 'ats-group-title' || node.props.className === 'ats-subgroup-title'));
    assert.ok(titleAt > 0, `组 ${key} 的标题必须排在箭头之后`);
  }
  // data-open 只挂在顶层组卡（子组 askTimed 没有自己的 section）；按顶层键核对同值。
  for (const key of GROUP_KEYS.filter((candidate) => candidate !== 'askTimed')) {
    const head = groupHead(tree, key);
    const section = groupSection(tree, key);
    assert.ok(section !== undefined, `组 ${key} 必须以 section.ats-group-card 包住组头`);
    assert.equal(section.props['data-open'], head.props['aria-expanded'],
      `组 ${key} 的 data-open 必须与组头 aria-expanded 同值`);
  }
  for (const key of ['askTimed', 'commands', 'agentContent', 'advanced']) {
    assert.equal(findNode(tree, (node) => node.type === 'div' && node.props.id === `ats-group-${key}`),
      undefined, `收起组 ${key} 的组体必须不渲染（渐进披露是真卸载）`);
  }
  assert.equal(findNode(tree, (node) => node.type === 'div' && node.props.id === 'ats-group-presets')
    .props.className, 'ats-group-region ats-group-body',
  '展开组组体保留 ats-group-region 并追加 ats-group-body（设计 §4.1）');
  // B1 的样式级断言（与 G7b／token-guidance 的规则声明表成例同套写法）：解析
  // ENUM_CSS 的规则声明表，只取能匹配单个元素的复合类选择器；按「特异度优先、
  // 同特异度源序在后」挑出生效 padding。修前组体（同时挂两个类）被排在后面的
  // .ats-group-region 压成 0 0 8px ⇒ 左右 0，本断言红。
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
  const bodyPadding = paddingWinnerOf(['ats-group-region', 'ats-group-body']);
  assert.ok(bodyPadding !== null, '组体的左右内距必须有 CSS 规则声明');
  const paddingParts = bodyPadding.padding.split(/\s+/).map((token) => {
    if (token === '0') return 0;
    const px = /^([\d.]+)px$/.exec(token);
    return px === null ? NaN : Number(px[1]);
  });
  const padding = paddingParts.length === 1
    ? [0, 1, 2, 3].map(() => paddingParts[0])
    : paddingParts.length === 2
      ? [paddingParts[0], paddingParts[1], paddingParts[0], paddingParts[1]]
      : paddingParts.length === 3
        ? [paddingParts[0], paddingParts[1], paddingParts[2], paddingParts[1]]
        : paddingParts;
  assert.equal(padding.length, 4, 'padding 简写必须能解析成四边');
  assert.ok(padding.every(Number.isFinite), `组体 padding 必须是 px 值（实得 ${bodyPadding.padding}）`);
  assert.ok(padding[3] >= 14 && padding[1] >= 14,
    `组体左右内距必须 ≥14px（实得 ${bodyPadding.padding}，来自 ${bodyPadding.selector}）`);
  assert.equal(bodyPadding.specificity, 2,
    '组体 padding 必须来自复合选择器（同特异度的单类规则只能靠源序，B1 即由此失效）');
  // 收起组的字段不在 DOM（渐进披露的真语义——不是 CSS 隐藏）。
  assert.equal(inputById(tree, 'plugin-config-jobKind'), undefined,
    '默认收起组（高级设置）的字段不得在 DOM——渐进披露是真卸载不是视觉隐藏');
  for (const key of ['askTimed', 'commands', 'agentContent', 'advanced']) {
    groupHead(tree, key).props.onClick();
  }
  tree = renderCard();
  for (const key of GROUP_KEYS) {
    assert.equal(groupHead(tree, key).props['aria-expanded'], 'true', `展开后组 ${key} 常驻展开（开合态由卡片层持有）`);
  }
  // 组说明（四「—」共用组说明字段——设计 §5.5/§5.6）：常驻组头下，不随开合退场。
  assert.ok(textOf(tree).join('').includes('groupNote.yieldRange|'),
    '命令与等待组必须常驻组说明（yieldRange——首次等待四字段共用）');
  assert.ok(textOf(tree).join('').includes('groupNote.waitRange|'),
    '命令与等待组必须常驻组说明（waitRange——单次等待四字段共用）');
  const inputs = collectByType(tree, 'input').filter((node) => node.props.type !== 'checkbox');
  const selects = collectByType(tree, 'select');
  // 12 个值字段（10 预算 + askTimeoutMs + askExtendMs）、2 个枚举下拉
  //（两语言；askUiSeat 已退役——需求 §5.1/设计 §4.3）。预设绑定块的复选框
  //（type=checkbox）不算值字段输入框。DOM 呈现序 = **组序**（渐进披露的分组
  // 顺序），不是 FIELDS 平铺序——期望序由 FIELD_GROUPS 展平（组字段 + 子组
  // 字段；绑定/开关不进值字段清单）。
  const domFieldOrder = [];
  for (const group of product.FIELD_GROUPS) {
    if (group.fields !== undefined) domFieldOrder.push(...group.fields);
    if (group.sub !== undefined) domFieldOrder.push(...group.sub.fields);
  }
  assert.equal(inputs.length, 12, '十二个值字段必须以官方 input 在场（10 预算 + R30 askTimeoutMs + askExtendMs）');
  assert.equal(selects.length, 3, '三个下拉在场：Token 块的预设选择器 + 两个语言枚举（askUiSeat 已退役；Token 选择器是块控件不是枚举字段）');
  const expectedDomInputKeys = domFieldOrder
    .filter((key) => ['boundPresets', 'askTakeover', 'silentFailureGuard',
      'workflowProgressLog', 'fullCommandEcho', 'tokenOptimization', 'agentManageGoal', 'uiLang', 'agentLang'].indexOf(key) === -1);
  assert.deepEqual(inputs.map((node) => node.props.id),
    expectedDomInputKeys.map((key) => `plugin-config-${key}`),
    '值字段身份必须按 id 逐项核对（判据 1，FIELD_GROUPS 组序——渐进披露的呈现序）');
  const expectedDomSelectKeys = domFieldOrder
    .filter((key) => key === 'uiLang' || key === 'agentLang');
  // Token 组在语言组之前（需求 5.5 组序）：预设选择器（块内控件）先于两语言下拉。
  assert.deepEqual(selects.map((node) => node.props.id),
    ['plugin-config-tokenPresetChoices-preset', ...expectedDomSelectKeys.map((key) => `plugin-config-${key}`)],
    '下拉身份必须按 id 逐项核对（Token 预设选择器 + 语言组内 uiLang 在 agentLang 前）');
  // 六个布尔开关（提问接管 + 两个展示开关 + Token 优化总开关 + 目标继续 +
  // 静默失败防护）：控件本体是自绘 role="switch" 按钮（UI-SETTINGS-AX：官方
  // P.Switch 收不了 id/aria 关联），不进 input/select 的 id 清单——按无障碍属
  // 性（role/aria-label/aria-checked）钉在场；id/label-for/aria-describedby 由
  // ② 段的统一循环钉（不再豁免）。DOM 序 = 组序（ask → agentContent →
  // tokenOptimization → goalManagement → advanced）。Token 块内 16 条纪律
  // 开关在收起的子组里，默认不在 DOM（展开断言在 token 专测文件）。
  const switchButtons = collectByType(tree, 'button').filter((node) => node.props.role === 'switch');
  assert.equal(switchButtons.length, 6, '六个布尔开关必须以 role=switch 的按钮在场（askTakeover/workflowProgressLog/fullCommandEcho/tokenOptimization/agentManageGoal/silentFailureGuard）');
  assert.equal(switchButtons[0].props['aria-label'], 'askTakeover|',
    'R30 总开关无障碍名 = 可见标签（桩词典约定键 + \'|\'）');
  assert.equal(switchButtons[0].props['aria-checked'], false, 'R30 总开关默认关（零行为硬性边界的界面证据）');
  assert.equal(switchButtons[1].props['aria-label'], 'workflowProgressLog|',
    '展示开关同形：无障碍名 = 可见标签');
  assert.equal(switchButtons[1].props['aria-checked'], false, 'workflowProgressLog 默认关（需求 9.3.4）');
  assert.equal(switchButtons[2].props['aria-label'], 'fullCommandEcho|',
    '展示开关同形：无障碍名 = 可见标签');
  assert.equal(switchButtons[2].props['aria-checked'], false, 'fullCommandEcho 默认关（需求 9.3.4）');
  assert.equal(switchButtons[3].props['aria-label'], 'tokenOptimization|',
    'Token 总开关无障碍名 = 可见标签');
  assert.equal(switchButtons[3].props['aria-checked'], false, 'Token 优化默认关（未经用户同意不注入可选纪律，需求 §3.6）');
  assert.equal(switchButtons[4].props['aria-label'], 'agentManageGoal|',
    '目标继续开关无障碍名 = 可见标签');
  assert.equal(switchButtons[4].props['aria-checked'], false, '目标继续默认关（未经用户同意不提供继续写入入口，需求 §3.5）');
  assert.equal(switchButtons[5].props['aria-label'], 'silentFailureGuard|',
    '开关的无障碍名 = 可见标签');
  assert.equal(switchButtons[5].props['aria-checked'], false, '默认关：无覆盖时开关显示生效姿态 false');
  // 开关字段的说明行与值/枚举字段同形（p + id），文案走同一条 hint 通道——在此钉住，
  // 补足 ② 循环豁免后的结构覆盖。
  const flagMessage = findNode(tree, (node) =>
    node.type === 'p' && node.props.id === 'plugin-config-silentFailureGuard-message');
  assert.ok(flagMessage !== undefined, '开关字段必须有说明行（判据 2 的结构同形）');
  assert.ok(String(flagMessage.props.children).includes('hint.silentFailureGuard|'),
    '开关说明行必须带该字段的说明文案');
  const expectedKeys = product.FIELDS.map((field) => field.key);
  // Token 选择器的选项来自预设目录（两跳 promise 的首读：loading → ready）——
  // 冲几轮微任务再重渲染，选项才是目录桩的两预设（绑定块同源同拍）。
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  tree = renderCard();
  const readySelects = collectByType(tree, 'select');
  // 三个下拉的选项集（Token 预设选择器＝目录桩的两预设；语言两枚举）。
  assert.deepEqual(readySelects.map((node) => node.props.children.map((option) => option.props.value)),
    [['dsh-async', 'dsh-async-create'], ['auto', 'zh', 'en'], ['en', 'zh']], '选项集就是契约（Token 选择器＝目录预设；语言组内 uiLang 在前；askUiSeat 退役后无更多枚举）');
  assert.equal(inputById(tree, 'plugin-config-uiLang').props.value, 'auto',
    '无覆盖时下拉显示生效值（不是空选项——下拉为空等于丢掉当前生效值，硬性条目①）');
  assert.equal(inputById(tree, 'plugin-config-askUiSeat'), undefined,
    'askUiSeat 退役：设置页不得再有该字段的控件（需求 §5.1/设计 §4.3）');

  // ② label↔id 绑定 + 说明行（判据 2 的结构；0.5px 分隔线是计算样式，真机探针验）。
  // 布尔开关自绘后（UI-SETTINGS-AX）不再豁免：button[id] 也是控件本体，label
  // `for`/`aria-describedby` 判据与 select/input 同一条。块状字段不进：预设
  // 绑定块与 Token 选择块有自己的头注/帮助/读数结构（P18/P19 与 token 专测
  // 单独钉），不复用字段壳的 for/id 契约。
  const controlById = (aTree, id) => findNode(aTree, (node) =>
    (node.type === 'input' || node.type === 'select'
      || (node.type === 'button' && node.props.role === 'switch')) && node.props.id === id);
  // 四「—」共用组说明字段（设计 §5.5/§5.6）：无字段级 hint——说明行只剩读数
  //（读数不退场），hint 文案断言对其豁免、由组说明键承载（上方已断言）。
  const SHARED_NOTE_KEYS = ['minYieldMs', 'maxYieldMs', 'minWaitMs', 'maxWaitMs'];
  for (const key of expectedKeys.filter((k) => k !== 'boundPresets' && k !== 'tokenPresetChoices')) {
    const control = controlById(tree, `plugin-config-${key}`);
    const label = findNode(tree, (node) =>
      node.type === 'label' && node.props.htmlFor === `plugin-config-${key}`);
    assert.ok(label !== undefined, `字段 ${key} 的 label 必须以 for=<id> 绑定控件`);
    const message = findNode(tree, (node) => node.type === 'p' && node.props.id === `plugin-config-${key}-message`);
    assert.ok(message !== undefined, `字段 ${key} 必须有说明/错误行（aria-describedby 的指向）`);
    if (!SHARED_NOTE_KEYS.includes(key)) {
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
      eff: spans[0] === undefined ? undefined : textOf(spans[0]),
      input: spans[1] === undefined ? undefined : textOf(spans[1]),
      inClass: spans[1] === undefined ? '' : String(spans[1].props.className)
    };
  };
  const msKeys = product.FIELDS.filter((field) => field.ms).map((field) => field.key);
  for (const key of msKeys) {
    const readout = readoutOf(tree, key);
    if (!SHARED_NOTE_KEYS.includes(key)) {
      assert.ok(readout.desc.startsWith(`hint.${key}|`), `毫秒字段 ${key} 的说明行第一行必须是字段说明`);
      assert.ok(readout.hasBr, `毫秒字段 ${key} 的读数必须与字段说明换行（行首不带点）`);
    }
    assert.match(String(readout.eff), /^readout\.effective\|S:[\d.]+$/,
      `毫秒字段 ${key} 的生效段 = 标签 + 本地化秒文本（恒显示）`);
    assert.match(String(readout.input), /^readout\.input\|S:[\d.]+$/,
      `毫秒字段 ${key} 无草稿时输入段也在场（两段相等也不隐藏）`);
  }
  const poll = () => readoutOf(tree, 'pollIntervalMs');
  assert.equal(poll().eff, 'readout.effective|S:0.5', 'defaultYieldMs=20000 之外：生效段 = 生效值换算（500 → 0.5 s）');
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
  assert.equal(poll().eff, 'readout.effective|S:0.5', '键入 4（未保存）：生效段不动');
  assert.equal(poll().input, 'readout.input|SUB',
    '键入 4（未保存）：输入段当场 = 亚 10 ms 读数（不得 0 s），读数接的是草稿');
  inputById(tree, 'plugin-config-pollIntervalMs').props.onChange({ target: { value: '04321' } });
  tree = renderCard();
  assert.equal(poll().input, 'readout.input|S:4.32', '键入 04321：输入段显示解析值的换算（不是生效值）');
  inputById(tree, 'plugin-config-pollIntervalMs').props.onChange({ target: { value: 'not-a-number' } });
  tree = renderCard();
  // 契约（需求 §5.4／§5.6）：非法原因行（-invalid）是**附加**，常驻说明行（-message）
  // 与双读数不被顶掉——非数字草稿的输入段给 — 占位并标红，生效段照常。
  const invalidLineOf = (aTree, key) => findNode(aTree,
    (node) => node.type === 'p' && node.props.id === `plugin-config-${key}-invalid`);
  assert.equal(String(invalidLineOf(tree, 'pollIntervalMs')?.props.children), 'invalidNumber|',
    '非数字 → 原因行（-invalid）= invalidNumber 档');
  assert.equal(poll().eff, 'readout.effective|S:0.5', '非法态常驻行的生效段照常显示（不被原因行顶掉）');
  assert.equal(poll().input, 'readout.input|—', '非法草稿的输入段给 — 占位（不给误导性秒数）');
  assert.ok(poll().inClass.includes('ats-sec-invalid'), '非法草稿的输入段标红');
  inputById(tree, 'plugin-config-pollIntervalMs').props.onChange({ target: { value: '0' } });
  tree = renderCard();
  // FIELD_MIN 进 parse（§5.4 下界补齐）后：'0' 可解析但低于下界 1 → 官方非法通道
  // 的 belowRange 档走原因行（保存经 state.invalid 禁用），常驻读数同形保留。
  assert.equal(String(invalidLineOf(tree, 'pollIntervalMs')?.props.children), 'invalidBelow|',
    '0（可解析、低于下界 1）：belowRange 档走原因行（min 在 parse 里拦）');
  assert.equal(poll().eff, 'readout.effective|S:0.5', '下界非法态常驻行的生效段照常显示');
  assert.equal(poll().input, 'readout.input|—', '下界非法草稿的输入段同样给 — 占位');
  inputById(tree, 'plugin-config-pollIntervalMs').props.onChange({ target: { value: '' } });
  tree = renderCard();
  assert.equal(poll().input, 'readout.input|—', '清空 → 输入段 — 占位');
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
  // 组级标记（S1/S2）：脏字段让所属组头出现宿主 P.Tag（neutral）；标记不靠自绘
  // pill 底色，收起后仍在——它是收起组里唯一的状态入口。
  const markIn = (head, tone, text) => findNode(head, (node) => node.type === 'span'
    && node.props['data-tone'] === tone && textOf(node).join('') === text);
  const advancedHead = groupHead(tree, 'advanced');
  const unsavedMark = markIn(advancedHead, 'neutral', 'group.unsaved|');
  assert.ok(unsavedMark !== undefined, '有未保存修改 ⇒ 组头出现宿主 Tag（tone=neutral）');
  assert.equal(unsavedMark.props.className, undefined,
    '组级标记不复用自绘 .ats-group-mark 的 hover 底色 pill');
  advancedHead.props.onClick();   // 收起 advanced（纯显示，不碰草稿）
  tree = renderCard();
  assert.equal(groupHead(tree, 'advanced').props['aria-expanded'], 'false',
    '点击组头后 aria-expanded 翻转为 false');
  assert.equal(groupSection(tree, 'advanced').props['data-open'], 'false', 'data-open 随之翻转');
  assert.equal(findNode(tree, (node) => node.type === 'div' && node.props.id === 'ats-group-advanced'),
    undefined, '收起后组体不渲染');
  assert.ok(markIn(groupHead(tree, 'advanced'), 'neutral', 'group.unsaved|') !== undefined,
    '收起后组级标记仍在（唯一状态入口）');
  groupHead(tree, 'advanced').props.onClick();   // 恢复展开，后续相位沿用
  tree = renderCard();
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
  assert.ok(markIn(groupHead(tree, 'commands'), 'warning', 'group.invalid|') !== undefined,
    '有设置需要修正 ⇒ 组头出现宿主 Tag（tone=warning）');
  assert.ok(markIn(groupHead(tree, 'commands'), 'neutral', 'group.unsaved|') !== undefined,
    '同一组同时有未保存修改时两枚标记并存（文案区分状态，不依赖颜色）');
  assert.match(String(findNode(tree, (node) => node.type === 'p' && node.props.id === 'plugin-config-pollIntervalMs-invalid').props.children),
    /invalidNumber\|/, '非法原因行（-invalid）必须给出原因文案');
  assert.equal(poll().eff, 'readout.effective|S:0.5',
    '非法态常驻说明行（-message）不得被原因行顶掉——生效段仍在（需求 §5.4 回归钉）');
  assert.equal(poll().input, 'readout.input|—', '非法态常驻行的输入段照常给 — 占位');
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

  // ⑤b 无可确认结果（SETTINGS-FEEDBACK-01，需求 5.7.4 行 708）：传输层断连
  //（mutate 拒绝）→ 官方失败横幅按渲染时结局换 saveUnconfirmed 文案，草稿保留。
  mutateRejects = true;
  inputById(tree, 'plugin-config-pollIntervalMs').props.onChange({ target: { value: '700' } });
  tree = renderCard();
  await buttonByLabel(tree, 'save|').props.onClick();
  tree = renderCard();
  assert.ok(textOf(tree).join('').includes('saveUnconfirmed|'),
    '无可确认结果：失败横幅换 saveUnconfirmed 文案（按渲染时最新结局取文）');
  assert.ok(!textOf(tree).join('').includes('saveFailed|'),
    '同一横幅位不再冒 saveFailed（确认拒绝与未确认分档，行 707/708）');
  assert.equal(inputById(tree, 'plugin-config-pollIntervalMs').props.value, '700',
    '未确认的保存同样保留草稿（不自动重发）');
  // ⑤c 成功确认行（SETTINGS-FEEDBACK-01）：结局＝saved 且非脏 →「设置已保存。」
  // 短暂在场（role=status）；再次编辑（脏）→ 让位。
  mutateRejects = false;
  const savedNote = () => findNode(tree, (node) => node.type === 'p'
    && node.props.className === 'ats-group-note' && node.props.role === 'status'
    && textOf(node).join('') === 'saved|');
  inputById(tree, 'plugin-config-pollIntervalMs').props.onChange({ target: { value: '800' } });
  tree = renderCard();
  assert.equal(savedNote(), undefined, '有未保存修改时成功确认行不在场');
  await buttonByLabel(tree, 'save|').props.onClick();
  replace(snapshot(11, { pollIntervalMs: 800 }, { pollIntervalMs: 800, jobKind: 'my-kind' }));
  tree = renderCard();
  assert.notEqual(savedNote(), undefined, '成功确认且非脏：设置已保存行在场（role=status）');
  assert.ok(!textOf(tree).join('').includes('saveUnconfirmed|'),
    '成功保存换回常规状态（未确认横幅退场）');
  inputById(tree, 'plugin-config-pollIntervalMs').props.onChange({ target: { value: '900' } });
  tree = renderCard();
  assert.equal(savedNote(), undefined, '再次编辑（脏）→ 确认行让位（短暂在场语义）');
  // 收尾：把 ⑤c 的演示草稿存掉（staged 清空——⑥ 的覆盖徽标断言按 user 层单键数）。
  await buttonByLabel(tree, 'save|').props.onClick();
  replace(snapshot(12, { pollIntervalMs: 900 }, { pollIntervalMs: 900, jobKind: 'my-kind' }));
  tree = renderCard();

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
  // 重新挂载 = 全新 hook 状态：渐进披露回到默认开合（设计 §5.5），重开收起组
  // 再核对字段（卸载丢弃断言的对象在高级设置组里）。
  for (const key of ['askTimed', 'commands', 'agentContent', 'advanced']) {
    groupHead(tree, key).props.onClick();
  }
  tree = renderCard();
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
  assert.equal(ro.eff, 'readout.effective|S:20',
    '只读态两段读数必须仍在位（判据 11：读数不随 writable 消失）');
  assert.equal(ro.input, 'readout.input|S:20', '只读态输入段仍在位（= 生效值，无草稿可言）');
  assert.ok(ro.hasBr, '只读态读数仍与字段说明换行');
  current = savedSnapshot;
  for (const listener of listeners) listener();
  tree = renderCard();

  // ⑧ 订阅纪律：挂载时恰好两个 scope 订阅（卡片 + ask 模型），卸载解掉、重挂
  //    再建（不累积）。
  assert.equal(listeners.length, 2,
    '订阅必须只建立一次（卡片与 ask 各一）——每次渲染都重订阅会在真机上累积监听器（泄漏）');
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
    uiSession: { registerPendingInteraction: () => () => () => {} },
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

  // ① 帮助按钮清单（渐进披露下的全量口径）：先展开全部收起组（含「等待与加时」
  //    子组），此后 15 个有帮助正文的可编辑项（19 字段壳中 4 个「—」共用组说明
  //    字段无字段级帮助——设计 §5.5/§5.6）＋ 1 个组级帮助（命令与等待组的
  //    groupRanges）＝ 16 个问号按钮。预设绑定块复用同一帮助模式（help.boundPresets）。
  let tree = renderCard();
  for (const key of ['askTimed', 'commands', 'agentContent', 'advanced']) {
    const head = findNode(tree, (node) =>
      node.type === 'button' && node.props['aria-controls'] === `ats-group-${key}`);
    if (head !== undefined && head.props['aria-expanded'] === 'false') head.props.onClick();
  }
  tree = renderCard();
  const buttons = helpButtons(tree);
  assert.equal(buttons.length, 16,
    '16 个帮助按钮（15 个有正文的可编辑项 + 命令与等待组的组级帮助；四「—」字段无字段级帮助）');
  for (const button of buttons) {
    assert.equal(button.props.type, 'button', '帮助按钮必须 type=button（不提交表单）');
    assert.ok(typeof button.props['aria-controls'] === 'string'
      && button.props['aria-controls'].endsWith('-help'), 'aria-controls 必须指向帮助区 id');
    assert.equal(button.props['aria-expanded'], false, '初始收起');
    assert.ok(button.props['aria-label'].endsWith('的说明'),
      `可访问名必须来自 help.a11yName 模板（实得 ${String(button.props['aria-label'])}）`);
    assert.ok(findNode(button, (node) => node.type === 'svg'
      && node.props['data-icon'] === 'question-outline-regular') !== undefined,
      '按钮图标必须是替身的 IconQuestionOutlineRegular（带圈问号）');
  }
  assert.equal(helpButtonOf(tree, 'defaultYieldMs').props['aria-label'],
    '默认首次等待（毫秒）的说明', '可访问名必须含字段名称（需求 §5.6）');

  // ② 点击展开 region#<id>-help（role=region、分段渲染），再点收起；开合只影响本字段
  //    （替身 hook 槽按组件＋元素 key 分槽——19 个同函数实例互踩时这条必红）。
  helpButtonOf(tree, 'defaultYieldMs').props.onClick();
  tree = renderCard();
  let region = regionOf(tree, 'defaultYieldMs');
  assert.ok(region !== undefined, '点击后必须渲染展开区 div#<id>-help');
  assert.equal(region.props.role, 'region', '展开区必须带 role=region');
  assert.equal(region.props['aria-label'], '默认首次等待（毫秒）的说明',
    '展开区 aria-label 与按钮可访问名同名');
  const paragraphs = (region.props.children || []).filter((child) => child.type === 'p');
  assert.ok(paragraphs.length >= 2, `正文按 \\n\\n 分段渲染（实得 ${String(paragraphs.length)} 段）`);
  const helpText = textOf(region).join('');
  assert.ok(helpText.startsWith('例如，首次等待设为 20 秒。'),
    '首段是用户要看的话（本轮定稿：示例在前）');
  assert.ok(helpText.includes('配置键：defaultYieldMs'), '第二段保留原配置键行（技术标识不丢）');
  assert.ok(helpText.includes('就直接拿到结果') && helpText.includes('先拿到作业编号'),
    '首次等待示例必须区分「直接拿到结果」与「先拿到作业编号」');
  assert.equal(helpButtonOf(tree, 'defaultYieldMs').props['aria-expanded'], true, '展开后 aria-expanded=true');
  assert.ok(regionOf(tree, 'defaultWaitMs') === undefined,
    '开合只影响本字段——同函数其他实例的帮助区不得跟着出现（组件＋key 分槽的红判据）');
  assert.equal(helpButtonOf(tree, 'defaultWaitMs').props['aria-expanded'], false,
    '其他字段的按钮保持收起');

  // ③ aria-describedby：展开时并入帮助区 id（官方控件同形），收起时只有说明行。
  const yieldInput = findNode(tree, (node) => node.type === 'input'
    && node.props.id === 'plugin-config-defaultYieldMs');
  assert.equal(yieldInput.props['aria-describedby'],
    'plugin-config-defaultYieldMs-message plugin-config-defaultYieldMs-help',
    '展开时 aria-describedby = 说明行 id + 帮助区 id（空格连接）');
  helpButtonOf(tree, 'defaultYieldMs').props.onClick();
  tree = renderCard();
  assert.ok(regionOf(tree, 'defaultYieldMs') === undefined, '再点收起——展开区节点不渲染');
  assert.equal(findNode(tree, (node) => node.type === 'input'
    && node.props.id === 'plugin-config-defaultYieldMs').props['aria-describedby'],
    'plugin-config-defaultYieldMs-message', '收起时 aria-describedby 回到只有说明行 id');

  // ④ 开合无副作用（需求 §5.6）：模型零写（mutate/edit 落不到盘上）、草稿文本、
  //    读数与 dirty/invalid 状态不变。
  const dirtyBefore = findNode(tree, (node) => node.type === 'button'
    && textOf(node).join('') === '保存')?.props.disabled;
  helpButtonOf(tree, 'askTimeoutMs').props.onClick();
  tree = renderCard();
  helpButtonOf(tree, 'askTimeoutMs').props.onClick();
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
    && node.props.id === 'plugin-config-defaultYieldMs');
  assert.equal(roInput.props.disabled, true, '只读态控件禁用');
  const roButton = helpButtonOf(tree, 'defaultYieldMs');
  assert.notEqual(roButton.props.disabled, true, '只读态帮助按钮从不设 disabled');
  roButton.props.onClick();
  tree = renderCard();
  assert.ok(regionOf(tree, 'defaultYieldMs') !== undefined, '只读态帮助照常可开');
  assert.ok(findNode(tree, (node) => node.type === 'p'
    && node.props.id === 'plugin-config-defaultYieldMs-message') !== undefined,
    '只读态说明行（含读数）仍在');
  //    非法草稿：
  replace(snapshot(9, {}));
  tree = renderCard();
  findNode(tree, (node) => node.type === 'input'
    && node.props.id === 'plugin-config-defaultYieldMs').props.onChange({ target: { value: 'abc' } });
  tree = renderCard();
  const invalidMessage = findNode(tree, (node) => node.type === 'p'
    && node.props.id === 'plugin-config-defaultYieldMs-message');
  assert.ok(invalidMessage !== undefined, '非法草稿时常驻说明行仍在（不被原因行顶掉）');
  const invalidReason = findNode(tree, (node) => node.type === 'p'
    && node.props.id === 'plugin-config-defaultYieldMs-invalid');
  assert.ok(textOf(invalidReason).join('').includes('请输入有效数字'),
    '原因行（-invalid）显示非法原因而不是消失（需求 §5.4 口径：两行并存）');
  const invalidButton = helpButtonOf(tree, 'defaultYieldMs');
  assert.notEqual(invalidButton.props.disabled, true, '非法草稿态帮助按钮可用');
  // 相位净位：上一阶段（只读）可能已把同一字段的开合态留在 true——先收再开，
  // 断言才是「非法草稿态下开得了」而不是「上阶段开过」。
  if (invalidButton.props['aria-expanded'] === true) {
    invalidButton.props.onClick();
    tree = renderCard();
  }
  helpButtonOf(tree, 'defaultYieldMs').props.onClick();
  tree = renderCard();
  assert.ok(regionOf(tree, 'defaultYieldMs') !== undefined, '非法草稿态帮助照常可开');
  //    保存中（saving=true 进程内断言——真机保存窗口短、抓拍不可靠，设计 §8.2）：
  //    相位净位：把上一阶段的非法草稿改回合法值（官方 save 对含非法项的 plan 直接
  //    早退，saving 不会置位——那正是保存禁用的因果链，别在本相位挡路）。
  replace(snapshot(9, {}));
  tree = renderCard();
  findNode(tree, (node) => node.type === 'input'
    && node.props.id === 'plugin-config-defaultYieldMs').props.onChange({ target: { value: '20000' } });
  tree = renderCard();
  findNode(tree, (node) => node.type === 'input'
    && node.props.id === 'plugin-config-jobKind').props.onChange({ target: { value: 'draft-kind' } });
  tree = renderCard();
  await findNode(tree, (node) => node.type === 'button'
    && textOf(node).join('') === '保存').props.onClick();
  tree = renderCard();
  assert.ok(textOf(tree).join('').includes('正在保存'), '前提：保存挂起时页脚在保存中态');
  const savingMessage = findNode(tree, (node) => node.type === 'p'
    && node.props.id === 'plugin-config-jobKind-message');
  assert.ok(savingMessage !== undefined, '保存中说明行仍在（三态可读）');
  const savingButton = helpButtonOf(tree, 'jobKind');
  assert.notEqual(savingButton.props.disabled, true, '保存中帮助按钮可用');
  savingButton.props.onClick();
  tree = renderCard();
  assert.ok(regionOf(tree, 'jobKind') !== undefined, '保存中帮助照常可开合');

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
  assert.ok(helpButtonOf(tree, 'defaultYieldMs') !== undefined, '其余字段不受缺键影响');
  tree = expand({ type: Card, props: { view: 'page', t: tMissingHint } });
  assert.ok(findNode(tree, (node) => node.type === 'p'
    && node.props.id === 'plugin-config-jobKind-message') === undefined,
    'hint.<键> 缺席 → 说明行退场，不渲染空段');

  // ⑦ askUiSeat 退役（需求 §5.1/设计 §4.3）：快照里仍有旧值（宿主 schema 容留）
  //    也不得复活该字段的控件——设置页不再有待答问题显示方式项。
  replace(snapshot(12, { askUiSeat: 'overlay' }, { askUiSeat: 'overlay', uiLang: 'zh' }));
  tree = renderCard();
  assert.equal(findNode(tree, (node) => node.type === 'select'
    && node.props.id === 'plugin-config-askUiSeat'), undefined,
    'askUiSeat 退役：快照携带旧值（宿主 schema 容留）也不得复活该字段控件');
  assert.ok(!textOf(tree).join('').includes('askUiSeat'),
    'askUiSeat 退役：设置页任何位置不得再出现该字段名');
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
    inject: (list, fn) => fn({ remote: { 'async-tools-ask': {}, agentPresets: fakeAgentPresets } }),
    slots: { inject: (slotName, load) => load(), register: (options, Component) => { registrations.push(Component); } },
    effect: (fn) => fn()
  });
  await Promise.resolve();
  await Promise.resolve();
  const Card = registrations[0];
  // 桩词典约定同 T18（键 + '|'）；本轮起 preset.failed 不再有 {reason} 占位
  //（原因改走「查看详情」展开的 preset.reason 行），preset.reason 带 {原因} 占位。
  const t = (key) => (key === 'preset.reason' ? `${key}|{原因}` : `${key}|`);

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
  let tree = renderCard();
  assert.ok(textOf(tree).join('').includes('preset.loading|'), '目录装载中 ⇒ loading 文案在场');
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
  // RA-BIND-LABEL：选择列表以目录入口键为可及名（需求 5.7.4「适用预设目录入口」
  // ＝ 选择预设）——不再留指向不存在控件的 label htmlFor，也不另立伪标题。
  assert.equal(group.props['aria-label'], 'preset.chooseEntry|',
    'group 的可及名 = 目录入口键（preset.chooseEntry，5.7.4 选择预设行）');
  assert.ok(textOf(tree).join('').includes('boundPresets|'),
    '块头标题元素在场、渲染词典标签');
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
  //    未绑定的 broken 项禁选；注记 = 异常标记 + 「查看详情」展开诊断原文
  //    （需求 5.7.6：默认只显标记，原因经 viewDetails 展开、原文透传）。
  const brokenBox = checkboxOf(tree, 'rwkv-selfbuilt');
  assert.equal(brokenBox.props.disabled, true, 'broken（诊断字符串）且未绑定 ⇒ 禁选（不给勾一个装不上的预设）');
  const brokenNoteText = textOf(noteOf(tree, 'rwkv-selfbuilt')).join('');
  assert.ok(brokenNoteText.includes('preset.broken|'),
    'broken 注记默认只显异常标记（preset.broken）');
  assert.ok(!brokenNoteText.includes('workflowEngine'),
    '诊断原文不随标记直接展开（要经「查看详情」）');
  const detailsButton = findNode(noteOf(tree, 'rwkv-selfbuilt'), (node) =>
    node.type === 'button' && textOf(node).join('') === 'preset.viewDetails|');
  assert.ok(detailsButton !== undefined, '字符串诊断 ⇒「查看详情」按钮在场（aria-expanded 收起）');
  assert.equal(detailsButton.props['aria-expanded'], false, '详情默认收起');
  detailsButton.props.onClick();
  tree = renderCard();
  const brokenNoteOpen = textOf(noteOf(tree, 'rwkv-selfbuilt')).join('');
  assert.ok(brokenNoteOpen.includes('preset.reason|preset row missing required service: workflowEngine'),
    '展开后「原因：」行原样透传宿主诊断（preset.reason 的 {原因} 被实现填值）');
  // ── P18·缺席：生效名单里、目录外 ⇒ 保留条目 + 注记 + 可取消。
  const ghostBox = checkboxOf(tree, 'ghost-absent');
  assert.ok(ghostBox !== undefined && ghostBox.props.checked === true, '缺席 ID 保留条目且维持勾选');
  assert.ok(textOf(noteOf(tree, 'ghost-absent')).join('').includes('preset.absent|'),
    '缺席条目带 preset.absent 注记');
  assert.notEqual(ghostBox.props.disabled, true, '缺席条目可取消（目录只发现，不锁死绑定）');
  // P18b（SETTINGS-PRESET-STATE-01）：草稿取消缺席条目（未保存）→ 条目仍从
  // 已保存侧在场（可再勾回）——ready 态行集合＝目录 ∪ 已保存目录外 ∪ 草稿。
  ghostBox.props.onChange({ target: { checked: false } });
  tree = renderCard();
  const ghostBack = checkboxOf(tree, 'ghost-absent');
  assert.ok(ghostBack !== undefined,
    '草稿取消后缺席条目仍在场（已保存侧并集——旧形态只看草稿会当场消失）');
  assert.equal(ghostBack.props.checked, false, '取消后如实显示未勾（不冒充已保存）');
  ghostBack.props.onChange({ target: { checked: true } });
  tree = renderCard();
  assert.equal(checkboxOf(tree, 'ghost-absent').props.checked, true, '缺席条目可再勾回（草稿复原）');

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
  //（无诊断可附 ⇒ 不给「查看详情」按钮，也不出现原因行）。
  assert.equal(checkboxOf(tree, 'rwkv-selfbuilt').props.disabled, true, '布尔 broken 未绑定 ⇒ 同样禁选');
  const brokenBoolRow = noteOf(tree, 'rwkv-selfbuilt');
  const brokenBoolNote = textOf(brokenBoolRow).join('');
  assert.ok(brokenBoolNote.includes('preset.broken|'),
    '布尔 broken ⇒ preset.broken 注记（异常标记仍在）');
  assert.ok(!brokenBoolNote.includes('preset.viewDetails|') && !brokenBoolNote.includes('preset.reason|'),
    '布尔 broken 无诊断可附 ⇒ 不出现查看详情按钮或原因行');

  // ── P20·保存 ops：数组整组写入；空数组合法；恢复默认＝unset。
  // ① 取消缺席项 + 勾选 third-ok ⇒ 保存发整组 set（草稿序：过滤＋追加）。
  checkboxOf(tree, 'ghost-absent').props.onChange({ target: { checked: false } });
  tree = renderCard();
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
  // ②b（SETTINGS-PRESET-STATE-01 修正·D3）：已保存的显式空名单是合法用户覆盖
  //（与恢复默认区分）——不常驻「保存后将移除自定义值」标记，照显「已自定义」
  // 徽标与清除按钮；修前形态＝draft 空即标移除、隐藏徽标与按钮。
  replace(snapshot(9, { boundPresets: [] }, { boundPresets: [] }));
  tree = renderCard();
  assert.ok(!textOf(tree).join('').includes('pendingRemoval|'),
    '已保存空名单覆盖 ⇒ 不标移除（空名单 ≠ 恢复默认，保存后不常驻标记）');
  // 组级标记也走宿主 P.Tag（S1）——按「不在组头按钮内」把字段级覆盖徽标与组级
  // 「有未保存修改」标记分开计数（组头标记在组头按钮的子树里）。
  const fieldNeutralTags = (aTree) => {
    const headButtons = collectByType(aTree, 'button').filter((node) =>
      typeof node.props.className === 'string'
      && node.props.className.split(' ').includes('ats-group-head'));
    return collectByType(aTree, 'span').filter((node) => node.props['data-tone'] === 'neutral'
      && !headButtons.some((head) => findNode(head, (inner) => inner === node)));
  };
  const emptySavedBadges = fieldNeutralTags(tree);
  assert.deepEqual(badges(emptySavedBadges), ['overridden|'],
    '已保存空名单覆盖 ⇒ 「已自定义」徽标在场');
  assert.ok(buttonByLabel(tree, 'reset|') !== undefined,
    '已保存空名单覆盖 ⇒ 清除自定义值按钮在场（不为移除标记让位）');
  replace(snapshot(9, { boundPresets: ['rwkv-selfbuilt'] }, { boundPresets: ['rwkv-selfbuilt'] }));
  tree = renderCard();
  // ③ 覆盖徽标 + 恢复默认 ⇒ unset（回 schema 默认两预设）；broken 已绑定项可取消。
  const bindBadges = fieldNeutralTags(tree);
  assert.deepEqual(badges(bindBadges), ['overridden|'], 'user 层覆盖 ⇒ 绑定块显示官方 Tag 徽标');
  const rwkvBound = checkboxOf(tree, 'rwkv-selfbuilt');
  assert.equal(rwkvBound.props.checked, true, 'broken 已绑定 ⇒ 勾选显示');
  assert.notEqual(rwkvBound.props.disabled, true, 'broken 已绑定 ⇒ 可取消（P17 正面）');
  buttonByLabel(tree, 'reset|').props.onClick();
  tree = renderCard();
  // ③b（D3 真清除档）：resetField 暂存 clear（文本回基线形态、overridden 离开
  // true）⇒「保存后将移除自定义值」标记在场，「已自定义」徽标与清除按钮退场。
  assert.ok(textOf(tree).join('').includes('pendingRemoval|'),
    '真清除暂存 ⇒ 「保存后将移除自定义值」标记在场');
  const clearingBadges = fieldNeutralTags(tree);
  assert.deepEqual(badges(clearingBadges), [], '真清除暂存 ⇒ 「已自定义」徽标退场');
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
  assert.ok(textOf(tree).join('').includes('preset.failed|'), '失败态基础文案在场（本轮起原因不拼进失败行）');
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

  // ── F04（§10.1）：loading/error 态行集合＝已存绑定∪草稿勾选的**并集**——
  //    新勾选未保存的草稿条目不因读取失败/装载中从界面消失（可取消、可保存）；
  //    已保存但草稿已取消的条目仍显示、可再勾回；读取状态由状态行标注
  //    （preset.loading／preset.failed——两语既有键复用）。修前红：非 ready 态
  //    行集合只取已存绑定——未保存草稿勾选在装载中/读取失败时从界面消失。
  replace(snapshot(13, {}, { boundPresets: ['dsh-async'] }));
  tree = renderCard();
  // 目录先就绪（含 third-ok），在草稿里新增勾选 third-ok（未保存）＋取消已
  // 保存的 dsh-async（未保存）。
  buttonByLabel(tree, 'preset.refresh|').props.onClick();
  await settle();
  pendingLists.shift()({ ok: true, value: { presets: [
    { id: 'dsh-async', name: '异步增强（演示）' }, { id: 'third-ok' }
  ] } });
  await settle();
  tree = renderCard();
  checkboxOf(tree, 'third-ok').props.onChange({ target: { checked: true } });
  tree = renderCard();
  checkboxOf(tree, 'dsh-async').props.onChange({ target: { checked: false } });
  tree = renderCard();
  // 装载中（刷新未解）腿：并集在场——third-ok（草稿新增）勾选可见可取消、
  // dsh-async（已存、草稿已取消）在场未勾可再勾回；loading 状态行同场标注。
  buttonByLabel(tree, 'preset.refresh|').props.onClick();
  await settle();
  tree = renderCard();
  assert.ok(textOf(tree).join('').includes('preset.loading|'),
    '装载中状态行在场（读取状态由状态行标注，不靠行内消失表达）');
  const loadingThird = checkboxOf(tree, 'third-ok');
  assert.ok(loadingThird !== undefined,
    '装载中：未保存的草稿勾选条目仍可见（修前红＝行集合只取已存绑定、条目消失）');
  assert.equal(loadingThird.props.checked, true, '装载中：草稿勾选维持勾选');
  assert.notEqual(loadingThird.props.disabled, true, '装载中：草稿勾选可取消');
  const loadingSaved = checkboxOf(tree, 'dsh-async');
  assert.ok(loadingSaved !== undefined, '装载中：已保存条目在场（并集的已存侧）');
  assert.equal(loadingSaved.props.checked, false,
    '装载中：已保存但草稿已取消的条目显示未勾（保存事实与草稿勾选分离表达）');
  assert.notEqual(loadingSaved.props.disabled, true, '装载中：已取消条目可再勾回');
  // 读取失败腿：同款并集＋失败状态行。
  pendingLists.shift()({ ok: false, error: { code: 'registry/broken', message: 'boom' } });
  await settle();
  tree = renderCard();
  assert.ok(textOf(tree).join('').includes('preset.failed|'),
    '失败状态行在场（读取状态标注；原因行改走预设详情，不拼进失败行）');
  const errorThird = checkboxOf(tree, 'third-ok');
  assert.ok(errorThird !== undefined,
    '读取失败：未保存的草稿勾选条目仍可见（修前红＝条目消失）');
  assert.equal(errorThird.props.checked, true, '读取失败：草稿勾选维持勾选');
  assert.notEqual(errorThird.props.disabled, true, '读取失败：草稿勾选可取消');
  const errorSaved = checkboxOf(tree, 'dsh-async');
  assert.ok(errorSaved !== undefined, '读取失败：已保存条目在场');
  assert.equal(errorSaved.props.checked, false, '读取失败：草稿已取消显示未勾');
  errorSaved.props.onChange({ target: { checked: true } });
  tree = renderCard();
  assert.equal(checkboxOf(tree, 'dsh-async').props.checked, true, '读取失败：已取消条目可再勾回');
  // 草稿整组保存口径不受读取状态影响（失败态照常按草稿整组写入）。
  await buttonByLabel(tree, 'save|').props.onClick();
  assert.deepEqual(mutateCalls[3].ops,
    [{ op: 'set', path: ['settings', 'boundPresets'], value: ['third-ok', 'dsh-async'] }],
    '失败态保存照常按草稿整组写入（草稿序：过滤＋追加）');

  // 通知接线在场（宿主无专门预设事件——文档更新/连接重置两通知，设计 §5.5）。
  // connection/reset 现有四份订阅＝四个职责：预设目录重读（§5.5）＋ask 座位
  // 依赖撤下的承接探测（§4.3，askTakeover 启用时）＋目标继续授权状态重读
  //（§3.7.2）＋Token 停用目录状态重读（§3.6.2，TOKEN-STOP-01——保存后重读
  // 应用确认状态）——判据按「事件集合＋每事件订阅数」钉住（漏接任一职责＝
  // 该事件计数缺一角，必红）。
  const noticeEvents = noticeSubs.map((entry) => entry.event).sort();
  assert.deepEqual([...new Set(noticeEvents)].sort(), ['connection/reset', 'settings/document-updated'],
    '刷新通知 = settings/document-updated + connection/reset（两事件都在册）');
  assert.equal(noticeEvents.filter((event) => event === 'connection/reset').length, 4,
    'connection/reset 恰四份订阅（目录重读＋ask 依赖撤下承接＋目标继续授权重读＋Token 停用目录重读）');
  assert.equal(noticeEvents.filter((event) => event === 'settings/document-updated').length, 3,
    'settings/document-updated 恰三份订阅（目录重读＋目标继续授权重读＋Token 停用目录重读）');
  unmount();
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
  // 全表恰一个 @media 块、条件串逐字钉死（防更宽媒体查询绕开安全默认档）。
  const mediaSegments = segments.filter((s) => s.media !== null);
  assert.equal(mediaSegments.length, 1, 'ASK_CSS 恰一个 @media 块（两档机制不允许多媒体块绕档）');
  assert.equal(mediaSegments[0].media, '(pointer:fine) and (hover:hover)',
    `媒体块条件必须逐字为 (pointer:fine) and (hover:hover)（当前：${String(mediaSegments[0].media)}）`);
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

  // ② 24px 辅助档（不同排、不同档的辅助按钮维持 24；「不答」归
  //    ③ 专属档，不在本组；标题行折叠按钮与加时同档）。
  for (const selector of ['.ats-ask-opt', '.ats-ask-optctl', '.ats-ask-extend', '.ats-ask-title',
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

  // ④ 座位退役（设计 §4.3，本轮）：徽标/计数泡/侧栏让位类与固定浮窗定位全部
  //    随 askUiSeat 退役——面板随会话渲染在对话流内，样式表不得残留旧座位形态。
  assert.ok(rule('.ats-ask-badge').width === undefined,
    '徽标盒样式必须随座位退役删除（不得残留 .ats-ask-badge）');
  assert.ok(rule('.ats-ask-count').width === undefined,
    '计数泡样式必须随座位退役删除（不得残留 .ats-ask-count）');
  assert.ok(rule('.ats-ask-panel--sidebar').width === undefined,
    'sidebar 座位变体样式必须删除（不得残留 .ats-ask-panel--sidebar）');

  // ④′ 三行可见锚（VIS-INPUT-01）：自定义输入 min-height 以 em 计且 ≥5.5em
  //    （实现 6em：13px 档 78−13=65 ≥ 3×19.5=58.5、16px 档 96−13=83 ≥ 72）。
  const customInput = rule('.ats-ask-custom .ats-ask-input');
  const emMatch = String(customInput['min-height']).match(/^([\d.]+)em$/);
  assert.ok(emMatch !== null && Number.parseFloat(emMatch[1]) >= 5.5,
    `自定义输入 min-height 须为 em 单位且 ≥5.5em（当前 ${String(customInput['min-height'])}）`);

  // ⑤ 面板容器（设计 §4.3，本轮）：随会话渲染在对话流内——不是 fixed 浮窗
  //    （无 position/right/bottom 声明）；宽度随链容器（100%）、长题行可读宽
  //    度钳制（max-width 680px）、条目多时内部滚动（max-height 60vh）。
  const panel = rule('.ats-ask-panel');
  assert.equal(panel.position, undefined, '面板不得再 fixed 定位（随会话渲染，旧浮窗形态退役）');
  for (const absent of ['right', 'bottom', 'left', 'top', 'z-index']) {
    assert.equal(panel[absent], undefined, `面板不得残留浮窗定位声明 ${absent}`);
  }
  assert.equal(panel.width, '100%', '面板宽度随链容器（100%，不再是固定 340px 浮窗）');
  assert.equal(panel['max-width'], '680px', '长题行可读宽度钳制 max-width 680px');
  assert.equal(panel['max-height'], '60vh', '条目多时面板内部滚动（max-height 60vh）');
  assert.equal(panel.overflow, 'auto', '面板内部滚动（overflow auto）');

  // ⑥ 不禁止页面缩放：禁缩放（maximum-scale / user-scalable）不是放大命中区
  //    的替代手段——代码零残留（注释里说明这两词不算，clientCode() 去注释）。
  assert.doesNotMatch(clientCode(), /maximum-scale|user-scalable/,
    '代码不得出现 maximum-scale / user-scalable 限制（VIS-INPUT-01：页面缩放不设限）');
});

function badges(nodes) {
  return nodes.map((node) => textOf(node).join(''));
}

test('T18c（R24/R25·设计 §5.6·需求 5.7.4–5.7.7）：设置文案对账——词典夹具逐行转录 + 退役键负向锚', async () => {
  const source = readFileSync(resolve(ROOT, 'client.js'), 'utf8');
  let loaded;
  new Function('window', source)({ __ModuleLoader__: { load: (spec) => { loaded = spec; } } });
  const product = loaded.factory(() => ({
    createElement: () => undefined, useState: () => [undefined, () => {}], useEffect: () => {}
  }));
  const DICT = product.DICTIONARIES;
  // 夹具来源：docs/requirements.md 5.7.4–5.7.7 的表格逐行转录（一行不落、
  // 两语并列、一字不改）。分行表把「；」拆出的句子各配一个键（拼装回原行时
  // 用「；」连接）；「—」行（共用组说明字段无字段级说明）不产生键、由组说
  // 明键承载并在 ⑤ 反向断言缺席。英文单复数行（5.7.7 摘要/播报）拆成
  // *One 变体键与复数键两个条目；zh 同值注册（键集相等由 T21 守）。
  const ROWS = [
    // ── 5.7.4 打开、编辑和保存设置 ──────────────────────────────────────────
    { keys: ['title'], zh: '异步工具设置', en: 'Async tool settings' },
    { keys: ['group.presets', 'group.ask', 'group.commands', 'group.agentContent', 'group.advanced', 'group.language'],
      zh: '适用预设；待答问题；命令与等待；发送给 Agent 的内容；高级设置；语言',
      en: 'Presets; Pending questions; Commands and waits; What the agent receives; Advanced settings; Language' },
    { keys: ['group.askTimed'], zh: '等待与加时', en: 'Time limits and extensions' },
    { keys: ['preset.chooseEntry'], zh: '选择预设', en: 'Choose presets' },
    { keys: ['unavailable'], zh: '暂时无法读取设置。', en: 'Settings are temporarily unavailable.' },
    { keys: ['unsynced'], zh: '设置尚未同步。插件暂时使用备用值。', en: 'Settings haven’t synced. The plugin is using fallback values for now.' },
    { keys: ['readOnly'], zh: '此处只能查看设置。', en: 'Settings are read-only here.' },
    { keys: ['factoryDefaults'], zh: '已保存的设置有误。插件暂时使用出厂默认值。请修正标出的设置后保存。',
      en: 'Saved settings are invalid. The plugin is using factory defaults for now. Fix the marked settings and save.' },
    { keys: ['degradedReadOnly'], zh: '部分设置无效，插件暂时使用默认值。此处只能查看设置。',
      en: 'Some settings are invalid, so the plugin is using defaults for now. Settings are read-only here.' },
    { keys: ['runtimeRejected'], zh: '新设置无效，插件仍在使用上次生效的值。',
      en: 'The new settings are invalid. The plugin is still using the last valid values.' },
    { keys: ['save', 'saving'], zh: '保存；正在保存…', en: 'Save; Saving…' },
    { keys: ['saveFailed'], zh: '没有保存设置。修改仍保留在此页。', en: 'Settings weren’t saved. Your edits are still on this page.' },
    { keys: ['saveUnconfirmed'], zh: '无法确认是否保存。修改仍在，请先查看生效值再决定是否重试。',
      en: 'Couldn’t confirm the save. Your edits are still here. Check the current values before trying again.' },
    { keys: ['saved'], zh: '设置已保存。', en: 'Settings saved.' },
    { keys: ['overridden'], zh: '已自定义', en: 'Customized' },
    { keys: ['reset'], zh: '清除自定义值', en: 'Clear custom value' },
    { keys: ['pendingRemoval'], zh: '保存后将移除自定义值', en: 'Saving will remove the custom value' },
    { keys: ['group.unsaved'], zh: '有未保存修改', en: 'Unsaved changes' },
    { keys: ['saveArea.leaveDiscards'], zh: '离开此页会丢弃未保存的修改。', en: 'Leaving this page discards unsaved changes.' },
    { keys: ['group.invalid'], zh: '有设置需要修正', en: 'Settings need attention' },
    { keys: ['saveArea.fixFirst', 'saveArea.goToFirstError'], zh: '请先修正这些设置。；转到第一个错误',
      en: 'Fix these settings before saving.; Go to first error' },
    { keys: ['readout.effective'], zh: '生效：{值}', en: 'Current: {值}' },
    { keys: ['readout.input'], zh: '待保存：{值}', en: 'Unsaved: {值}' },
    { keys: ['readout.unknown'], zh: '未知', en: 'Unknown' },
    { keys: ['readout.seconds', 'readout.subSecond'], zh: '{数值} 秒；小于 0.01 秒', en: '{数值} s; Less than 0.01 s' },
    { keys: ['configKey'], zh: '配置键：{键}', en: 'Config key: {键}' },
    { keys: ['help.a11yName'], zh: '{名称}的说明', en: 'Help for {名称}' },
    { keys: ['invalidNumber'], zh: '请输入有效数字。', en: 'Enter a valid number.' },
    { keys: ['invalidInteger'], zh: '请输入正整数。', en: 'Enter a positive whole number.' },
    { keys: ['invalidBelow', 'invalidRange'], zh: '不能小于 {最小值}。；不能大于 {最大值}。',
      en: 'Enter at least {最小值}.; Enter no more than {最大值}.' },
    { keys: ['invalidPair.defaultYieldMs'], zh: '「{较小字段}」不能大于「{较大字段}」。',
      en: '“{较小字段}” can’t be greater than “{较大字段}”.' },
    { keys: ['invalidJobKindEmpty'], zh: '命令作业的类型标识不能为空。', en: 'A saved command job type can’t be empty.' },
    { keys: ['uninstallRisk'], zh: '停用或卸载前，请先在 DSH 设置里更换默认预设，否则可能无法新建会话。',
      en: 'Before disabling or uninstalling this plugin, change the default preset in DSH settings. Otherwise, new sessions may not open.' },
    { keys: ['uninstallRiskUnconfirmed'], zh: '如果 DSH 默认预设来自此插件，请先在 DSH 设置里更换默认预设，再停用或卸载。',
      en: 'If your DSH default preset comes from this plugin, change it in DSH settings before disabling or uninstalling.' },
    // 5.7.4 末行（卸载后恢复指引）放在用户参考文档，不进设置页词典——⑥ 负向锚钉住缺席。
    // ── 5.7.5 字段标签与就近说明（含组说明与展开帮助行）─────────────────────
    { keys: ['boundPresets'], zh: '适用预设', en: 'Presets' },
    { keys: ['hint.boundPresets'],
      zh: '勾选后，使用该预设的会话会收到异步工具的使用指引。勾选不安装工具；异步提问和命令诊断各自有开关。',
      en: 'Sessions using a selected preset get guidance on using async tools. Selecting a preset doesn’t install tools. Async questions and command diagnostics have separate switches.' },
    { keys: ['askTakeover'], zh: '启用异步提问', en: 'Enable async questions' },
    { keys: ['hint.askTakeover'],
      zh: '开启后，在问题所属会话的输入栏上方回答普通提问。需要审批时，请先关闭此总开关，或用未加入「适用预设」的预设。审批仍用 DSH 原有入口。',
      en: 'When on, answer ordinary questions above the message box in the session that asked. For work that needs approvals, turn off this plugin-wide switch first or use a preset not selected under Presets. Approvals still use DSH’s built-in controls.' },
    { keys: ['askTimeoutMs'], zh: 'Agent 等待回答的时长（毫秒）', en: 'Time to answer before the agent continues (ms)' },
    { keys: ['hint.askTimeoutMs'],
      zh: '同批问题共享时限。到期后 Agent 可以继续，留在面板里的问题仍可作答。新时限用于后续提问。',
      en: 'Questions asked together share a deadline. When time is up, the agent can continue, and questions still in the panel can be answered later. Changes apply to new questions.' },
    { keys: ['askExtendMs'], zh: '每次加时（毫秒）', en: 'Time added per extension (ms)' },
    { keys: ['hint.askExtendMs'],
      zh: '点击「增加等待时间」时，给该会话中尚未到期的问题加时。',
      en: '“Extend wait” adds this much time to questions in that session whose deadlines haven’t passed.' },
    { keys: ['defaultYieldMs'], zh: '默认首次等待（毫秒）', en: 'Default first wait (ms)' },
    { keys: ['hint.defaultYieldMs'],
      zh: '命令和工作流默认先等多久。到时没完成，就返回作业编号，任务在后台继续。',
      en: 'How long to wait when a command or workflow first starts. If it hasn’t finished when time is up, it keeps running in the background and the agent gets a job ID.' },
    { keys: ['minYieldMs'], zh: '首次等待下限（毫秒）', en: 'Minimum first wait (ms)' },
    { keys: ['maxYieldMs'], zh: '首次等待上限（毫秒）', en: 'Maximum first wait (ms)' },
    { keys: ['defaultWaitMs'], zh: '等待示例中的时长（毫秒）', en: 'Duration shown in wait examples (ms)' },
    { keys: ['hint.defaultWaitMs'], zh: '只改示例。每次调用 async_wait 仍须填写 wait_ms。',
      en: 'Changes the examples only. Each async_wait call still needs a wait_ms value.' },
    { keys: ['minWaitMs'], zh: '单次等待下限（毫秒）', en: 'Minimum wait per call (ms)' },
    { keys: ['maxWaitMs'], zh: '单次等待上限（毫秒）', en: 'Maximum wait per call (ms)' },
    { keys: ['pollIntervalMs'], zh: '子代理状态检查间隔（毫秒）', en: 'Subagent status check interval (ms)' },
    { keys: ['hint.pollIntervalMs'], zh: '收不到子代理的状态更新时，按这个间隔再次检查。',
      en: 'If no status update arrives from a subagent, check again at this interval.' },
    { keys: ['maxResultChars'], zh: '结果字符上限', en: 'Result character limit' },
    { keys: ['hint.maxResultChars'],
      zh: '限制同一次送给 Agent 的结果内容总量。多项结果共用上限；太长时会标明哪些内容被省略。',
      en: 'Limits how much result text is sent to the agent at once. Results delivered together share the limit, and shortened results show what was omitted.' },
    { keys: ['workflowProgressLog'], zh: '向 Agent 发送工作流进度', en: 'Send workflow progress to the agent' },
    { keys: ['hint.workflowProgressLog'], zh: '开启后，后台工作流可把阶段进度和结果一起发给 Agent。首次等待内完成的工作流不附进度。界面仍能看原记录。',
      en: 'When on, background workflows can send progress along with their results. A workflow that finishes within the initial wait doesn’t attach progress. You can still see the original records in the interface.' },
    { keys: ['fullCommandEcho'], zh: '向 Agent 附上命令和脚本原文', en: 'Attach the original command or script for the agent' },
    { keys: ['hint.fullCommandEcho'], zh: '开启后，交付后台结果时可附上命令或脚本原文；原文和结果共用字符上限。',
      en: 'Include the original command or script with background results. It shares the same character limit as the result text.' },
    { keys: ['subagentProvider'], zh: '子代理创建后端', en: 'Subagent backend' },
    { keys: ['hint.subagentProvider'], zh: '选择由哪项服务创建子代理。此处不选模型。',
      en: 'Choose the service that starts subagents. This does not select a model.' },
    { keys: ['jobKind'], zh: '命令作业类型标识', en: 'Command job type' },
    { keys: ['hint.jobKind'], zh: '用于在作业列表和日志中识别命令作业。',
      en: 'Identifies command jobs in job lists and logs.' },
    { keys: ['silentFailureGuard'], zh: '提醒检查没有输出的命令', en: 'Warn when a command may not have run' },
    { keys: ['hint.silentFailureGuard'], zh: '在已选预设中，如果命令没有输出且有迹象表明它可能没运行，会提示 Agent 先检查。',
      en: 'For selected presets, tell the agent to check when a command has no output and may not have run.' },
    { keys: ['uiLang'], zh: '插件界面语言', en: 'Plugin interface language' },
    { keys: ['hint.uiLang'], zh: '用于本插件的设置、待答面板和其他由插件控制的界面文字。',
      en: 'Used for settings, the questions panel, and other text this plugin controls in the interface.' },
    { keys: ['agentLang'], zh: '发给 Agent 的提示语言', en: 'Language for agent instructions' },
    { keys: ['hint.agentLang'], zh: '用于发给 Agent 的工具说明、参数说明、错误和提示。',
      en: 'Used for tool descriptions, parameter help, errors, and guidance sent to the agent.' },
    { keys: ['opt.uiLang.auto', 'opt.uiLang.zh', 'opt.uiLang.en'],
      zh: '跟随 DSH；中文；English', en: 'Follow DSH; 中文; English' },
    { keys: ['opt.agentLang.en', 'opt.agentLang.zh'], zh: 'English（默认）；中文', en: 'English (default); 中文' },
    { keys: ['groupNote.yieldRange'],
      zh: '启动后先等多久。单次请求短于下限或长于上限时，按相应边界取值。任务先完成就直接返回。',
      en: 'How long to wait after starting. If a request falls outside the range, the nearer limit applies. If the work finishes sooner, the result returns right away.' },
    { keys: ['groupNote.waitRange'],
      zh: '任务启动后，每次最多等多久。上下限约束正时长请求；填 0 只检查当前状态和可用结果。',
      en: 'How long to wait on work that has already started. The range applies to positive durations. Use 0 to check the current status and available results without waiting.' },
    { keys: ['help.groupRanges'],
      zh: '默认首次等待或示例时长须在各自的上下限内；子代理状态检查间隔不能超过单次等待上限。',
      en: 'Keep the default first wait and the example duration within their own ranges. The subagent check interval can’t exceed the maximum wait per call.' },
    // 展开帮助（本轮定稿）：第一段为要看的话，第二段为原配置键；022 的
    // boundPresets 另保留组末「取消全部…」核准段——整值逐字核对（不再按尾段
    // 后缀校验）。
    { keys: ['help.defaultYieldMs'],
      zh: '例如，首次等待设为 20 秒。命令在 20 秒内完成，就直接拿到结果；没完成就先拿到作业编号，结果随后送达。插话或取消等待也可提前结束等待，后台任务继续运行。\n\n配置键：defaultYieldMs（数值，毫秒）。',
      en: 'For example, with a 20-second first wait, a command that finishes in time returns its result right away. Otherwise, the job ID comes first and the result follows later. If you interrupt the conversation or cancel the wait, the job keeps running.\n\nConfig key: defaultYieldMs (number, ms).' },
    { keys: ['help.maxResultChars'],
      zh: '例如，两份结果同时到达会共用上限。如果某份被截短，先按结果提示续取，不必改设置。请填正整数；这里数的是字符，不是 token。\n\n配置键：maxResultChars（数值，字符）。',
      en: 'For example, two results delivered together share the limit. If one is shortened, follow the result’s instructions to read more without changing the setting. Enter a positive whole number. The limit counts characters, not tokens.\n\nConfig key: maxResultChars (number, characters).' },
    { keys: ['help.workflowProgressLog'],
      zh: '阶段进度也占用结果字符数。想让 Agent 少读一些，但仍能查看界面里的进度，可保持关闭。\n\n配置键：workflowProgressLog（布尔）。',
      en: 'Progress updates count toward the result character limit. Leave this off to send less text to the agent while keeping progress visible in the interface.\n\nConfig key: workflowProgressLog (boolean).' },
    { keys: ['help.fullCommandEcho'],
      zh: '结果先占用字符数；有余量时才附上命令或脚本。要查看没附上或被截短的原文，请打开界面的调用记录。\n\n配置键：fullCommandEcho（布尔）。',
      en: 'The result uses the allowance first. The command or script is attached only if there’s room. For missing or shortened original text, open the tool call record in the interface.\n\nConfig key: fullCommandEcho (boolean).' },
    { keys: ['help.subagentProvider'],
      zh: '留空使用默认后端。自选服务必须已安装，并支持之后向同一子代理发消息。若服务不支持本次所需的模型选项，创建时会说明原因。\n\n配置键：subagentProvider（文本）。',
      en: 'Leave this blank to use the default. A custom service must be installed and let you send a follow-up to the same subagent. If it doesn’t support the model options you request, the creation attempt explains why.\n\nConfig key: subagentProvider (text).' },
    { keys: ['help.boundPresets'],
      zh: '默认选中本插件的两个预设。已选的预设暂时找不到时，也能取消勾选。「刷新」只重新读取名单，不保存修改。\n\n配置键：boundPresets（预设 ID 数组）。\n\n取消全部勾选并保存后，这些功能将不再应用于任何预设。已启动的任务和已经出现在面板里的问题不受影响。',
      en: 'The two bundled presets are selected by default. You can uncheck a saved preset even if it no longer appears in the list. Refresh reloads the list without saving edits.\n\nConfig key: boundPresets (an array of preset ids).\n\nClear all selections and save to apply these features to no presets. Running jobs and questions already in the panel are not affected.' },
    { keys: ['help.askTakeover'],
      zh: '打开问题所属的会话，在输入栏上方作答。如果列表里没看到「待回答」，也可以直接打开原会话检查。没看到提交确认时，先核对原会话，再决定是否重试。\n\n配置键：askTakeover（布尔）。',
      en: 'Open the session that asked and answer above the message box. If the session list shows no waiting indicator, check the session directly. If submission isn’t confirmed, check the original session before trying again.\n\nConfig key: askTakeover (boolean).' },
    // ── 5.7.6 选择适用预设时的状态 ──────────────────────────────────────────
    { keys: ['preset.effectiveList'], zh: '当前适用：{预设列表}', en: 'Applies to: {预设列表}' },
    { keys: ['preset.noneBound'], zh: '当前不应用于任何预设', en: 'No presets selected' },
    { keys: ['presets.appliesTo'], zh: '保存后适用：{预设列表}', en: 'After saving: {预设列表}' },
    { keys: ['presets.appliesToNone'], zh: '保存后不应用于任何预设', en: 'After saving: no presets' },
    { keys: ['preset.loading'], zh: '正在读取预设…', en: 'Loading presets…' },
    { keys: ['preset.empty'], zh: '没有可供选择的预设。', en: 'There are no presets to choose from.' },
    { keys: ['preset.failed'], zh: '无法读取预设列表。', en: 'Couldn’t load the preset list.' },
    { keys: ['preset.partial'], zh: '当前只显示已有选择和未保存的修改。', en: 'Only saved selections and unsaved changes are shown.' },
    { keys: ['preset.unavailable'], zh: '预设列表服务暂不可用。', en: 'The preset list service is unavailable.' },
    { keys: ['preset.refresh', 'preset.retry'], zh: '刷新；重试', en: 'Refresh; Retry' },
    { keys: ['preset.broken'], zh: '此预设未能加载。', en: 'This preset couldn’t load.' },
    { keys: ['preset.absent'], zh: '当前列表中没有此预设。', en: 'This preset isn’t in the current list.' },
    { keys: ['preset.viewDetails', 'preset.reason'], zh: '查看详情；原因：{原因}', en: 'View details; Reason: {原因}' },
    // ── 5.7.7 查看问题、作答和加时 ──────────────────────────────────────────
    { keys: ['ask.title'], zh: '提问', en: 'Questions' },
    { keys: ['ask.toggle.expand', 'ask.toggle.collapse'], zh: '展开提问面板；收起提问面板',
      en: 'Expand question panel; Collapse question panel' },
    { keys: ['ask.summary.waitingOne', 'ask.summary.waiting'], zh: '1 题待回答；{题数} 题待回答',
      en: '1 question waiting for an answer; {题数} questions waiting for answers' },
    { keys: ['ask.summary.lateOne', 'ask.summary.late'], zh: '1 题可补答；{题数} 题可补答',
      en: '1 question can still be answered; {题数} questions can still be answered' },
    { keys: ['ask.empty'], zh: '没有待答问题', en: 'No pending questions' },
    { keys: ['ask.loading', 'ask.countUnknown'], zh: '正在读取问题…；待答题数未知',
      en: 'Loading questions…; Pending question count unknown' },
    { keys: ['ask.stateFailed', 'ask.stateRetrying'], zh: '暂时无法刷新待答问题。；正在自动重试。',
      en: 'Couldn’t refresh pending questions.; Retrying automatically.' },
    { keys: ['ask.countStale'], zh: '正在显示上次读取的问题。', en: 'Showing questions from the last successful refresh.' },
    { keys: ['ask.submitBlocked'], zh: '暂时无法提交回答。', en: 'Answers can’t be submitted right now.' },
    { keys: ['ask.announceOne', 'ask.announce'], zh: '新增 1 个待答问题；新增 {题数} 个待答问题',
      en: '1 new question; {题数} new questions' },
    { keys: ['ask.deadline', 'ask.deadlineAt'], zh: '还剩 {时间}；截止时间：{截止时间}',
      en: '{时间} remaining; Deadline: {截止时间}' },
    { keys: ['ask.unavailable', 'ask.unavailableNative'], zh: '异步提问暂不可用。；请在本会话使用 DSH 的原生提问入口。',
      en: 'Async questions are unavailable.; Use the standard DSH question panel in this session.' },
    { keys: ['ask.deadline.last', 'ask.deadline.unknown'], zh: '上次确认的截止时间：{截止时间}；截止时间未确认',
      en: 'Last confirmed deadline: {截止时间}; Deadline not confirmed' },
    { keys: ['ask.item.late', 'ask.item.lateNote'], zh: '可补答；等待已结束，仍可作答。',
      en: 'Can still answer; The wait has ended. You can still answer.' },
    { keys: ['ask.extend'], zh: '增加等待时间', en: 'Extend wait' },
    { keys: ['ask.customAnswer', 'ask.customPlaceholder'], zh: '自定义回答；输入回答', en: 'Custom answer; Enter your answer' },
    { keys: ['ask.choiceSingle', 'ask.choiceMulti'], zh: '单选；多选', en: 'Choose one; Choose one or more' },
    { keys: ['ask.answer', 'ask.ignore', 'ask.submitting', 'ask.skipping'],
      zh: '提交；不答；正在提交…；正在标记为不答…', en: 'Submit; Skip; Submitting…; Skipping…' },
    { keys: ['ask.needAnswer', 'ask.needAnswerMulti'],
      zh: '请选择一个选项，或填写自定义回答。；请选择一个或多个选项，或填写自定义回答。',
      en: 'Choose one option or enter a custom answer.; Choose one or more options or enter a custom answer.' },
    { keys: ['ask.needCustom'], zh: '请填写自定义回答，或取消选择这一项。', en: 'Enter a custom answer or deselect it.' },
    { keys: ['ask.composing'], zh: '请先确认输入法候选文字，再提交。', en: 'Finish composing your text before submitting.' },
    { keys: ['ask.answerRejected', 'ask.ignoreRejected'], zh: '回答未提交。；没有标记为不答。',
      en: 'Answer wasn’t submitted.; Question wasn’t skipped.' },
    { keys: ['ask.rejectUnknownOption', 'ask.rejectSingleMultiple', 'ask.rejectBlankCustom', 'ask.rejectNothing'],
      zh: '所选项不在题目中，请重新选择。；单选题只能选择一项。；请填写自定义回答，或取消选择这一项。；请选择选项，或填写自定义回答。',
      en: 'The selected option isn’t available. Choose again.; Choose only one answer for this question.; Enter a custom answer or deselect it.; Choose an option or enter a custom answer.' },
    { keys: ['ask.callFailed', 'ask.ignoreFailed', 'ask.callFailedRefresh'],
      zh: '无法确认回答是否送达。；无法确认是否已标记为不答。；请先等面板刷新，再决定是否重试。',
      en: 'Couldn’t confirm whether the answer was delivered.; Couldn’t confirm whether the question was skipped.; Wait for the panel to refresh before trying again.' },
    { keys: ['ask.lostAnswer', 'ask.lostIgnore', 'ask.lostRetryPanel', 'ask.lostReplySession', 'ask.lostReplySkip'],
      zh: '回答未送达。；「不答」未送达。；可以在面板中重试。；也可以在原会话直接回复。；也可以在原会话说明不作答。',
      en: 'The answer wasn’t delivered.; The skip wasn’t delivered.; You can try again in the panel.; You can also reply in the original session.; You can also tell the agent in the original session.' },
    { keys: ['ask.undelivered', 'ask.undeliveredIgnore'],
      zh: '回答未送达，无法在面板里重试。；「不答」未送达，无法在面板里重试。',
      en: 'The answer wasn’t delivered and can’t be retried from the panel.; The skip wasn’t delivered and can’t be retried from the panel.' },
    { keys: ['ask.gone', 'ask.goneReply'], zh: '这道题已无法在面板里处理。；如仍需回答，请在原会话回复。',
      en: 'This question is no longer available in the panel.; If you still need to answer, reply in the original session.' },
    { keys: ['ask.pendingUnconfirmed', 'ask.pendingCheckSession'], zh: '尚无法确认这次操作已送达。；请先到原会话查看。',
      en: 'Delivery hasn’t been confirmed.; Check the original session first.' },
    { keys: ['ask.extendRejected', 'ask.extendRejectedRefresh'], zh: '未能增加等待时间。；请查看刷新后的剩余时间。',
      en: 'No time was added.; Check the remaining time after the panel refreshes.' },
    { keys: ['ask.extendFailed', 'ask.extendFailedRefresh'], zh: '无法确认是否已加时。；请先等剩余时间刷新，避免重复加时。',
      en: 'Couldn’t confirm the extension.; Wait for the remaining time to refresh before extending again.' },
    { keys: ['ask.extendNoWaiting', 'ask.extendLateOnly'], zh: '本会话没有还在等待回答的问题。；仍可回答面板中已超时的问题。',
      en: 'This session has no questions still waiting for an answer.; You can still answer timed-out questions shown in the panel.' },
    { keys: ['ask.dismissLost'], zh: '知道了', en: 'Dismiss' }
  ];
  let checked = 0;
  for (const row of ROWS) {
    // 行内句子分配规则：`split`（默认多键行）＝按「；」/「; 」拆句后逐键分发
    //（需求原行就是多句多键）；单键行＝整串即该键的值（正文自身的分号是语义，
    // 不参与拆分——hint.boundPresets、展开帮助等）；`suffix: true`＝整串以
    // endsWith 校验（帮助正文 = 既有机制段 + 需求原句收尾，两个键共享同段时
    // 各自 endsWith 整串）。
    const whole = row.suffix === true || row.keys.length === 1;
    const zhParts = whole ? [row.zh] : row.zh.split('；');
    const enParts = whole ? [row.en] : row.en.split('; ');
    if (row.suffix !== true) {
      assert.equal(row.keys.length, zhParts.length,
        `夹具行键数必须与中文分号拆分一致（${row.keys.join(',')}）`);
      assert.equal(row.keys.length, enParts.length,
        `夹具行键数必须与英文分号拆分一致（${row.keys.join(',')}）`);
    }
    row.keys.forEach((key, i) => {
      checked += 1;
      const zhExpect = whole ? zhParts[0] : zhParts[i];
      const enExpect = whole ? enParts[0] : enParts[i];
      if (row.suffix === true) {
        // 展开帮助追加段：正文含既有机制段＋需求行原句（原句结尾核对，允许前面
        // 的配置键/机制段共存——设计 §5.6「首段技术标识行＋既有机制段落」；
        // 多键共享同一段时各自以整段核对）。
        assert.ok(String(DICT.zh[key] ?? '').endsWith(zhExpect),
          `zh ${key} 必须逐字包含需求 5.7.5 展开行（实得：${String(DICT.zh[key])}）`);
        assert.ok(String(DICT.en[key] ?? '').endsWith(enExpect),
          `en ${key} 必须逐字包含需求 5.7.5 展开行`);
      } else {
        assert.equal(DICT.zh[key], zhExpect, `zh ${key} 必须与需求表逐字一致`);
        assert.equal(DICT.en[key], enExpect, `en ${key} 必须与需求表逐字一致`);
      }
    });
  }
  // 全行覆盖的下限（本轮完整转录 = 173 键·两语各一次核对；少行先红在这里，
  // 具体缺哪行由上面的逐键断言指认）。
  assert.ok(checked >= 170, `夹具必须覆盖全部行（当前 ${String(checked)} 键，完整转录应 ≥170）`);

  // ⑤ 退役与「—」反向锚：退役键族两语都不得残留（残留即红）。
  const RETIRED = [
    'askUiSeat', 'hint.askUiSeat', 'help.askUiSeat',
    'opt.askUiSeat.sidebar', 'opt.askUiSeat.overlay',
    'hint.minYieldMs', 'hint.maxYieldMs', 'hint.minWaitMs', 'hint.maxWaitMs',
    'help.minYieldMs', 'help.maxYieldMs', 'help.minWaitMs', 'help.maxWaitMs',
    'ask.count', 'ask.expired', 'ask.windowLeft', 'ask.announceNew', 'ask.badge',
    'ask.jump', 'ask.jumpLabeled',
    'preset.brokenReason',
    // D4：停用侧缺口行的两句原因说明撤下（需求 5.7.13 表无此二键，违 5.7.1
    // 开发不自行补句）——两语不得残留、代码零引用；原因两语待需求核准。
    'token.stopReason.versionRelease', 'token.stopReason.singleTool'
  ];
  for (const key of RETIRED) {
    assert.ok(!(key in DICT.zh), `zh 不得残留退役键 ${key}（残留即红）`);
    assert.ok(!(key in DICT.en), `en 不得残留退役键 ${key}（残留即红）`);
  }
  // 客户端源码零引用（词典删除 + 代码引用双断言——两语键集相等之外，
  // 引用残留会在缺键回退下渲染裸键名）。
  const bare = stripComments(clientCode());
  for (const key of ['askUiSeat', 'ask.windowLeft', 'ask.announceNew', 'preset.brokenReason',
    'ask.jump', 'ask.jumpLabeled', 'token.stopReason.versionRelease', 'token.stopReason.singleTool']) {
    assert.ok(!bare.includes(`"${key}"`) && !bare.includes(`'${key}'`),
      `client.js 不得再引用退役键 ${key}`);
  }
  // 卸载后恢复指引（5.7.4 末行）属用户参考文档，不进设置页词典。
  assert.ok(!('uninstallRecovery' in DICT.zh), '卸载后恢复指引不进设置页词典（放用户参考）');
  assert.ok(!String(JSON.stringify(DICT.zh)).includes('卸载后无法新建会话'),
    '5.7.4 末行（卸载后恢复指引）不得出现在设置页词典');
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

test('T19（R21/R24/R25）：字段表单一来源——client.js 的 FIELDS 与 lib/config.js 逐项一致', async () => {
  // 两条钉的是"字段集合"的**单一来源**：界面判据拿 `BUDGET_FIELD_KEYS` + `LANG_FIELD_KEYS` 去核对页面
  // （`judgeConfigForm` 的字段身份那一条），而页面渲染哪些字段、哪几个带读数由 `client.js` 的
  // `FIELDS` 决定。两侧漂移时，"字段缺项 / 读数挂错字段"永远抓不到——判据会与被测实现一起错。
  const { MS_FIELD_KEYS, BUDGET_FIELD_KEYS, LANG_FIELD_KEYS, FLAG_FIELD_KEYS, DISPLAY_FIELD_KEYS, ASK_FIELD_KEYS, PRESET_FIELD_KEYS, TOKEN_FIELD_KEYS, GOAL_FIELD_KEYS } = await import('../lib/config.js');
  let loaded;
  new Function('window', clientCode())({ __ModuleLoader__: { load: (spec) => { loaded = spec; } } });
  const product = loaded.factory(() => ({ createElement: () => undefined, useState: () => [undefined, () => {}], useEffect: () => {} }));

  // askUiSeat 退役（需求 §5.1/设计 §4.3）：lib/config.js 的 ASK_FIELD_KEYS 仍含
  // 该键（宿主 schema 校验保留、旧值合法不清洗），client.js 的 FIELDS 已删行
  // （22→21）——对账改为**键集**相等：两侧字段集合必须一致，唯一允许的差集
  // 是 {askUiSeat}；除它之外任何多键/少键都红（顺序仍由 ⑤ 的 ms 标记断言核对）。
  // Token 优化组（需求 §3.6/§5.4.2）与目标继续组（需求 §3.5，设计 §3.7）加入
  // 两侧：tokenOptimization、tokenPresetChoices、agentManageGoal 都是可编辑
  // 字段，两侧同步增减。
  const libKeys = [...BUDGET_FIELD_KEYS, ...LANG_FIELD_KEYS, ...FLAG_FIELD_KEYS,
    ...DISPLAY_FIELD_KEYS, ...ASK_FIELD_KEYS, ...PRESET_FIELD_KEYS, ...TOKEN_FIELD_KEYS,
    ...GOAL_FIELD_KEYS];
  const clientKeys = product.FIELDS.map((field) => field.key);
  assert.deepEqual([...new Set(clientKeys)].sort(), [...new Set(libKeys.filter((k) => k !== 'askUiSeat'))].sort(),
    'client.js 的字段集合必须与 lib/config.js 键集一致（唯一豁免 = 退役键 askUiSeat——FIELDS 删行、schema 保留）');
  assert.ok(!clientKeys.includes('askUiSeat'), 'askUiSeat 已退役：FIELDS 不得再有该字段行');
  assert.deepEqual(product.LANG_KEYS, [...LANG_FIELD_KEYS], 'client.js 的语言键表必须与 LANG_FIELD_KEYS 一致');

  const declared = [...clientCode().matchAll(/key: "([A-Za-z]+)", label: "[A-Za-z]+", ms: true/g)]
    .map((m) => m[1]);
  assert.deepEqual(declared, [...MS_FIELD_KEYS],
    'client.js 里 `ms: true` 的字段必须与 MS_FIELD_KEYS 逐项一致（顺序也要一致）');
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
    // Token 优化两件出厂默认（需求 §3.6/§5.4.2）：总开关**默认关**——默认值翻成
    // true 等于未经用户同意就向后续请求注入可选纪律；选择对象默认空 {}（无任何
    // 预设选择——组稿侧恒不注入，等价于关，但保存语义上 unset 与显式 {} 区分）。
    tokenOptimization: false,
    tokenPresetChoices: {},
    // 目标继续出厂**默认关**（需求 §3.5）：默认值翻成 true 等于未经用户同意
    // 就向会话提供继续已停止目标的写入入口。
    agentManageGoal: false
  };
  for (const [key, want] of Object.entries(EXPECTED_DEFAULTS)) {
    if (key === 'boundPresets') {
      assert.deepEqual(resolved[key], want, '`boundPresets` 的默认值必须是两内置预设名单');
      continue;
    }
    if (key === 'tokenPresetChoices') {
      assert.deepEqual(resolved[key], want, '`tokenPresetChoices` 的默认值必须是空对象（无任何预设选择）');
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
    assert.throws(
      () => resolveConfig({ ...base, [key]: value }),
      (error) => /2147483647|1000000/.test(error.message),
      `${key}=${String(value)} 必须被拒，且报错要带上界数字（schemastery .max 的可读错）`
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

  // ③ 显示层分档：非整数档优先于越界档，文案键 invalidInteger（reasonOf 的
  //    分档函数——五档集中在一处，不再散在壳层）。
  const code = clientCode();
  assert.match(code, /if \(notInteger\) return t\("invalidInteger"\);/, '非整数草稿必须给出 invalidInteger 档的原因文案');
  assert.match(code, /INTEGER_FIELDS = \{ maxResultChars: true \}/, '整数字段表只登记 maxResultChars');

  // ④ 词典两档都带 invalidInteger 键（zh/en 键集一致由本文件 T21 的键集循环守，
  //    这里守内容）。
  assert.ok(product.DICTIONARIES.zh.invalidInteger.length > 0, 'zh invalidInteger 在场');
  assert.ok(product.DICTIONARIES.en.invalidInteger.length > 0, 'en invalidInteger 在场');
  assert.match(product.DICTIONARIES.zh.invalidInteger, /整数/, 'zh 文案必须说"整数"');

  // ⑤ 服务端第二层：lib/config.js 的 maxResultChars 带 .step(1)（schemastery 的
  //    整数校验——设置页与 resolveConfig 同走这条），运行时 resolveConfig 对
  //    小数 fail-fast。
  const configCode = readFileSync(resolve(ROOT, 'lib/config.js'), 'utf8');
  assert.match(configCode, /maxResultChars: z\.number\(\)\.step\(1\)/, '服务端 schema 必须带 .step(1) 整数校验');
  const { resolveConfig } = await import('../lib/config.js');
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
  const code = clientCode();
  assert.match(code, /state: \{ \.\.\.state\.shell, invalid: state\.shell\.invalid === true \|\| pairViolated\(state\) \}/,
    'makeBundleCard 必须把配对违例叠加进 SettingsForm 的 state.invalid');
  // 字段显示层：pollIntervalMs 的非法原因文案（invalidRange/invalidPair 分档）。
  // `chainHitOf(...) !== null` 必须显式归布尔：chainHitOf 命中时返回的是**字符串**
  //（参照字段键），而 FieldShell 全部消费点（非法原因行渲染、aria-invalid、
  // described 顺序）都是严格 `=== true` 门——旧形 `=== true || pairHit` 会把
  // 字符串原样传下去，违例时红框与原因文案全灭、只剩保存按钮变灰（需求 §5.4
  // 字段原因不可达的失效形态）。
  assert.match(code, /invalid: fieldState\.invalid === true \|\| chainHitOf\(state, field\.key\) !== null/,
    'pollIntervalMs 字节必须叠加链式违例显示，且归一为布尔（字符串命中过不了 FieldShell 的严格 === true 检查）');
  assert.match(code, /t\("invalidRange"\)/, '越上界要有带 {最大值} 的原因文案');
  // 配对违例文案按字段键动态拼（五对链式共用一条分档路径），{较小字段}/
  // {较大字段} 显示层经词典换成当前语言字段名（5.7.4 原行占位——键名不进界面）。
  assert.match(code, /t\("invalidPair\." \+ field\.key\)\s*\n\s*\.replace\("\{较小字段\}", t\(field\.label\)\)\s*\n\s*\.replace\("\{较大字段\}", t\(pairHit\)\)/,
    '配对违例要有专用文案（按字段键拼 invalidPair.<键> 并把两个占位换成当前语言字段名）');

  // 词典两语言键集成对（词典纪律：zh/en 键集一致由本文件 T21 的键集循环守，
  // 这里守新增键的内容）。
  assert.ok(product.DICTIONARIES.zh['invalidPair.pollIntervalMs'].length > 0, 'zh 配对文案在场');
  assert.ok(product.DICTIONARIES.en['invalidPair.pollIntervalMs'].length > 0, 'en 配对文案在场');
  assert.match(product.DICTIONARIES.zh.invalidRange, /\{最大值\}/, 'zh invalidRange 必须带 {最大值} 插位');
  assert.match(product.DICTIONARIES.en.invalidRange, /\{最大值\}/, 'en invalidRange 必须带 {最大值} 插位（占位符两语同名，5.7.4）');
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
  ctx.provide('subagents', {
    listChildren: async () => [],
    listDescendants: async () => [],
    interrupt: () => {},
    getProvider: () => undefined
  });
  ctx.provide('timer', { timeout: () => () => {}, interval: () => () => {} });
  ctx.provide('sessionProjections', { stateOf: () => null });
  ctx.provide('agentPresets', { presetForSession: () => null });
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

// ═════════════════════════════════════════════════════════════════════
// PCAT／CHN（§10.1 预设目录的世代纪律；§5.4 链式比较的三方取值）。
//
// 目录模型行为锚的装置：在沙箱里加载 client.js（T9 同款），取导出的
// createPresetCatalog；服务代理用手控 Promise 的假件（list 调用计数、回执
// 时点全部受控）——世代/序号纪律是时序问题，必须能精确编排「在途」窗口。
// ═════════════════════════════════════════════════════════════════════

/** 在沙箱中加载 client.js 并返回模块导出（T9 同款装载）。 */
async function loadClientProduct() {
  const reactStub = { createElement: () => undefined, useState: () => [undefined, () => {}], useEffect: () => {}, useRef: (v) => ({ current: v }) };
  const { makePrimitivesDouble } = await import('./_primitives-double.mjs');
  const double = makePrimitivesDouble(reactStub);
  const source = readFileSync(resolve(ROOT, 'client.js'), 'utf8');
  let loaded;
  new Function('window', source)({ __ModuleLoader__: { load: (spec) => { loaded = spec; } } });
  return loaded.factory((name) => (name === 'react' ? reactStub : double));
}

/** 手工控制的假服务：list 计数；每次调用返回一个 Promise，其 resolve 存入
 * gates、由用例择时解开（解开即回执）。 */
function makeGatedService() {
  const gates = [];
  return {
    calls: 0,
    gates,
    list() {
      this.calls += 1;
      return new Promise((resolveFn) => { gates.push(resolveFn); });
    }
  };
}

/** 让出一轮事件循环：目录模型经 Promise.resolve().then 发起读取，回执链的
 * 每一跳都要等微任务队列排空（setTimeout(0) 在全部微任务之后）。 */
const settle = () => new Promise((resolveFn) => { setTimeout(resolveFn, 0); });

test('PCAT-A：在途通知合并为恰一次补读——回执到达后按新读取取新快照（修前红）', async (t) => {
  const product = await loadClientProduct();
  if (product === undefined) { t.skip(HOST_SKIP_REASON); return; }
  const catalog = product.createPresetCatalog();
  const service = makeGatedService();
  catalog.attach(service);
  await settle();
  assert.equal(service.calls, 1, 'attach 立即首读');
  assert.equal(catalog.store.getSnapshot().status, 'loading', '在途＝loading');
  // 在途窗口内多次变更/重连通知：合并，不丢弃、不并发放读。
  catalog.load();
  catalog.load();
  catalog.load();
  assert.equal(service.calls, 1, '读取在途时通知只置待补读标记（不并发补读）');
  service.gates[0]({ ok: true, value: { presets: [{ id: 'p-old', isDefault: false }] } });
  await settle();
  assert.equal(catalog.store.getSnapshot().status, 'loading', '补读已自动发起（仍 loading）');
  assert.equal(service.calls, 2, '多次通知合并为恰一次补读（修前：通知丢弃＝1，逐条补读＝4）');
  service.gates[1]({ ok: true, value: { presets: [{ id: 'p-new', isDefault: false }] } });
  await settle();
  assert.equal(service.calls, 2, '补读回执到达后不再连环补读（pendingReload 只消费一次）');
  const snap = catalog.store.getSnapshot();
  assert.equal(snap.status, 'ready', '补读回执到达 → ready');
  assert.deepEqual(snap.items.map((item) => item.id), ['p-new'], '快照＝补读的新目录（不是旧回执）');
  catalog.detach();
});

test('PCAT-B：attach 重入隔离旧代理在途回执；detach 后旧凭据零写、items 内部保留（修前红）', async (t) => {
  const product = await loadClientProduct();
  if (product === undefined) { t.skip(HOST_SKIP_REASON); return; }
  const catalog = product.createPresetCatalog();
  const serviceA = makeGatedService();
  const serviceB = makeGatedService();
  catalog.attach(serviceA);
  await settle();
  assert.equal(serviceA.calls, 1, 'A 首读在途');
  // 服务替换（注入回调重入）：世代递增＋立即首读——在途旧请求不挡新首读。
  catalog.attach(serviceB);
  await settle();
  assert.equal(serviceB.calls, 1, '重入立即对新代理首读');
  assert.equal(catalog.store.getSnapshot().status, 'loading', 'loading（B 在途）');
  // A 的迟到回执返回：世代不符——零写入（items 与 error 均不写）。
  serviceA.gates[0]({ ok: true, value: { presets: [{ id: 'stale-a', isDefault: false }] } });
  await settle();
  assert.equal(catalog.store.getSnapshot().status, 'loading',
    '旧代理回执零写入：仍是 loading（修前：旧空快照覆盖目录＝红）');
  serviceB.gates[0]({ ok: true, value: { presets: [{ id: 'fresh-b', isDefault: false }] } });
  await settle();
  assert.equal(catalog.store.getSnapshot().status, 'ready', 'B 回执到达 → ready');
  // detach：在途回执失效、展示态转服务缺席；items 内部保留（不清空）。
  const readyItems = catalog.store.getSnapshot().items;
  catalog.detach();
  const detached = catalog.store.getSnapshot();
  assert.equal(detached.status, 'error', 'detach 后展示态＝error');
  assert.equal(detached.unavailable, true, '服务缺席口径（可重试）');
  assert.deepEqual(detached.items, readyItems, '内部保留最后已知 items（不清空）');
  catalog.load();
  await settle();
  const afterRetry = catalog.store.getSnapshot();
  assert.equal(afterRetry.status, 'error', 'detach 后读取按服务缺席口径（可重试 error 态）');
  assert.deepEqual(afterRetry.items, readyItems,
    '缺席错误态不改写 items（迟到回执不污染最后已知快照）');
});

test('PCAT-C：补读与重读只换目录快照——不触碰草稿与已存绑定（模型不持有）', async (t) => {
  const product = await loadClientProduct();
  if (product === undefined) { t.skip(HOST_SKIP_REASON); return; }
  const catalog = product.createPresetCatalog();
  const service = makeGatedService();
  catalog.attach(service);
  await settle();
  service.gates[0]({ ok: true, value: { presets: [{ id: 'p1', isDefault: true }, { id: 'p2', isDefault: false }] } });
  await settle();
  const before = catalog.store.getSnapshot();
  assert.equal(before.status, 'ready', '前置：ready');
  // ready 态再通知：走新读取（非在途窗口），回执返回时只更新 items/status——
  // 快照形状不含草稿/绑定键（草稿在设置表单模型，绑定在 value 层；目录模型
  // 持有这两者＝越权，重读就会覆盖用户编辑）。
  catalog.load();
  assert.equal(catalog.store.getSnapshot().status, 'loading', 'ready 态通知＝新读取');
  await settle();
  service.gates[1]({ ok: true, value: { presets: [{ id: 'p1', isDefault: true }] } });
  await settle();
  const after = catalog.store.getSnapshot();
  assert.deepEqual(Object.keys(after).sort(), ['error', 'items', 'status'],
    '快照形状只有 status/items/error（不含草稿或绑定键——持有即越权）');
  assert.deepEqual(after.items.map((item) => item.id), ['p1'], '重读回执到达只更新目录快照');
  catalog.detach();
});

test('CHN：链式比较三方取值——合法草稿、清空草稿按官方快照 base、未改动按生效值（修前红＋UI-CLEAR-03）', async (t) => {
  const product = await loadClientProduct();
  if (product === undefined) { t.skip(HOST_SKIP_REASON); return; }
  // 官方原语前提（§5.4 三方判定的第二档依赖）：数字字段空草稿 parse 得
  // {kind:'clear'}——保存将 unset 覆盖、恢复默认语义；清空判据不是「回退生效值」。
  const reactStub = { createElement: () => undefined, useState: () => [undefined, () => {}], useEffect: () => {}, useRef: (v) => ({ current: v }) };
  const { makePrimitivesDouble } = await import('./_primitives-double.mjs');
  const double = makePrimitivesDouble(reactStub);
  assert.deepEqual(double.settingsNumberField({ key: 'minWaitMs' }).parse(''), { kind: 'clear' },
    '官方原语：空文本＝清除操作（unset 覆盖），不是空操作');
  // 基准状态：生效值 minWaitMs=20000 ≤ defaultWaitMs=30000（无违例）。
  const baseState = (patch) => Object.assign({
    fields: {},
    userHas: {},
    effective: { minWaitMs: 20000, defaultWaitMs: 30000 }
  }, patch);
  // ① 合法草稿参与比较：草稿 90000 > 30000 → 违例并给出参照字段。
  const s1 = baseState({ fields: { minWaitMs: { text: '90000' } } });
  assert.equal(product.chainHitOf(s1, 'minWaitMs'), 'defaultWaitMs', '① 合法草稿参与链式比较（命中参照字段）');
  assert.equal(product.pairViolated(s1), true, '① pairViolated 同判');
  // ② 清空草稿＋该字段有用户覆盖＋快照 base 层在场：预判取保存后的预期生效值
  //    ＝base（清字段后回退的组合层解析值）——不是仍含旧覆盖的当前生效值
  //    （修前回退 90000>30000 假拦截＝红），也不是与组合层脱钩的 schema 默认
  //    （组合层 min=10000、default=15000、用户 min=14000、仅手清 min 的合法
  //    保存被 schema 20000>15000 误拦——UI-CLEAR-03 修前红）。
  const s2 = baseState({
    fields: { minWaitMs: { text: '' } },
    userHas: { minWaitMs: true },
    effective: { minWaitMs: 90000, defaultWaitMs: 30000 },
    base: { minWaitMs: 10000, defaultWaitMs: 15000 }
  });
  assert.equal(product.chainHitOf(s2, 'minWaitMs'), null,
    '② 清空草稿＋覆盖在场 → 按快照 base（组合层 10000）预判：无违例（修前红）');
  assert.equal(product.pairViolated(s2), false, '② pairViolated 同判');
  // ②b base 在场且清空后仍真违例：组合层 min=40000 > default 15000——按 base
  //    如实拦（预判与保存后服务端完整下一值一致，不放行必被拒的保存）。
  const s2b = baseState({
    fields: { minWaitMs: { text: '' } },
    userHas: { minWaitMs: true },
    effective: { minWaitMs: 90000, defaultWaitMs: 30000 },
    base: { minWaitMs: 40000, defaultWaitMs: 15000 }
  });
  assert.equal(product.chainHitOf(s2b, 'minWaitMs'), 'defaultWaitMs',
    '②b base 真违例按 base 拦（预判＝保存后完整下一值，不假放行）');
  // ②c 快照 base 缺席（旧装载形态）：按 SCHEMA_DEFAULTS 近似（防御档保留，
  //    更宽方向假放行由服务端保存校验按完整下一值终判）。
  const s2c = baseState({
    fields: { minWaitMs: { text: '' } },
    userHas: { minWaitMs: true },
    effective: { minWaitMs: 90000, defaultWaitMs: 30000 }
  });
  assert.equal(product.chainHitOf(s2c, 'minWaitMs'), null,
    '②c base 缺席 → schema 默认 20000 近似：无违例（防御档）');
  // ③ 未改动（空草稿＋无覆盖）：按当前生效值如实比较。
  const s3 = baseState({
    fields: { minWaitMs: { text: '' } },
    userHas: {},
    effective: { minWaitMs: 90000, defaultWaitMs: 30000 }
  });
  assert.equal(product.chainHitOf(s3, 'minWaitMs'), 'defaultWaitMs',
    '③ 未改动 → 当前生效值参与（真实违例如实拦，不因清空判据漏放）');
  // ④ SCHEMA_DEFAULTS 与 resolveConfig({}) 对账：预判用的「保存后预期生效值」
  //    就是 schema 默认——两处只改其一，此处必红。
  const { resolveConfig } = await import('../lib/config.js');
  const resolved = resolveConfig({ toolName: 'async_run' });
  for (const [key, want] of Object.entries(product.SCHEMA_DEFAULTS)) {
    assert.equal(resolved[key], want, `SCHEMA_DEFAULTS.${key} 必须与 resolveConfig 默认值一致（预判口径同源）`);
  }
  const chainKeys = [...new Set(product.CHAIN_PAIRS.flat())].sort();
  assert.deepEqual(Object.keys(product.SCHEMA_DEFAULTS).sort(),
    [...new Set([...chainKeys, 'maxResultChars', 'askTimeoutMs', 'askExtendMs'])].sort(),
    'SCHEMA_DEFAULTS 键集＝链式键集∪{maxResultChars, askTimeoutMs, askExtendMs}（增删字段两处同步）');
  // ⑤ projectCardState 的 base 投影（UI-CLEAR-03 接线面）：官方快照 base 层的
  //    settings 子树展平进 state.base（ms 字段逐键）——chainNumber 清空档的
  //    数据源；漏接线时②的 base 判据面空转（清空档恒走 schema 近似）。
  const scope5 = {
    getSnapshot: () => ({
      value: { settings: { minWaitMs: 14000, defaultWaitMs: 15000 } },
      base: { settings: { minWaitMs: 10000, defaultWaitMs: 15000 } },
      user: { settings: { minWaitMs: 14000 } }
    })
  };
  const model5 = { shell: () => ({}), field: () => ({ text: '' }) };
  const st5 = product.projectCardState(model5, scope5);
  assert.equal(st5.base.minWaitMs, 10000, '⑤ base 层经 settings 子树展平入 state.base');
  assert.equal(st5.base.defaultWaitMs, 15000, '⑤ base 的 ms 字段逐键投影');
  assert.equal(st5.userHas.minWaitMs, true, '⑤ user 层键集同判（复钉：清除意图按原始用户层存在性识别）');
});

test('T25（R-022 设置卡红转）：视图载荷面——行 Config 序列化（宿主 describe/plainSchema 同源 toJSON）必须声明 agentManageGoal 且属 volatile 就地编辑子树', async () => {
  // 背景（022 线浏览器侧「目标继续组空」假红反例）：既有锁只数了
  // lib/config.js 的 FLAG_FIELDS 键（T19 键集）与 shim 渲染面的开关（T18 ①），
  // 没锁「宿主下发给设置卡的 schema 载荷」这一面——卡如果真拿不到键，两锁都
  // 仍绿。本锚补第三面：schemastery 的 toJSON 产物（dsh-settings plainSchema
  // 与 settings/describe 消费同一形状）里，settings 子树必须 volatile、其
  // transform inner 的对象 dict 必须声明 agentManageGoal（对照开关同锁）。
  // 形状注：toJSON 是引用打包图 {uid, refs}——dict/inner 的值是 uid 引用，
  // 逐跳解引用后断言；与宿主 new z(schema.toJSON()) 重建走同一数据。
  const { Config } = await import('../lib/config.js');
  const packed = Config.toJSON();
  assert.equal(typeof packed, 'object', 'Config.toJSON 必须产出可重建的打包图');
  assert.ok(packed?.refs !== undefined && packed?.uid !== undefined, '打包图带 {uid, refs}');
  const deref = (value) => (value !== null && typeof value === 'object' && value !== undefined ? value : packed.refs[value]);
  const root = deref(packed.uid);
  assert.ok(root?.dict?.settings !== undefined, '根对象必须声明 settings 子树');
  // ① settings 节点（transform）meta.volatile＝true：设置卡就地编辑面的前提。
  const settingsNode = deref(root.dict.settings);
  assert.equal(settingsNode?.meta?.volatile, true, 'settings 子树必须 volatile（不重启可编辑）');
  // ② 沿 inner 链下到带 dict 的对象节点（transform 包 object 的打包形态）。
  let fieldsNode = settingsNode;
  while (fieldsNode !== undefined && fieldsNode?.dict === undefined && fieldsNode?.inner !== undefined) {
    fieldsNode = deref(fieldsNode.inner);
  }
  assert.ok(fieldsNode?.dict !== undefined, 'settings transform 内必须包着字段对象节点');
  const declared = new Set(Object.keys(fieldsNode.dict));
  // ③ 目标继续开关与既有开关同在声明面（少一个＝设置卡缺字段的真实回归）。
  for (const key of ['agentManageGoal', 'silentFailureGuard', 'askTakeover', 'workflowProgressLog', 'fullCommandEcho', 'tokenOptimization']) {
    assert.ok(declared.has(key), `视图载荷（schema 面）必须声明 ${key}（settings dict 实际键数 ${String(declared.size)}）`);
  }
  // ④ agentManageGoal 默认关（需求 §3.5 开关默认关闭）：字段节点的 meta.default。
  const agentNode = deref(fieldsNode.dict.agentManageGoal);
  assert.equal(agentNode?.meta?.default, false, 'agentManageGoal 的 schema 默认必须是 false');
});

// ── 装置二：挂载感知远端替身（NS-MOUNT）────────────────────────────────────
//
// 客户端的 `remote.<ns>` 服务只由 `ctx.remote.$mount(贡献)` 创建（api-gateway
// `mountContribution`），typert-registry 又按包名只接受一份贡献。候选只挂了 ask
// 一份贡献，goal／token-stop 的注入在真机上永不触发、模型停在 error。既有装置的
// `$mount` 替身是 `Promise.resolve(() => {})`、不建命名空间，`inject` 替身见列表
// 就回调，这条缺陷在测试里不可见。本装置镜像宿主（0.2.2-rc.5 源码取证：
// dsh-api-gateway `validateContribution`／`mountContribution`，dsh-typert-registry
// `RemoteStore.register`／`DescriptorStore.validate`／`validateInvocation`）：
// - `$mount(contribution)` 返回 Promise，落定时校验：每个参数有 strict codec、贡献内
//   同命名空间同方法不重复、不与已装命名空间冲突；包名唯一——同包第二次以宿主原文
//   `typert: Remote package "<name>" is already registered` 拒绝；逐条校验描述符；
//   端点与 id 唯一。任一步失败即拒绝、不留半套；
// - 通过后每个命名空间建一个方法对象：调用先核实参个数（与宿主 `client api:
//   <端点> expected N argument(s), got M` 同判），再交 `responders['<ns>/<method>']`
//   取回 `{ok:true,value}`／`{ok:false,error}` 封套并记入 `invocations`。命名空间只在
//   落定**之后**可见；落定在微任务后自动发生，或由用例 `resolveMount()` 触发；
// - `inject(list, cb)`：列表里的 `remote.<ns>` 全部已挂载才同步回调，否则挂起、落定
//   时再跑；返回 `{ dispose() }`，回调跑过后 dispose 执行回调返回的清理。
/**
 * @param {Record<string, Function>} responders - 按端点 `<ns>/<method>` 取应答器；应答器
 *   返回网关封套 `{ok:true,value}` 或 `{ok:false,error}`。
 * @param {{manual?: boolean}} [options] - `manual` 为真时挂载只由 `resolveMount()` 落定。
 * @returns {{remote: object, inject: Function, invocations: Array, mountCalls: Array,
 *   subscribers: Array, namespacesOf: Function, resolveMount: Function}} 远端替身与观测面。
 */
function makeMountAwareRemote(responders, { manual = false } = {}) {
  const packages = new Set();
  const endpoints = new Set();
  const ids = new Set();
  const namespaces = new Map(); // 命名空间 → 方法对象
  const invocations = [];
  const mountCalls = [];
  const parked = [];       // 等待命名空间的注入回调
  const resolvers = [];    // 手动落定的待决挂载
  const subscribers = [];  // `$on` 监听（用例按事件触发重读）
  const WIRE = /^[A-Za-z0-9_$.-]+$/;
  const endpointOf = (descriptor) => `${descriptor.namespace}/${descriptor.method}`;
  const reject = (message) => { throw new Error(message); };
  const validateSegment = (subject, value) => {
    if (typeof value !== 'string' || value.length === 0 || value.includes('#')) {
      reject(`typert: invalid ${subject} "${String(value)}" — must be nonempty and must not contain "#"`);
    }
  };
  const validateWireName = (subject, value) => {
    if (typeof value !== 'string' || value === '.' || value === '..' || !WIRE.test(value)) {
      reject(`typert: invalid ${subject} "${String(value)}" — must contain only RPC endpoint segment characters`);
    }
  };
  const validateCodec = (codec, subject) => {
    if (codec === null || typeof codec !== 'object') reject(`typert: ${subject} strict codec has no create() factory`);
    if (codec.mode === 'src-json') return;
    if (typeof codec.typeSymbol !== 'string' || codec.typeSymbol.length === 0) {
      reject(`typert: invalid ${subject} type symbol — must be nonempty`);
    }
    if (typeof codec.create !== 'function') reject(`typert: ${subject} strict codec has no create() factory`);
  };
  function validateInvocation(descriptor) {
    if (typeof descriptor.id !== 'string' || descriptor.id.length === 0) {
      reject('typert: invalid invocation id — must be nonempty');
    }
    validateSegment('invocation service key', descriptor.service);
    validateWireName('invocation namespace', descriptor.namespace);
    validateWireName('invocation method', descriptor.method);
    validateCodec(descriptor.result, `${descriptor.id} result`);
    const wires = new Set();
    for (const parameter of descriptor.parameters) {
      validateWireName('parameter name', parameter.name);
      validateWireName('parameter wire field', parameter.wire);
      if (wires.has(parameter.wire)) {
        reject(`typert: invocation "${descriptor.id}" repeats wire field "${parameter.wire}"`);
      }
      wires.add(parameter.wire);
      if (parameter.source !== 'lookup' && parameter.lookup !== undefined) {
        reject(`typert: invocation "${descriptor.id}" JSON parameter "${parameter.name}" declares a lookup key`);
      }
      validateCodec(parameter.codec, `${descriptor.id} parameter ${parameter.name}`);
    }
    if (descriptor.cancellation !== undefined && descriptor.cancellation.parameter !== 'signal') {
      reject(`typert: invocation "${descriptor.id}" cancellation parameter must be "signal"`);
    }
    if (descriptor.mode !== undefined && descriptor.mode !== 'stream') {
      reject(`typert: invocation "${descriptor.id}" mode must be "stream"`);
    }
  }
  function makeMethod(descriptor) {
    const endpoint = endpointOf(descriptor);
    return async (...values) => {
      if (values.length !== descriptor.parameters.length) {
        reject(`client api: ${endpoint} expected ${descriptor.parameters.length} argument(s), got ${values.length}`);
      }
      const responder = responders[endpoint];
      if (typeof responder !== 'function') reject(`装置二：端点 ${endpoint} 没有应答器`);
      invocations.push({ endpoint, args: values });
      return responder(...values);
    };
  }
  const ready = (name) => name === 'remote.agentPresets'
    || (name.startsWith('remote.') && namespaces.has(name.slice('remote.'.length)));
  function settle(contribution) {
    // validateContribution：参数 strict codec、贡献内同命名空间同方法不重复、不与已装方法冲突。
    const seen = new Map();
    for (const descriptor of contribution.descriptors) {
      if (descriptor.invocation?.kind !== 'direct') reject('装置二只镜像 direct 调用');
      for (const parameter of descriptor.parameters) {
        validateCodec(parameter.codec, `${descriptor.id} parameter ${parameter.name}`);
      }
    }
    for (const descriptor of contribution.descriptors) {
      const methods = seen.get(descriptor.namespace) ?? new Set();
      if (methods.has(descriptor.method)) {
        reject(`client api: contribution repeats direct method ${endpointOf(descriptor)}`);
      }
      methods.add(descriptor.method);
      seen.set(descriptor.namespace, methods);
      if (Object.hasOwn(namespaces.get(descriptor.namespace) ?? {}, descriptor.method)) {
        reject(`client api: direct method ${endpointOf(descriptor)} is already mounted`);
      }
    }
    // remotes.register：包名唯一 → 逐条校验 → 端点／id 唯一 → 提交。
    validateSegment('Remote package name', contribution.package);
    if (packages.has(contribution.package)) {
      reject(`typert: Remote package "${contribution.package}" is already registered`);
    }
    const endpointsHere = new Set();
    const idsHere = new Set();
    for (const descriptor of contribution.descriptors) {
      validateInvocation(descriptor);
      const endpoint = endpointOf(descriptor);
      if (endpointsHere.has(endpoint) || endpoints.has(endpoint)) {
        reject(`typert: Remote endpoint "${endpoint}" is already registered`);
      }
      if (idsHere.has(descriptor.id) || ids.has(descriptor.id)) {
        reject(`typert: Remote invocation id "${descriptor.id}" is already registered`);
      }
      endpointsHere.add(endpoint);
      idsHere.add(descriptor.id);
    }
    packages.add(contribution.package);
    const mounted = [...contribution.descriptors];
    for (const descriptor of mounted) {
      endpoints.add(endpointOf(descriptor));
      ids.add(descriptor.id);
      if (!namespaces.has(descriptor.namespace)) namespaces.set(descriptor.namespace, {});
      namespaces.get(descriptor.namespace)[descriptor.method] = makeMethod(descriptor);
    }
    // 落定：整组方法装好后才放行等待这些命名空间的注入回调。
    for (const waiter of [...parked]) {
      if (waiter.list.every(ready)) {
        parked.splice(parked.indexOf(waiter), 1);
        waiter.run();
      }
    }
    return async () => {
      for (const descriptor of mounted) {
        endpoints.delete(endpointOf(descriptor));
        ids.delete(descriptor.id);
      }
      packages.delete(contribution.package);
      for (const namespace of new Set(mounted.map((descriptor) => descriptor.namespace))) {
        namespaces.delete(namespace);
      }
    };
  }
  const remote = {
    $mount(contribution) {
      mountCalls.push(contribution);
      if (manual) {
        return new Promise((resolve, reject_) => { resolvers.push({ contribution, resolve, reject: reject_ }); });
      }
      return Promise.resolve().then(() => settle(contribution));
    },
    $on: (event, listener) => { subscribers.push({ event, listener }); return () => {}; }
  };
  function inject(list, callback) {
    const handle = {
      cleanup: null,
      dispose() {
        if (handle.cleanup !== null) { const run = handle.cleanup; handle.cleanup = null; run(); }
      }
    };
    const run = () => {
      const cleanup = callback({ remote: { agentPresets: { list: () => Promise.resolve({ ok: true, value: { presets: [] } }) },
        ...Object.fromEntries(namespaces) } });
      if (typeof cleanup === 'function') handle.cleanup = cleanup;
    };
    if (list.every(ready)) run(); else parked.push({ list, run });
    return handle;
  }
  return {
    remote,
    inject,
    invocations,
    mountCalls,
    subscribers,
    namespacesOf: () => [...namespaces.keys()],
    resolveMount() {
      const next = resolvers.shift();
      if (next === undefined) throw new Error('装置二：没有待落定的挂载');
      try { next.resolve(settle(next.contribution)); } catch (error) { next.reject(error); }
    }
  };
}

/** 装载 client.js 产物（与 T18 同形），windowExtras 并进引导对象（console 捕获从这里进去）。 */
async function loadProductWithWindow(react, windowExtras) {
  const { makePrimitivesDouble } = await import('./_primitives-double.mjs');
  const double = makePrimitivesDouble(react);
  const source = readFileSync(resolve(ROOT, 'client.js'), 'utf8');
  let loaded;
  new Function('window', source)({ __ModuleLoader__: { load: (spec) => { loaded = spec; } }, ...windowExtras });
  return loaded.factory((name) => (name === 'react' ? react : double));
}

/**
 * NS-MOUNT 的 apply 台：装置二作 `ctx.remote`／`ctx.inject`；`whileServed` **同步**调用
 * 装载回调（宿主 config-form.ts 在设置镜像已装载时的同步路径——设置卡登记在挂载
 * 落定之前发生）；槽登记只记录不校验；effect 与 whileServed 的退出清理记入
 * `cleanups`，用例收尾时逆序执行。
 */
function makeMountRig(responders, { manual = false } = {}) {
  const errors = []; // window.console.error 捕获（每项为实参数组）
  const device = makeMountAwareRemote(responders, { manual });
  const registrations = [];
  const cleanups = [];
  const listeners = [];
  const snapshot = {
    status: 'ready',
    value: { settings: {
      defaultYieldMs: 20000, minYieldMs: 20000, maxYieldMs: 600000,
      defaultWaitMs: 30000, minWaitMs: 20000, maxWaitMs: 600000,
      pollIntervalMs: 500, maxResultChars: 12000,
      jobKind: 'async-command', subagentProvider: '', uiLang: 'zh', agentLang: 'en',
      silentFailureGuard: false,
      askTakeover: false, askTimeoutMs: 60000, askExtendMs: 60000,
      boundPresets: ['dsh-async', 'dsh-async-create'],
      tokenOptimization: false, tokenPresetChoices: {}
    } },
    base: {},
    user: { settings: {} },
    revision: 1,
    writable: true,
    mode: 'host'
  };
  const controller = {
    getSnapshot: () => snapshot,
    subscribe: (listener) => { listeners.push(listener); return () => {}; },
    mutate: async () => true
  };
  const ctx = {
    locale: { register: () => () => {} },
    configForms: {
      whileServed: (ids, load) => { const off = load(); cleanups.push(() => off?.()); return off; },
      get: () => controller
    },
    remote: device.remote,
    on: () => () => {},
    uiSession: { registerPendingInteraction: () => () => () => {} },
    inject: device.inject,
    slots: {
      inject: (slotName, load) => load(),
      register: (options, Component) => { registrations.push({ options, Component }); return () => {}; }
    },
    effect: (fn) => { const off = fn(); cleanups.push(() => off?.()); return off; }
  };
  return {
    ctx, device, registrations, errors,
    card: () => registrations.find((one) => one.options.name === 'plugins.bundle.config')?.Component,
    dispose: () => { for (const cleanup of cleanups.reverse()) cleanup(); }
  };
}

/** 冲若干轮微任务再让出一个宏任务：挂载落定、注入、首读回执都要经过微任务链。 */
async function drainMicrotasks(rounds = 12) {
  for (let i = 0; i < rounds; i += 1) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

/**
 * 全树展开到表单层（T18 同款），但停在 `stops` 里的组件——把它们原样记入 `seen`。
 * NS-MOUNT 的观察点是 TokenChoicesBlock 的 `props.tokenStop`（卡片拿到的停用目录
 * 模型），所以不展开它；授权提示行是 GroupShell 的直接子节点，展开后按类型与类名找。
 */
function makeTreeExpander({ begin, flush }) {
  return function expand(node, stops, seen) {
    if (node === null || node === undefined || typeof node !== 'object') return node;
    if (Array.isArray(node)) return node.map((child) => expand(child, stops, seen));
    if (typeof node.type === 'function') {
      if (stops.has(node.type)) { seen.push(node); return node; }
      begin(node.type, node.props?.key);
      const rendered = node.type(node.props ?? {});
      flush();
      return expand(rendered, stops, seen);
    }
    const children = node.props?.children;
    if (children !== undefined) {
      const expanded = expand(children, stops, seen);
      if (expanded !== children) return { ...node, props: { ...node.props, children: expanded } };
    }
    return node;
  };
}

/** 授权提示行节点（`p.ats-group-note[role="status"]`，client.js makeGoalAuthNoteNode）。 */
function goalNoteOf(tree) {
  return findNode(tree, (node) => node.type === 'p'
    && node.props.className === 'ats-group-note' && node.props.role === 'status');
}

test('NS-MOUNT-a：贡献含三命名空间，goal／token-stop 描述符镜像宿主服务（修前红：两条描述符缺席）', async () => {
  const { react } = makeReactShim();
  const product = await loadProductWithWindow(react, {});
  const descriptors = product.ASK_REMOTE.descriptors;
  assert.equal(product.ASK_REMOTE.package, product.PACKAGE_NAME, '贡献包名＝本包');
  assert.deepEqual([...new Set(descriptors.map((descriptor) => descriptor.namespace))],
    ['async-tools-ask', 'async-tools-goal', 'async-tools-token-stop'],
    '一份贡献承载三个命名空间（typert-registry 按包名只收一份）');
  assert.equal(descriptors.length, 6, 'ask 四条＋goal／token-stop 各一条');
  // 宿主服务键与命名空间：从 lib 源码的 super(ctx, 服务键, { namespace }) 取（对账锚）。
  const hostAnchor = /super\(ctx, '([^']+)', \{ namespace: '([^']+)' \}\);/;
  const goalSource = read('lib/goal.js');
  const stopSource = read('lib/host.js');
  const goalHost = hostAnchor.exec(goalSource);
  const stopHost = hostAnchor.exec(stopSource);
  assert.ok(goalHost !== null && stopHost !== null, 'lib/goal.js 与 lib/host.js 各有一处 super(ctx, 服务键, { namespace })');
  const mirrors = [
    { file: 'lib/goal.js', namespace: 'async-tools-goal', service: goalHost[1], hostNamespace: goalHost[2], source: goalSource },
    { file: 'lib/host.js', namespace: 'async-tools-token-stop', service: stopHost[1], hostNamespace: stopHost[2], source: stopSource }
  ];
  for (const mirror of mirrors) {
    const descriptor = descriptors.find((one) => one.namespace === mirror.namespace);
    assert.ok(descriptor !== undefined, `${mirror.namespace} 描述符在贡献里（修前：缺席＝红）`);
    assert.equal(mirror.hostNamespace, mirror.namespace, `${mirror.file} 的 namespace 字面量＝${mirror.namespace}`);
    assert.equal(descriptor.service, mirror.service, `${mirror.namespace} 服务键与 ${mirror.file} 同串`);
    assert.equal(descriptor.method, 'state', `${mirror.namespace} 只挂 state`);
    assert.ok(/async state\(\)\s*\{/.test(mirror.source), `${mirror.file} 的 state() 零参`);
    assert.equal(descriptor.parameters.length, 0, `${mirror.namespace} state 零参（实参个数须相等）`);
    assert.equal(descriptor.invocation.kind, 'direct', `${mirror.namespace} 直调`);
    assert.equal(descriptor.result.mode, 'strict', `${mirror.namespace} 结果 codec strict`);
    assert.equal(typeof descriptor.result.create, 'function', `${mirror.namespace} 结果 codec 的 create 是函数工厂`);
    assert.equal(descriptor.id, `dsh-async-tools#${mirror.namespace}/state`, `${mirror.namespace} id 与 ask 四条同一命名格式`);
  }
  assert.equal(new Set(descriptors.map((descriptor) => descriptor.id)).size, descriptors.length, 'id 全局唯一');
  assert.equal(new Set(descriptors.map((descriptor) => `${descriptor.namespace}/${descriptor.method}`)).size,
    descriptors.length, '端点在贡献内唯一');
  assert.equal(descriptors.filter((descriptor) => descriptor.method === 'trial').length, 0, '不挂 trial（客户端不调用）');
});

test('NS-MOUNT-b：挂载落定后 inject 才触发，两个模型经服务到 ready；goal unknown 出提示行、off 退场（修前红：注入从未触发）', async () => {
  const { react, begin, flush } = makeReactShim();
  let goalState = 'unknown'; // 第二轮改回 off（经设置通知触发重读）
  const rig = makeMountRig({
    'async-tools-ask/state': () => ({ ok: true, value: { serverNow: 0, items: [] } }),
    'async-tools-goal/state': () => ({ ok: true, value: { state: goalState, generation: 1, revision: 0 } }),
    'async-tools-token-stop/state': () => ({ ok: true, value: { presets: {
      'dsh-async': { application: { status: 'confirmed' }, items: [] } } } })
  }, { manual: true });
  const product = await loadProductWithWindow(react, {
    console: { error: (...args) => { rig.errors.push(args); } }
  });
  const expand = makeTreeExpander({ begin, flush });
  const renderCard = () => {
    const blocks = [];
    const tree = expand({ type: rig.card(), props: { view: 'page', t: (key) => `${key}|` } },
      new Set([product.TokenChoicesBlock]), blocks);
    return { tree, blocks };
  };
  try {
    product.apply(rig.ctx);
    // 落定前：命名空间不可见——零调用，卡片已登记（同步 whileServed）但模型仍 idle。
    let rendered = renderCard();
    assert.equal(rig.device.invocations.length, 0, '落定前：零远端调用');
    assert.equal(goalNoteOf(rendered.tree), undefined, '落定前：无授权提示节点');
    assert.equal(rendered.blocks.length, 1, 'Token 块在场');
    assert.equal(rendered.blocks[0].props.tokenStop.store.getSnapshot().status, 'idle', '落定前：停用目录 idle（注入未触发）');
    // 落定：等待中的注入放行，两个模型经各自服务到 ready。
    rig.device.resolveMount();
    await drainMicrotasks();
    const endpoints = new Set(rig.device.invocations.map((one) => one.endpoint));
    assert.ok(endpoints.has('async-tools-goal/state'), '落定后发出 async-tools-goal/state');
    assert.ok(endpoints.has('async-tools-token-stop/state'), '落定后发出 async-tools-token-stop/state');
    rendered = renderCard();
    assert.equal(rendered.blocks.length, 1, 'Token 块在场');
    const tokenStop = rendered.blocks[0].props.tokenStop;
    assert.equal(tokenStop.store.getSnapshot().status, 'ready', '停用目录 ready');
    assert.ok(tokenStop.store.getSnapshot().presets['dsh-async'] !== undefined, 'presets[dsh-async] 在场');
    const note = goalNoteOf(rendered.tree);
    assert.ok(note !== undefined, 'goal unknown：授权提示行在场');
    assert.equal(textOf(note).join(''), product.DICTIONARIES.zh['goal.authUnknown'],
      '提示行文本＝goal.authUnknown 译文（uiLang zh）');
    // 第二轮回 off：经设置通知重读，提示行退场，goal 调用仍在账。
    goalState = 'off';
    for (const { event, listener } of rig.device.subscribers) {
      if (event === 'settings/document-updated') listener('async-tools-host');
    }
    await drainMicrotasks();
    rendered = renderCard();
    assert.equal(goalNoteOf(rendered.tree), undefined, 'goal off：授权提示行退场');
    assert.ok(rig.device.invocations.some((one) => one.endpoint === 'async-tools-goal/state'),
      'async-tools-goal/state 调用仍在账');
    assert.equal(rendered.blocks[0].props.tokenStop.store.getSnapshot().status, 'ready', '停用目录仍 ready');
    assert.deepEqual(rig.errors, [], 'console.error 捕获为空');
  } finally {
    rig.dispose();
  }
});

test('NS-MOUNT-c：同步 whileServed 路径卡片拿到真实模型（修前红：描述符缺席且创建未前移；只补描述符仍红）', async () => {
  const { react, begin, flush } = makeReactShim();
  const rig = makeMountRig({
    'async-tools-goal/state': () => ({ ok: true, value: { state: 'unknown', generation: 1, revision: 0 } }),
    'async-tools-token-stop/state': () => ({ ok: true, value: { presets: {
      'dsh-async': { application: { status: 'confirmed' }, items: [] } } } })
  });
  const product = await loadProductWithWindow(react, {
    console: { error: (...args) => { rig.errors.push(args); } }
  });
  try {
    product.apply(rig.ctx); // whileServed 同步：卡片在挂载落定前登记
    await drainMicrotasks(); // 微任务后自动落定 → 注入放行 → 首读回执
    const blocks = [];
    const tree = makeTreeExpander({ begin, flush })(
      { type: rig.card(), props: { view: 'page', t: (key) => `${key}|` } },
      new Set([product.TokenChoicesBlock]), blocks);
    assert.equal(blocks.length, 1, 'Token 块在场');
    const tokenStop = blocks[0].props.tokenStop;
    assert.equal(typeof tokenStop.attach, 'function', '卡片拿到真实模型（中性 store 没有 attach）');
    assert.equal(tokenStop.store.getSnapshot().status, 'ready', '停用目录 ready');
    assert.ok(tokenStop.store.getSnapshot().presets['dsh-async'] !== undefined, 'presets[dsh-async] 在场');
    assert.ok(goalNoteOf(tree) !== undefined, 'goal unknown：授权提示行在场（中性 goal store 恒 idle、不出节点）');
    assert.deepEqual(rig.errors, [], 'console.error 捕获为空');
  } finally {
    rig.dispose();
  }
});

test('NS-MOUNT-d：只挂载一次——apply 恰一次 $mount；装置自检：同包第二次 $mount 被拒并带宿主原文（修前亦绿）', async () => {
  const { react } = makeReactShim();
  const rig = makeMountRig({});
  const product = await loadProductWithWindow(react, {});
  try {
    product.apply(rig.ctx);
    await drainMicrotasks();
    assert.equal(rig.device.mountCalls.length, 1, 'apply 恰一次 $mount');
    assert.equal(rig.device.mountCalls[0].package, product.PACKAGE_NAME, '贡献包名＝本包');
    // 装置自检（宿主顺序：validateContribution 先于包名登记）：与首次完全相同的贡献
    // 先在「方法已挂载」处被拒；要走到包名唯一这一步，第二份贡献须带同包名与互不
    // 重叠的方法——0.2.1 线 goal／ask 分两次 $mount 的形态正是如此。
    await assert.rejects(() => rig.device.remote.$mount(product.ASK_REMOTE),
      (error) => error.message === 'client api: direct method async-tools-ask/state is already mounted',
      '同一份贡献再次 $mount：方法已挂载，先被拒');
    const probe = { package: product.PACKAGE_NAME, descriptors: [{
      id: 'dsh-async-tools#async-tools-probe/ping', service: 'asyncToolsProbe',
      namespace: 'async-tools-probe', method: 'ping', invocation: { kind: 'direct' },
      parameters: [], result: product.passthroughCodec('dsh-async-tools#async-tools-probe/ping:result')
    }] };
    await assert.rejects(() => rig.device.remote.$mount(probe),
      (error) => error.message === 'typert: Remote package "dsh-async-tools" is already registered',
      '同包第二次 $mount 被拒（宿主原文），被拒的贡献不留半套');
  } finally {
    rig.dispose();
  }
});
