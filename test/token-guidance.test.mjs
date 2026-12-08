/**
 * Token 优化纪律注入与设置面判据（需求 §3.6/§5.4/§5.5/§5.7.13，设计
 * §3.8.1/§3.8.2 本轮边界/§5.4.2/§8.2）。
 *
 * ## 这条需求修的是什么
 *
 * Token 优化把 5.7.13 表的 16 条短句作为**可选纪律**注入 system prompt：
 * 设置页按预设保存选择（`tokenPresetChoices`），组稿侧每次装配现读快照、按
 * 当步事实求值适用性，只把「已选且适用」的句子按表序拼成一段（每句一行）。
 * 总开关 `tokenOptimization` 默认关——关时零注入（不加空段）。
 *
 * ## 判据 → 各挡什么
 *
 * | 判据 | 挡的缺陷形态 |
 * |---|---|
 * | G1 词典逐字锁（16×2 正文＋标签，需求 5.7.13 独立誊录基线） | 改一个字、漏一行、多一行 ⇒ 注入原文失真（可失败 ①） |
 * | G2 客户端运行副本三方互锚（client 词典/ID 序 = lib = 需求表） | 浏览器侧副本漂移 ⇒ 设置页预览与注入不一致 |
 * | G3 适用条件矩阵（PTC/工具/委派/未知 ID/表序） | 求值放水 ⇒ 未选、不适用或未知句混入注入 |
 * | G4 waterfall 组稿求值（启用条件/准入集/PTC 证据/委派同一性/插入位/热切换/失效安全） | 注册形状对但求值错 ⇒ 真机组稿与判据面两套逻辑 |
 * | G5 wire 判据三侧对账（武装/降级/resolveConfig 同判同文案）＋规范化 | 三侧漂移 ⇒ 保存拦不住的形状漏进组稿读取 |
 * | G6 客户端 codec（format/parse/宽容解码）与 lib 规范化同序 | 草稿层接受非法 JSON ⇒ 保存值与组稿读取不同形 |
 * | G7 设置面结构（组/开关/16 行/原文预览/停用缺口行/未保存语言横幅） | 结构漂移 ⇒ 键盘/读屏不可用、原文预览断档 |
 * | G8 保存语义（整值 set/clear；块内编辑写整对象） | 增量补丁 ⇒ 保存值与草稿不一致 |
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { hostTestFor } from './_host-gate.mjs';
import {
  TEXT, TOKEN_GUIDANCE_IDS, TOKEN_GUIDANCE_TOOL_REQS,
  selectTokenGuidance, canonicalTokenGuidanceIds, renderTokenGuidance, nativeDelegationEntry
} from '../lib/text.js';
import {
  TOKEN_FIELD_KEYS, Config, resolveConfig,
  resolveSettingsValue, degradedSettingsCallback, setConfigValidationArmed
} from '../lib/config.js';
import { seedSnapshot, clearSnapshot } from '../lib/settings.js';
import { fakeCtx } from './_helpers.mjs';
import { registerToolRow } from '../lib/tool-rows.js';
import { STOP_CATALOG } from '../lib/token-stop.js';

const ROOT = resolve(import.meta.dirname, '..');

/** 需求 5.7.13「可选纪律的原文」表的独立誊录（行序 = 注入顺序；逐字含反引号与弯撇号）。 */
const REQUIREMENTS_TOKEN_ROWS = [
  ['reassessEffort', '重新安排投入', 'Reassess effort',
    '优先完成决定交付结果的步骤；投入明显超出预估时，根据已有结果重新安排下一步。',
    'Prioritize the steps that determine the outcome. When the work takes substantially more effort than expected, use what you’ve learned to decide what to do next.'],
  ['checkKeyFact', '先查关键事实', 'Check the key fact first',
    '下一步取决于尚未确认的事实时，先做一个低成本检查，确认最影响判断的事实。',
    'If the next step depends on an unconfirmed fact, start with a low-cost check of the fact that matters most to the decision.'],
  ['deliverableFirst', '先完成可交付版本', 'Start with a deliverable version',
    '先做出满足交付条件的最小可用版本，再按实际收益完善。',
    'Start with the smallest usable version that meets the delivery requirements, then refine it where that adds value.'],
  ['verifyBeforeDelivery', '集中验证', 'Verify before delivery',
    '交付前围绕验收条件集中检查，并说明验证结果。',
    'Before delivery, check the result against the acceptance criteria and report what the checks showed.'],
  ['reuseVerification', '复用验证结果', 'Reuse verification results',
    '复用仍适用于当前成果的验证结果，把复测集中在受改动影响的部分。',
    'Reuse verification results that still apply, and focus retesting on what changed or was affected.'],
  ['inspectFiles', '用专用工具查看文件', 'Use file inspection tools',
    '用 `glob` 找文件、`grep` 定位内容、`read` 查看相关段落。',
    'Use `glob` to find files, `grep` to locate content, and `read` to inspect the relevant sections.'],
  ['groupIndependent', '合并独立调用', 'Group independent calls',
    '把同一工作步骤中彼此独立的调用合在一起。',
    'Group independent calls that belong to the same step.'],
  ['focusLongResults', '筛选长结果', 'Focus long results',
    '结果很长时，筛出当前判断所需的内容，保留关键结果和诊断。',
    'For long results, keep what the current decision needs, including key findings and diagnostics.'],
  ['groupPtc', '合并 PTC 调用', 'Group PTC calls',
    '在 PTC 模式下，把同一步骤中适合合批的调用放进同一个 `run_code` 程序。',
    'In PTC mode, put calls from the same step that can be grouped into one `run_code` program.'],
  ['reuseMaterial', '复用已读内容', 'Reuse material already read',
    '已有材料足以支持当前判断时，直接复用；需要补充时，只读取相关的新内容。',
    'Use material you’ve already read when it’s enough for your current decision. If you need more, read only the relevant new material.'],
  ['recordEvidence', '记录后续要用的证据', 'Record evidence for later steps',
    '记录后续步骤会用到的事实和证据位置。',
    'Record the facts and evidence locations that later steps will need.'],
  ['targetedEdits', '定点修改', 'Make targeted edits',
    '修改已有文件时，用 `edit` 更新需要变动的部分。',
    'Use `edit` to update the parts of an existing file that need to change.'],
  ['replyLanguage', '按用户要求选择回复语言', 'Follow the requested language',
    '用用户要求的语言回复。',
    'Reply in the language the user requests.'],
  ['stayInScope', '围绕任务范围推进', 'Work within the requested scope',
    '围绕用户指定的目标和范围取材、推进。',
    'Use sources and take steps that serve the user’s stated objective and scope.'],
  ['delegateClearly', '明确委派任务', 'Give subagents well-defined work',
    '委派时，明确子代理的任务和交付物。',
    'When delegating, give subagents a clear task and deliverable.'],
  ['tryDifferentApproach', '换一种方法', 'Try a different approach',
    '当前方法反复失败时，换一种方法尝试。',
    'If the current approach keeps failing, try a different one.']
];

/** 装载 client.js（CJS 包裹，two-planes 成例；react 假件可注入）。 */
function loadClient(reactOverride) {
  const source = readFileSync(resolve(ROOT, 'client.js'), 'utf8');
  let loaded;
  new Function('window', source)({ __ModuleLoader__: { load: (spec) => { loaded = spec; } } });
  const reactStub = reactOverride ?? {
    createElement: () => null,
    useState: () => [undefined, () => {}],
    useEffect: () => {},
    useRef: () => ({ current: null })
  };
  return loaded.factory((name) => reactStub);
}

// ─── G1 词典逐字锁（可失败 ①）───────────────────────────────────────────
test('G1：lib 词典与需求 5.7.13 表逐字互锚（16 行 × 两语正文与标签）', () => {
  for (const [id, zhLabel, enLabel, zhText, enText] of REQUIREMENTS_TOKEN_ROWS) {
    assert.equal(TEXT.zh[`token.guidance.${id}`], zhText, `${id} 中文注入原文逐字（含标点）`);
    assert.equal(TEXT.en[`token.guidance.${id}`], enText, `${id} English 注入原文逐字（含弯撇号）`);
    assert.equal(TEXT.zh[`token.guidance.${id}.label`], zhLabel, `${id} 中文设置标签逐字`);
    assert.equal(TEXT.en[`token.guidance.${id}.label`], enLabel, `${id} English 设置标签逐字`);
  }
  // 行数与行序：表序即注入顺序（需求 3.6.1）；词典里不得有表外的纪律句
  //（多出的孤儿键＝改了 ID 却没删旧句，注入与设置页各说各话）。
  const dictIds = Object.keys(TEXT.zh)
    .filter((key) => key.startsWith('token.guidance.') && !key.endsWith('.label'))
    .map((key) => key.slice('token.guidance.'.length));
  assert.deepEqual(dictIds.sort(), [...TOKEN_GUIDANCE_IDS].sort(),
    '词典纪律句键集 = 16 个稳定 ID，无孤儿句');
  assert.deepEqual(TOKEN_GUIDANCE_IDS, REQUIREMENTS_TOKEN_ROWS.map((row) => row[0]),
    'TOKEN_GUIDANCE_IDS 的顺序 = 需求表行序（注入顺序的单一来源）');
  const dictIdsEn = Object.keys(TEXT.en)
    .filter((key) => key.startsWith('token.guidance.') && !key.endsWith('.label')).length;
  assert.equal(dictIdsEn, 16, 'English 词典同样恰好 16 句（两语不缺行）');
});

// ─── G2 客户端运行副本互锚 ───────────────────────────────────────────────
test('G2：client 运行副本三方互锚——词典/ID 序与 lib、需求表一致', () => {
  const product = loadClient();
  assert.deepEqual(product.TOKEN_GUIDANCE_IDS, [...TOKEN_GUIDANCE_IDS],
    '客户端 ID 运行副本与 lib 同序逐项（注入顺序）');
  for (const [id, zhLabel, enLabel, zhText, enText] of REQUIREMENTS_TOKEN_ROWS) {
    assert.equal(product.DICTIONARIES.zh[`token.guidance.${id}`], zhText, `client zh ${id} 原文`);
    assert.equal(product.DICTIONARIES.en[`token.guidance.${id}`], enText, `client en ${id} 原文`);
    assert.equal(product.DICTIONARIES.zh[`token.guidance.${id}.label`], zhLabel, `client zh ${id} 标签`);
    assert.equal(product.DICTIONARIES.en[`token.guidance.${id}.label`], enLabel, `client en ${id} 标签`);
  }
  assert.equal(product.DICTIONARIES.zh['token.guidance.not-a-row'], undefined,
    '表外 ID 不在词典（未知 ID 的注入判据在 G3/G4）');
});

// ─── G2b 停用锚两平面互锚（TOKEN-STOP-01）───────────────────────────────
test('G2b：停用候选与行身份锚两平面一致——client 副本 ↔ lib STOP_CATALOG', () => {
  const product = loadClient();
  // 呈现清单：lib 条目集 = client 表集（序同 STOP_CATALOG）。
  assert.deepEqual(product.TOKEN_STOP_ITEMS.map((item) => `${item.kind}:${item.id}`),
    STOP_CATALOG.map((entry) => `${entry.kind}:${entry.id}`),
    '停用候选呈现清单与 lib STOP_CATALOG 同集同序');
  // 行身份锚：逐条 ref 值互锚（wire 写入侧唯一来源）。
  for (const entry of STOP_CATALOG) {
    const clientRef = product.TOKEN_STOP_REFS[entry.id];
    assert.ok(clientRef !== undefined, `client 行身份锚缺 ${entry.id}`);
    assert.deepEqual({ path: clientRef.path, module: clientRef.module, tool: clientRef.tool },
      { path: entry.ref.path, module: entry.ref.module, tool: entry.ref.tool },
      `ref 值一致：${entry.id}`);
    if (entry.pendingEvidence === true) {
      assert.equal(clientRef.pendingEvidence, true, `pendingEvidence 在登记条目上（${entry.id}）`);
    } else {
      assert.equal(clientRef.pendingEvidence, undefined, `pendingEvidence 不挂在其余条目（${entry.id}）`);
    }
  }
});

// ─── G3 适用条件矩阵（纯函数面）──────────────────────────────────────────
test('G3：selectTokenGuidance 适用矩阵——互斥/工具条件/委派/未知 ID/表序', () => {
  const ALL = [...TOKEN_GUIDANCE_IDS];
  const roster = (names) => names.map((name) => ({ name }));
  const facts = (names, { ptc = false, delegation = false } = {}) => ({
    hasTool: (name) => names.includes(name),
    ptcConfirmed: ptc,
    delegationEntry: delegation
  });
  // 全选 + 无 PTC 证据 + 工具齐 + 委派在场：15 句（groupPtc 缺证据不适用）。
  assert.deepEqual(selectTokenGuidance(ALL, facts(['glob', 'grep', 'read', 'edit'], { delegation: true })),
    ALL.filter((id) => id !== 'groupPtc'),
    '无 PTC 证据：groupPtc 不适用，其余 15 句按表序');
  // PTC 证据齐备：两句都选 ⇒ 只发 PTC 句（表第 7/9 行互斥）。
  assert.deepEqual(selectTokenGuidance(ALL, facts(['glob', 'grep', 'read', 'edit'], { ptc: true, delegation: true })),
    ALL.filter((id) => id !== 'groupIndependent'),
    'PTC 确认：groupIndependent 让位 groupPtc，总数仍 15');
  // 只选通用句 + PTC 确认：通用句照发（互斥不是禁用）。
  assert.deepEqual(selectTokenGuidance(['groupIndependent'], facts([], { ptc: true })),
    ['groupIndependent'], '只选通用句且 PTC 确认 ⇒ 仍发通用句');
  // 两句都选但 PTC 未确认 ⇒ 只发通用句（不适用者不参与互斥判定）。
  assert.deepEqual(selectTokenGuidance(['groupPtc', 'groupIndependent'], facts([])),
    ['groupIndependent'], 'PTC 未确认 ⇒ 只发通用句');
  // 工具条件：inspectFiles 三件齐备；targetedEdits 要 edit；缺件即不适用。
  assert.deepEqual(selectTokenGuidance(['inspectFiles'], facts(['glob', 'read'])), [],
    'inspectFiles 缺 grep ⇒ 不适用');
  assert.deepEqual(selectTokenGuidance(['inspectFiles', 'targetedEdits'], facts(['glob', 'grep', 'read', 'edit'])),
    ['inspectFiles', 'targetedEdits'], '工具齐备 ⇒ 两句适用');
  assert.deepEqual(selectTokenGuidance(['targetedEdits'], facts(['glob'])), [],
    'targetedEdits 缺 edit ⇒ 不适用');
  assert.deepEqual(selectTokenGuidance(['inspectFiles'], facts([])), [],
    '空准入集 ⇒ 工具句全灭（hasTool 恒 false）');
  // 委派句只认 facts.delegationEntry（组稿侧由登记簿对象同一性给出，G4）。
  assert.deepEqual(selectTokenGuidance(['delegateClearly'], facts([])), [], '无委派入口 ⇒ 不适用');
  assert.deepEqual(selectTokenGuidance(['delegateClearly'], facts([], { delegation: true })),
    ['delegateClearly'], '委派入口在场 ⇒ 适用');
  // 未知 ID 合法保存但不注入；选择乱序不改变输出表序。
  assert.deepEqual(selectTokenGuidance(['bogus', 'replyLanguage', 'aardvark'], facts([])),
    ['replyLanguage'], '未知 ID 不注入，表内句按表序');
  assert.deepEqual(selectTokenGuidance([...ALL].reverse(), facts([])),
    ALL.filter((id) => id !== 'groupPtc' && id !== 'inspectFiles' && id !== 'targetedEdits' && id !== 'delegateClearly'),
    '乱序全选 ⇒ 输出仍按表序');
  assert.deepEqual(selectTokenGuidance([], facts(['edit'], { ptc: true, delegation: true })), [],
    '空选 ⇒ 空注（整段省略）');
  // 工具条件表（设计 §3.8.1）：与判据实现同源的结构锚。
  assert.deepEqual(TOKEN_GUIDANCE_TOOL_REQS.inspectFiles, ['glob', 'grep', 'read']);
  assert.deepEqual(TOKEN_GUIDANCE_TOOL_REQS.targetedEdits, ['edit']);
});

test('G3b：renderTokenGuidance 拼段——每句一行、空数组空串、两语同源', () => {
  const ids = ['reassessEffort', 'replyLanguage'];
  assert.equal(renderTokenGuidance('zh', ids),
    `${TEXT.zh['token.guidance.reassessEffort']}\n${TEXT.zh['token.guidance.replyLanguage']}`,
    'zh 档两行拼接（行间单个换行，无额外说明）');
  assert.equal(renderTokenGuidance('en', ids),
    `${TEXT.en['token.guidance.reassessEffort']}\n${TEXT.en['token.guidance.replyLanguage']}`,
    'en 档同形');
  assert.equal(renderTokenGuidance('zh', []), '', '空求值 ⇒ 空串（整段省略由组稿侧承担）');
});

// ─── G3c 通道 2 纯函数（nativeDelegationEntry）──────────────────────────
test('G3c：通道 2 判据——名字×模块交叉、子路径命中、异常与空证据回退', () => {
  const mods = (...names) => [{ id: 'p', modules: names.map((moduleName) => ({ moduleName })) }];
  assert.equal(nativeDelegationEntry(['subagent'], mods('@deepseek-ai/dsh-tool-subagent')), true,
    'subagent × dsh-tool-subagent ⇒ 成立');
  assert.equal(nativeDelegationEntry(new Set(['subagent_fork']), mods('@deepseek-ai/dsh-tool-subagent/lib/worker')), true,
    'Set 形态准入×子路径模块 ⇒ 成立');
  assert.equal(nativeDelegationEntry(['workflow'], mods('@deepseek-ai/dsh-tool-workflow')), true,
    'workflow × dsh-tool-workflow ⇒ 成立');
  assert.equal(nativeDelegationEntry(['subagent'], mods()), false, '无模块行 ⇒ 不成立');
  assert.equal(nativeDelegationEntry(['subagent'], mods('@deepseek-ai/dsh-persona')), false,
    '模块行与委派无关 ⇒ 不成立');
  assert.equal(nativeDelegationEntry(['workflow'], mods('@deepseek-ai/dsh-tool-subagent')), false,
    '负例：workflow 名不吃 tool-subagent 的模块证据（名×模块逐对对应）');
  assert.equal(nativeDelegationEntry(['subagent'], mods('@deepseek-ai/dsh-tool-workflow')), false,
    '负例对称：subagent 名不吃 tool-workflow 的模块证据');
  assert.equal(nativeDelegationEntry(['async_agent'], mods('@deepseek-ai/dsh-tool-subagent')), false,
    '本包名不走通道 2（通道 1 的对象同一性核对在组稿侧）');
  assert.equal(nativeDelegationEntry([], mods('@deepseek-ai/dsh-tool-subagent')), false, '空准入 ⇒ 不成立');
  assert.equal(nativeDelegationEntry(['subagent'], null), false, '证据为 null（读取失败）⇒ 不成立');
  assert.equal(nativeDelegationEntry(['subagent'], undefined), false, '证据缺席 ⇒ 不成立');
  assert.equal(nativeDelegationEntry(['subagent'], 'not-array'), false, '证据形态异常 ⇒ 不成立');
  assert.equal(nativeDelegationEntry(['subagent'], [{ id: 'p', modules: 'not-array' }]), false,
    'modules 形态异常 ⇒ 不成立（逐条防御，不抛错）');
});

// ─── G4 waterfall 组稿求值（真实 applyHostHalf 装置）─────────────────────
const hostTest = await hostTestFor('../lib/host.js');

hostTest('G4：waterfall 组稿求值矩阵——启用条件/准入/证据/插入位/热切换/失效安全', async () => {
  const { applyHostHalf } = await import('../lib/host.js');
  const f = fakeCtx();
  const injectFns = new Map();
  f.ctx.inject = (list, fn) => { injectFns.set(list.join(','), fn); };
  f.ctx.effect = () => {};
  let roster = [];
  f.ctx.tools = { definitions: () => roster };
  // agentPresets 服务假件可扩展（⑤b 双通道：inspectCompositions 按用例挂）。
  const presetService = { presetForSession: () => 'dsh-async' };
  f.ctx.get = (key) => {
    if (key === 'sessions') return { get: () => ({ id: 'session-1' }) };
    if (key === 'agentPresets') return presetService;
    return undefined;
  };
  applyHostHalf(f.ctx, resolveConfig({}));
  let listener;
  injectFns.get('systemPrompt')({
    systemPrompt: { context: () => {}, section: () => {} },
    on: (event, handler, options) => {
      assert.equal(event, 'system-prompt/assemble', '监听挂在组稿 waterfall 事件');
      assert.equal(options?.prepend, true, 'prepend 注册（最外层，next() 回值是最终呈现）');
      listener = handler;
    }
  });
  assert.equal(typeof listener, 'function', '监听是函数');

  const agent = { id: 'session-1' };
  /** 最小 waterfall 运行件：唯一监听器在最外层，next() 返回其余链的最终呈现。 */
  const assemble = async (sections, context) => {
    const base = { sections, contexts: [], variables: {} };
    return listener(base, context, async () => base);
  };
  const fullContext = { agent, scope: agent, signal: {}, modelSelection: {}, toolSet: {} };
  const ptcSections = (ptcText = 'ptc body', sdkText = 'sdk body') => ([
    { name: 'tools:ptc-only', text: ptcText },
    { name: 'tools:sdk', text: sdkText }
  ]);
  const tokenSectionOf = (presentation) =>
    presentation.sections.find((entry) => entry?.name === 'async-tools:token-guidance');

  // ① 启用条件：手动 assemble（list-models 只传 {agent, scope}）与子作用域组稿不注入。
  seedSnapshot(resolveConfig({
    tokenOptimization: true, agentLang: 'en',
    tokenPresetChoices: { 'dsh-async': { guidance: ['replyLanguage'] } }
  }));
  const manual = await assemble([{ name: 'tools:ptc-only', text: 'x' }], { agent, scope: agent });
  assert.equal(tokenSectionOf(manual), undefined,
    '无 toolSet/modelSelection/signal 的组稿（手动 assemble）不注入、不评估');
  assert.equal(tokenSectionOf(await assemble([], { ...fullContext, scope: { id: 'child' } })), undefined,
    '子作用域组稿（scope !== agent）不注入');

  // ② 注入本体：全选 + PTC 证据 + 工具齐 + 委派在场 ⇒ 15 句、插在
  //    agent-discipline 之后、恰好一段。
  roster = [{ name: 'glob' }, { name: 'grep' }, { name: 'read' }, { name: 'edit' }];
  const delegateTool = { name: 'async_agent' };
  registerToolRow(delegateTool, { subagentProvider: 'spawn' });
  roster.push(delegateTool);
  seedSnapshot(resolveConfig({
    tokenOptimization: true, agentLang: 'en',
    tokenPresetChoices: { 'dsh-async': { guidance: [...TOKEN_GUIDANCE_IDS] } }
  }));
  const injected = await assemble(
    [{ name: 'async-tools:agent-discipline', text: 'd' }, ...ptcSections()], fullContext);
  const section = tokenSectionOf(injected);
  assert.notEqual(section, undefined, '适用时注入 async-tools:token-guidance 段');
  const expectedIds = TOKEN_GUIDANCE_IDS.filter((id) => id !== 'groupIndependent');
  assert.equal(section.text, renderTokenGuidance('en', expectedIds),
    '段正文 = 求值结果按表序每句一行（PTC 互斥生效）');
  assert.equal(injected.sections[1].name, 'async-tools:token-guidance',
    '插入位：agent-discipline 之后');
  assert.equal(injected.sections.filter((entry) => entry.name === 'async-tools:token-guidance').length, 1,
    '恰好一段');

  // ③ PTC 证据按 next() 回值判定：任一段空 ⇒ 证据不成立 ⇒ 通用句照发。
  seedSnapshot(resolveConfig({
    tokenOptimization: true, agentLang: 'en',
    tokenPresetChoices: { 'dsh-async': { guidance: ['groupPtc', 'groupIndependent'] } }
  }));
  roster = [];
  const sdkEmpty = await assemble([{ name: 'tools:ptc-only', text: 'x' },
    { name: 'tools:sdk', text: '' }], fullContext);
  assert.equal(tokenSectionOf(sdkEmpty)?.text, TEXT.en['token.guidance.groupIndependent'],
    'sdk 段空 ⇒ PTC 未确认 ⇒ 只发通用句');
  const bothEmpty = await assemble([{ name: 'tools:ptc-only', text: '' },
    { name: 'tools:sdk', text: '' }], fullContext);
  assert.equal(tokenSectionOf(bothEmpty)?.text, TEXT.en['token.guidance.groupIndependent'],
    '两段皆空 ⇒ 同样只发通用句');

  // ④ 准入集按当步 definitions：收走 grep ⇒ inspectFiles 不适用；空准入集下
  //    通用句照常求值。
  seedSnapshot(resolveConfig({
    tokenOptimization: true, agentLang: 'en',
    tokenPresetChoices: { 'dsh-async': { guidance: ['inspectFiles', 'replyLanguage'] } }
  }));
  roster = [{ name: 'glob' }, { name: 'read' }, { name: 'reply' }];
  assert.equal(tokenSectionOf(await assemble(ptcSections(), fullContext))?.text,
    TEXT.en['token.guidance.replyLanguage'],
    '当步准入缺 grep ⇒ inspectFiles 不注入，通用句照发');
  roster = [];
  assert.equal(tokenSectionOf(await assemble(ptcSections(), fullContext))?.text,
    TEXT.en['token.guidance.replyLanguage'],
    '空准入集 ⇒ 通用句照发（不是整段关）');

  // ⑤ 委派句按登记簿对象同一性：同名外来工具不发；登记的对象（任意名）发。
  seedSnapshot(resolveConfig({
    tokenOptimization: true, agentLang: 'en',
    tokenPresetChoices: { 'dsh-async': { guidance: ['delegateClearly'] } }
  }));
  roster = [{ name: 'async_agent' }];
  assert.equal(tokenSectionOf(await assemble(ptcSections(), fullContext)), undefined,
    '宿主同名 async_agent（未过本包登记）⇒ 委派句不发');
  const registeredForeign = { name: 'async_workflow' };
  registerToolRow(registeredForeign, { subagentProvider: 'spawn' });
  roster = [registeredForeign];
  assert.equal(tokenSectionOf(await assemble(ptcSections(), fullContext))?.text,
    TEXT.en['token.guidance.delegateClearly'],
    '登记簿对象同一性 ⇒ 委派句发（工具名不是依据，对象才是）');

  // ⑤b 通道 2（TOKEN-DELEGATION-022）：原生命中＋代内模块证据交叉判据。
  const nativeAgent = { id: 'session-1', ctx: {} };
  const nativeContext = { ...fullContext, agent: nativeAgent, scope: nativeAgent };
  const withModules = (names) => () => [{ id: 'standard', modules: names.map((n) => ({ moduleName: n })) }];
  // 两证齐备（任一原生命中 × 对应宿主模块行）⇒ 发。
  presetService.inspectCompositions = withModules(['@deepseek-ai/dsh-tool-subagent']);
  roster = [{ name: 'subagent' }];
  assert.equal(tokenSectionOf(await assemble(ptcSections(), nativeContext))?.text,
    TEXT.en['token.guidance.delegateClearly'],
    '原生命中＋代内模块证据 ⇒ 委派句发（subagent×dsh-tool-subagent）');
  presetService.inspectCompositions = withModules(['@deepseek-ai/dsh-tool-workflow/lib/ptc']);
  roster = [{ name: 'workflow' }];
  assert.equal(tokenSectionOf(await assemble(ptcSections(), nativeContext))?.text,
    TEXT.en['token.guidance.delegateClearly'],
    '模块子路径形态同样命中（workflow×dsh-tool-workflow/lib/…）');
  // 只有名字（模块证据缺席或不含对应模块）⇒ 不发。
  presetService.inspectCompositions = withModules([]);
  assert.equal(tokenSectionOf(await assemble(ptcSections(), nativeContext)), undefined,
    '只有原生命中、代内无模块行 ⇒ 不发');
  presetService.inspectCompositions = withModules(['@deepseek-ai/dsh-persona']);
  assert.equal(tokenSectionOf(await assemble(ptcSections(), nativeContext)), undefined,
    '代内模块行与委派无关 ⇒ 不发');
  // 只有模块（当步未准入）⇒ 不发。
  presetService.inspectCompositions = withModules(['@deepseek-ai/dsh-tool-subagent']);
  roster = [];
  assert.equal(tokenSectionOf(await assemble(ptcSections(), nativeContext)), undefined,
    '代内有模块行但当步未准入原生命中 ⇒ 不发');
  roster = [{ name: 'async_run' }];
  assert.equal(tokenSectionOf(await assemble(ptcSections(), nativeContext)), undefined,
    '当步准入无委派名（async_run）⇒ 不发');
  // 通道异常／服务缺席 ⇒ 不发（失效安全）；Agent 无上下文同样按证据缺席。
  presetService.inspectCompositions = () => { throw new Error('boom'); };
  roster = [{ name: 'subagent' }];
  assert.equal(tokenSectionOf(await assemble(ptcSections(), nativeContext)), undefined,
    'inspectCompositions 抛错 ⇒ 委派句不发（不冒充证据）');
  delete presetService.inspectCompositions;
  assert.equal(tokenSectionOf(await assemble(ptcSections(), nativeContext)), undefined,
    '服务无 inspectCompositions ⇒ 不发');
  presetService.inspectCompositions = withModules(['@deepseek-ai/dsh-tool-subagent']);
  assert.equal(tokenSectionOf(await assemble(ptcSections(), fullContext)), undefined,
    'Agent 无 ctx（无代身份可读）⇒ 不发');
  delete presetService.inspectCompositions;

  // ⑥ 插入位回退：无 agent-discipline 时落在 PTC 段之前；连 PTC 段也没有时收尾。
  seedSnapshot(resolveConfig({
    tokenOptimization: true, agentLang: 'en',
    tokenPresetChoices: { 'dsh-async': { guidance: ['replyLanguage'] } }
  }));
  roster = [];
  assert.equal((await assemble(ptcSections(), fullContext)).sections[0].name,
    'async-tools:token-guidance', '无 agent-discipline ⇒ 插在 tools:ptc-only 之前');
  const tail = await assemble([{ name: 'unrelated', text: 'u' }], fullContext);
  assert.equal(tail.sections[tail.sections.length - 1].name, 'async-tools:token-guidance',
    '无锚段 ⇒ 追加在数组尾部');

  // ⑦ 热切换：同一监听器现读快照——总开关/预设选择/语言三轴独立生效。
  seedSnapshot(resolveConfig({
    tokenOptimization: false, agentLang: 'en',
    tokenPresetChoices: { 'dsh-async': { guidance: ['replyLanguage'] } }
  }));
  assert.equal(tokenSectionOf(await assemble([], fullContext)), undefined, '总开关关 ⇒ 不注入');
  seedSnapshot(resolveConfig({
    tokenOptimization: true, agentLang: 'zh',
    tokenPresetChoices: { 'dsh-async': { guidance: ['replyLanguage'] } }
  }));
  assert.equal(tokenSectionOf(await assemble([], fullContext))?.text,
    TEXT.zh['token.guidance.replyLanguage'], '快照热切换语言 ⇒ 中文正文');
  seedSnapshot(resolveConfig({
    tokenOptimization: true, agentLang: 'en',
    tokenPresetChoices: { 'rwkv': { guidance: ['replyLanguage'] } }
  }));
  assert.equal(tokenSectionOf(await assemble([], fullContext)), undefined,
    '会话预设不在选择对象 ⇒ 不注入');
  seedSnapshot(resolveConfig({ tokenOptimization: true, agentLang: 'en' }));
  assert.equal(tokenSectionOf(await assemble([], fullContext)), undefined,
    '总开关开但无任何选择 ⇒ 不注入（空段不加）');

  // ⑧ 失效安全：definitions 抛错 ⇒ 原样返回不注入；快照缺席同样静默。
  seedSnapshot(resolveConfig({
    tokenOptimization: true, agentLang: 'en',
    tokenPresetChoices: { 'dsh-async': { guidance: ['replyLanguage'] } }
  }));
  f.ctx.tools = { definitions: () => { throw new Error('boom'); } };
  const before = [{ name: 'unrelated', text: 'u' }];
  const safe = await assemble(before, fullContext);
  assert.equal(tokenSectionOf(safe), undefined, 'definitions 抛错 ⇒ 不注入');
  assert.deepEqual(safe.sections, before, '失效安全方向 = 返回原呈现（不改写、不抛错）');
  f.ctx.tools = { definitions: () => [] };
  clearSnapshot();
  assert.equal(tokenSectionOf(await assemble([], fullContext)), undefined,
    '快照缺席 ⇒ 不注入（不抛错）');
});

// ─── G5 wire 判据三侧对账 + 规范化 ───────────────────────────────────────
test('G5：tokenPresetChoices wire 判据三侧同判同文案 + 规范化/冻结', () => {
  const CTRL = String.fromCharCode(1);
  const ownProtoKey = JSON.parse('{"__proto__":{"x":1}}'); // 自有 __proto__ 键（JSON 直造）
  const battery = [
    ['not-a-record', /type violation: tokenPresetChoices must be an object keyed by preset id, got "not-a-record"/],
    [{ p: 'not-an-entry' }, /type violation: tokenPresetChoices\["p"\] must be an object, got "not-an-entry"/],
    [{ p: { bogusMember: 1 } }, /type violation: tokenPresetChoices\["p"\] has unknown member "bogusMember"/],
    [{ p: { guidance: 'nope' } }, /type violation: tokenPresetChoices\["p"\]\.guidance must be an array of discipline ids, got "nope"/],
    [{ p: { guidance: ['a', 'a'] } }, /type violation: tokenPresetChoices\["p"\]\.guidance contains duplicate id "a"/],
    [{ p: { guidance: ['a '] } }, /type violation: tokenPresetChoices\["p"\]\.guidance entries must be a string without leading or trailing whitespace/],
    [{ p: { guidance: [`a${CTRL}b`] } }, /type violation: tokenPresetChoices\["p"\]\.guidance entries must be a string without control characters/],
    [{ p: { disabledTools: [{ module: 'm' }] } }, /type violation: tokenPresetChoices\["p"\]\.disabledTools\[0\] must be an array of row path segments, got undefined/],
    [{ p: { disabledPlugins: [{ path: ['ok'], module: ' m ' }] } }, /type violation: tokenPresetChoices\["p"\]\.disabledPlugins\[0\]\.module must be a string without leading or trailing whitespace/],
    [{ p: { disabledTools: [{ path: ['a'], module: 'm', tool: `t${CTRL}` }] } }, /type violation: tokenPresetChoices\["p"\]\.disabledTools\[0\]\.tool must be a string without control characters/],
    [{ p: { disabledTools: [{ path: ['a'], module: 'm', tool: 't' }, { path: ['a'], module: 'm', tool: 't' }] } }, /type violation: tokenPresetChoices\["p"\]\.disabledTools contains duplicate refs/],
    [{ p: { disabledTools: [{ path: ['a'], module: 'm' }] } }, /type violation: tokenPresetChoices\["p"\]\.disabledTools\[0\]\.tool must be a non-empty string/],
    [ownProtoKey, /type violation: tokenPresetChoices has a forbidden preset id "__proto__"/]
  ];
  const expectRejection = (invoke, pattern, label) => assert.throws(invoke, (error) => {
    assert.match(error.message, pattern, `${label}：消息可读且带路径`);
    return true;
  }, `${label} 必须拒绝`);
  // 三侧：武装（schema transform 回调）、降级（同源回调＋基线）、resolveConfig 自检。
  setConfigValidationArmed(true);
  try {
    for (const [value, pattern] of battery) {
      expectRejection(() => Config({ settings: { tokenPresetChoices: value } }), pattern,
        `武装态 ${JSON.stringify(value)}`);
    }
  } finally {
    setConfigValidationArmed(false);
  }
  const baseline = resolveSettingsValue({ settings: {} });
  const degraded = degradedSettingsCallback(baseline);
  for (const [value, pattern] of battery) {
    expectRejection(() => degraded({ ...baseline, tokenPresetChoices: value }), pattern,
      `降级态（非基线值）${JSON.stringify(value)}`);
  }
  for (const [value, pattern] of battery) {
    expectRejection(() => resolveConfig({ tokenPresetChoices: value }), pattern,
      `resolveConfig ${JSON.stringify(value)}`);
  }
  // 降级基线等值放行（同值重存不死）：合法基线 + 结构相等副本。
  const legalBaseline = resolveSettingsValue({
    settings: { tokenPresetChoices: { 'dsh-async': { guidance: ['replyLanguage'] } } }
  });
  const legalCb = degradedSettingsCallback(legalBaseline);
  const replay = { ...legalBaseline, tokenPresetChoices: { 'dsh-async': { guidance: ['replyLanguage'] } } };
  assert.equal(legalCb(replay), replay, '降级基线等值（结构相等副本）放行');

  // 规范化（合法路径）：预设键字典序、guidance 规范序、空成员删除、空项删除、
  // 未知但合法的 ID 与引用保留、深冻结（重复 ID 在 wire 判据拒绝——去重是客户端
  // 编码侧行为，见 G6）。
  const canonical = resolveConfig({
    tokenPresetChoices: {
      zz: { guidance: ['reuseMaterial', 'reassessEffort'], disabledTools: [], disabledPlugins: [] },
      aa: { guidance: ['unknownB', 'checkKeyFact', 'unknownA'] },
      empty: { guidance: [] }
    }
  }).tokenPresetChoices;
  assert.deepEqual(Object.keys(canonical), ['aa', 'zz'], '预设键字典序；空预设项删除');
  assert.deepEqual(canonical.aa.guidance, ['checkKeyFact', 'unknownA', 'unknownB'],
    'guidance 规范序：表内按注入序、表外 ID 字典序随后');
  assert.deepEqual(canonical.zz.guidance, ['reassessEffort', 'reuseMaterial']);
  assert.equal('empty' in canonical, false, '全空条目删除');
  assert.equal(canonical.zz.disabledTools, undefined, '空成员数组丢弃');
  assert.ok(Object.isFrozen(canonical) && Object.isFrozen(canonical.aa)
    && Object.isFrozen(canonical.aa.guidance), '规范化产物深冻结');
  // 显式 {} 是合法的用户覆盖（unset 与 {} 在覆盖层区分，值层同形）。
  assert.deepEqual(resolveConfig({ tokenPresetChoices: {} }).tokenPresetChoices, {},
    '显式空对象合法保留');
  assert.deepEqual(resolveConfig({}).tokenPresetChoices, {}, '缺省 = 空对象');
  assert.deepEqual(TOKEN_FIELD_KEYS, ['tokenOptimization', 'tokenPresetChoices'],
    'Token 键组身份锚（键集全量对账在 R28 判据13/T19）');
});

// ─── G6 客户端 codec ─────────────────────────────────────────────────────
test('G6：tokenChoicesFieldSpec codec 矩阵 + 与 lib 规范化同序互锚', () => {
  const product = loadClient();
  const spec = product.tokenChoicesFieldSpec('tokenPresetChoices');
  assert.equal(spec.field, 'tokenPresetChoices');
  // format：对象 → 规范 JSON；非对象（含降级态的损坏原值）折回 '{}'。
  assert.equal(spec.format('oops'), '{}', '非对象生效值折回空草稿（不在草稿层爆开）');
  assert.equal(spec.format({
    zz: { guidance: ['reuseMaterial', 'reassessEffort'] },
    aa: { guidance: ['unknownB', 'checkKeyFact', 'unknownA'] }
  }), '{"aa":{"guidance":["checkKeyFact","unknownA","unknownB"]},"zz":{"guidance":["reassessEffort","reuseMaterial"]}}',
    'format 输出规范序 JSON（预设字典序 + guidance 规范序；空成员/空项删除）');
  // parse：空 = 清除（unset）；显式 {} = 用户覆盖 set；非法 JSON / 破判据 = 阻止保存。
  assert.deepEqual(spec.parse(''), { kind: 'clear' }, '空草稿 = 恢复默认（unset）');
  assert.deepEqual(spec.parse('  {}  '), { kind: 'set', value: {} },
    '显式 {} 是用户覆盖（与 unset 区分），草稿先 trim');
  assert.equal(spec.parse('not json'), undefined, '非 JSON 阻止保存');
  assert.equal(spec.parse('[1]'), undefined, '数组阻止保存');
  assert.equal(spec.parse('{"p":"x"}'), undefined, '破 wire 判据阻止保存（客户端严格版同判）');
  assert.equal(spec.parse('{"p":{"guidance":["a","a"]}}'), undefined, '重复 ID 阻止保存');
  assert.deepEqual(spec.parse('{"p":{"guidance":["b","reassessEffort","a"]}}'),
    { kind: 'set', value: { p: { guidance: ['reassessEffort', 'a', 'b'] } } },
    '合法输入 parse 输出规范序对象（保存值与组稿读取同形）');
  assert.deepEqual(spec.parse('{"p":{"guidance":["two words"]}}'),
    { kind: 'set', value: { p: { guidance: ['two words'] } } },
    '内部空格合法（判据只拒首尾空白与控制字符）');
  // 与 lib 规范化互锚：同一乱序输入两侧同序。
  const messy = { p: { guidance: ['tryDifferentApproach', 'bogusOne', 'reassessEffort', 'bogusTwo', 'reassessEffort'] } };
  assert.deepEqual(
    JSON.parse(spec.format(messy)).p.guidance,
    canonicalTokenGuidanceIds(messy.p.guidance),
    '客户端 codec 的 guidance 序 = lib canonicalTokenGuidanceIds');
  // 宽容解码：损坏草稿折回 null（渲染层不爆开；保存合法性由 parse 把守）。
  assert.equal(product.decodeTokenDraft(''), null);
  assert.equal(product.decodeTokenDraft('not json'), null);
  assert.equal(product.decodeTokenDraft('[]'), null);
  assert.deepEqual(product.decodeTokenDraft('{"p":{}}'), { p: {} });
});

// ─── G7 设置面结构（TokenChoicesBlock 直驱，持久 hook 假件）──────────────
test('G7：Token 块结构——选择器/16 开关/原文预览/停用缺口行/未保存语言横幅', () => {
  // 轻量 React 假件：hook 槽跨渲染持久（同一组件实例反复渲染，点击即改槽值），
  // 经 factory 的 require('react') 注入——组件闭包用的正是这份模块级 React。
  const slots = [];
  let cursor = 0;
  const reactShim = {
    createElement: (type, props, ...children) => ({
      type,
      props: { ...(props ?? {}), children: children.length <= 1 ? children[0] : children.flat() }
    }),
    useState: (initial) => {
      const slot = slots[cursor] ?? (slots[cursor] = { ready: false });
      cursor += 1;
      if (!slot.ready) { slot.value = typeof initial === 'function' ? initial() : initial; slot.ready = true; }
      return [slot.value, (next) => { slot.value = typeof next === 'function' ? next(slot.value) : next; }];
    },
    useSyncExternalStore: (subscribe, getSnapshot) => {
      const slot = slots[cursor] ?? (slots[cursor] = { ready: false });
      cursor += 1;
      if (!slot.ready) { slot.ready = true; subscribe(() => {}); }
      // 真实 React 契约：每次渲染重读 getSnapshot（外部 store 换源后不得回放
      // 首挂快照——替身缓存首挂值会掩盖换源后的状态）。
      slot.value = getSnapshot();
      return slot.value;
    }
  };
  const product = loadClient(reactShim);
  const TokenChoicesBlock = product.TokenChoicesBlock;
  const render = (props) => {
    cursor = 0;
    return TokenChoicesBlock({ t: (key) => `${key}|`, ...props });
  };
  const findNode = (node, predicate) => {
    if (node === null || node === undefined || typeof node !== 'object') return undefined;
    if (predicate(node)) return node;
    const children = node.props?.children;
    if (Array.isArray(children)) {
      for (const child of children) {
        const hit = findNode(child, predicate);
        if (hit !== undefined) return hit;
      }
      return undefined;
    }
    return findNode(children, predicate);
  };
  const collect = (node, predicate, out = []) => {
    if (node === null || node === undefined || typeof node !== 'object') return out;
    if (predicate(node)) out.push(node);
    const children = node.props?.children;
    if (Array.isArray(children)) for (const child of children) collect(child, predicate, out);
    else collect(children, predicate, out);
    return out;
  };
  // 目录桩：ready 态两内置 + 一个外来自建（rwkv）。
  const catalog = {
    store: {
      subscribe: () => () => {},
      getSnapshot: () => ({
        status: 'ready',
        items: [{ id: 'dsh-async', name: '异步增强' }, { id: 'dsh-async-create' }, { id: 'rwkv' }]
      })
    },
    load: () => {}
  };
  const edits = [];
  const resets = [];
  // Token 停用目录桩（TOKEN-STOP-01：`async-tools-token-stop` RPC 回值形态；
  // 未选择的 absent 项不列行、草稿含停用引用的照列（不冒充也不消失）、
  // stoppable 服务端驱动、generations 缺席 ⇒ 不拼 oldSession；present 按需求
  // :434 归工具列）：dsh-async 全绿供应（office 系缺席＝rc.1 探测形态；present
  // 取证前不可停用）。
  const stopPresetsReady = {
    'dsh-async': {
      application: { status: 'confirmed', savedRevision: 2, appliedRevision: 2 },
      inventoryAvailable: true,
      items: [
        { id: 'workflow-ptc', kind: 'plugin', stop: 'row', state: 'enabled', stoppable: true },
        { id: 'tool-schedule', kind: 'plugin', stop: 'row', state: 'enabled', stoppable: true },
        { id: 'time-context', kind: 'plugin', stop: 'row', state: 'enabled', stoppable: true },
        { id: 'tool-office', kind: 'plugin', stop: 'row', state: 'absent', stoppable: false },
        { id: 'subagent_codex', kind: 'tool', stop: 'restrict', state: 'absent', stoppable: false },
        { id: 'subagent_claude_code', kind: 'tool', stop: 'restrict', state: 'absent', stoppable: false },
        { id: 'schedule_view', kind: 'tool', stop: 'restrict', state: 'enabled', stoppable: true },
        { id: 'office_convert', kind: 'tool', stop: 'restrict', state: 'absent', stoppable: false },
        { id: 'office_recalculate', kind: 'tool', stop: 'restrict', state: 'absent', stoppable: false },
        { id: 'present', kind: 'tool', stop: 'row', state: 'enabled', stoppable: false, reason: 'pending-evidence' }
      ]
    },
    // 外预设（服务端名册在场、非本包装配）⇒ foreign——不冒充读取失败。
    rwkv: { foreign: true, inventoryAvailable: false, items: [] }
  };
  const stopModel = {
    store: {
      subscribe: () => () => {},
      getSnapshot: () => ({ status: 'ready', presets: stopPresetsReady })
    },
    load: () => {}
  };
  // fieldOpts（第 5 参）覆盖字段层状态：overridden/invalid/userHas——用于
  // pendingRemoval 两语义锚（D3：真清除档 vs 显式空对象合法覆盖）。
  const makeState = (draftText, effective, langDraft = 'en', langEffective = 'en', fieldOpts) => ({
    shell: { writable: true },
    fields: {
      tokenPresetChoices: {
        text: draftText,
        overridden: fieldOpts?.overridden === true,
        invalid: fieldOpts?.invalid === true
      },
      agentLang: { text: langDraft }
    },
    effective: { tokenPresetChoices: effective, agentLang: langEffective },
    userHas: { tokenPresetChoices: fieldOpts?.userHas === true }
  });
  const model = { actions: () => ({
    edit: (key, value) => edits.push([key, value]),
    resetField: (key) => resets.push(key)
  }) };
  const props = (draftText, effective, langDraft, langEffective, fieldOpts) =>
    ({ state: makeState(draftText, effective, langDraft, langEffective, fieldOpts), model, catalog, tokenStop: stopModel });

  // ① 默认形态：选择器在场（label 绑定 + 常驻说明行）；两个子组默认收起。
  let tree = render(props('{}', {}));
  const select = findNode(tree, (n) => n.type === 'select' && n.props.id === 'plugin-config-tokenPresetChoices-preset');
  assert.ok(select !== undefined, '预设选择器在场（id = 块 id + -preset）');
  assert.deepEqual(select.props.children.map((option) => option.props.value),
    ['dsh-async', 'dsh-async-create', 'rwkv'], '选项集 = 目录预设');
  assert.ok(findNode(tree, (n) => n.type === 'label'
    && n.props.htmlFor === 'plugin-config-tokenPresetChoices-preset') !== undefined,
    '选择器有 label for 绑定（preset.chooseEntry 目录入口键）');
  assert.ok(findNode(tree, (n) => n.type === 'p'
    && n.props.id === 'plugin-config-tokenPresetChoices-message') !== undefined,
    '常驻说明行在场（aria-describedby 指向）');
  const headOf = (aTree, regionId) => findNode(aTree, (n) => n.type === 'button'
    && n.props['aria-controls'] === regionId && n.props.className === 'ats-subgroup-head');
  const guidanceHead = headOf(tree, 'plugin-config-tokenPresetChoices-guidance');
  const stopHead = headOf(tree, 'plugin-config-tokenPresetChoices-stop');
  assert.ok(guidanceHead !== undefined && stopHead !== undefined, '两个子组折叠头（纪律/工具与插件）');
  assert.equal(guidanceHead.props['aria-expanded'], 'false', '纪律子组默认收起');
  assert.equal(stopHead.props['aria-expanded'], 'false', '停用子组默认收起');
  assert.equal(collect(tree, (n) => n.props.role === 'switch').length, 0,
    '收起时 16 开关不在 DOM（真卸载不是视觉隐藏）');

  // ② 纪律子组展开：16 行 role=switch + label 绑定 + 预览开关；勾选随草稿。
  guidanceHead.props.onClick();
  const draftJson = '{"dsh-async":{"guidance":["replyLanguage"]}}';
  tree = render(props(draftJson, { 'dsh-async': { guidance: ['replyLanguage'] } }));
  const switches = collect(tree, (n) => n.props.role === 'switch'
    && String(n.props.id ?? '').startsWith('plugin-config-tokenPresetChoices-'));
  assert.equal(switches.length, 16, '16 条纪律开关全量在场');
  assert.deepEqual(switches.map((s) => s.props.id.slice('plugin-config-tokenPresetChoices-'.length)),
    [...TOKEN_GUIDANCE_IDS], '开关序 = 注入表序，id = 块 id + 纪律 ID');
  for (const s of switches) {
    assert.ok(findNode(tree, (n) => n.type === 'label' && n.props.htmlFor === s.props.id) !== undefined,
      `开关 ${s.props.id} 有 label for 绑定`);
  }
  assert.deepEqual(switches.filter((s) => s.props['aria-checked'] === true).map((s) => s.props.id),
    ['plugin-config-tokenPresetChoices-replyLanguage'], '勾选态随草稿（已选 replyLanguage）');

  // ③ 原文预览（需求 5.7.13）：点开一行 → 提示 + 原文；语言草稿与生效一致时
  //    无横幅；草稿 zh、生效 en 时原文按草稿语言直查词典 + 未保存横幅。
  const previewRegionId = 'plugin-config-tokenPresetChoices-replyLanguage-preview';
  findNode(tree, (n) => n.type === 'button' && n.props['aria-controls'] === previewRegionId).props.onClick();
  tree = render(props(draftJson, { 'dsh-async': { guidance: ['replyLanguage'] } }));
  let preview = findNode(tree, (n) => n.props.id === previewRegionId);
  assert.ok(preview !== undefined, '点开后预览区在场');
  let previewText = JSON.stringify(preview);
  assert.ok(previewText.includes('token.preview.hint|'), '预览区带提示行');
  assert.ok(previewText.includes(TEXT.en['token.guidance.replyLanguage']),
    '预览原文 = 词典正文（en 生效档）');
  assert.ok(!previewText.includes('token.preview.unsavedLanguage'),
    '语言草稿与生效一致 ⇒ 无未保存横幅');
  tree = render(props(draftJson, { 'dsh-async': { guidance: ['replyLanguage'] } }, 'zh', 'en'));
  preview = findNode(tree, (n) => n.props.id === previewRegionId);
  previewText = JSON.stringify(preview);
  assert.ok(previewText.includes(TEXT.zh['token.guidance.replyLanguage']),
    '预览语言跟 agentLang 草稿（zh）——原文按草稿语言直查词典');
  assert.ok(previewText.includes('token.preview.unsavedLanguage'),
    '草稿语言未保存 ⇒ 预览区加横幅');

  // ④ 开关写整对象（G8 前半）：勾一条 → edit('tokenPresetChoices', 规范 JSON)，
  //    其他预设保留、序规范；取消唯一句 ⇒ 空预设项删除 ⇒ 整对象折回 {}。
  const twoJson = '{"dsh-async":{"guidance":["replyLanguage"]},"rwkv":{"guidance":["tryDifferentApproach"]}}';
  tree = render(props(twoJson, { 'dsh-async': { guidance: ['replyLanguage'] } }));
  findNode(tree, (n) => n.props.id === 'plugin-config-tokenPresetChoices-stayInScope').props.onClick();
  assert.deepEqual(edits, [['tokenPresetChoices',
    '{"dsh-async":{"guidance":["replyLanguage","stayInScope"]},"rwkv":{"guidance":["tryDifferentApproach"]}}']],
    '写整对象（规范 JSON）：其他预设保留、新句并入当前预设、序规范');
  edits.length = 0;
  tree = render(props(draftJson, { 'dsh-async': { guidance: ['replyLanguage'] } }));
  findNode(tree, (n) => n.props.id === 'plugin-config-tokenPresetChoices-replyLanguage').props.onClick();
  assert.deepEqual(edits, [['tokenPresetChoices', '{}']],
    '取消唯一句 ⇒ 空预设项删除 ⇒ 整对象折回 {}（显式覆盖，不是 unset）');
  edits.length = 0;

  // ⑤ 停用侧（TOKEN-STOP-01：服务端目录驱动）——成员资格按供应与选择：可停用
  //    候选与缺口行在场；从未选择且 absent 的项不列（需求 :423 只为「先前选择」
  //    与「确认已供应但无法独立停用」两类非候选行提供依据）；unknown 照列
  //    （:423「目录或运行状态不明时说明原因，保留已有选择」）；开关只给服务端
  //    stoppable 条目；present 取证前＝工具列缺口行；confirmed 无驻留证据 ⇒ 只
  //    拼「新会话将使用」、**不**拼「此会话仍按原配置」（取证到 residentOld 才
  //    拼）；外预设被标 foreign ⇒ 空名单句（候选表不适用于它，不冒充可停用，也
  //    不等同读取失败；已保存引用逐条可撤销）。本包预设被标 foreign、两栏无空
  //    列表见 G7c。
  stopHead.props.onClick();
  tree = render(props('{}', {}));
  let stopRegion = findNode(tree, (n) => n.props.id === 'plugin-config-tokenPresetChoices-stop');
  assert.ok(stopRegion !== undefined, '展开后停用子组在场');
  const stopLists = collect(stopRegion, (n) => n.type === 'ul' && n.props.className === 'ats-preset-list');
  assert.equal(stopLists.length, 2, '插件、工具两栏列表在场');
  const rowKeysOf = (list) => collect(list, (n) => n.type === 'li' && n.props.className === 'ats-preset-item')
    .map((li) => li.props.key);
  assert.deepEqual(rowKeysOf(stopLists[0]), ['workflow-ptc', 'tool-schedule', 'time-context'],
    '插件栏只列确实供应的候选（absent 且无选择的 tool-office 不列）');
  assert.deepEqual(rowKeysOf(stopLists[1]), ['schedule_view', 'present'],
    '工具栏只列确实供应的候选（未供应的 subagent_codex／subagent_claude_code 不列）');
  const stopSwitches = collect(stopRegion, (n) => n.props.role === 'switch');
  assert.deepEqual(stopSwitches.map((s) => s.props.id.slice('plugin-config-tokenPresetChoices-stop-'.length)),
    ['workflow-ptc', 'tool-schedule', 'time-context', 'schedule_view'],
    '开关只给服务端 stoppable 条目（id = 块 id + -stop- + 条目 ID；present/absent 无开关）');
  let stopText = JSON.stringify(stopRegion);
  assert.ok(stopText.includes('token.state.pendingEvidenceUnverified|'),
    'present（取证前）带「尚未验证能否单独停用」缺口状态（原码移开人读句）');
  assert.ok(!stopText.includes('token.item.tool-office.label|')
    && !stopText.includes('token.item.subagent_codex.label|')
    && !stopText.includes('token.item.subagent_claude_code.label|'),
    '从未选择且确证未供应的项不列行（不冒充可停用，也不占「先前选择」的行）');
  assert.ok(!stopText.includes('token.state.absent|'),
    '无已保存/草稿选择 ⇒ 不出现「当前预设未提供此项」行');
  assert.ok(stopText.includes('token.state.newSessionsConfirmed|'),
    '应用状态 confirmed ⇒ 「新会话将使用」行');
  assert.ok(!stopText.includes('token.state.oldSession|'),
    '无驻留取证（generations 缺席）⇒ 不拼「此会话仍按原配置」（不冒称 §8.6④）');
  assert.ok(stopText.includes('token.sessionUnconfirmed|'),
    'TOKEN-STOP-VIEWER-022：无查看者会话身份 ⇒ 明确标记「会话归属不可确认」（总体 confirmed 不推断查看者会话已切换）');
  assert.ok(stopText.includes('token.item.workflow-ptc.hint|'), '条目就近说明（3.6.2 表说明键）');
  // 勾选 workflow-ptc ⇒ wire 写 RowRef（disabledPlugins，规范 JSON）。
  findNode(tree, (n) => n.props.id === 'plugin-config-tokenPresetChoices-stop-workflow-ptc').props.onClick();
  assert.deepEqual(edits, [['tokenPresetChoices',
    '{"dsh-async":{"disabledPlugins":[{"path":["delegation","workflow-ptc"],"module":"@deepseek-ai/dsh-workflow-ptc"}]}}']],
    '停用开关写 wire（RowRef 进 disabledPlugins，规范 JSON）');
  edits.length = 0;
  // 勾选 schedule_view ⇒ ToolRef（disabledTools，带 tool 目标名）。
  findNode(tree, (n) => n.props.id === 'plugin-config-tokenPresetChoices-stop-schedule_view').props.onClick();
  assert.deepEqual(edits, [['tokenPresetChoices',
    '{"dsh-async":{"disabledTools":[{"path":["tool-schedule"],"module":"@deepseek-ai/dsh-tool-schedule","tool":"schedule_view"}]}}']],
    '单工具停用写 wire（ToolRef 进 disabledTools）');
  edits.length = 0;
  // ⑤a 已保存/草稿选择中的 absent 项仍列行（需求 :423「已由本功能关闭的项仍可
  //    找到并撤销停用」＋5.7.13:1008）：带「当前预设未提供此项」说明与撤销开关，
  //    无新增停用动作；同状态的未选项照旧不列；撤销写整对象并保留另一栏引用。
  const absentDraft = '{"dsh-async":{"disabledPlugins":[{"path":["tool-office"],"module":"@deepseek-ai/dsh-tool-office"}],"disabledTools":[{"path":["delegation","tool-subagent"],"module":"@deepseek-ai/dsh-tool-subagent","tool":"subagent_codex"}]}}';
  tree = render(props(absentDraft, {}));
  stopRegion = findNode(tree, (n) => n.props.id === 'plugin-config-tokenPresetChoices-stop');
  const absentText = JSON.stringify(stopRegion);
  assert.ok(absentText.includes('token.item.tool-office.label|')
    && absentText.includes('token.item.subagent_codex.label|'),
    '草稿含停用引用的 absent 项照列（插件、工具两栏各一行）');
  assert.ok(absentText.includes('token.state.absent|'),
    'absent 选择行按 5.7.13:1008「当前预设未提供此项」说明');
  assert.ok(!absentText.includes('token.item.subagent_claude_code.label|'),
    '同一 absent 状态但未选择的项仍不列（成员资格按选择，不按候选表全量）');
  const absentRevoke = findNode(stopRegion,
    (n) => n.type === 'button' && n.props.id === 'plugin-config-tokenPresetChoices-stop-revoke-subagent_codex');
  assert.ok(absentRevoke !== undefined && absentRevoke.props['aria-checked'] === true,
    'absent 选择行给撤销开关（初始勾选＝已保存事实）');
  assert.equal(findNode(stopRegion,
    (n) => n.type === 'button' && n.props.id === 'plugin-config-tokenPresetChoices-stop-subagent_codex'),
    undefined, 'absent 选择行不给新增停用动作');
  absentRevoke.props.onClick();
  assert.deepEqual(edits, [['tokenPresetChoices',
    '{"dsh-async":{"disabledPlugins":[{"path":["tool-office"],"module":"@deepseek-ai/dsh-tool-office"}]}}']],
    '撤销 absent 引用写整对象（保留另一栏引用）');
  edits.length = 0;
  select.props.onChange({ target: { value: 'rwkv' } });
  tree = render(props('{}', {}));
  stopRegion = findNode(tree, (n) => n.props.id === 'plugin-config-tokenPresetChoices-stop');
  let foreignText = JSON.stringify(stopRegion);
  assert.ok(!foreignText.includes('token.state.readFailed|'),
    '外预设（foreign 标记）不等同读取失败');
  assert.ok(foreignText.includes('token.state.empty|'),
    '候选表不适用于外预设 ⇒ 空名单说明（不冒充可停用）');
  assert.equal(collect(stopRegion, (n) => n.props.role === 'switch').length, 0,
    '外预设无停用开关');
  // 外预设已保存的停用引用仍逐条可撤销（草稿行带 revoke 开关）。
  const foreignDraft = '{"rwkv":{"disabledPlugins":[{"path":["time-context"],"module":"@deepseek-ai/dsh-time-context"}]}}';
  tree = render(props(foreignDraft, {}));
  stopRegion = findNode(tree, (n) => n.props.id === 'plugin-config-tokenPresetChoices-stop');
  const revokeSwitches = collect(stopRegion, (n) => n.props.role === 'switch');
  assert.equal(revokeSwitches.length, 1, '已保存引用呈现为可撤销行（一条一开关）');
  assert.equal(revokeSwitches[0].props['aria-checked'], true, '撤销行初始勾选');
  revokeSwitches[0].props.onClick();
  assert.deepEqual(edits, [['tokenPresetChoices', '{}']],
    '撤销引用写整对象（该预设项折回删除）');
  edits.length = 0;
  // 读取失败腿（服务端目录整体缺席）：readFailed 原文＋草稿引用逐条可撤销。
  const goneModel = {
    store: {
      subscribe: () => () => {},
      getSnapshot: () => ({ status: 'ready', presets: {} })
    },
    load: () => {}
  };
  select.props.onChange({ target: { value: 'dsh-async' } });
  tree = render({ state: makeState(foreignDraft.replace('rwkv', 'dsh-async'), {}), model, catalog, tokenStop: goneModel });
  stopRegion = findNode(tree, (n) => n.props.id === 'plugin-config-tokenPresetChoices-stop');
  let failedText = JSON.stringify(stopRegion);
  assert.ok(failedText.includes('token.state.readFailed|'), '目录读取失败 ⇒ readFailed 原文在场');
  const failedRevokes = collect(stopRegion, (n) => n.props.role === 'switch');
  assert.equal(failedRevokes.length, 1, '读取失败时已保存停用引用逐条可撤销（不整组锁死）');

  // ⑤b 驻留取证在场 ⇒ oldSession 行才拼；restrict 失败条目 ⇒
  //    「无法单独停用」缺口行＋无开关（工具照常可见，不冒称已停）。
  const stopPresetsResident = {
    'dsh-async': {
      application: { status: 'confirmed', savedRevision: 3, appliedRevision: 3 },
      inventoryAvailable: true,
      // 查看者会话身份匹配旧代驻留会话（residentOldForViewer）才拼
      // 「此会话仍按原配置」——residentOld 只是驻留事实，不冒认查看者。
      generations: { residentOld: true, residentOldForViewer: true, oldAttempts: ['e:1'],
        oldSessions: ['agent-old'], currentAttempt: 'e:2' },
      // 逐会话运行证据（appliedEvidence）由 client 消费——机器可读
      // 事实行（不新增人读键，两语一致）。
      appliedEvidence: [{ sessionId: 'agent-applied', applied: ['schedule_view'] }],
      // 绑定 Agent 失败计数（restrictFailedSessions）由 client 消费——
      // 机器可读事实行（任一失败 ⇒ 预设级不冒充 stopped）。
      restrictFailedSessions: 1,
      items: [
                // affects/retained＝服务端按基线行核对后下发的实际供应（联动只列
        // supplied 为真的入口；office_render 供应未知 ⇒ 不列）。
        { id: 'workflow-ptc', kind: 'plugin', stop: 'row', state: 'enabled', stoppable: true,
          affects: [{ id: 'async_workflow', supplied: true }],
          retained: [{ id: 'async_agent', supplied: true }] },
        { id: 'tool-schedule', kind: 'plugin', stop: 'row', state: 'enabled', stoppable: true },
        { id: 'time-context', kind: 'plugin', stop: 'row', state: 'enabled', stoppable: true },
        { id: 'tool-office', kind: 'plugin', stop: 'row', state: 'stopped', stoppable: true,
          affects: [{ id: 'office_render', supplied: false },
            { id: 'office_convert', supplied: true }, { id: 'office_recalculate', supplied: true }] },
        { id: 'subagent_codex', kind: 'tool', stop: 'restrict', state: 'absent', stoppable: false },
        { id: 'subagent_claude_code', kind: 'tool', stop: 'restrict', state: 'absent', stoppable: false },
        { id: 'schedule_view', kind: 'tool', stop: 'restrict', state: 'stopped', stoppable: false,
          retained: [{ id: 'schedule_list', supplied: true }] },
        { id: 'office_convert', kind: 'tool', stop: 'restrict', state: 'parent-disabled', stoppable: false },
        { id: 'office_recalculate', kind: 'tool', stop: 'restrict', state: 'parent-disabled', stoppable: false },
        { id: 'present', kind: 'tool', stop: 'row', state: 'enabled', stoppable: false, reason: 'pending-evidence' }
      ],
      restrictFailed: { attempt: 'e:2', tools: ['schedule_view'], diagnostic: 'restrict unavailable', at: 1 }
    }
  };
  const residentModel = {
    store: {
      subscribe: () => () => {},
      getSnapshot: () => ({ status: 'ready', presets: stopPresetsResident })
    },
    load: () => {}
  };
  select.props.onChange({ target: { value: 'dsh-async' } });
  const residentDraft = '{"dsh-async":{"disabledTools":[{"path":["tool-schedule"],"module":"@deepseek-ai/dsh-tool-schedule","tool":"schedule_view"}]}}';
  tree = render({ state: makeState(residentDraft, {}), model, catalog, tokenStop: residentModel });
  let residentRegion = findNode(tree, (n) => n.props.id === 'plugin-config-tokenPresetChoices-stop');
  let residentText = JSON.stringify(residentRegion);
  assert.ok(residentText.includes('token.state.oldSession|'),
    '驻留取证在场（generations.residentOldForViewer）⇒ oldSession 行才拼（§8.6④ 有据）');
  assert.ok(!residentText.includes('token.sessionUnconfirmed|'),
    'TOKEN-STOP-VIEWER-022：可信会话关联在场（查看者会话匹配驻留旧代）⇒ 不再拼「不可确认」标记（有据行替代）');
  assert.ok(residentText.includes('applied-evidence agent-applied:schedule_view'),
    'appliedEvidence 由 client 消费——逐会话实际停用证据行（机器可读、两语一致、不冒充整组已生效）；新旧会话并存（agent-old 驻留＋agent-applied 新挂）时各行按会话归属独立呈现，不合并冒认');
  assert.ok(residentText.includes('applied-failed 1'),
    'restrictFailedSessions 由 client 消费——失败会话计数事实行（任一失败 ⇒ 不冒充整组已生效）');
  assert.ok(residentText.includes('token.state.parentDisabled|'),
    '父插件停用 ⇒ 子工具条目按「所属插件已停用」呈现');
  assert.ok(residentText.includes('token.item.office_convert.label|'),
    '父停用条目照列（选择保留，不消失）');
  const residentSwitchIds = collect(residentRegion, (n) => n.props.role === 'switch')
    .map((s) => s.props.id.slice('plugin-config-tokenPresetChoices-stop-'.length));
  assert.ok(!residentSwitchIds.includes('schedule_view'),
    'restrict 失败条目（schedule_view）无开关——不冒称已停、动作缺位');
  let restrictFailedNote = collect(residentRegion,
    (n) => n.type === 'span' && n.props.children === 'token.state.notIndependentlySupported|');
  assert.equal(restrictFailedNote.length, 1,
    '「无法单独停用」缺口说明只剩 restrict-failed 一行（present 的 pending-evidence 改用人读句）');
  const pendingEvidenceNote = collect(residentRegion,
    (n) => n.type === 'span' && n.props.children === 'token.state.pendingEvidenceUnverified|');
  assert.equal(pendingEvidenceNote.length, 1,
    'pending-evidence 行改用人读句（原码从普通文字移开）');
  assert.ok(residentText.includes('(dsh-async·present)'),
    'present 缺口行明细保留预设与条目（pending-evidence 原因原码不进明细）');
  assert.ok(!residentText.includes('pending-evidence'),
    'pending-evidence 原码不再出现在普通文字面（原始状态数据仍在数据面）');
  assert.ok(residentText.includes('(dsh-async·schedule_view·restrict-failed)'),
    '对账失败行带原因明细（预设·条目·restrict-failed 短横码，原文诊断留数据面）');
  assert.ok(residentText.includes('token.state.disabled|'),
    'tool-office 已停行明确标注「已停用」（状态与动作分离）');
  // 联动行（需求 :1289）：停用态按 token.effect.* 锁定词典键组合
  // ——「一并关闭」列实际受影响入口。t 桩只回键名（占位符替换不可见），键在场
  // 与真词典正文两腿分开断言。
  const officeConvertLabel = product.DICTIONARIES.en['token.item.office_convert.label'];
  const officeRecalcLabel = product.DICTIONARIES.en['token.item.office_recalculate.label'];
  const alsoNote = collect(residentRegion, (n) => n.type === 'span')
    .map((n) => String(n.props.children)).find((text) => text.startsWith('token.effect.alsoTurnsOff|'));
  assert.ok(alsoNote !== undefined, '停用态带「一并关闭」联动行（token.effect.alsoTurnsOff）');
  assert.ok(residentText.includes('token.effect.scheduleListRetained|'),
    'schedule_view 勾选联动带「日程清单仍可用」说明（锁定词典键）');
  // 真词典腿：t 直查 DICTIONARIES.en —— note 正文含「一并关闭：」＋实际入口名
  // （office_render 非候选行按原 id 列出）。
  const realTRender = render({ state: makeState(residentDraft, {}), model, catalog, tokenStop: residentModel,
    t: (key) => (product.DICTIONARIES.en[key] ?? `${key}|`) });
  const realRegion = findNode(realTRender, (n) => n.props.id === 'plugin-config-tokenPresetChoices-stop');
  const realAlso = collect(realRegion, (n) => n.type === 'span')
    .map((n) => String(n.props.children)).find((text) => text.startsWith('Also turns off:'));
  assert.ok(realAlso !== undefined && !realAlso.includes('{工具列表}'),
    '真词典正文带「Also turns off:」联动行且占位符已完成替换');
  assert.ok(realAlso.includes(officeConvertLabel) && realAlso.includes(officeRecalcLabel),
    '联动行列出 convert/recalculate 两个受影响入口（候选条目用既有标签）');
  assert.ok(!realAlso.includes('office_render'),
    'office_render 状态未知（服务端目录不跟踪）⇒ 不列入联动（不冒称受影响）');
  // 多受影响项：英文列表用「, 」连接，不得出现中文顿号（语言档分隔符各按本档）。
  const realOfficeRow = collect(realRegion, (n) => n.type === 'li' && n.props.key === 'tool-office')[0];
  const realOfficeText = JSON.stringify(realOfficeRow);
  assert.ok(realOfficeText.includes(`Also turns off: ${officeConvertLabel}, ${officeRecalcLabel}`),
    '英文联动行多受影响项用逗号加空格连接');
  assert.ok(!realOfficeText.includes('、'), '英文联动行不得出现中文顿号');

  // TOKEN-STOP-VIEWER-022 新旧会话并存腿（查看者身份不可得）：驻留旧会话与新挂
  // 会话同时在场、residentOldForViewer 缺席（rc.5 设置状态请求不带会话身份）⇒
  // 「新会话将使用」＋「会话归属不可确认」两行并存；逐会话证据行照发，不用
  // 总体状态推断查看者会话已切换。
  const coexistPresets = JSON.parse(JSON.stringify(stopPresetsResident));
  delete coexistPresets['dsh-async'].generations.residentOldForViewer;
  coexistPresets['dsh-async'].generations.oldSessions = ['agent-old', 'agent-old-2'];
  coexistPresets['dsh-async'].appliedEvidence = [
    { sessionId: 'agent-applied', applied: ['schedule_view'] },
    { sessionId: 'agent-applied-2', applied: ['schedule_view'] }
  ];
  const coexistModel = {
    store: {
      subscribe: () => () => {},
      getSnapshot: () => ({ status: 'ready', presets: coexistPresets })
    },
    load: () => {}
  };
  tree = render({ state: makeState(residentDraft, {}), model, catalog, tokenStop: coexistModel });
  const coexistRegion = findNode(tree, (n) => n.props.id === 'plugin-config-tokenPresetChoices-stop');
  const coexistText = JSON.stringify(coexistRegion);
  assert.ok(coexistText.includes('token.state.newSessionsConfirmed|'),
    '整组 confirmed ⇒ 「新会话将使用」行在场');
  assert.ok(!coexistText.includes('token.state.oldSession|'),
    '查看者身份不可得（residentOldForViewer 缺席）⇒ 不拼「此会话仍按原配置」（不冒认查看者驻留）');
  assert.ok(coexistText.includes('token.sessionUnconfirmed|'),
    '新旧会话并存且归属不可确认 ⇒ 明确标记行在场（不静默，不以总体状态冒认切换）');
  assert.ok(coexistText.includes('applied-evidence agent-applied:schedule_view | agent-applied-2:schedule_view'),
    '逐会话证据行按会话独立列出（驻留旧会话不出现在证据行——新旧会话并存不合并冒认）');

  // session-restricted 整块状态锚——
  // 顶部不显示「新会话将使用更新后的工具与插件」（applicationUnknown 如实）；
  // reason＝session-restriction-applied 的行（stopped 与 scheduled 两形态）都不
  // 显示「已停用」，按既有键 applicationUnknown 呈现局部事实（不误导）。
  const stopPresetsPartial = {
    'dsh-async': {
      application: { status: 'session-restricted', savedRevision: 3,
        diagnostic: 'single-tool stops verified per session only; whole-group effect unprovable on dispatch faces [session-restricted]' },
      inventoryAvailable: true,
      generations: { residentOld: false, oldAttempts: [], oldSessions: [], currentAttempt: 'e:2' },
      appliedEvidence: [{ sessionId: 'agent-applied', applied: ['schedule_view'] }],
      items: [
        { id: 'schedule_view', kind: 'tool', stop: 'restrict', state: 'stopped', stoppable: false,
          reason: 'session-restriction-applied',
          retained: [{ id: 'schedule_list', supplied: true }] },
        { id: 'office_convert', kind: 'tool', stop: 'restrict', state: 'scheduled', stoppable: false,
          reason: 'session-restriction-applied' }
      ]
    }
  };
  const partialModel = {
    store: {
      subscribe: () => () => {},
      getSnapshot: () => ({ status: 'ready', presets: stopPresetsPartial })
    },
    load: () => {}
  };
  tree = render({ state: makeState(residentDraft, {}), model, catalog, tokenStop: partialModel });
  const partialRegion = findNode(tree, (n) => n.props.id === 'plugin-config-tokenPresetChoices-stop');
  const partialText = JSON.stringify(partialRegion);
  assert.ok(!partialText.includes('token.state.newSessionsConfirmed|'),
    'session-restricted 顶部不显示「新会话将使用更新后的工具与插件」');
  assert.ok(!partialText.includes('token.sessionUnconfirmed|'),
    'session-restricted 顶部不拼「不可确认」标记（applicationUnknown 已如实——标记只挂 confirmed＋applied 档）');
  assert.ok(partialText.includes('token.state.applicationUnknown|'),
    '顶部按既有键 applicationUnknown 如实呈现（已保存、尚未确认生效）');
  assert.ok(!partialText.includes('token.state.disabled|'),
    'reason＝session-restriction-applied 的行（stopped/scheduled 两形态）不显示「已停用」');
  assert.ok(partialText.includes('session-restricted]'),
    '服务端诊断的 ASCII 代码行随数据面在场（机器可读、两语一致）');
  assert.ok(partialText.includes('applied-evidence agent-applied:schedule_view'),
    '逐会话实际停用证据行照发（局部事实可见，不冒充整组）');

  // ⑤b+ 分阶段/分离腿：勾选未应用在保存前列出将一并关闭的入口（需求 :656
  // 保存前预告，是预告不是生效声明）；版本段随 hostVersion 下发；清单不可读
  // 不给新增动作、已存引用改行内撤销。
  // (a) 勾选 enabled 条目 ⇒ 该行有「一并关闭」预告，但不得出现「已停用」；
  //     服务端取证 stopped 的行照发联动（对照）。
  const checkedDraft = '{"dsh-async":{"disabledPlugins":[{"path":["delegation","workflow-ptc"],"module":"@deepseek-ai/dsh-workflow-ptc"}]}}';
  tree = render({ state: makeState(checkedDraft, {}), model, catalog, tokenStop: residentModel });
  const checkedRegion = findNode(tree, (n) => n.props.id === 'plugin-config-tokenPresetChoices-stop');
  const rowOf = (aRegion, rowId) => findNode(aRegion, (n) => n.type === 'li' && n.props.key === rowId);
  const checkedRowText = JSON.stringify(rowOf(checkedRegion, 'workflow-ptc'));
  assert.ok(checkedRowText.includes('token.effect.alsoTurnsOff|'),
    '已勾选未应用（enabled）⇒ 保存前列出将一并关闭的入口（需求 :656）');
  assert.ok(!checkedRowText.includes('token.state.disabled|'),
    '已勾选未应用不冒充「已停用」');
  // 真词典腿：预告行用锁定原文并完成占位符替换（受影响入口 async_workflow 非
  // 候选行，按原 id 列出）。
  const realCheckedRender = render({ state: makeState(checkedDraft, {}), model, catalog, tokenStop: residentModel,
    t: (key) => (product.DICTIONARIES.en[key] ?? `${key}|`) });
  const realCheckedRow = JSON.stringify(rowOf(findNode(realCheckedRender,
    (n) => n.props.id === 'plugin-config-tokenPresetChoices-stop'), 'workflow-ptc'));
  assert.ok(realCheckedRow.includes('Also turns off: async_workflow'),
    '保存前预告用真词典正文并列出将一并关闭的实际入口');
  const stoppedRowText = JSON.stringify(rowOf(checkedRegion, 'tool-office'));
  assert.ok(stoppedRowText.includes('token.effect.alsoTurnsOff|'),
    '服务端取证 stopped 的行照发联动（对照）');
  // 中文预览档的多受影响项：顿号连接，不得混入英文「, 」分隔。
  const realZhOfficeRender = render({ state: makeState(residentDraft, {}, 'zh', 'zh'), model, catalog,
    tokenStop: residentModel, t: (key) => (product.DICTIONARIES.zh[key] ?? `${key}|`) });
  const realZhOfficeRow = JSON.stringify(rowOf(findNode(realZhOfficeRender,
    (n) => n.props.id === 'plugin-config-tokenPresetChoices-stop'), 'tool-office'));
  const zhConvert = product.DICTIONARIES.zh['token.item.office_convert.label'];
  const zhRecalc = product.DICTIONARIES.zh['token.item.office_recalculate.label'];
  assert.ok(realZhOfficeRow.includes(`一并关闭：${zhConvert}、${zhRecalc}`),
    '中文联动行多受影响项用顿号连接');
  assert.ok(!realZhOfficeRow.includes(`${zhConvert}, ${zhRecalc}`),
    '中文联动行不得混入英文逗号分隔');
  // (b) hostVersion 下发 ⇒ 缺口明细补版本段（需求 :1288「须标明版本」）。
  const versionedModel = {
    store: {
      subscribe: () => () => {},
      getSnapshot: () => ({ status: 'ready', presets: stopPresetsResident, hostVersion: '0.2.2-rc.5' })
    },
    load: () => {}
  };
  tree = render({ state: makeState(residentDraft, {}), model, catalog, tokenStop: versionedModel });
  const versionedText = JSON.stringify(
    findNode(tree, (n) => n.props.id === 'plugin-config-tokenPresetChoices-stop'));
  assert.ok(versionedText.includes('(0.2.2-rc.5·dsh-async·present)'),
    'hostVersion 在场 ⇒ 缺口明细保留版本·预设·条目（pending-evidence 原码不进普通文字）');
  // (c) inventoryAvailable=false ⇒ 无新增动作开关；已保存引用逐条行内撤销。
  const stopPresetsNoInventory = {
    'dsh-async': {
      application: { status: 'unconfirmed', savedRevision: 1 },
      inventoryAvailable: false,
      items: []
    }
  };
  const noInventoryModel = {
    store: {
      subscribe: () => () => {},
      getSnapshot: () => ({ status: 'ready', presets: stopPresetsNoInventory })
    },
    load: () => {}
  };
  tree = render({ state: makeState(residentDraft, {}), model, catalog, tokenStop: noInventoryModel });
  const noInventoryRegion = findNode(tree, (n) => n.props.id === 'plugin-config-tokenPresetChoices-stop');
  const noInventorySwitches = collect(noInventoryRegion, (n) => n.props.role === 'switch');
  assert.equal(noInventorySwitches.length, 1, '清单不可读：无新增动作开关，仅已存引用的撤销开关');
  assert.equal(noInventorySwitches[0].props['aria-checked'], true, '撤销开关初始勾选（呈现已保存事实）');
  noInventorySwitches[0].props.onClick();
  assert.deepEqual(edits, [['tokenPresetChoices', '{}']], '撤销写整对象（折回删除）');
  edits.length = 0;
  // (d) healthy=false（lib/host.js：resolve 报 broken 或名册无此 ID ⇒ 坏代的清
  //     单只是声明，不当运行证据 ⇒ 逐条 unknown）：unknown 不是 absent——U04 的
  //     过滤不得把它当「确证未供应」滤掉。桩 items 按清单不可得当证据时的服务
  //     端形态（restrict 条目带 inventory-unavailable；notSupplied 两项服务端仍
  //     报 absent——客户端 healthy=false 时不采信 items 的逐条态）。
  const stopPresetsUnhealthy = {
    'dsh-async': {
      application: { status: 'unconfirmed', savedRevision: 0 },
      inventoryAvailable: true,
      healthy: false,
      items: [
        { id: 'workflow-ptc', kind: 'plugin', stop: 'row', state: 'unknown', stoppable: false },
        { id: 'tool-schedule', kind: 'plugin', stop: 'row', state: 'unknown', stoppable: false },
        { id: 'time-context', kind: 'plugin', stop: 'row', state: 'unknown', stoppable: false },
        { id: 'tool-office', kind: 'plugin', stop: 'row', state: 'unknown', stoppable: false },
        { id: 'subagent_codex', kind: 'tool', stop: 'restrict', state: 'absent', stoppable: false, reason: 'not-supplied' },
        { id: 'subagent_claude_code', kind: 'tool', stop: 'restrict', state: 'absent', stoppable: false, reason: 'not-supplied' },
        { id: 'schedule_view', kind: 'tool', stop: 'restrict', state: 'unknown', stoppable: false, reason: 'inventory-unavailable' },
        { id: 'office_convert', kind: 'tool', stop: 'restrict', state: 'unknown', stoppable: false, reason: 'inventory-unavailable' },
        { id: 'office_recalculate', kind: 'tool', stop: 'restrict', state: 'unknown', stoppable: false, reason: 'inventory-unavailable' },
        { id: 'present', kind: 'tool', stop: 'row', state: 'unknown', stoppable: false, reason: 'pending-evidence' }
      ]
    }
  };
  const unhealthyModel = {
    store: {
      subscribe: () => () => {},
      getSnapshot: () => ({ status: 'ready', presets: stopPresetsUnhealthy })
    },
    load: () => {}
  };
  tree = render({ state: makeState('{}', {}), model, catalog, tokenStop: unhealthyModel });
  const unhealthyRegion = findNode(tree, (n) => n.props.id === 'plugin-config-tokenPresetChoices-stop');
  assert.deepEqual(
    collect(unhealthyRegion, (n) => n.type === 'ul' && n.props.className === 'ats-preset-list').map(rowKeysOf),
    [
      ['workflow-ptc', 'tool-schedule', 'time-context', 'tool-office'],
      ['subagent_codex', 'subagent_claude_code', 'schedule_view', 'office_convert', 'office_recalculate', 'present']
    ],
    '代不健康 ⇒ 逐条 unknown 照列：两栏候选表 10 行全在（U04 过滤只筛 absent，不把 unknown 当确证未供应）');
  assert.equal(collect(unhealthyRegion,
    (n) => n.type === 'span' && n.props.children === 'token.state.readFailed|').length, 10,
  'unknown 行各带一条「读取失败」说明（需求 :423「目录或运行状态不明时说明原因，保留已有选择」）');
  const unhealthyText = JSON.stringify(unhealthyRegion);
  assert.ok(!unhealthyText.includes('token.state.empty|') && !unhealthyText.includes('token.state.absent|'),
    '两栏非空 ⇒ 无空名单文案；unknown ≠ absent ⇒ 无「当前预设未提供此项」文案');
  assert.equal(collect(unhealthyRegion, (n) => n.props.role === 'switch').length, 0,
    '代不健康 ⇒ 无新增停用动作（healthy=false 不给动作；无草稿引用 ⇒ 无撤销开关）');

  // ⑤c 分阶段应用状态（设计 :988）：unconfirmed（试装缺口）＋
  // savedRevision>0 ⇒「已保存，尚未确认」；同串唯一 trial-evidence-missing 时
  // 普通文字改用人读句（原码移开），带其它诊断的第二状态照旧保留原码行。
  const trialGapDiagnostic = '独立试装证据未核证 [trial-evidence-missing]——正式切换不进行；由验收侧受控试装工具提交凭证后重求值';
  const stopPresetsUnapplied = {
    'dsh-async': {
      application: {
        status: 'unconfirmed', savedRevision: 1,
        diagnostic: trialGapDiagnostic
      },
      inventoryAvailable: true,
      items: stopPresetsResident['dsh-async'].items
    }
  };
  const unappliedModel = {
    store: {
      subscribe: () => () => {},
      getSnapshot: () => ({ status: 'ready', presets: stopPresetsUnapplied })
    },
    load: () => {}
  };
  tree = render({ state: makeState(residentDraft, {}), model, catalog, tokenStop: unappliedModel });
  const unappliedRegion = findNode(tree, (n) => n.props.id === 'plugin-config-tokenPresetChoices-stop');
  const unappliedText = JSON.stringify(unappliedRegion);
  assert.ok(unappliedText.includes('token.state.applicationUnknown|'),
    '试装缺口 ⇒ 「已保存，尚未确认」状态行（不冒称生效）');
  assert.ok(unappliedText.includes('token.state.trialEvidenceMissing|'),
    '同串唯一 trial-evidence-missing ⇒ 普通文字改用人读句键（原码移开）');
  assert.ok(!unappliedText.includes('独立试装证据未核证') && !unappliedText.includes('trial-evidence-missing'),
    '英文界面不排中文硬编码诊断文案、也不排 trial-evidence-missing 原码');
  const unappliedZhRender = render({ state: makeState(residentDraft, {}), model, catalog, tokenStop: unappliedModel,
    t: (key) => (product.DICTIONARIES.zh[key] ?? `${key}|`) });
  const unappliedZhText = JSON.stringify(
    findNode(unappliedZhRender, (n) => n.props.id === 'plugin-config-tokenPresetChoices-stop'));
  assert.ok(unappliedZhText.includes(product.DICTIONARIES.zh['token.state.trialEvidenceMissing']),
    '中文界面用同键人读句呈现试装缺口（原码不进普通文字）');
  assert.ok(!unappliedZhText.includes('独立试装证据未核证') && !unappliedZhText.includes('trial-evidence-missing'),
    '中文界面同样不排原诊断句与原码（原始状态数据仍在数据面）');

  // ⑤e TOKEN-REASON-CODE：逐状态给可读事实句与下一步，原码留作技术详情；不把
  // 未知说成失败、不自写未核准句（需求 5.7.13／5.7.1）。三种并存的受控锚：
  // ①缺少试装结果同时带第二状态与部分会话失败；②恢复未确认；③只有部分失败。
  const multiDiagnostic = '独立试装证据未核证 [trial-evidence-missing]；旧代清理延后 [stale-cleanup-pending]';
  const stopPresetsMulti = {
    'dsh-async': {
      application: {
        status: 'unconfirmed', savedRevision: 1, diagnostic: multiDiagnostic,
        restore: { status: 'restore-unconfirmed', diagnostic: multiDiagnostic }
      },
      inventoryAvailable: true,
      restrictFailedSessions: 1,
      items: stopPresetsResident['dsh-async'].items
    }
  };
  const multiModel = {
    store: {
      subscribe: () => () => {},
      getSnapshot: () => ({ status: 'ready', presets: stopPresetsMulti })
    },
    load: () => {}
  };
  tree = render({ state: makeState(residentDraft, {}), model, catalog, tokenStop: multiModel });
  const multiRegion = findNode(tree, (n) => n.props.id === 'plugin-config-tokenPresetChoices-stop');
  const notesOf = (region) => collect(region, (n) => n.type === 'p' && n.props.className === 'ats-preset-note')
    .map((n) => String(n.props.children));
  const detailsOf = (region) => collect(region, (n) => n.type === 'p' && n.props.className === 'ats-preset-id')
    .map((n) => String(n.props.children));
  assert.deepEqual(notesOf(multiRegion), ['token.state.applicationUnknown|', 'token.state.trialEvidenceMissing|'],
    '多状态并存：人读句只有状态句＋已核准的试装缺口句（逐条，不吞成一段）');
  assert.deepEqual(detailsOf(multiRegion),
    ['[stale-cleanup-pending]', 'restore=restore-unconfirmed', 'applied-failed 1'],
    '未核准人读句的状态代码、恢复未确认与部分失败计数留作技术详情（状态标识＋数据）');
  assert.ok(!JSON.stringify(multiRegion).includes('[trial-evidence-missing]'),
    '有核准人读句的代码不再作详情重复（原码留在状态数据面）');
  const multiZhRender = render({ state: makeState(residentDraft, {}), model, catalog, tokenStop: multiModel,
    t: (key) => (product.DICTIONARIES.zh[key] ?? `${key}|`) });
  const multiZhRegion = findNode(multiZhRender, (n) => n.props.id === 'plugin-config-tokenPresetChoices-stop');
  const multiZhNotes = notesOf(multiZhRegion);
  assert.deepEqual(multiZhNotes, [
    product.DICTIONARIES.zh['token.state.applicationUnknown'],
    product.DICTIONARIES.zh['token.state.trialEvidenceMissing']
  ], '中文界面：状态句＋试装缺口句都用已核准原文（不混入原始诊断散文）');
  assert.ok(!JSON.stringify(multiZhRegion).includes('独立试装证据未核证'),
    '多状态并存时不再整段显示原始中文诊断');
  assert.ok(!JSON.stringify(multiZhRegion).includes('部分会话')
    && !JSON.stringify(multiZhRegion).includes('部分失败'),
  '部分会话失败没有核准人读句：不得自写补句（技术上以 applied-failed 详情呈现，缺口登记）');
  // ②恢复未确认（单独）：状态未确认＋恢复未完成 ⇒ 只用既有状态句，恢复事实为
  // 技术详情；不得显示「新会话将使用更新后的工具与插件」，也不得说成失败。
  const stopPresetsRestore = {
    'dsh-async': {
      application: {
        status: 'unconfirmed', savedRevision: 2,
        diagnostic: '切换读回未完成 [restore-unconfirmed]',
        restore: { status: 'restore-unconfirmed', diagnostic: '切换读回未完成 [restore-unconfirmed]' }
      },
      inventoryAvailable: true,
      items: stopPresetsResident['dsh-async'].items
    }
  };
  const restoreModel = {
    store: {
      subscribe: () => () => {},
      getSnapshot: () => ({ status: 'ready', presets: stopPresetsRestore })
    },
    load: () => {}
  };
  tree = render({ state: makeState(residentDraft, {}), model, catalog, tokenStop: restoreModel });
  const restoreRegion = findNode(tree, (n) => n.props.id === 'plugin-config-tokenPresetChoices-stop');
  assert.deepEqual(notesOf(restoreRegion), ['token.state.applicationUnknown|'],
    '恢复未确认：状态句用既有键如实说「尚未确认生效」');
  assert.deepEqual(detailsOf(restoreRegion), ['[restore-unconfirmed]', 'restore=restore-unconfirmed'],
    '恢复未确认：诊断代码与恢复状态留作技术详情（无核准人读句）');
  const restoreText = JSON.stringify(restoreRegion);
  assert.ok(!restoreText.includes('token.state.newSessionsConfirmed|'),
    '恢复未确认不得显示「新会话将使用更新后的工具与插件」');
  assert.ok(!restoreText.includes('token.state.applicationFailed|'),
    '未确认不写成失败（不把未知说成失败）');
  // ③只有部分会话失败（整组 confirmed）：状态句照发，失败计数是技术详情；
  // 人读层不得凭部分失败自造整组失败或整组成功以外的说法。
  const stopPresetsPartialFail = {
    'dsh-async': {
      application: { status: 'confirmed', savedRevision: 2, appliedRevision: 2 },
      inventoryAvailable: true,
      restrictFailedSessions: 2,
      items: stopPresetsResident['dsh-async'].items
    }
  };
  const partialFailModel = {
    store: {
      subscribe: () => () => {},
      getSnapshot: () => ({ status: 'ready', presets: stopPresetsPartialFail })
    },
    load: () => {}
  };
  tree = render({ state: makeState(residentDraft, {}), model, catalog, tokenStop: partialFailModel });
  const partialFailRegion = findNode(tree, (n) => n.props.id === 'plugin-config-tokenPresetChoices-stop');
  assert.deepEqual(notesOf(partialFailRegion),
    ['token.state.newSessionsConfirmed|', 'token.sessionUnconfirmed|'],
    '整组 confirmed 的既有两行照发（部分失败不改写状态句）');
  assert.deepEqual(detailsOf(partialFailRegion), ['applied-failed 2'],
    '部分会话失败以失败计数详情呈现，不并入人读句');

  // ⑤d 待专项决定（分阶段③；设计 §9.5.1——需求方已裁定接受窗口
  // 风险，生产缺省 resolved-accept； undecided 只在测试注入出现）：**待批文案
  // 冻结**——两句暂拟句不渲染（特性开关默认
  // 关），改用既有键「已保存，尚未确认生效」如实呈现；**两种界面都不追加**
  // 服务端暂拟诊断原文（中文同样冻结），ASCII 代码行保留事实。
  const stopPresetsPending = {
    'dsh-async': {
      application: {
        status: 'pending-decision', savedRevision: 1,
        diagnostic: '候选已通过独立试装核对；正式切换等待绑定窗口专项决定 [decision-pending]'
      },
      inventoryAvailable: true,
      items: stopPresetsResident['dsh-async'].items
    }
  };
  const pendingModel = {
    store: {
      subscribe: () => () => {},
      getSnapshot: () => ({ status: 'ready', presets: stopPresetsPending })
    },
    load: () => {}
  };
  tree = render({ state: makeState(residentDraft, {}), model, catalog, tokenStop: pendingModel });
  const pendingText = JSON.stringify(
    findNode(tree, (n) => n.props.id === 'plugin-config-tokenPresetChoices-stop'));
  assert.ok(!pendingText.includes('(wording pending approval)'),
    '待批文案冻结：英文暂拟句不渲染（不静默放行也不擅自上线未批原文）');
  assert.ok(!pendingText.includes('候选已通过独立试装核对'),
    '英文界面不排中文硬编码诊断文案');
  assert.ok(pendingText.includes('token.state.applicationUnknown|'),
    '冻结期用既有键「已保存，尚未确认生效」如实呈现');
  assert.ok(pendingText.includes('decision-pending'),
    '英文界面保留诊断的 ASCII 代码行（重要事实不因语言丢失）');
  const pendingZhRender = render({ state: makeState(residentDraft, {}), model, catalog, tokenStop: pendingModel,
    t: (key) => (product.DICTIONARIES.zh[key] ?? `${key}|`) });
  const pendingZhText = JSON.stringify(
    findNode(pendingZhRender, (n) => n.props.id === 'plugin-config-tokenPresetChoices-stop'));
  assert.ok(!pendingZhText.includes('（待批文案）'),
    '待批文案冻结：中文暂拟句同样不渲染');
  assert.ok(!pendingZhText.includes('候选已通过独立试装核对'),
    '待批文案冻结：中文界面也不追加未批准的等义待决定诊断原文');
  assert.ok(pendingZhText.includes('decision-pending'),
    '中文界面保留诊断的 ASCII 代码行（事实不因冻结丢失）');

  // ⑦ pendingRemoval 两语义（D3·SETTINGS-PRESET-STATE-01）：显式空对象 '{}' 是
  //    合法用户覆盖（设计 §5.4.2 与 unset 区分）——不标「保存后将移除自定义值」、
  //    照显「已自定义」徽标与清除按钮，保存后也不常驻标记；真清除档（resetField
  //    暂存 clear／空文本编辑 ⇒ field().overridden 离开 true）才标移除并退场徽标
  //    与按钮。反例是标记反向：'{}' 被误标移除、text==='' 反而不标。
  tree = render(props('{}', {}, 'en', 'en', { overridden: true, userHas: true }));
  let headText = JSON.stringify(tree);
  assert.ok(!headText.includes('pendingRemoval|'),
    '已保存显式空对象覆盖 ⇒ 不标移除（空对象 ≠ unset）');
  assert.ok(headText.includes('overridden|'),
    '已保存显式空对象覆盖 ⇒ 「已自定义」徽标在场');
  assert.ok(findNode(tree, (n) => n.type === 'button' && n.props.onClick !== undefined
    && JSON.stringify(n.props.children ?? '').includes('reset|')) !== undefined,
    '已保存显式空对象覆盖 ⇒ 清除自定义值按钮在场');
  tree = render(props('{}', {}, 'en', 'en', { overridden: false, userHas: true }));
  headText = JSON.stringify(tree);
  assert.ok(headText.includes('pendingRemoval|'),
    '真清除暂存（overridden 离开 true）⇒ 「保存后将移除自定义值」标记在场');
  assert.ok(!headText.includes('overridden|'),
    '真清除暂存 ⇒ 「已自定义」徽标退场');
  // 未保存的空对象草稿走「保存后适用（空名单档）」摘要行，不冒充移除：
  // （overridden=true＝parse 得 set）。
  tree = render(props('{}', { 'dsh-async': { guidance: ['replyLanguage'] } },
    'en', 'en', { overridden: true, userHas: true }));
  assert.ok(JSON.stringify(tree).includes('presets.appliesToNone|'),
    '空对象草稿与已保存键集不一致 ⇒ 走「保存后适用（空名单档）」摘要行');
  assert.ok(!JSON.stringify(tree).includes('pendingRemoval|'),
    '空对象草稿是 set 写入 ⇒ 不标移除');

  // ⑥ 字段与组结构锚：总开关是独立 flag 字段、Token 组默认展开（总开关关仍可
  //    查看——块的呈现不随开关值变化）；边界负向锚（无停用动作控件）；目标
  //    继续组在场（需求 §3.5：恰一键 agentManageGoal，不混入 Token 块字段）。
  const tokenGroup = product.FIELD_GROUPS.find((group) => group.key === 'tokenOptimization');
  assert.ok(tokenGroup !== undefined, 'FIELD_GROUPS 含 Token 优化组');
  assert.equal(tokenGroup.open, true, 'Token 组默认展开（总开关直接可查）');
  assert.deepEqual(tokenGroup.fields, ['tokenOptimization']);
  const masterField = product.FIELDS.find((field) => field.key === 'tokenOptimization');
  assert.ok(masterField !== undefined && masterField.flag === true, '总开关是布尔开关字段');
  assert.ok(product.FIELDS.some((field) => field.key === 'tokenPresetChoices' && field.token === true),
    '选择对象字段标记 token 块');
  const goalGroup = product.FIELD_GROUPS.find((group) => group.key === 'goalManagement');
  assert.ok(goalGroup !== undefined, 'FIELD_GROUPS 含目标继续组（需求 §3.5）');
  assert.deepEqual(goalGroup.fields, ['agentManageGoal'],
    '目标继续组恰一键 agentManageGoal（不混入 Token 块字段）');
  assert.ok(product.FIELDS.some((field) => field.key === 'agentManageGoal' && field.flag === true),
    'agentManageGoal 是布尔开关字段');
  assert.deepEqual(tokenGroup.fields.filter((key) => key.includes('Goal')), [],
    'Token 组不含目标继续字段（两组互不渗透）');
  assert.equal(collect(tree, (n) => n.type === 'button' && String(n.props.id ?? '').startsWith('plugin-config-tokenPresetChoices-disable')).length, 0,
    '停用子组无独立「停用」按钮（动作＝开关本体，无第二控件）');
  // 外预设无开关的计数腿：重选 rwkv 渲染（前面 ⑤c 已切回 dsh-async）。
  select.props.onChange({ target: { value: 'rwkv' } });
  const foreignTree = render(props('{}', {}));
  assert.equal(collect(foreignTree, (n) => n.props.role === 'switch'
    && String(n.props.id ?? '').includes('-stop-')).length, 0,
    '外预设（foreign）停用侧无开关（不冒充可停用）');
  select.props.onChange({ target: { value: 'dsh-async' } });
  assert.deepEqual(product.TOKEN_STOP_ITEMS.map((item) => `${item.kind}:${item.id}`), [
    'plugin:workflow-ptc', 'plugin:tool-schedule', 'plugin:time-context', 'plugin:tool-office',
    'tool:subagent_codex', 'tool:subagent_claude_code', 'tool:schedule_view',
    'tool:office_convert', 'tool:office_recalculate', 'tool:present'
  ], '停用候选表（present 按需求 :434 归工具列；供应态由服务端目录定）');
  assert.deepEqual(product.TOKEN_STOP_REFS['workflow-ptc'],
    { path: ['delegation', 'workflow-ptc'], module: '@deepseek-ai/dsh-workflow-ptc' },
    '客户端行身份锚副本（wire 写入侧）与设计 §1.4 的 RowRef 同值');
});

// ─── G7b 停用状态存储的真实快照路径（TOKEN-STOP-01）──────────────────────
test('G7b：停用状态存储保留 RPC 顶层 hostVersion——缺口明细补版本段、present 名称不用 ID 样式', async () => {
  // 轻量 React 假件（同 G7：hook 槽跨渲染持久；useSyncExternalStore 每渲染重读快照）。
  const slots = [];
  let cursor = 0;
  const reactShim = {
    createElement: (type, props, ...children) => ({
      type,
      props: { ...(props ?? {}), children: children.length <= 1 ? children[0] : children.flat() }
    }),
    useState: (initial) => {
      const slot = slots[cursor] ?? (slots[cursor] = { ready: false });
      cursor += 1;
      if (!slot.ready) { slot.value = typeof initial === 'function' ? initial() : initial; slot.ready = true; }
      return [slot.value, (next) => { slot.value = typeof next === 'function' ? next(slot.value) : next; }];
    },
    useSyncExternalStore: (subscribe, getSnapshot) => {
      const slot = slots[cursor] ?? (slots[cursor] = { ready: false });
      cursor += 1;
      if (!slot.ready) { slot.ready = true; subscribe(() => {}); }
      slot.value = getSnapshot();
      return slot.value;
    }
  };
  const product = loadClient(reactShim);
  const TokenChoicesBlock = product.TokenChoicesBlock;
  const render = (props) => {
    cursor = 0;
    return TokenChoicesBlock({ t: (key) => product.DICTIONARIES.en[key] ?? `${key}|`, ...props });
  };
  const findNode = (node, predicate) => {
    if (node === null || node === undefined || typeof node !== 'object') return undefined;
    if (predicate(node)) return node;
    const children = node.props?.children;
    if (Array.isArray(children)) {
      for (const child of children) {
        const hit = findNode(child, predicate);
        if (hit !== undefined) return hit;
      }
      return undefined;
    }
    return findNode(children, predicate);
  };
  const catalog = {
    store: {
      subscribe: () => () => {},
      getSnapshot: () => ({ status: 'ready', items: [{ id: 'dsh-async', name: '异步增强' }] })
    },
    load: () => {}
  };
  const editModel = { actions: () => ({ edit: () => {}, resetField: () => {} }) };
  const blockState = {
    shell: { writable: true },
    fields: {
      tokenPresetChoices: { text: '{}', overridden: false, invalid: false },
      agentLang: { text: 'en' }
    },
    effective: { tokenPresetChoices: {}, agentLang: 'en' },
    userHas: { tokenPresetChoices: false }
  };
  // 真实回执形状：`async-tools-token-stop` RPC 顶层 = {presets, hostVersion}
  //（`lib/host.js:573-576`）；不再伪造 getSnapshot 绕过状态存储。
  const rpcPresets = {
    'dsh-async': {
      application: { status: 'confirmed', savedRevision: 1, appliedRevision: 1 },
      inventoryAvailable: true,
      items: [
        { id: 'workflow-ptc', kind: 'plugin', stop: 'row', state: 'enabled', stoppable: true },
        { id: 'present', kind: 'tool', stop: 'row', state: 'enabled', stoppable: false, reason: 'pending-evidence' }
      ]
    }
  };
  const realStop = (value) => {
    const stopModel = product.createTokenStopState();
    stopModel.attach({ state: () => Promise.resolve({ ok: true, value }) });
    return stopModel;
  };
  const openStopRegion = (tokenStop) => {
    let tree = render({ state: blockState, model: editModel, catalog, tokenStop });
    if (findNode(tree, (n) => n.props.id === 'plugin-config-tokenPresetChoices-stop') === undefined) {
      findNode(tree, (n) => n.type === 'button'
        && n.props['aria-controls'] === 'plugin-config-tokenPresetChoices-stop').props.onClick();
      tree = render({ state: blockState, model: editModel, catalog, tokenStop });
    }
    return tree;
  };

  const versioned = realStop({ presets: rpcPresets, hostVersion: '0.2.2-rc.5' });
  await new Promise((resolve) => setTimeout(resolve, 0));
  const versionedSnapshot = versioned.store.getSnapshot();
  assert.equal(versionedSnapshot.status, 'ready', '真实回执应用后快照 ready');
  assert.deepEqual(versionedSnapshot.presets, rpcPresets, '预设目录随快照保留');
  assert.equal(versionedSnapshot.hostVersion, '0.2.2-rc.5',
    'RPC 顶层 hostVersion 必须进入快照（修前只取 value.presets，版本恒丢）');

  const region = findNode(openStopRegion(versioned),
    (n) => n.props.id === 'plugin-config-tokenPresetChoices-stop');
  assert.ok(region !== undefined, '停用子组展开后在场');
  const regionText = JSON.stringify(region);
  assert.ok(regionText.includes('(0.2.2-rc.5·dsh-async·present)'),
    'present 缺口明细保留宿主版本·预设·条目（pending-evidence 原码移开普通文字）');

  const presentRow = findNode(region, (n) => n.type === 'li' && n.props.key === 'present');
  assert.ok(presentRow !== undefined, 'present 行在场');
  const presentLabel = findNode(presentRow, (n) => n.type === 'label');
  assert.ok(presentLabel !== undefined, 'present 行名称是 label 节点');
  assert.equal(presentLabel.props.className, undefined,
    '无动作行的名称不再误用 .ats-preset-id（不继承小号等宽与省略号截断）');
  assert.equal(presentLabel.props.htmlFor, undefined, '无动作行没有可关联控件，label 无 for');
  assert.equal(presentLabel.props.children, product.DICTIONARIES.en['token.item.present.label'],
    'present 名称文本 = 词典 token.item.present.label');

  // 可操作行的既有语义不变：label for 关联、switch aria-label。
  const ptcRow = findNode(region, (n) => n.type === 'li' && n.props.key === 'workflow-ptc');
  const ptcSwitch = findNode(ptcRow, (n) => n.props.role === 'switch');
  const ptcLabel = findNode(ptcRow, (n) => n.type === 'label');
  assert.equal(ptcSwitch.props['aria-label'], product.DICTIONARIES.en['token.item.workflow-ptc.label'],
    '开关 aria-label 仍取条目显示名称');
  assert.equal(ptcLabel.props.htmlFor, ptcSwitch.props.id, '可操作行 label for 仍关联开关');

  // 无版本回执：快照不带版本、明细省略版本段（不冒称版本）。
  const bare = realStop({ presets: rpcPresets });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(bare.store.getSnapshot().hostVersion, null,
    'RPC 不带 hostVersion ⇒ 快照无版本（null），不伪造');
  const bareText = JSON.stringify(findNode(openStopRegion(bare),
    (n) => n.props.id === 'plugin-config-tokenPresetChoices-stop'));
  assert.ok(bareText.includes('(dsh-async·present)'),
    '版本读不到 ⇒ 明细保留预设·条目（版本段省略，pending-evidence 原码不进明细）');
  assert.ok(!bareText.includes('(·dsh-async'), '不排出空版本段');

  // A 排版：停用行可换行，说明独占整行并可断词，名称/长 ID 不省略号截断
  //（样式原文判据；真实几何由验收页读数另行核对）。
  const css = product.ENUM_CSS;
  assert.ok(typeof css === 'string' && css.length > 0, 'ENUM_CSS 导出（浏览器外可判的样式原文）');
  const rules = [];
  const ruleRe = /([^{}]+)\{([^{}]*)\}/g;
  let match;
  while ((match = ruleRe.exec(css)) !== null) {
    const decls = {};
    for (const part of match[2].split(';')) {
      const colon = part.indexOf(':');
      if (colon > 0) decls[part.slice(0, colon).trim()] = part.slice(colon + 1).trim();
    }
    rules.push({ selector: match[1].trim(), decls });
  }
  const declsOf = (selector) => rules.filter((rule) => rule.selector === selector).at(-1)?.decls ?? {};
  const itemDecls = declsOf('.ats-preset-item');
  assert.equal(itemDecls['flex-wrap'], 'wrap', '停用行主体可换行（flex-wrap:wrap）');
  assert.equal(itemDecls['align-items'], 'center', '未带说明的条目行仍与控件居中对齐');
  const nameDecls = declsOf('.ats-preset-item label');
  assert.equal(nameDecls['max-width'], '100%', '名称行宽不越出条目');
  assert.equal(nameDecls['min-width'], '0', '名称可在剩余宽度内收缩折行');
  const idDecls = declsOf('.ats-preset-id');
  assert.equal(idDecls['overflow-wrap'], 'anywhere', '长 ID／明细可就地断行');
  assert.equal(idDecls['white-space'], 'normal', 'ID 不再禁止换行（去掉 nowrap）');
  assert.equal(idDecls['text-overflow'], undefined, 'ID 不再用省略号截断');
  assert.equal(idDecls['overflow'], undefined, 'ID 不再用 overflow:hidden 裁切');
  // 目录读取失败的原因行：只补断行，字号／颜色继承 .ats-enum-message（12px
  // secondary），不落入 .ats-preset-id 的 11px 等宽 tertiary。
  const reasonDecls = declsOf('.ats-preset-reason');
  assert.equal(reasonDecls['overflow-wrap'], 'anywhere', '原因行中的长诊断可就地断行');
  assert.equal(reasonDecls['font-size'], undefined, '原因行不覆盖 12px 字号');
  assert.equal(reasonDecls['font-family'], undefined, '原因行不用 ID 的等宽字体');
  assert.equal(reasonDecls['color'], undefined, '原因行不覆盖次要文字色');
  const noteDecls = declsOf('.ats-preset-note');
  assert.equal(noteDecls.flex, '1 1 100%', '每条说明独占整行、可收缩');
  assert.equal(noteDecls['overflow-wrap'], 'anywhere', '说明中的长标识可断行，不撑破容器');
  assert.equal(noteDecls['min-width'], '0', '说明行可收缩到容器宽度');

  versioned.detach();
  bare.detach();
});

// ─── G7c 本包自有预设被标 foreign 与空栏状态行 ──────────
// 页面记录（默认态展开「工具与插件」：原生插件栏写「此预设没有可在这里停用的
// 项目。」，原生工具栏是没有文字的空列表）对应的都是宿主内置预设 standard——
// 没有编辑选择、也没有已保存的 Token 选择时，编辑对象取目录第一项。
// 服务端把名册在场、本进程读不到候选目录的预设一律标 foreign（`lib/host.js`
// 的名册循环）：对第三方预设这是正常形态，不能呈现为无文字的空列表；本包自有
// 预设通常读得出候选，foreign 分支按同一名册循环作防御性呈现。按用户可见结果
// 锚定：本包预设被标 foreign 时两栏都写「无法读取此预设的工具与插件。」（需求
// 5.7.13「目录读取失败，不显示为空名单」），已保存的停用引用仍可撤销；第三方
// 预设的 foreign 仍写空名单句、工具栏不再是无文字的空列表；任何一栏都不留无
// 文字的空列表。断言用真实词典原文。
test('G7c：本包自有预设被标 foreign ⇒ 按目录读取失败原文呈现；两栏无空列表；第三方预设的 foreign 不变', async () => {
  // 轻量 React 假件（同 G7：hook 槽跨渲染持久；useSyncExternalStore 每渲染重读快照）。
  const slots = [];
  let cursor = 0;
  const reactShim = {
    createElement: (type, props, ...children) => ({
      type,
      props: { ...(props ?? {}), children: children.length <= 1 ? children[0] : children.flat() }
    }),
    useState: (initial) => {
      const slot = slots[cursor] ?? (slots[cursor] = { ready: false });
      cursor += 1;
      if (!slot.ready) { slot.value = typeof initial === 'function' ? initial() : initial; slot.ready = true; }
      return [slot.value, (next) => { slot.value = typeof next === 'function' ? next(slot.value) : next; }];
    },
    useSyncExternalStore: (subscribe, getSnapshot) => {
      const slot = slots[cursor] ?? (slots[cursor] = { ready: false });
      cursor += 1;
      if (!slot.ready) { slot.ready = true; subscribe(() => {}); }
      slot.value = getSnapshot();
      return slot.value;
    }
  };
  const product = loadClient(reactShim);
  const TokenChoicesBlock = product.TokenChoicesBlock;
  const zh = product.DICTIONARIES.zh;
  const en = product.DICTIONARIES.en;
  const edits = [];
  const model = { actions: () => ({ edit: (...args) => edits.push(args), resetField: () => {} }) };
  const catalog = {
    store: {
      subscribe: () => () => {},
      getSnapshot: () => ({ status: 'ready', items: [{ id: 'dsh-async', name: '异步模式' }, { id: 'rwkv' }] })
    },
    load: () => {}
  };
  const findNode = (node, predicate) => {
    if (node === null || node === undefined || typeof node !== 'object') return undefined;
    if (predicate(node)) return node;
    const children = node.props?.children;
    if (Array.isArray(children)) {
      for (const child of children) {
        const hit = findNode(child, predicate);
        if (hit !== undefined) return hit;
      }
      return undefined;
    }
    return findNode(children, predicate);
  };
  const collect = (node, predicate, out = []) => {
    if (node === null || node === undefined || typeof node !== 'object') return out;
    if (predicate(node)) out.push(node);
    const children = node.props?.children;
    if (Array.isArray(children)) for (const child of children) collect(child, predicate, out);
    else collect(children, predicate, out);
    return out;
  };
  const textOf = (node) => {
    if (node === null || node === undefined) return '';
    if (typeof node !== 'object') return String(node);
    const children = node.props?.children;
    return Array.isArray(children) ? children.map(textOf).join('') : textOf(children);
  };
  // 真实状态存储路径：RPC 回执经 createTokenStopState 落快照（不伪造 getSnapshot）。
  const realStop = async (presets) => {
    const stopModel = product.createTokenStopState();
    stopModel.attach({ state: () => Promise.resolve({ ok: true, value: { presets } }) });
    await new Promise((resolve) => setTimeout(resolve, 0));
    return stopModel;
  };
  // 切到指定预设并展开「工具与插件」，返回停用子组和两栏的行节点。
  const columns = (tokenStop, editing, draftText, dict) => {
    const lang = dict === en ? 'en' : 'zh';
    const state = {
      shell: { writable: true },
      fields: {
        tokenPresetChoices: { text: draftText, overridden: false, invalid: false },
        agentLang: { text: lang }
      },
      effective: { tokenPresetChoices: {}, agentLang: lang },
      userHas: { tokenPresetChoices: false }
    };
    const render = () => {
      cursor = 0;
      return TokenChoicesBlock({ t: (key) => dict[key] ?? `${key}|`, state, model, catalog, tokenStop });
    };
    let tree = render();
    const select = () => findNode(tree, (n) => n.type === 'select' && n.props.id === 'plugin-config-tokenPresetChoices-preset');
    const head = () => findNode(tree, (n) => n.type === 'button'
      && n.props['aria-controls'] === 'plugin-config-tokenPresetChoices-stop');
    if (select().props.value !== editing) {
      select().props.onChange({ target: { value: editing } });
      tree = render();
    }
    if (head().props['aria-expanded'] !== 'true') { head().props.onClick(); tree = render(); }
    const region = findNode(tree, (n) => n.props.id === 'plugin-config-tokenPresetChoices-stop');
    const lists = collect(region, (n) => n.type === 'ul' && n.props.className === 'ats-preset-list');
    const rowsOf = (list) => (Array.isArray(list.props.children) ? list.props.children : [list.props.children])
      .filter((child) => child !== null && child !== undefined && child.type === 'li');
    return { region, plugin: rowsOf(lists[0]), tool: rowsOf(lists[1]) };
  };
  const rowTexts = (rows) => rows.map(textOf);
  const noteTexts = (rows) => rows.map((row) => textOf(
    findNode(row, (n) => n.type === 'span' && n.props.className === 'ats-preset-note')));

  // ① 本包预设被标 foreign（`lib/host.js` 名册循环下发的原形）、没有已保存停用：
  //    两栏各一行目录读取失败原文，不写空名单句，不给开关。
  const ownForeign = await realStop({ 'dsh-async': { foreign: true, inventoryAvailable: false, healthy: null, items: [] } });
  let cols = columns(ownForeign, 'dsh-async', '{}', zh);
  assert.deepEqual([rowTexts(cols.plugin), rowTexts(cols.tool)],
    [[zh['token.state.readFailed']], [zh['token.state.readFailed']]],
    '本包预设被标 foreign：原生插件、原生工具两栏各一行「无法读取此预设的工具与插件。」');
  assert.equal(JSON.stringify([cols.plugin, cols.tool]).includes(zh['token.state.empty']), false,
    '不把读不到目录写成「此预设没有可在这里停用的项目。」');
  assert.equal(collect(cols.region, (n) => n.props.role === 'switch').length, 0, '读不到目录不冒充可停用');
  cols = columns(ownForeign, 'dsh-async', '{}', en);
  assert.deepEqual([rowTexts(cols.plugin), rowTexts(cols.tool)],
    [[en['token.state.readFailed']], [en['token.state.readFailed']]],
    '英文界面同一行的英文原文');

  // ② 同态下已保存的停用引用逐条可撤销，行内带目录读取失败说明；撤销写整对象。
  const savedDraft = JSON.stringify({ 'dsh-async': {
    disabledPlugins: [product.TOKEN_STOP_REFS['workflow-ptc']],
    disabledTools: [product.TOKEN_STOP_REFS['schedule_view']]
  } });
  cols = columns(ownForeign, 'dsh-async', savedDraft, zh);
  assert.deepEqual([noteTexts(cols.plugin), noteTexts(cols.tool)],
    [[zh['token.state.readFailed']], [zh['token.state.readFailed']]],
    '已保存的停用引用按栏各一行，行内说明是目录读取失败原文');
  const revokeSwitches = collect(cols.region, (n) => n.props.role === 'switch');
  assert.deepEqual(revokeSwitches.map((n) => n.props['aria-checked']), [true, true], '两条撤销开关初始勾选（已保存事实）');
  revokeSwitches[0].props.onClick();
  assert.deepEqual(edits.at(-1)[0], 'tokenPresetChoices');
  assert.deepEqual(JSON.parse(edits.at(-1)[1]),
    { 'dsh-async': { disabledTools: [product.TOKEN_STOP_REFS['schedule_view']] } },
    '撤销插件引用写整对象（保留另一栏引用）');

  // ③ 目录读取失败（就绪回执里没有该预设）：两栏同样各有一行原文（修前工具栏是空列表）。
  const gone = await realStop({});
  cols = columns(gone, 'dsh-async', '{}', zh);
  assert.deepEqual([rowTexts(cols.plugin), rowTexts(cols.tool)],
    [[zh['token.state.readFailed']], [zh['token.state.readFailed']]],
    '目录读取失败：工具栏不再是无文字的空列表');

  // ④ 第三方预设的 foreign 不变：空名单句、不是读取失败、无开关——但工具栏不再是空列表。
  const otherForeign = await realStop({ rwkv: { foreign: true, inventoryAvailable: false, items: [] } });
  cols = columns(otherForeign, 'rwkv', '{}', zh);
  assert.deepEqual([rowTexts(cols.plugin), rowTexts(cols.tool)],
    [[zh['token.state.empty']], [zh['token.state.empty']]],
    '第三方预设被标 foreign：两栏各一行空名单句');
  assert.equal(JSON.stringify(cols.region).includes(zh['token.state.readFailed']), false,
    '第三方预设的 foreign 不写成读取失败');
  assert.equal(collect(cols.region, (n) => n.props.role === 'switch').length, 0, '第三方预设无停用开关');

  // ⑤ 回归：目录就绪的本包预设照常列出候选，不出现目录不可用的两行说明
  //    （服务端目录给全量条目——缺条的条目会按「unknown 照列」另走 readFailed）。
  const ready = await realStop({ 'dsh-async': {
    application: { status: 'confirmed', savedRevision: 1, appliedRevision: 1 },
    inventoryAvailable: true,
    items: [
      { id: 'workflow-ptc', kind: 'plugin', stop: 'row', state: 'enabled', stoppable: true },
      { id: 'tool-schedule', kind: 'plugin', stop: 'row', state: 'enabled', stoppable: true },
      { id: 'time-context', kind: 'plugin', stop: 'row', state: 'enabled', stoppable: true },
      { id: 'tool-office', kind: 'plugin', stop: 'row', state: 'absent', stoppable: false },
      { id: 'subagent_codex', kind: 'tool', stop: 'restrict', state: 'absent', stoppable: false },
      { id: 'subagent_claude_code', kind: 'tool', stop: 'restrict', state: 'absent', stoppable: false },
      { id: 'schedule_view', kind: 'tool', stop: 'restrict', state: 'enabled', stoppable: true },
      { id: 'office_convert', kind: 'tool', stop: 'restrict', state: 'absent', stoppable: false },
      { id: 'office_recalculate', kind: 'tool', stop: 'restrict', state: 'absent', stoppable: false },
      { id: 'present', kind: 'tool', stop: 'row', state: 'enabled', stoppable: false, reason: 'pending-evidence' }
    ]
  } });
  cols = columns(ready, 'dsh-async', '{}', zh);
  assert.ok(rowTexts(cols.plugin).join('').includes(zh['token.item.workflow-ptc.label'])
    && rowTexts(cols.tool).join('').includes(zh['token.item.schedule_view.label']),
    '目录就绪：两栏列出服务端下发的候选');
  const readyText = JSON.stringify(cols.region);
  const unexpected = [zh['token.state.readFailed'], zh['token.state.empty']]
    .filter((line) => readyText.includes(line));
  assert.deepEqual(unexpected, [], '目录就绪时不出现目录不可用的说明行');

  ownForeign.detach();
  gone.detach();
  otherForeign.detach();
  ready.detach();
});
