/**
 * Token 停用核心与私有装配单测（需求 §3.6.2，设计 §1/§2；TOKEN-STOP-01）。
 *
 * 离线部分（lib/token-stop.js 纯函数面）：树克隆保真、行寻径、覆盖合成
 * （行级 disabled＋级联移除＋代内标记行）、目录合成矩阵、模块级状态面。
 * 有界部分（_host-hooks 宿主链）：lib/preset-assembly.js 装配生命周期（伪
 * registry：重复 ID 抛错、disposer FIFO、确认读取、失败恢复、卸载注销）、
 * lib/token-marker.js 代内登记与 agent/created 首挂、lib/host.js
 * TokenStopStateService 只读投影。
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  MARKER_MODULE, MARKER_ROW_ID, STOP_CATALOG,
  applyDeny, clearRegistered, clearRestrictFailure, cloneTree, findRow, flattenRows, matchInventoryRow, rowMatchesRef,
  readRestrictFailures, recordRestrictFailure, refKey, parsePresetContent, synthesizeDefinition,
  synthesizeCatalog, recordApplication, readApplications, onApplicationsChanged,
  recordBaseline, readBaseline, recordRegistered, ownedPresetIds, resetTokenStopState, forgetBaseline,
  markWithdrawing, readRegistered, readRegistryStamps,
  markerRegistry, residentGenerationEvidence, restrictLedger, stableDigest,
  recordCandidate, readCandidate, recordTrialCredential, readTrialCredential,
  setTrialSigningKeyForTests, signTrialCredential, trialCredentialVerdict,
  notifyRestrictLedgerChanged
} from '../lib/token-stop.js';

// ─── 离线：基线小装置（dsh-async 补丁关键行的最小同构树）────────────────
function miniBaseline() {
  return {
    id: 'dsh-async',
    name: '异步工作模式',
    description: 'd',
    order: 5,
    plugins: [
      { id: 'time-context', name: '@deepseek-ai/dsh-time-context' },
      { id: 'tool-schedule', name: '@deepseek-ai/dsh-tool-schedule' },
      // async-agent 在顶层：真实两补丁的 async-agent 行与 async-run／async-wait
      // 并列，不在 delegation 组（AFFECTED_ROW 锚同形）。
      { id: 'async-agent', name: 'dsh-async-tools', config: { toolName: 'async_agent' } },
      {
        id: 'delegation', name: 'cordis:group', group: true,
        isolate: { workflowEngine: true },
        config: [
          { id: 'tool-subagent-control', name: '@deepseek-ai/dsh-tool-subagent-control' },
          {
            id: 'tool-subagent', name: '@deepseek-ai/dsh-tool-subagent', disabled: true,
            config: { provider: 'spawn', toolName: 'subagent' }
          },
          { id: 'workflow-ptc', name: '@deepseek-ai/dsh-workflow-ptc', config: { provider: 'spawn' } },
          { id: 'tool-workflow', name: '@deepseek-ai/dsh-tool-workflow', disabled: true },
          { id: 'async-workflow', name: 'dsh-async-tools', config: { toolName: 'async_workflow' } },
          { id: 'async-wait', name: 'dsh-async-tools', config: { toolName: 'async_wait' } }
        ]
      },
      {
        id: 'tool-office', name: '@deepseek-ai/dsh-tool-office',
        disabled: { __jsExpr: '(() => false)()' }
      },
      { id: 'present', name: '@deepseek-ai/dsh-tool-present' }
    ]
  };
}

const REF = {
  workflowPtc: { path: ['delegation', 'workflow-ptc'], module: '@deepseek-ai/dsh-workflow-ptc' },
  asyncWorkflow: {
    path: ['delegation', 'async-workflow'], module: 'dsh-async-tools', tool: 'async_workflow'
  },
  toolSchedule: { path: ['tool-schedule'], module: '@deepseek-ai/dsh-tool-schedule' },
  timeContext: { path: ['time-context'], module: '@deepseek-ai/dsh-time-context' },
  toolOffice: { path: ['tool-office'], module: '@deepseek-ai/dsh-tool-office' },
  present: { path: ['present'], module: '@deepseek-ai/dsh-tool-present' },
  scheduleView: {
    path: ['tool-schedule'], module: '@deepseek-ai/dsh-tool-schedule', tool: 'schedule_view'
  },
  officeConvert: { path: ['tool-office'], module: '@deepseek-ai/dsh-tool-office', tool: 'office_convert' }
};

function markerOf(attempt, revision = 1) {
  return { attempt, presetId: 'dsh-async', savedRevision: revision };
}

test('T1：克隆保真——普通数据结构化克隆、函数引用透传、!!js 包装保形、异形拒绝', () => {
  const fn = () => 1;
  const tree = { a: [1, 'x', null], b: { c: true }, f: fn, e: { __jsExpr: 'false' } };
  const cloned = cloneTree(tree, 't');
  assert.equal(cloned.ok, true);
  assert.deepEqual(cloned.value.a, [1, 'x', null]);
  assert.deepEqual(cloned.value.b, { c: true });
  assert.equal(cloned.value.f, fn, '函数按引用透传（身份不变）');
  assert.deepEqual(cloned.value.e, { __jsExpr: 'false' }, '!!js 包装按普通对象保形克隆');
  assert.notEqual(cloned.value.b, tree.b, '普通对象是克隆不是同一引用');
  assert.equal(cloneTree(new Date(), 't').ok, false, 'Date 判不保真拒绝');
  assert.equal(cloneTree(Symbol('x'), 't').ok, false, 'Symbol 判不保真拒绝');
  const cyclic = { self: null };
  cyclic.self = cyclic;
  assert.equal(cloneTree(cyclic, 't').ok, false, '环经深度上限拒绝');
});

test('T2：行寻径——组路径下钻、ToolRef 消歧（toolName 优先）、宿主行无 toolName', () => {
  const rows = miniBaseline().plugins;
  assert.equal(findRow(rows, REF.workflowPtc)?.id, 'workflow-ptc', '组内行按 [组,行] 路径命中');
  assert.equal(findRow(rows, REF.toolSchedule)?.id, 'tool-schedule', '顶层行按单段路径命中');
  const asyncAgent = findRow(rows, { path: ['async-agent'], module: 'dsh-async-tools', tool: 'async_agent' });
  assert.equal(asyncAgent?.config?.toolName, 'async_agent', '顶层 async-agent 行命中（真实补丁形态）');
  const asyncWait = findRow(rows, {
    path: ['delegation', 'async-wait'], module: 'dsh-async-tools', tool: 'async_wait'
  });
  assert.equal(asyncWait?.config?.toolName, 'async_wait', '同模块多行按 toolName 消歧');
  const scheduleViewRow = findRow(rows, REF.scheduleView);
  assert.equal(scheduleViewRow?.id, 'tool-schedule', '宿主行无 toolName：tool 只是 restrict 目标名，不判别行');
  assert.equal(findRow(rows, { path: ['nope'], module: 'x' }), undefined, '未命中返回 undefined');
  assert.equal(findRow(rows, { path: ['delegation', 'tool-subagent'], module: '@deepseek-ai/dsh-tool-subagent', tool: 'subagent_codex' })?.config?.provider, 'spawn', 'ToolRef 指到 toolName 不同的行时按 toolName 偏好不误指（回退首行则条目状态侧判缺席）');
});

test('T3：覆盖合成——已证候选执行＋级联移除＋标记行；未执行面逐类跳过并保留', () => {
  const baseline = miniBaseline();
  const result = synthesizeDefinition(baseline, {
    disabledPlugins: [REF.workflowPtc],
    disabledTools: [REF.scheduleView]
  }, markerOf('e1:1'));
  assert.equal(result.ok, true);
  const wf = findRow(result.definition.plugins, REF.workflowPtc);
  assert.equal(wf.disabled, true, '插件行覆盖为 disabled:true（覆盖原生启用）');
  assert.equal(findRow(result.definition.plugins, REF.asyncWorkflow), undefined,
    '级联移除 async-workflow 行（编排入口随引擎关闭）');
  assert.deepEqual(result.denyTools, ['schedule_view'], '单工具停用进 denyTools（restrict 路线不改树）');
  const markerRow = result.definition.plugins[result.definition.plugins.length - 1];
  assert.equal(markerRow.id, MARKER_ROW_ID);
  assert.equal(markerRow.name, MARKER_MODULE);
  assert.deepEqual(markerRow.config.denyTools, ['schedule_view']);
  assert.equal(markerRow.config.attempt, 'e1:1');
  // 基线不动（原始树引用上 workflow-ptc 仍启用、async-workflow 仍在）。
  assert.equal(baseline.plugins[3].config.find((row) => row.id === 'workflow-ptc').disabled, undefined);
  assert.notEqual(findRow(baseline.plugins, REF.asyncWorkflow), undefined, '基线树未被改写');
  // 顺序与非目标行保真：除目标行/级联行/追加标记外逐行同值。
  assert.equal(result.definition.plugins[0].id, 'time-context');
  assert.equal(result.definition.plugins[1].id, 'tool-schedule');
  assert.equal(result.definition.plugins[3].isolate.workflowEngine, baseline.plugins[3].isolate.workflowEngine,
    '组的 isolate 按值保真（普通对象结构化克隆，见 T1 保真判据）');

  // 未命中树内行（目标暂缺）跳过并如实报告；其余目标照常应用——候选在表、
  // 行不在树（去掉 tool-office 行的基线上停 office_convert）。
  const trimmed = miniBaseline();
  trimmed.plugins = trimmed.plugins.filter((row) => row.id !== 'tool-office');
  const partial = synthesizeDefinition(trimmed, {
    disabledTools: [REF.officeConvert], disabledPlugins: [REF.toolSchedule]
  }, markerOf('e1:2'));
  assert.equal(partial.ok, true, '目标暂缺跳过、不阻断整次合成');
  assert.equal(partial.unmatched.length, 1);
  assert.equal(partial.unmatched[0].tool, 'office_convert');
  assert.equal(findRow(partial.definition.plugins, REF.toolSchedule).disabled, true, '其余目标照常应用');

  // 越界执行面：四类不执行但保留——逐类给出原因。
  const guarded = synthesizeDefinition(baseline, {
    disabledPlugins: [
      { path: ['delegation', 'workflow-ptc'], module: 'NOT-THE-MODULE' },
      REF.present,
      { path: ['zzz'], module: 'x' }
    ],
    disabledTools: [
      { path: ['tool-schedule'], module: '@deepseek-ai/dsh-tool-schedule', tool: 'NOT_A_TOOL' }
    ]
  }, markerOf('e1:3'));
  assert.equal(guarded.ok, true);
  assert.equal(guarded.applied.length, 0, '无已证候选 ⇒ 树零改动（原生树原样）');
  assert.equal(guarded.denyTools.length, 0);
  const unknownRefs = guarded.skipped.filter((entry) => entry.reason === 'unknown-ref');
  assert.deepEqual(unknownRefs.map((entry) => entry.ref.module ?? entry.ref.tool),
    ['NOT-THE-MODULE', 'x', '@deepseek-ai/dsh-tool-schedule'],
    '三个形态漂移 ref（模块改字、路径不存在、工具名不在表）都判 unknown-ref 不执行');
  const pendingRef = guarded.skipped.find((entry) => entry.reason === 'pending-evidence');
  assert.equal(pendingRef.ref.module, '@deepseek-ai/dsh-tool-present',
    'present 取证前不执行（缺口呈现，选择保留在 wire）');

  // 确证未供应：subagent 两项合成面明确拒绝，不混报 unknown-ref。
  const notSupplied = synthesizeDefinition(miniBaseline(), {
    disabledTools: [
      { path: ['delegation', 'tool-subagent'], module: '@deepseek-ai/dsh-tool-subagent', tool: 'subagent_codex' },
      { path: ['delegation', 'tool-subagent'], module: '@deepseek-ai/dsh-tool-subagent', tool: 'subagent_claude_code' }
    ]
  }, markerOf('e1:4'));
  assert.equal(notSupplied.ok, true);
  assert.equal(notSupplied.applied.length, 0);
  assert.equal(notSupplied.skipped.filter((entry) => entry.reason === 'not-supplied').length, 2,
    'subagent 两项＝not-supplied（不按 unknown-ref 混报）');

  // 父插件行为条件表达式（rc.1 Office 形态——基线 tool-office 行即 `!!js` 包装）：
  // 工具条目按 parent-conditional 跳过，不向不在树上的行挂 restrict。
  const conditionalResult = synthesizeDefinition(miniBaseline(), {
    disabledTools: [REF.officeConvert]
  }, markerOf('e1:5'));
  assert.equal(conditionalResult.ok, true);
  assert.equal(conditionalResult.denyTools.length, 0, '条件父不挂 deny');
  assert.equal(conditionalResult.skipped[0]?.reason, 'parent-conditional');

  // 同名末段行不互认：另一组下同 id 同模块的行不被
  // delegation 路径的 ref 命中——findRow 按全路径下钻。
  const duplicated = miniBaseline();
  duplicated.plugins = [...duplicated.plugins, {
    group: true, id: 'extra', name: 'extra-group',
    config: [{ id: 'workflow-ptc', name: REF.workflowPtc.module, config: {} }]
  }];
  const dupResult = synthesizeDefinition(duplicated, {
    disabledPlugins: [REF.workflowPtc]
  }, markerOf('e1:6'));
  assert.equal(dupResult.ok, true);
  assert.equal(dupResult.applied.length, 2, '只应用 delegation 组内那一行（行覆盖＋级联移除各计一条）');
  const extraRow = dupResult.definition.plugins.find((row) => row?.group === true && row.id === 'extra')
    .config[0];
  assert.equal(extraRow.disabled, undefined, '同名异组行不被覆盖（路径全等才命中）');

  // 宿主原已禁用的行不作可关闭项（需求:421）——工具行随父插件停用时跳过
  // restrict（父停用已覆盖；未知名的 restrict 会被宿主整批拒绝）。
  const nativeOffBaseline = miniBaseline();
  findRow(nativeOffBaseline.plugins, REF.toolSchedule).disabled = true;
  const nativeOff = synthesizeDefinition(nativeOffBaseline, {
    disabledPlugins: [REF.toolSchedule]
  }, markerOf('e1:4'));
  assert.equal(nativeOff.skipped[0].reason, 'native-off', '基线原生禁用 ⇒ 不作可关闭项（跳过不执行）');
  const bothStops = synthesizeDefinition(baseline, {
    disabledPlugins: [REF.toolSchedule],
    disabledTools: [REF.scheduleView]
  }, markerOf('e1:5'));
  const bothReasons = bothStops.skipped.map((entry) => entry.reason);
  assert.deepEqual(bothReasons, ['parent-stopped'], '同批停用父插件与子工具 ⇒ 子工具按 parent-stopped 跳过 deny');
  assert.deepEqual(bothStops.denyTools, [], '父停用已覆盖 ⇒ denyTools 空（不给宿主未知名）');
  assert.equal(findRow(bothStops.definition.plugins, REF.toolSchedule).disabled, true, '父插件行照常停用');
});

test('T3b：合成拒绝面——相对行名（来源歧义）、基线已带标记行、无 plugins', () => {
  const bad = miniBaseline();
  bad.plugins = [...bad.plugins, { id: 'rel', name: './relative-row' }];
  const rejected = synthesizeDefinition(bad, {}, markerOf('x'));
  assert.equal(rejected.ok, false);
  assert.match(rejected.problem, /relative or empty row name/);
  const withMarker = miniBaseline();
  withMarker.plugins = [...withMarker.plugins, { id: MARKER_ROW_ID, name: MARKER_MODULE, config: {} }];
  assert.equal(synthesizeDefinition(withMarker, {}, markerOf('x')).ok, false, '标记行身份冲突拒绝');
  assert.equal(synthesizeDefinition({ id: 'p' }, {}, markerOf('x')).ok, false, '无 plugins 清单拒绝');
  // 撤销（取消勾选）＝从基线重克隆：原生 disabled 原样、级联行回归。
  const baseline = miniBaseline();
  const reverted = synthesizeDefinition(baseline, {}, markerOf('e1:3'));
  assert.equal(findRow(reverted.definition.plugins, REF.workflowPtc).disabled, undefined,
    '撤销后原生启用恢复');
  assert.notEqual(findRow(reverted.definition.plugins, REF.asyncWorkflow), undefined,
    '撤销后级联行回归');
  assert.equal(findRow(reverted.definition.plugins, {
    path: ['delegation', 'tool-workflow'], module: '@deepseek-ai/dsh-tool-workflow'
  }).disabled, true, '非目标的原生禁用行保持禁用（不被本功能碰）');
});

test('T3c：readDocument content 解析——真实契约 {agentPreset: id, content: YAML}', () => {
  const markerYaml = [
    "- name: '@deepseek-ai/dsh-tool-schedule'",
    `- id: ${MARKER_ROW_ID}`,
    `  name: '${MARKER_MODULE}'`,
    '  config:',
    "    attempt: '7:init'",
    "    presetId: 'dsh-async'",
    '    savedRevision: 0',
    '    denyTools: []'
  ].join('\n');
  const parsed = parsePresetContent(markerYaml);
  assert.equal(parsed.readable, true, '纯标量标记行可读');
  assert.deepEqual(parsed.marker.config,
    { attempt: '7:init', presetId: 'dsh-async', savedRevision: 0, denyTools: [] });
  assert.deepEqual(parsed.marker.extraKeys, []);
  // 流式 deny 名单／块式标量序列。
  const flowYaml = markerYaml.replace('denyTools: []', 'denyTools: [schedule_view, office_convert]');
  assert.deepEqual(parsePresetContent(flowYaml).marker.config.denyTools,
    ['schedule_view', 'office_convert'], '流式序列逐项解析');
  const blockYaml = markerYaml.replace('denyTools: []', 'denyTools:\n    - schedule_view');
  assert.deepEqual(parsePresetContent(blockYaml).marker.config.denyTools,
    ['schedule_view'], '块式标量序列逐项解析');
  // 未命中标记行／首键在 dash 行的真实 dump 形态／非法 content／未知键。
  assert.equal(parsePresetContent("- name: '@deepseek-ai/dsh-time-context'").marker, null,
    '无标记行 ⇒ marker null（readable 仍真）');
  const unquoted = markerYaml.replace("'7:init'", '7:init').replace("'dsh-async'", 'dsh-async');
  assert.equal(parsePresetContent(unquoted).marker.config.attempt, '7:init',
    '无引号纯标量同值（js-yaml 对该类值不加引号）');
  assert.equal(parsePresetContent(undefined).readable, false, '非字符串 content ⇒ 不可读（不猜）');
  const mapItemYaml = markerYaml.replace('denyTools: []', 'denyTools:\n    - { name: schedule_view }');
  assert.equal(parsePresetContent(mapItemYaml).marker.config.denyTools, null,
    '块式序列混映射项 ⇒ 该键不可辨（null——调用方降级，不猜）');
  const jsTagYaml = markerYaml.replace("    attempt: '7:init'", '    attempt: !!js/function "function () {}"');
  assert.equal(parsePresetContent(jsTagYaml).marker.config.attempt, null,
    '!!js 标签值 ⇒ 不可辨（null）');
  const extraYaml = markerYaml.replace('    denyTools: []', '    denyTools: []\n    note: x');
  assert.deepEqual(parsePresetContent(extraYaml).marker.extraKeys, ['note'],
    'config 未知键列为 extraKeys（装载验证按整体相等定论）');
});

test('T4：目录合成矩阵——运行证据取组合清单＋本功能声明；native-off/absent/unknown/present 缺口', () => {
  const baselineRows = flattenRows(miniBaseline().plugins);
  const inventory = [
    //本包自有行（async-workflow／async-agent）也在组合清单里——联动/
    // 保留入口的供应按「基线声明 ∧ 清单行在场且未关」核对。
    { entryId: 'delegation:async-workflow', moduleName: 'dsh-async-tools', enabled: true },
    { entryId: 'async-agent', moduleName: 'dsh-async-tools', enabled: true },
    { entryId: 'delegation:workflow-ptc', moduleName: '@deepseek-ai/dsh-workflow-ptc', enabled: true },
    { entryId: 'tool-schedule', moduleName: '@deepseek-ai/dsh-tool-schedule', enabled: true },
    { entryId: 'time-context', moduleName: '@deepseek-ai/dsh-time-context', enabled: true },
    { entryId: 'tool-office', moduleName: '@deepseek-ai/dsh-tool-office', enabled: true },
    { entryId: 'present', moduleName: '@deepseek-ai/dsh-tool-present', enabled: true },
    { entryId: 'delegation:tool-subagent', moduleName: '@deepseek-ai/dsh-tool-subagent', enabled: false }
  ];
  const byId = (items) => Object.fromEntries(items.map((item) => [item.id, item]));
  // 已注册代＝基线（无覆盖）⇒ 全部按供应态呈现（②：不用草稿推「已停」）。
  const states = byId(synthesizeCatalog({
    baselineRows, inventoryRows: inventory, registeredRows: baselineRows, registeredDenyTools: []
  }).items);
  assert.equal(states['workflow-ptc'].state, 'enabled');
  assert.equal(states['workflow-ptc'].stoppable, true);
  assert.equal(states['subagent_codex'].state, 'absent', '确证未供应（provider 形态不证明后端身份）⇒ 缺席（不误报 native-off）');
  assert.equal(states.present.stoppable, false, 'present 取证前不可独立停用（缺口呈现）');
  assert.equal(states.present.state, 'enabled');
  assert.equal(states.present.kind, 'tool', 'present 按需求 :434 属工具列（缺口在工具列呈现）');
  assert.deepEqual(states['tool-office'].affects, [
    { id: 'office_render', supplied: true },
    { id: 'office_convert', supplied: true },
    { id: 'office_recalculate', supplied: true }
  ], '联动入口随条目携带并按基线行核对实际供应（需求 :1289）');
  assert.deepEqual(states['workflow-ptc'].affects, [{ id: 'async_workflow', supplied: true }],
    '联动入口不在候选表（async_workflow）也按基线行核对供应——不查候选目录');
  assert.deepEqual(states['workflow-ptc'].retained, [
    { id: 'async_agent', supplied: true }], '保留说明所需入口按基线行核对供应');
  // 基线缺行 ⇒ 未供应：联动与保留说明不列缺席入口。
  const trimmedRows = baselineRows.filter((row) => row.path.join('/') !== 'delegation/async-workflow');
  const trimmed = byId(synthesizeCatalog({
    baselineRows: trimmedRows, inventoryRows: inventory, registeredRows: trimmedRows, registeredDenyTools: []
  }).items);
  assert.equal(trimmed['workflow-ptc'].affects[0].supplied, false, 'async_workflow 行缺席 ⇒ 未供应');

  // 草稿选择**不再**驱动 stopped：已注册代仍是基线 ⇒ 按供应态。
  const draftOnly = byId(synthesizeCatalog({
    baselineRows, inventoryRows: inventory, registeredRows: baselineRows, registeredDenyTools: []
  }).items);
  assert.equal(draftOnly['workflow-ptc'].state, 'enabled', '目录不读草稿（不按选择推「已停」）');

  // 注册镜像单独不冒充运行证据：只有本功能声明过停用、清单
  // 仍报启用 ⇒ 不是 stopped（照常 enabled）。
  const registeredStopped = flattenRows(synthesizeDefinition(miniBaseline(), {
    disabledPlugins: [REF.workflowPtc]
  }, markerOf('e2:1')).definition.plugins);
  const mirrorOnly = byId(synthesizeCatalog({
    baselineRows, inventoryRows: inventory, registeredRows: registeredStopped, registeredDenyTools: []
  }).items);
  assert.equal(mirrorOnly['workflow-ptc'].state, 'enabled', '注册镜像≠运行证据：清单报启用就不称已停');

  // 清单确关＋本功能声明过该停用 ⇒ stopped 且可撤销（需求:421）。
  const stoppedInventory = inventory.map((row) => (row.entryId === 'delegation:workflow-ptc'
    ? { ...row, enabled: false } : row));
  const stopped = byId(synthesizeCatalog({
    baselineRows, inventoryRows: stoppedInventory, registeredRows: registeredStopped, registeredDenyTools: []
  }).items);
  assert.equal(stopped['workflow-ptc'].state, 'stopped', '清单报关＋本功能声明 ⇒ stopped');
  assert.equal(stopped['workflow-ptc'].stoppable, true, '已停条目仍可撤销（需求 :421）');
  assert.deepEqual(stopped['workflow-ptc'].affects, [{ id: 'async_workflow', supplied: true }],
    '停用态下联动入口随条目下发');
  // 清单报关但本功能没声明过（组级禁用等）⇒ 归因不明，不冒领。
  const unattributed = byId(synthesizeCatalog({
    baselineRows, inventoryRows: stoppedInventory, registeredRows: baselineRows, registeredDenyTools: []
  }).items);
  assert.equal(unattributed['workflow-ptc'].state, 'unknown');
  assert.equal(unattributed['workflow-ptc'].reason, 'disabled-unattributed');

  // 父插件停用的**注册镜像单独推不出 parent-disabled**（登记是
  // 意图不是运行证据）：清单仍报启用 ⇒ 子工具按自身证据呈现（enabled）。
  const registeredParent = flattenRows(synthesizeDefinition(miniBaseline(), {
    disabledPlugins: [REF.toolSchedule]
  }, markerOf('e2:2')).definition.plugins);
  const parent = byId(synthesizeCatalog({
    baselineRows, inventoryRows: inventory, registeredRows: registeredParent, registeredDenyTools: []
  }).items);
  assert.equal(parent['schedule_view'].state, 'enabled', '父插件停用只在注册镜像 ⇒ 清单证据优先，不冒称父停用');
  assert.equal(parent['schedule_view'].stoppable, true);

  // restrict 条目：deny 只在代内登记、尚无 Agent 实际挂上 ⇒ scheduled（登记≠已停），
  // 仍可撤销；已对 Agent 实际挂上 ⇒ 仅**整组 confirmed** 才 stopped（
  // 只有会话证据时 scheduled＋reason 保留——client 按 reason 分流，不冒工具撤除）。
  const registeredDeny = flattenRows(synthesizeDefinition(miniBaseline(), {
    disabledTools: [REF.scheduleView]
  }, markerOf('e2:3')).definition.plugins);
  const denied = byId(synthesizeCatalog({
    baselineRows, inventoryRows: inventory, registeredRows: registeredDeny, registeredDenyTools: ['schedule_view']
  }).items);
  assert.equal(denied['schedule_view'].state, 'scheduled', 'deny 只登记未挂上 ⇒ 不冒称已停');
  assert.equal(denied['schedule_view'].stoppable, true, '已登记待应用的条目仍可撤销（需求 :421）');
  const appliedDeny = byId(synthesizeCatalog({
    baselineRows, inventoryRows: inventory, registeredRows: registeredDeny,
    registeredDenyTools: ['schedule_view'], appliedDenyTools: ['schedule_view']
  }).items);
  assert.equal(appliedDeny['schedule_view'].state, 'scheduled',
    'deny 已实际挂上但应用未整组 confirmed ⇒ 仍 scheduled（只有会话级证据）');
  assert.equal(appliedDeny['schedule_view'].reason, 'session-restriction-applied',
    '会话级证据 reason 保留（局部事实可见）');
  const appliedConfirmed = byId(synthesizeCatalog({
    baselineRows, inventoryRows: inventory, registeredRows: registeredDeny,
    registeredDenyTools: ['schedule_view'], appliedDenyTools: ['schedule_view'], wholeGroupConfirmed: true
  }).items);
  assert.equal(appliedConfirmed['schedule_view'].state, 'stopped',
    '整组 confirmed 且 deny 已实际挂上 ⇒ stopped');
  // 父插件行在清单里已关 ⇒ 子工具条目 parent-disabled（不看 deny 登记）。
  const parentOffInventory = inventory.map((row) => (row.entryId === 'tool-schedule'
    ? { ...row, enabled: false } : row));
  const parentOff = byId(synthesizeCatalog({
    baselineRows, inventoryRows: parentOffInventory, registeredRows: registeredDeny,
    registeredDenyTools: ['schedule_view'], appliedDenyTools: ['schedule_view']
  }).items);
  assert.equal(parentOff['schedule_view'].state, 'parent-disabled', '父插件行已关优先于 deny 证据');

  // 清单缺席（读取失败）⇒ unknown；absent/notSupplied 条目仍如实。
  const unknownRows = byId(synthesizeCatalog({
    baselineRows, inventoryRows: null, registeredRows: baselineRows, registeredDenyTools: []
  }).items);
  assert.equal(unknownRows['tool-office'].state, 'unknown', '清单不可读 ⇒ unknown（不冒充）');
  assert.equal(unknownRows['subagent_codex'].state, 'absent');

  // 清单缺席时 deny 名单不称 stopped：deny 只是登记输入，
  // 无从证明 restrict 实际生效 ⇒ 降级 unknown＋原因。
  const unknownDeny = byId(synthesizeCatalog({
    baselineRows, inventoryRows: null, registeredRows: registeredDeny,
    registeredDenyTools: ['schedule_view'], appliedDenyTools: ['schedule_view']
  }).items);
  assert.equal(unknownDeny['schedule_view'].state, 'unknown', '清单缺席 ⇒ deny 路线降级 unknown');
  assert.equal(unknownDeny['schedule_view'].reason, 'inventory-unavailable');

  // 同名异组行不互认：extra 组里的 workflow-ptc 行不因
  // delegation 组同 id 同模块而被当作注册证据（全路径比对）。
  const dupBaseline = [...baselineRows,
    { path: ['extra', 'workflow-ptc'], module: REF.workflowPtc.module, disabled: undefined }];
  const dupCatalog = byId(synthesizeCatalog({
    baselineRows: dupBaseline, inventoryRows: inventory,
    registeredRows: [], registeredDenyTools: []
  }).items);
  assert.equal(dupCatalog['workflow-ptc'].state, 'enabled',
    '注册代缺席 ⇒ 按基线与清单供应态呈现（不因同名异组行存在而异常）');
  const dupStopped = byId(synthesizeCatalog({
    baselineRows: dupBaseline, inventoryRows: inventory,
    registeredRows: [{ path: ['extra', 'workflow-ptc'], module: REF.workflowPtc.module, disabled: true }],
    registeredDenyTools: []
  }).items);
  assert.equal(dupStopped['workflow-ptc'].state, 'enabled',
    'extra 组的同名行被停也不误标 delegation 组条目为 stopped');
  const base = synthesizeCatalog({ baselineRows: [], inventoryRows: [], registeredRows: [], registeredDenyTools: [] });
  assert.equal(base.items.every((item) => item.state === 'absent'), true, '无基线 ⇒ 全部缺席（他预设形态）');
});

test('T5：模块级状态面——登记/读取/订阅/复位＋逐条 deny＋按代失败＋Agent 代驻留', () => {
  resetTokenStopState();
  recordBaseline('dsh-async', miniBaseline());
  assert.deepEqual(ownedPresetIds(), ['dsh-async']);
  assert.equal(readBaseline('dsh-async').rows.length > 0, true, '基线行随登记扁平化');
  let notified = 0;
  const off = onApplicationsChanged(() => { notified += 1; });
  recordApplication('dsh-async', { status: 'confirmed', savedRevision: 2, appliedRevision: 2 });
  assert.equal(notified, 1);
  assert.equal(readApplications()['dsh-async'].status, 'confirmed');
  off();
  recordApplication('dsh-async', { status: 'failed', savedRevision: 3 });
  assert.equal(notified, 1, '注销后不再通知');

  // applyDeny：整批成功 ⇒ 全量 applied；整批被拒退化为逐条，
  // 独立合法项不因邻居被牵连；逐条也失败的条目进 failed。
  const rejectNames = new Set(['bogus_tool']);
  const restrictProbe = (calls) => (deny) => {
    calls.push([...deny]);
    if (deny.some((name) => rejectNames.has(name))) throw new Error('unknown tool');
    return () => {};
  };
  let calls = [];
  let outcome = applyDeny(['schedule_view'], restrictProbe(calls));
  assert.deepEqual(outcome.applied, ['schedule_view']);
  assert.deepEqual(outcome.failed, []);
  assert.deepEqual(calls, [['schedule_view']], '单名整批一次成功');
  calls = [];
  outcome = applyDeny(['schedule_view', 'bogus_tool', 'office_convert'], restrictProbe(calls));
  assert.deepEqual(outcome.applied, ['schedule_view', 'office_convert'], '退化逐条后合法项全挂');
  assert.deepEqual(outcome.failed, ['bogus_tool'], '未知名只牵连自己');
  assert.match(String(outcome.error), /unknown tool/);
  calls = [];
  outcome = applyDeny([], restrictProbe(calls));
  assert.deepEqual(outcome.applied, [], '空名单零调用');
  assert.deepEqual(calls, []);

  // restrict 失败按代登记：attempt 随记录；clearRestrictFailure
  // 带 attempt 只清该代，旧代迟到失败不清新代登记。登记按「预设×代」
  // 分桶（数组）——同代重写聚合并集、旧代迟到写入另立桶不覆盖当前代。
  recordRestrictFailure('dsh-async', 'g9', ['schedule_view'], 'restrict unavailable');
  assert.deepEqual(readRestrictFailures()['dsh-async'],
    [{ attempt: 'g9', tools: ['schedule_view'], diagnostic: 'restrict unavailable', at: readRestrictFailures()['dsh-async'][0].at }]);
  recordRestrictFailure('dsh-async', 'g9', ['bogus_tool'], 'second partial failure');
  assert.deepEqual(readRestrictFailures()['dsh-async'][0].tools, ['bogus_tool', 'schedule_view'],
    '同代另一 Agent 的部分失败写入聚合并集（不整条覆盖）');
  recordRestrictFailure('dsh-async', 'g8', ['office_convert'], 'late old generation');
  assert.equal(readRestrictFailures()['dsh-async'].length, 2, '旧代迟到写入另立桶（不覆盖当前代桶）');
  assert.deepEqual(readRestrictFailures()['dsh-async'][0].tools, ['bogus_tool', 'schedule_view'],
    '当前代桶不受旧代写入影响');
  clearRestrictFailure('dsh-async', 'g7');
  assert.equal(readRestrictFailures()['dsh-async'].length, 2, '清不存在的代不动任何桶');
  clearRestrictFailure('dsh-async', 'g8');
  assert.equal(readRestrictFailures()['dsh-async'].length, 1, '只清旧代桶');
  clearRestrictFailure('dsh-async', 'g9');
  assert.equal(readRestrictFailures()['dsh-async'], undefined);
  recordRestrictFailure('dsh-async', 'g9', ['schedule_view'], 'x');
  clearRestrictFailure('dsh-async');
  assert.equal(readRestrictFailures()['dsh-async'], undefined, '缺省清全部');

  // 驻留代取证按 Agent 代身份：仅有标记（无 Agent 持有）不算
  // 驻留；restrict 登记表活条目持旧 attempt 才算；他预设的登记条目不算。
  recordRegistered('dsh-async', {
    rows: flattenRows(miniBaseline().plugins), denyTools: [], attempt: 'g10'
  });
  markerRegistry.set('gen:old', { presetId: 'dsh-async', attempt: 'g9', denyTools: [] });
  assert.equal(residentGenerationEvidence('dsh-async').residentOld, false,
    '标记行在场但无 Agent 持有 ⇒ 不冒称驻留旧代');
  const agentA = { id: 'agent-a' };
  const agentB = { id: 'agent-b' };
  restrictLedger.set(agentA, { presetId: 'dsh-async', attempt: 'g9', dispose: () => {} });
  restrictLedger.set(agentB, { presetId: 'dsh-async-create', attempt: 'g9', dispose: () => {} });
  const evidence = residentGenerationEvidence('dsh-async');
  assert.equal(evidence.residentOld, true, '活 Agent 持旧代限制 ⇒ 驻留证据为真');
  assert.deepEqual(evidence.oldAttempts, ['g9']);
  assert.equal(evidence.currentAttempt, 'g10');
  restrictLedger.delete(agentA);
  assert.equal(residentGenerationEvidence('dsh-async').residentOld, false, 'restrict 登记表条目回收 ⇒ 证据随 Agent 消失');

  resetTokenStopState();
  assert.deepEqual(readApplications(), {});
  assert.deepEqual(ownedPresetIds(), []);
});

// ─── 有界（宿主链）：装配生命周期 / 代内标记 / 状态 RPC ─────────────────
import { hostTestByProbe, loadOfflineSafe } from './_host-gate.mjs';

/**
 * 宿主半边用例标题（单一来源）：在场时按此注册真用例，缺席时按同一标题登记
 * 统一理由的 skip。`hostTestFor` 返回的包装函数恒为函数，模块顶层无法据它区分
 * 在场/缺席；而宿主 import 在离线形态会于文件求值期抛 `ERR_MODULE_NOT_FOUND`
 * （ci.yml offline 作业会整文件崩成 uncaughtException，而不是自跳过）。
 * 探测统一走 `loadOfflineSafe`（唯一缺席判据），缺席时 pass + skip 仍等于在线总数。
 */
const HOST_TEST_TITLES = [
  'T6：装配生命周期——装载一次注册基线＋标记（0/[]）→分阶段求值（缺凭证＝未确认缺口）→卸载注销（设计 :988）',
  'T6b：失败族——注册抛错 failed／服务缺席 unconfirmed／观察超时迟到接管／迟到应答就地释放',
  'T6c：卸载先行护栏——设置通知在卸载后出队 ⇒ 不写状态、不注册',
  'T6d：启动基线——装载时已有保存选择 ⇒ 基线确认后按分阶段协议求值（初始修订 1、缺凭证＝未确认缺口）；无关广播与空↔纪律切换不伪增',
  'T6e：分阶段应用——凭证核对（不可信/失效/未过）→决定检查（缺省已裁定 resolved-accept）→正式切换→确认（deny 代须该代实际 Agent 运行证据）；失败恢复、恢复失败与超时不恢复（设计 :988/:1994/:1999）',
  'T6f：冷启动另一装载顺序——本行先装载、快照后到 ⇒ 退避窗口内重读后按已存选择求值；首播提交生效恰一次完整求值（修前红＝提交生效事件触发＋退避 tick 双排 ⇒ 两次）',
  'T6f-b（TOKEN-STOP-COLD-SEED-022）：退避窗口耗尽后首播才提交生效 ⇒ 提交生效事件本身排队重求值（不等下一次设置变更）；同摘要提交生效零触发；恰一次完整求值',
  'T7：代内标记行——真实 createScope 登记、首挂逐条 deny（整批被拒退化）、失败按代入账、restrict 登记表随世代回收',
  'T8：状态 RPC——实际文档驱动＋Agent 代驻留＋按代 restrict 失败＋清单缺席降级＋外预设区分',
  'T8-b：两预设真实基线声明行×两清单形态——async_agent 顶层锚与 async_workflow delegation 锚 supplied:true、workflow-ptc enabled'
];
const hostSpecifiers = ['../lib/preset-assembly.js', '../lib/host.js', '../lib/token-marker.js'];
const hostAbsent = (await Promise.all(hostSpecifiers.map(loadOfflineSafe)))
  .some((module) => module === undefined);
const hostTest = await hostTestByProbe(hostAbsent);
if (!hostAbsent) {
  const { Context, Service } = await import('@deepseek-ai/cordis');
  const { createScope, scopeOf } = await import('@deepseek-ai/dsh-scope');
  const { PresetAssembly, setConfirmBudgetForTests, setWindowBindingDecisionForTests,
    setLateSnapshotBackoffForTests, resetFullEvaluationsForTests,
    fullEvaluationsForTests } = await import('../lib/preset-assembly.js');
  const { TokenStopMarker } = await import('../lib/token-marker.js');
  const { resolveConfig } = await import('../lib/config.js');
  const {
    seedSnapshot, clearSnapshot, attachSnapshotSource,
    captureSettingsSharedState, restoreSettingsSharedState
  } = await import('../lib/settings.js');
  const {
    captureConfigValidationState, restoreConfigValidationState
  } = await import('../lib/config.js');
  const { notifySettingsChanged } = await import('../lib/refresh-bus.js');
  const { TokenStopStateService, reconcileRestrict } = await import('../lib/host.js');
  const {
    readRegistered, recordRestrictFailure, residentGenerationEvidence,
    recordTrialCredential, readCandidate, readTrialCredential, recordCandidate
  } = await import('../lib/token-stop.js');
  setConfirmBudgetForTests(120);
  /**
   *可信凭证经**真实 HMAC 路径**入账——`signTrialCredential` 签署
   * （运行时密钥）→ Remote 形态的 `trial` RPC（接收 ctx 携带 invocation，与
   * typert 网关同判据）核签入账；不再直接以 `{trusted:true}` 断言可信。
   */
  setTrialSigningKeyForTests(Buffer.from('11'.repeat(32), 'hex'));
  const trialRemote = Object.create(TokenStopStateService.prototype);
  trialRemote.ctx = { ...fakeHostCtx(fakeRegistry()), invocation: { session: { id: 'acceptance-trial' } } };
  const submitTrusted = async (credential) => {
    const receipt = await trialRemote.trial(signTrialCredential(credential));
    assert.equal(receipt.trusted, true, '真实 signer→核签路径通过（HMAC 覆盖身份＋结论＋时间＋来源）');
    return receipt;
  };
  const passVerdict = { targetsOk: true, nonTargetsOk: true, rollbackOk: true };
  /** 切到候选所需的全过凭证：身份取当前候选登记。 */
  const passCredential = (presetId = 'dsh-async') => ({ ...readCandidate(presetId), verdict: passVerdict });
  const settle = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

  /**
   * 伪 registry（按**真实 rc.5 契约**重做；源码:486-:510/:629-:646/
   *:791-:803）：register **入册先于应答**（:495——definitions.set 在激活与
   * hang 之前）、disposer 幂等、重复 ID 抛错；readDocument 回真实形状
   * `{agentPreset: id字符串, content: YAML}`（:629-:646——content 为行清单
   * dump；本装置按同风格手写标记行块，!!js 函数行以无关键略过）；未注册抛
   * `agent-preset/not-found`（:631）；`resolve(id)` 回 `{id[, broken]}`；
   * `acquireScope(id)` 回 `{key, [Symbol.asyncDispose]}`——key 是该代的租约键
   * 对象（同一代同一对象、换代换对象），坏代抛 `agent-preset/invalid`；
   * `compositionInventory` 的 entryId 带组路径前缀（`delegation:workflow-ptc`）。
   *
   * 代内标记行按真实时序仿真：行装载在 register 应答**之前**，以该代租约键
   * 登记 markerRegistry，随代注销撤销。脚本：`reject-second`／`reject-third`
   * （第 n 次注册被拒）、`register-hang`／`hang-second`（应答 150ms 晚于 120ms
   * 预算）、`broken-second`（第 2 代坏——resolve 报 broken、租约拒借）、
   * `marker-skew-second`（第 2 代标记登记成异代 attempt）、`marker-skew-fifth`
    * （第 5 代同款——腿二十三真序列里 C 的切换位）、`hang-lease-second`
   * （第 2 代的第 2 次租约读取挂起）、`inventory-throw`。`log` 记调用序
   * （`register#n`／`dispose#n`／`lease#g.k`／`lease-release#g.k`）。
   */
  function yamlOf(definition) {
    const lines = [];
    for (const row of Array.isArray(definition?.plugins) ? definition.plugins : []) {
      if (row?.id === MARKER_ROW_ID) {
        lines.push(`- id: ${String(row.id)}`);
        lines.push(`  name: '${String(row.name ?? '')}'`);
        lines.push('  config:');
        const cfg = row.config ?? {};
        lines.push(`    attempt: '${String(cfg.attempt ?? '')}'`);
        lines.push(`    presetId: '${String(cfg.presetId ?? '')}'`);
        lines.push(`    savedRevision: ${String(cfg.savedRevision ?? 0)}`);
        lines.push(`    denyTools: ${Array.isArray(cfg.denyTools) && cfg.denyTools.length > 0
          ? `[${cfg.denyTools.join(', ')}]` : '[]'}`);
        continue;
      }
      lines.push(`- name: '${String(row?.name ?? '')}'`);
      if (row?.group === true && Array.isArray(row.config)) {
        for (const child of row.config) lines.push(`  - name: '${String(child?.name ?? '')}'`);
      }
    }
    return lines.join('\n');
  }
  function fakeRegistry(script = []) {
    const definitions = new Map();
    const calls = { register: 0, dispose: 0 };
    /** 调用序日志（先注销失败代再恢复等顺序断言）。 */
    const log = [];
    /** **受控屏障**——悬置装置进入 await 时唤起等待者（并记日志
     * 标记）；测试以 await waitBarrier(marker) 确保分支真正进入，不靠定时猜测。 */
    const barrierWaiters = new Map();
    const barrierReached = (name) => {
      log.push(name);
      const waiter = barrierWaiters.get(name);
      if (waiter !== undefined) {
        barrierWaiters.delete(name);
        waiter();
      }
    };
    /** id → 该代 `{number, key, broken, leaseReads}`（key＝租约键对象）。 */
    const generations = new Map();
    let seq = 0;
    const markerRowOf = (definition) => (Array.isArray(definition?.plugins) ? definition.plugins : [])
      .find((row) => row?.id === MARKER_ROW_ID);
    const notFound = (id) => Object.assign(new Error(`unknown preset: ${id}`), { code: 'agent-preset/not-found' });
    const registry = {
      definitions, calls, script, log, generations,
      waitBarrier: (name) => new Promise((resolve) => { barrierWaiters.set(name, resolve); }),
      async register(definition) {
        calls.register += 1;
        const number = calls.register;
        log.push(`register#${number}`);
        if (definitions.has(definition.id)) throw new Error(`Duplicate agent preset: ${definition.id}`);
        if (script.includes('reject-second') && number === 2) {
          throw new Error('switch register rejected');
        }
        if (script.includes('reject-third') && number === 3) {
          throw new Error('restore register rejected');
        }
        //注册 Promise **迟到 rejection**——150ms 后拒绝（观察预算
        // 120ms 先超时 ⇒ lateConfirm 已挂）。
        if (script.includes('hang-reject-second') && number === 2) {
          await new Promise((resolve) => { setTimeout(resolve, 150); });
          throw new Error('switch register late rejection');
        }
        //恢复注册（#3）悬置 400ms——观察超时（120ms）与迟到应答
        // 之间留出稳定窗口供腿二十一断言两阶段读数。
        if (script.includes('hang-third-long') && number === 3) {
          await new Promise((resolve) => { setTimeout(resolve, 400); });
        }
        // 真实时序（rc.5:495）：入册先于激活/应答——观察窗口内 ID 已在名册。
        const generation = { number, key: { generation: (seq += 1) }, broken: undefined, leaseReads: 0 };
        definitions.set(definition.id, definition);
        generations.set(definition.id, generation);
        // 标记行装载在应答之前：以该代租约键登记（与真实代内标记行同形）。
        const markerRow = markerRowOf(definition);
        if (markerRow !== undefined) {
          const config = markerRow.config ?? {};
          const skew = (script.includes('marker-skew-second') && number === 2)
            || (script.includes('marker-skew-fifth') && number === 5);
          markerRegistry.set(generation.key, {
            presetId: config.presetId,
            attempt: skew ? `${String(config.attempt)}:skew` : config.attempt,
            denyTools: [...(config.denyTools ?? [])]
          });
          //真实 token-marker 挂载路径产生restrict 登记表条目——替身 Agent 经真实
          // `agent/created` 首挂（`ctx.tools.restrict` 返回真实句柄；restrict 登记表/applied/
          // sessionId 全由 marker 写入；restrict 登记表随 Agent effect 回收），不再手写
          // restrictLedger.set。真实作用域随代处置。
          if (Array.isArray(config.denyTools) && config.denyTools.length > 0
            && script.includes('bind-agent')) {
            const scope = createScope(new Context(), generation.key);
            const marker = new TokenStopMarker(scope.ctx, {
              attempt: config.attempt, presetId: config.presetId,
              savedRevision: config.savedRevision ?? 0, denyTools: [...config.denyTools]
            });
            const iterator = marker[Service.init]();
            await iterator.next(); // 装载即以该代租约键登记 markerRegistry
            const restrictCalls = [];
            const agent = {
              id: `agent-gen${number}`,
              ctx: {
                tools: {
                  restrict: (filter) => {
                    restrictCalls.push([...filter.deny]);
                    let released = false;
                    return () => {
                      if (released) return;
                      released = true;
                    };
                  }
                },
                effect: (fn) => {
                  //真 Cordis 语义——注册即执行 execute、收集其**返回的
                  // disposer**（替身若把 fn 当清理延迟执行，会掩盖「清理当
                  // execute ⇒ 注册即自撤」这类根错）。
                  const dispose = fn();
                  const off = () => { try { dispose?.(); } catch { /* 幂等 */ } };
                  (generation.agentEffects ??= []).push(off);
                  return off;
                }
              }
            };
            generation.boundScope = scope;
            scope.ctx.emit('agent/created', { agent });
            await new Promise((resolve) => { setTimeout(resolve, 5); });
            generation.restrictCalls = restrictCalls;
          }
          //一 Agent 的 restrict **抛错**、另一成功——首挂 catch 须为
          // 抛错 Agent 落 failed 登记并通知（活绑定全集有代表 ⇒ 不误 confirm）。
          if (Array.isArray(config.denyTools) && config.denyTools.length > 0
            && script.includes('bind-agent-mixed')) {
            const scope = createScope(new Context(), generation.key);
            const marker = new TokenStopMarker(scope.ctx, {
              attempt: config.attempt, presetId: config.presetId,
              savedRevision: config.savedRevision ?? 0, denyTools: [...config.denyTools]
            });
            const iterator = marker[Service.init]();
            await iterator.next();
            const makeAgent = (id, restrictImpl) => ({
              id,
              ctx: {
                tools: { restrict: restrictImpl },
                effect: (fn) => {
                  //真 Cordis 语义（同 bind-agent 装置）。
                  const dispose = fn();
                  const off = () => { try { dispose?.(); } catch { /* 幂等 */ } };
                  (generation.agentEffects ??= []).push(off);
                  return off;
                }
              }
            });
            const badAgent = makeAgent(`agent-bad-gen${number}`, () => {
              throw new Error('restrict exploded');
            });
            const okAgent = makeAgent(`agent-ok-gen${number}`, (filter) => {
              const denied = [...filter.deny];
              let released = false;
              return () => {
                if (released) return;
                released = true;
                void denied;
              };
            });
            generation.boundScope = scope;
            scope.ctx.emit('agent/created', { agent: badAgent });
            scope.ctx.emit('agent/created', { agent: okAgent });
            await new Promise((resolve) => { setTimeout(resolve, 5); });
          }
        }
        if (script.includes('broken-second') && number === 2) {
          generation.broken = 'activation failed (script broken-second)';
        }
        if (script.includes('register-hang')
          || (script.includes('hang-second') && number === 2)
          || (script.includes('hang-third') && number === 3)) {
          await new Promise((resolve) => { setTimeout(resolve, 150); });
        }
        //切换注册悬置 400ms——观察超时（120ms）后仍在途，清理
        // drain（再等一个预算）也等不到应答 ⇒ stale-cleanup-pending 如实上报。
        if (script.includes('hang-second-long') && number === 2) {
          await new Promise((resolve) => { setTimeout(resolve, 400); });
        }
        let gone = false;
        return async () => {
          if (gone) return;
          gone = true;
          calls.dispose += 1;
          log.push(`dispose#${number}`);
          if (definitions.get(definition.id) === definition) definitions.delete(definition.id);
          if (generations.get(definition.id) === generation) generations.delete(definition.id);
          // 代内标记行随代处置撤销（真实行处置器同款）；替身 Agent 的限制随其
          // effect 回收（真实句柄释放），真实作用域随代处置。
          if (markerRow !== undefined && markerRegistry.has(generation.key)) {
            markerRegistry.delete(generation.key);
          }
          for (const off of generation.agentEffects ?? []) {
            try { off(); } catch { /* 幂等 */ }
          }
          if (generation.boundScope !== undefined) {
            try { await generation.boundScope.dispose(); } catch { /* 幂等 */ }
          }
        };
      },
      async list() {
        return [...definitions.keys()].map((id) => ({ id }));
      },
      readDocument(id) {
        const definition = definitions.get(id);
        if (definition === undefined) {
          return Promise.reject(Object.assign(
            new Error(`unknown preset: ${id}`), { code: 'agent-preset/not-found' }
          ));
        }
        return Promise.resolve({ agentPreset: id, content: yamlOf(definition) });
      },
      async resolve(id) {
        const generation = generations.get(id);
        if (generation === undefined) throw notFound(id);
        log.push(`resolve#${generation.number}`);
        return generation.broken === undefined ? { id } : { id, broken: generation.broken };
      },
      async acquireScope(id) {
        const generation = generations.get(id);
        if (generation === undefined) throw notFound(id);
        if (generation.broken !== undefined) {
          throw Object.assign(new Error('agent preset is broken'), { code: 'agent-preset/invalid' });
        }
        generation.leaseReads += 1;
        const hold = generation.leaseReads;
        log.push(`lease#${generation.number}.${hold}`);
        if (script.includes('hang-lease-second') && generation.number === 2 && hold === 2) {
          //分类标记——A 的第二租约悬置（150ms＞120ms 预算 ⇒ 超时档）。
          barrierReached('lease-hang-2.2');
          await new Promise((resolve) => { setTimeout(resolve, 150); });
        }
        if (script.includes('hang-skew-second') && generation.number === 2 && hold === 2) {
          //第二租约延迟后回**异代键**——读回明确失配（mismatch）且
          // 失配发生前有 150ms 窗口可供新保存插入。
          await new Promise((resolve) => { setTimeout(resolve, 150); });
          return {
            key: { generation: 'other' },
            async [Symbol.asyncDispose]() { log.push(`lease-release#${generation.number}.${hold}`); }
          };
        }
        //**预算内**的失配档——60ms＜120ms ⇒ A 在 await 中被读到异代键
        // （明确 mismatch，不是超时）；分类标记入日志。
        if (script.includes('skew-second-fast') && generation.number === 2 && hold === 2) {
          barrierReached('lease-skew-2.2');
          await new Promise((resolve) => { setTimeout(resolve, 60); });
          return {
            key: { generation: 'other' },
            async [Symbol.asyncDispose]() { log.push(`lease-release#${generation.number}.${hold}`); }
          };
        }
        //第二租约**释放**悬置 60ms——Agent 证据检查通过后、发布前的
        // 窗口（finally 的释放 await），供竞态腿注入失败。
        if (script.includes('hang-release-second') && generation.number === 2 && hold === 2) {
          log.push('lease-release-hang-2.2');
          return {
            key: generation.key,
            async [Symbol.asyncDispose]() {
              await new Promise((resolve) => { setTimeout(resolve, 60); });
              log.push(`lease-release#${generation.number}.${hold}`);
            }
          };
        }
        return {
          key: generation.key,
          async [Symbol.asyncDispose]() { log.push(`lease-release#${generation.number}.${hold}`); }
        };
      },
      async compositionInventory() {
        if (script.includes('inventory-throw')) throw new Error('inventory down');
        if (script.includes('hang-inventory-second')
          && [...generations.values()].some((g) => g.number === 2)) {
          //候选代（#2）在册期间的清单读取延迟 80ms（<120ms 预算 ⇒
          // 确认最终成功，但窗口内可插入新保存/restrict 登记表写入）。分类标记。
          barrierReached('inventory-hang-2');
          await new Promise((resolve) => { setTimeout(resolve, 80); });
        }
        if (script.includes('hang-inventory-third')
          && [...generations.values()].some((g) => g.number === 3)) {
          // 反例：恢复代（#3）的清单读取悬置 150ms（>120ms 预算
          // ⇒ 恢复读回超时——恢复未确认的克隆留在名册）。
          await new Promise((resolve) => { setTimeout(resolve, 150); });
        }
        const rowsOf = [];
        const walk = (rows, prefix) => {
          for (const row of rows) {
            if (row?.group === true) { walk(row.config, row.id); continue; }
            rowsOf.push({
              entryId: prefix === '' ? row.id : `${prefix}:${row.id}`,
              moduleName: row.name,
              // 伪装置按 rc.1 形态求值：布尔 true 或 !!js 包装（探测缺席）都算禁用。
              enabled: row.id === MARKER_ROW_ID
                || !(row.disabled === true
                  || (row.disabled !== null && typeof row.disabled === 'object'))
            });
          }
        };
        return [...definitions.values()].map((definition) => {
          rowsOf.length = 0;
          walk(definition.plugins, '');
          return { id: definition.id, rows: rowsOf.slice() };
        });
      }
    };
    return registry;
  }

  function fakeHostCtx(registry) {
    const listeners = new Map();
    return {
      logger: { warn: () => {}, info: () => {} },
      get: (key) => (key === 'agentPresets' ? registry : undefined),
      on: (event, handler) => {
        const list = listeners.get(event) ?? [];
        list.push(handler);
        listeners.set(event, list);
        return () => {
          const at = list.indexOf(handler);
          if (at !== -1) list.splice(at, 1);
        };
      },
      emit: (event, payload) => {
        for (const handler of listeners.get(event) ?? []) handler(payload);
      },
      effect: () => () => {}
    };
  }

  /** 跑一次 Service.init：返回 {dispose}——装配生命周期与宿主处置同构。 */
  async function runInit(instance) {
    const iterator = instance[Service.init]();
    const first = await iterator.next();
    assert.equal(first.done, false, 'init 在 ready 后挂起（yield 处置器）');
    return { dispose: first.value };
  }

  hostTest(HOST_TEST_TITLES[0], async () => {
    resetTokenStopState();
    clearSnapshot();
    const registry = fakeRegistry();
    const ctx = fakeHostCtx(registry);
    const instance = new PresetAssembly(ctx, miniBaseline());
    const { dispose } = await runInit(instance);
    // 装载恰一次注册：基线＋代内标记行（savedRevision 0、denyTools []）。
    assert.equal(registry.calls.register, 1, '装载恰一次注册（基线＋标记行）');
    assert.equal(registry.definitions.size, 1);
    const def = registry.definitions.get('dsh-async');
    assert.equal(findRow(def.plugins, REF.workflowPtc).disabled, undefined, '无快照 ⇒ 基线无覆盖');
    const marker = def.plugins[def.plugins.length - 1];
    assert.equal(marker.id, MARKER_ROW_ID, '装载代同样携带代内标记行');
    assert.deepEqual(marker.config.denyTools, [], '标记行 denyTools 恒空（基线代不挂限制）');
    assert.equal(marker.config.savedRevision, 0);
    let record = readApplications()['dsh-async'];
    assert.equal(record.status, 'confirmed',
      '只读轻确认（readDocument 回读标记行与 attempt 身份）后置 confirmed');
    assert.equal(record.savedRevision, 0);

    // 保存停用选择（快照在场＋总开关开）：分阶段①候选预检通过、②缺试装凭证 ⇒
    // 「未确认」＋缺口诊断；不进入切换（不注册换代）。
    seedSnapshot(resolveConfig({
      tokenOptimization: true,
      tokenPresetChoices: {
        'dsh-async': { disabledPlugins: [REF.workflowPtc], disabledTools: [REF.scheduleView] }
      }
    }));
    notifySettingsChanged();
    await new Promise((resolve) => { setTimeout(resolve, 30); });
    assert.equal(registry.calls.register, 1, '缺试装凭证 ⇒ 正式切换不进行');
    const after = registry.definitions.get('dsh-async');
    assert.equal(after === def, true, '注册代仍是装载基线（未切换）');
    record = readApplications()['dsh-async'];
    assert.equal(record.status, 'unconfirmed', '试装证据未核证 ⇒ 未确认（不冒称生效）');
    assert.equal(record.savedRevision, 1, '修订随停用选择摘要实际变化递增');
    assert.match(String(record.diagnostic), /试装.*未核证/, '诊断如实登记试装缺口');
    assert.equal(readCandidate('dsh-async').savedRevision, 1, '候选身份入登记（试装工具按此交凭证）');

    // 纪律-only 变化（停用成员不变、guidance 增删）⇒ 摘要不变，不递增修订。
    seedSnapshot(resolveConfig({
      tokenOptimization: true,
      tokenPresetChoices: {
        'dsh-async': {
          disabledPlugins: [REF.workflowPtc], disabledTools: [REF.scheduleView],
          guidance: ['batchFiles']
        }
      }
    }));
    notifySettingsChanged();
    await new Promise((resolve) => { setTimeout(resolve, 20); });
    assert.equal(readApplications()['dsh-async'].savedRevision, 1,
      'guidance-only 不构成停用摘要变化（装配面与纪律注入是两条线）');
    assert.equal(registry.calls.register, 1);

    // 再变停用选择 ⇒ 修订 2（候选身份随修订更新；仍缺凭证不切换）。
    seedSnapshot(resolveConfig({
      tokenOptimization: true,
      tokenPresetChoices: {
        'dsh-async': {
          disabledPlugins: [REF.workflowPtc],
          disabledTools: [REF.scheduleView, REF.officeConvert]
        }
      }
    }));
    notifySettingsChanged();
    await new Promise((resolve) => { setTimeout(resolve, 20); });
    record = readApplications()['dsh-async'];
    assert.equal(record.savedRevision, 2);
    assert.equal(record.status, 'unconfirmed');
    assert.match(String(record.diagnostic), /trial-evidence-missing|试装/);
    assert.equal(readCandidate('dsh-async').savedRevision, 2);
    assert.equal(registry.calls.register, 1, '修订递增仍不触发注册（凭证未核证）');

    // 无关设置写入（agentLang 变化、停用摘要不变）⇒ 不重写状态（重求值按
    // 内容不变去重——修订与时间戳都不伪动）。
    const statusAt = record.updatedAt;
    seedSnapshot(resolveConfig({
      tokenOptimization: true,
      agentLang: 'en',
      tokenPresetChoices: {
        'dsh-async': {
          disabledPlugins: [REF.workflowPtc],
          disabledTools: [REF.scheduleView, REF.officeConvert]
        }
      }
    }));
    notifySettingsChanged();
    await new Promise((resolve) => { setTimeout(resolve, 20); });
    assert.equal(readApplications()['dsh-async'].updatedAt, statusAt,
      '无关设置写入不重写应用状态（修订不伪增）');

    await dispose();
    assert.equal(registry.definitions.has('dsh-async'), false, '卸载注销声明（驻留 Agent 不受驱逐）');
    assert.equal(registry.calls.dispose, 1, '注销恰一次');
    clearSnapshot();
    resetTokenStopState();
  });

  hostTest(HOST_TEST_TITLES[1], async () => {
    // 腿一：register 抛错 ⇒ failed＋诊断；无注册 ⇒ 无注销。
    resetTokenStopState();
    clearSnapshot();
    const registry = fakeRegistry();
    registry.register = async () => { throw new Error('boom'); };
    const ctx = fakeHostCtx(registry);
    const instance = new PresetAssembly(ctx, miniBaseline());
    const { dispose } = await runInit(instance);
    const record = readApplications()['dsh-async'];
    assert.equal(record.status, 'failed', '注册失败 ⇒ 应用失败状态（不伪装未保存）');
    assert.match(String(record.diagnostic), /boom/, '诊断携带注册失败原文');
    await dispose();
    assert.equal(registry.calls.dispose, 0, '无注册 ⇒ 无注销');
    clearSnapshot();
    resetTokenStopState();

    // 腿二：agentPresets 服务缺席 ⇒ soft unconfirmed（不算失败，行保持激活）。
    const noServiceInstance = new PresetAssembly(fakeHostCtx(undefined), miniBaseline());
    const noServiceRun = await runInit(noServiceInstance);
    const noServiceRecord = readApplications()['dsh-async'];
    assert.equal(noServiceRecord.status, 'unconfirmed', '服务缺席＝尚未确认（不判失败）');
    assert.match(String(noServiceRecord.diagnostic), /agentPresets service unavailable/);
    await noServiceRun.dispose();
    resetTokenStopState();

    // 腿三：注册观察超时（应答 150ms > 预算 120ms）⇒ unconfirmed；真实时序
    //（rc.5:495 入册先于应答）——观察窗口内 ID 已在名册；**未卸载**时迟到
    // 应答接管为当前注销句柄（recordRegistered 记账）。
    const hangRegistry = fakeRegistry(['register-hang']);
    const hangCtx = fakeHostCtx(hangRegistry);
    const hangInstance = new PresetAssembly(hangCtx, miniBaseline());
    const hangRun = await runInit(hangInstance);
    const hangRecord = readApplications()['dsh-async'];
    assert.equal(hangRecord.status, 'unconfirmed', '观察有界：注册超时 ⇒ 尚未确认（不判失败）');
    assert.match(String(hangRecord.diagnostic), /observation timeout/, '诊断给出有界原因');
    assert.equal(hangRegistry.definitions.has('dsh-async'), true,
      '入册先于应答——超时归超时，名册已有本包声明（不误判缺席）');
    await new Promise((resolve) => { setTimeout(resolve, 120); });
    assert.notEqual(readRegistered('dsh-async'), undefined, '迟到接管记账装载登记');
    await hangRun.dispose();
    assert.equal(hangRegistry.definitions.has('dsh-async'), false, '接管后卸载照常注销');
    assert.equal(hangRegistry.calls.dispose, 1);
    clearSnapshot();
    resetTokenStopState();

    // 腿四：迟到应答×卸载竞态——超时后先卸载：卸载**有界等**在途
    // 注册应答并就地释放（不泄漏、不把迟到注销留给下一个同名声明）；随后同 ID
    // 重装不撞重复。
    const raceRegistry = fakeRegistry(['register-hang']);
    const raceInstance = new PresetAssembly(fakeHostCtx(raceRegistry), miniBaseline());
    const raceRun = await runInit(raceInstance); // ready 时已超时＝unconfirmed
    await raceRun.dispose();                     // 有界等迟到应答（≤2×预算）并注销
    assert.equal(raceRegistry.calls.dispose, 1, '迟到 disposer 就地释放恰一次');
    assert.equal(raceRegistry.definitions.has('dsh-async'), false, '迟到注册被释放（不泄漏定义）');
    const reMounted = new PresetAssembly(fakeHostCtx(raceRegistry), miniBaseline());
    const reRun = await runInit(reMounted);
    assert.equal(raceRegistry.calls.register, 2, '旧声明已注销 ⇒ 同 ID 重装不撞重复拒绝');
    assert.equal(raceRegistry.definitions.has('dsh-async'), true, '重装后新声明在名册（不被旧迟到注销拆掉）');
    await reRun.dispose();
    assert.equal(raceRegistry.definitions.has('dsh-async'), false);
    clearSnapshot();
    resetTokenStopState();
  });

  hostTest(HOST_TEST_TITLES[2], async () => {
    resetTokenStopState();
    clearSnapshot();
    const registry = fakeRegistry();
    const instance = new PresetAssembly(fakeHostCtx(registry), miniBaseline());
    const { dispose } = await runInit(instance);
    const confirmedAt = readApplications()['dsh-async'].updatedAt;
    seedSnapshot(resolveConfig({
      tokenOptimization: true,
      tokenPresetChoices: { 'dsh-async': { disabledPlugins: [REF.timeContext] } }
    }));
    notifySettingsChanged(); // 入队；dispose 先行置位后再排空队列。
    await dispose();
    await new Promise((resolve) => { setTimeout(resolve, 20); });
    const record = readApplications()['dsh-async'];
    assert.equal(record.updatedAt, confirmedAt, '卸载后的设置步不写应用状态（attempt 护栏）');
    assert.equal(registry.calls.register, 1, '卸载后不再注册');
    assert.equal(registry.definitions.has('dsh-async'), false, '卸载注销不受影响');
    clearSnapshot();
    resetTokenStopState();
  });

  hostTest(HOST_TEST_TITLES[3], async () => {
    resetTokenStopState();
    clearSnapshot();
    seedSnapshot(resolveConfig({
      tokenOptimization: true,
      tokenPresetChoices: { 'dsh-async': { disabledPlugins: [REF.workflowPtc] } }
    }));
    const registry = fakeRegistry();
    const instance = new PresetAssembly(fakeHostCtx(registry), miniBaseline());
    const { dispose } = await runInit(instance);
    assert.equal(registry.calls.register, 1, '启动有选择也先注册基线（切换按分阶段协议走）');
    let record = readApplications()['dsh-async'];
    assert.equal(record.status, 'unconfirmed', '启动已有选择：分阶段求值停在试装缺口 ⇒ 如实未确认');
    assert.equal(record.savedRevision, 1, '启动已有选择计为初始修订 1（不靠广播伪计）');
    assert.match(String(record.diagnostic), /试装.*未核证/, '诊断给出缺口原因');
    // 无关广播（选择未变）⇒ 修订不伪增；内容不变不重写（updatedAt 不动）。
    const statusAt = record.updatedAt;
    notifySettingsChanged();
    await new Promise((resolve) => { setTimeout(resolve, 20); });
    record = readApplications()['dsh-async'];
    assert.equal(record.savedRevision, 1, '已有选择不被后续广播伪计成首修订');
    assert.equal(record.updatedAt, statusAt, '重求值内容不变 ⇒ 不重写状态');
    // 从停用选择切到仅纪律 ⇒ 摘要变化一次（1→2）；此后纪律-only／空对象互切
    // 都是 base ⇒ 不再伪增。
    seedSnapshot(resolveConfig({
      tokenOptimization: true,
      tokenPresetChoices: { 'dsh-async': { guidance: ['batchFiles'] } }
    }));
    notifySettingsChanged();
    await new Promise((resolve) => { setTimeout(resolve, 20); });
    assert.equal(readApplications()['dsh-async'].savedRevision, 2,
      '清除停用选择（切到仅纪律）＝一次真实摘要变化');
    seedSnapshot(resolveConfig({
      tokenOptimization: true,
      tokenPresetChoices: { 'dsh-async': { guidance: ['batchFiles', 'toolNames'] } }
    }));
    notifySettingsChanged();
    await new Promise((resolve) => { setTimeout(resolve, 20); });
    assert.equal(readApplications()['dsh-async'].savedRevision, 2,
      '纪律-only 互切不伪增（停用摘要同为 base）');
    seedSnapshot(resolveConfig({
      tokenOptimization: true,
      tokenPresetChoices: { 'dsh-async': {} }
    }));
    notifySettingsChanged();
    await new Promise((resolve) => { setTimeout(resolve, 20); });
    assert.equal(readApplications()['dsh-async'].savedRevision, 2,
      '空对象与纪律-only 同摘要（base）——不伪增');
    await dispose();
    clearSnapshot();
    resetTokenStopState();
  });

  hostTest(HOST_TEST_TITLES[4], async () => {
    const stopChoices = {
      'dsh-async': { disabledPlugins: [REF.workflowPtc], disabledTools: [REF.scheduleView] }
    };
    /** B 候选：异组合（只关 schedule_view、保留 workflow-ptc）且
     * 不等于上一已确认组合——免凭证豁免不成立，B 无凭证 ⇒ unconfirmed。 */
    const legBChoices = { 'dsh-async': { disabledTools: [REF.scheduleView] } };
    /** 起一个新实例并保存停用选择（分阶段①候选已登记；缺凭证＝未确认）。 */
    const primeWithChoices = async (script = []) => {
      resetTokenStopState();
      // 快照先于装载（避免冷启动后到快照的退避重读干扰各腿的注册计数——该
      // 顺序本身由 T6d 与 watch 语义另行覆盖）。
      seedSnapshot(resolveConfig({ tokenOptimization: true, tokenPresetChoices: stopChoices }));
      const registry = fakeRegistry(script);
      const instance = new PresetAssembly(fakeHostCtx(registry), miniBaseline());
      const run = await runInit(instance);
      await settle(30);
      return { registry, run };
    };

    // 腿一：凭证核对族——不可信来源、身份失效、结论未过各自独立缺口，不进切换。
    const leg1 = await primeWithChoices();
    const identity = readCandidate('dsh-async');
    assert.notEqual(identity, undefined, '候选身份已登记（分阶段①输出）');
    recordTrialCredential('dsh-async', { ...identity, verdict: passVerdict });
    notifySettingsChanged();
    await settle(20);
    assert.match(String(readApplications()['dsh-async'].diagnostic), /trial-evidence-untrusted/,
      '无签名/非进程内的自报凭证不采信（来源不可信＝独立缺口）');
    submitTrusted({
      presetId: 'dsh-async', savedRevision: identity.savedRevision + 5,
      digest: identity.digest, verdict: passVerdict
    });
    notifySettingsChanged();
    await settle(20);
    assert.match(String(readApplications()['dsh-async'].diagnostic), /trial-evidence-stale/,
      '候选已变 ⇒ 证据失效（可信提交替换不可信登记后如实给出失效原因）');
    submitTrusted({ ...identity, verdict: { targetsOk: true, nonTargetsOk: true, rollbackOk: false } });
    notifySettingsChanged();
    await settle(20);
    assert.match(String(readApplications()['dsh-async'].diagnostic), /trial-verdict-failed/,
      '试装结论未全过 ⇒ 不进切换');
    assert.equal(leg1.registry.calls.register, 1, '凭证未核证 ⇒ 仍不注册');
    await leg1.run.dispose();
    clearSnapshot();
    resetTokenStopState();

    // 腿二：决定检查——测试注入 undecided ⇒ 待专项决定（不静默放行）；再解除 ⇒
    // 凭证齐全即切换（缺省 resolved-accept 不是测试造出的，是裁定本身）。
    // bind-agent＝真实 Agent 替身（确认须该代实际 Agent 的运行证据）。
    const leg2 = await primeWithChoices(['bind-agent']);
    setWindowBindingDecisionForTests('undecided');
    submitTrusted(passCredential());
    notifySettingsChanged();
    await settle(20);
    let record = readApplications()['dsh-async'];
    assert.equal(record.status, 'pending-decision', '决定未定 ⇒ 待专项决定（不静默放行）');
    assert.match(String(record.diagnostic), /专项决定/, '状态行标注待批口径');
    assert.equal(leg2.registry.calls.register, 1, '待专项决定 ⇒ 正式切换不执行');
    assert.equal(leg2.registry.definitions.get('dsh-async').plugins
      .find((row) => row?.id === MARKER_ROW_ID).config.savedRevision, 0,
      '名册仍是基线代（修订 0）');
    setWindowBindingDecisionForTests('approved');
    notifySettingsChanged();
    await settle(40);
    assert.equal(leg2.registry.calls.register, 2, '决定解除＋凭证齐全 ⇒ 切换恰再注册一次');
    assert.equal(readApplications()['dsh-async'].status, 'session-restricted',
      'deny 候选证据齐全也只发逐会话事实状态（不发 confirmed）');
    await leg2.run.dispose();
    clearSnapshot();
    resetTokenStopState();

    // 腿三：缺省决定位＝resolved-accept（需求方裁定，不经测试注入）：
    // 凭证齐全＋协议全过＋**该代实际 Agent 已挂 deny** ⇒ 直接正式切换＋读回确认。
    const leg3 = await primeWithChoices(['bind-agent']);
    submitTrusted(passCredential());
    notifySettingsChanged();
    await settle(40);
    record = readApplications()['dsh-async'];
    assert.equal(leg3.registry.calls.register, 2, '正式切换恰再注册一次（先撤旧后同 ID）');
    assert.equal(record.status, 'session-restricted', '注册后读回标记行与候选身份整体相等 ⇒ 逐会话事实状态（deny 代不冒充整组 confirmed）');
    assert.equal(record.savedRevision, 1);
    assert.equal(record.appliedRevision, undefined, 'appliedRevision 只在真实整组确认时发布（此处不写）');
    const appliedDef = leg3.registry.definitions.get('dsh-async');
    assert.equal(findRow(appliedDef.plugins, REF.workflowPtc).disabled, true, '目标行按候选停用');
    assert.deepEqual(appliedDef.plugins
      .find((row) => row?.id === MARKER_ROW_ID).config.denyTools, ['schedule_view'],
      '目标工具进候选标记行 denyTools');
    await leg3.run.dispose();
    clearSnapshot();
    resetTokenStopState();

    // 腿三b：无 Agent 绑定 ⇒ 单关 schedule_view 不得 confirmed
    // ——标记行写入不冒充运行证据；归 unconfirmed（不算失败、不触发恢复）。
    // trial 入账接受即内部通知重求值（无需再手动广播）。
    const leg3b = await primeWithChoices();
    submitTrusted(passCredential());
    await settle(40);
    record = readApplications()['dsh-async'];
    assert.equal(leg3b.registry.calls.register, 2, '凭证齐全仍执行正式切换（注册本身不看 Agent）');
    assert.equal(record.status, 'unconfirmed', '无该代实际 Agent ⇒ 不确认（deny 代确认须运行证据）');
    assert.match(String(record.diagnostic), /agent-binding-missing/, '诊断给出 Agent 绑定缺口');
    assert.equal(record.restore, undefined, '未确认不算失败 ⇒ 不触发恢复');
    await leg3b.run.dispose();
    clearSnapshot();
    resetTokenStopState();

    // 腿四：已入册坏代——注册应答成功但代 broken ⇒ 明确失配：先
    // 注销本次失败注册（只清自身）→ 同 ID 恢复上一已确认（读回证实）。
    const leg4 = await primeWithChoices(['broken-second']);
    submitTrusted(passCredential());
    notifySettingsChanged();
    await settle(40);
    record = readApplications()['dsh-async'];
    assert.equal(record.status, 'failed', '坏代读回 ⇒ 明确失败');
    assert.match(String(record.diagnostic), /generation-broken|generation unhealthy/);
    assert.equal(record.restore.status, 'restored', '同 ID 恢复上一已确认配置成功');
    assert.equal(leg4.registry.calls.register, 3, '失败路径：候选注册（坏代）＋恢复注册');
    assert.equal(findRow(leg4.registry.definitions.get('dsh-async').plugins, REF.workflowPtc).disabled,
      undefined, '恢复后名册回基线（目标行未被停用）');
    assert.equal(readRegistered('dsh-async').attempt.includes(':restore'), true,
      '恢复代尝试身份独立（:restore 后缀）');
    await leg4.run.dispose();
    clearSnapshot();
    resetTokenStopState();

    // 腿五：已入册确认失败（标记登记成异代 attempt）⇒ 同款明确失配＋恢复。
    const leg5 = await primeWithChoices(['marker-skew-second']);
    submitTrusted(passCredential());
    notifySettingsChanged();
    await settle(40);
    record = readApplications()['dsh-async'];
    assert.equal(record.status, 'failed', '标记异代 ⇒ 明确失败（不冒称确认）');
    assert.match(String(record.diagnostic), /marker-attempt-mismatch/);
    assert.equal(record.restore.status, 'restored');
    assert.equal(leg5.registry.calls.register, 3);
    await leg5.run.dispose();
    clearSnapshot();
    resetTokenStopState();

    // 腿六：读回超时 ≠ 明确失败——第二租约挂起 ⇒ 归 unconfirmed，
    // 不触发恢复、不注销在册代；状态保持可重求值。（trial 接受即内部通知，
    // 不再手动广播——避免第二轮求值重注册干扰超时读数。）
    const leg6 = await primeWithChoices(['hang-lease-second']);
    submitTrusted(passCredential());
    await settle(250);
    record = readApplications()['dsh-async'];
    assert.equal(record.status, 'unconfirmed', '读回超时 ⇒ 未确认（不算失败）');
    assert.match(String(record.diagnostic), /observation timeout/, '诊断给出有界原因');
    assert.equal(record.restore, undefined, '超时不触发恢复');
    assert.equal(leg6.registry.calls.register, 2, '不追加注册（不并发恢复/切换）');
    assert.equal(leg6.registry.calls.dispose, 1, '只撤旧一次（在册候选代不被注销）');
    assert.equal(findRow(leg6.registry.definitions.get('dsh-async').plugins, REF.workflowPtc).disabled,
      true, '在册代仍是候选（明确失配才注销恢复）');
    assert.equal(leg6.registry.log.includes('lease-release#2.2'), true,
      '迟到第二租约到达后就地释放（超时返回后迟到句柄不滞留到卸载）');
    await leg6.run.dispose();
    assert.equal(leg6.registry.definitions.has('dsh-async'), false, '卸载照常注销在册代');
    clearSnapshot();
    resetTokenStopState();

    // 腿七：切换注册明确被拒 ⇒ 清理＋同 ID 恢复上一已确认配置（读回证实）。
    const leg7Registry = fakeRegistry(['reject-second']);
    resetTokenStopState();
    clearSnapshot();
    const leg7Instance = new PresetAssembly(fakeHostCtx(leg7Registry), miniBaseline());
    const leg7Run = await runInit(leg7Instance);
    seedSnapshot(resolveConfig({ tokenOptimization: true, tokenPresetChoices: stopChoices }));
    notifySettingsChanged();
    await settle(30);
    submitTrusted(passCredential());
    notifySettingsChanged();
    await settle(40);
    record = readApplications()['dsh-async'];
    assert.equal(record.status, 'failed', '切换明确失败 ⇒ 已保存但应用失败');
    assert.match(String(record.diagnostic), /apply failed/);
    assert.equal(record.restore.status, 'restored', '同 ID 恢复上一已确认配置成功');
    assert.equal(leg7Registry.calls.register, 3, '失败路径：候选注册被拒＋恢复注册（读回证实）');
    assert.equal(findRow(leg7Registry.definitions.get('dsh-async').plugins, REF.workflowPtc).disabled,
      undefined, '恢复后名册回基线（目标行未被停用）');
    await leg7Run.dispose();
    clearSnapshot();
    resetTokenStopState();

    // 腿八：恢复也失败 ⇒ 「新会话可能不可建或无法确认」如实报告，不循环重试。
    const leg8Registry = fakeRegistry(['reject-second', 'reject-third']);
    const leg8Instance = new PresetAssembly(fakeHostCtx(leg8Registry), miniBaseline());
    const leg8Run = await runInit(leg8Instance);
    seedSnapshot(resolveConfig({ tokenOptimization: true, tokenPresetChoices: stopChoices }));
    notifySettingsChanged();
    await settle(30);
    submitTrusted(passCredential());
    notifySettingsChanged();
    await settle(40);
    record = readApplications()['dsh-async'];
    assert.equal(record.status, 'failed');
    assert.equal(record.restore.status, 'restore-failed', '恢复失败单独呈现（与保存/生效分开）');
    assert.match(String(record.restore.diagnostic), /新会话可能不可建或无法确认/,
      '恢复失败给仲裁口径指引');
    assert.equal(leg8Registry.calls.register, 3,
      '不循环重试（候选注册＋一次恢复尝试各被拒后停——不再追加注册）');
    await leg8Run.dispose();
    clearSnapshot();
    resetTokenStopState();

    // 腿九：确认读回期间被新保存超越的健康候选——异组合先 drain 在册
    // 注册再恢复（不 drain 即撞 slot busy、恢复必然失败）；诊断按 restore.status
    // 如实。装置：候选代的清单读取延迟 80ms（确认最终成功），窗口内直接写restrict 登记表
    //（宿主对账路径，不广播）＋换快照（不广播）⇒ 复核时 stillCurrent=false。
    const leg9 = await primeWithChoices(['hang-inventory-second']);
    submitTrusted(passCredential());
    await settle(15);
    const leg9Attempt = readRegistered('dsh-async').attempt;
    const leg9Agent = { id: 'agent-leg9' };
    restrictLedger.set(leg9Agent, {
      presetId: 'dsh-async', attempt: leg9Attempt, dispose: () => {},
      applied: ['schedule_view'], sessionId: 'agent-leg9'
    });
    seedSnapshot(resolveConfig({ tokenOptimization: true, tokenPresetChoices: legBChoices })); // 新保存（不同摘要），不广播
    await settle(200);
    record = readApplications()['dsh-async'];
    assert.equal(leg9.registry.calls.register, 3, '被超越候选：drain 后以同 ID 恢复上一已确认（恰一次恢复注册，不撞 slot busy）');
    assert.equal(record.status, 'unconfirmed', '被超越不发布确认也不冒充失败');
    assert.ok(!String(record.diagnostic ?? '').includes('slot busy')
      && !String(record.diagnostic ?? '').includes('restore-failed'),
      '快照已前进 ⇒ 不写旧结论（无冒报；较新求值接管状态面）');
    assert.equal(readRegistered('dsh-async').attempt.includes(':restore'), true,
      '恢复经读回证实并留驻名册（恢复代尝试身份 :restore）');
    assert.equal(findRow(leg9.registry.definitions.get('dsh-async').plugins, REF.workflowPtc).disabled,
      undefined, '名册回基线（旧候选未滞留）');
    notifySettingsChanged(); // B 的求值接管（保存后正常会广播）
    await settle(60);
    record = readApplications()['dsh-async'];
    assert.match(String(record.diagnostic), /trial-evidence/, 'B 的求值接管状态面（无 B 凭证）');
    assert.equal(record.status, 'unconfirmed', 'B 无凭证 ⇒ 不确认');
    assert.equal(leg9.registry.calls.register, 3, 'B 求值不额外注册（维护已就位）');
    restrictLedger.delete(leg9Agent);
    await leg9.run.dispose();
    clearSnapshot();
    resetTokenStopState();

    // 腿十：明确失配 + 失配判定期间新保存（B 无凭证）——维护
    // 可用性与发布分离：drain 后**无论是否仍当前**先恢复上一已确认基线（名册
    // 不空窗），过期尝试不发布旧失败。B＝清空选择回到已确认组合 ⇒ 免凭证快径
    // 成立**只因恢复代经读回证实并重链为实际确认过的在册注册**。
    // 装置：第二租约延迟后回异代键（hang-skew-second——150ms 窗口内换快照）。
    const leg10 = await primeWithChoices(['hang-skew-second']);
    submitTrusted(passCredential());
    await settle(30);
    seedSnapshot(resolveConfig({ tokenOptimization: true, tokenPresetChoices: {
      'dsh-async': { guidance: ['batchFiles'] } } }));
    notifySettingsChanged();
    await settle(300);
    record = readApplications()['dsh-async'];
    assert.equal(leg10.registry.calls.register, 3, '失配＋新保存：仍恢复上一已确认（注册面不空窗）');
    assert.equal(record.status, 'unconfirmed', 'B 无凭证 ⇒ 如实未确认（不冒报）');
    assert.match(String(record.diagnostic), /trial-evidence/, 'B 的求值接管状态面（过期尝试不发布旧失败）');
    assert.equal(findRow(leg10.registry.definitions.get('dsh-async').plugins, REF.workflowPtc).disabled,
      undefined, '名册回基线（可用性由上一已确认组合维持）');
    // 正向：B＝已确认组合且在册代就是经读回证实并重链的恢复代 ⇒ 免凭证
    // 快径成立——再广播一次即就地确认（不换代）。
    notifySettingsChanged();
    await settle(60);
    record = readApplications()['dsh-async'];
    assert.equal(record.status, 'confirmed',
      'B＝已确认组合且在册代就是经读回证实的恢复代 ⇒ 免凭证快径成立（修订按实际绑定记）');
    assert.equal(record.appliedRevision, 2, 'appliedRevision 绑定实际修订');
    assert.equal(leg10.registry.calls.register, 3, '快径确认不换代（register 不增）');
    await leg10.run.dispose();
    clearSnapshot();
    resetTokenStopState();

    // 腿十一：restrict 登记表写入触发对在册候选的就地重确认——不撤下
    // 重注（register 不增）；无关设置变更同样不撤下重注。Agent 证据经
    // **生产 host 对账路径**写入（reconcileRestrict——组稿对账的真实代码路径，
    // 真实作用域链解析代键、真实 restrict 句柄、restrict 登记表写点真实发通知）。
    const leg11 = await primeWithChoices();
    submitTrusted(passCredential());
    await settle(40);
    assert.equal(readApplications()['dsh-async'].status, 'unconfirmed',
      '无 Agent 绑定 ⇒ 未确认（腿三b 同款前置）');
    const registerBefore = leg11.registry.calls.register;
    const leg11Gen = leg11.registry.generations.get('dsh-async');
    // 真实作用域链：agent ctx 挂在以切换代键为父的作用域下（createScope 的
    // options.parent ＝ scopeParentOf 的真实来源）⇒ 对账经生产路径解析代键。
    const leg11AgentScope = createScope(new Context(), { generation: 'agent-reconciled' },
      { parent: leg11Gen.key });
    const leg11RestrictCalls = [];
    // cordis Context 的属性需先 provide 再挂（真实宿主里 tools 由宿主提供）。
    leg11AgentScope.ctx.provide('tools');
    leg11AgentScope.ctx.tools = {
      restrict: (filter) => {
        leg11RestrictCalls.push([...filter.deny]);
        let released = false;
        return () => { released = true; };
      }
    };
    leg11AgentScope.ctx.effect = (fn) => {
      const off = () => { try { fn(); } catch { /* 幂等 */ } };
      return off;
    };
    reconcileRestrict({ agent: { id: 'agent-reconciled', ctx: leg11AgentScope.ctx } });
    await settle(60);
    record = readApplications()['dsh-async'];
    assert.deepEqual(leg11RestrictCalls, [['schedule_view']],
      '生产对账真实挂 restrict（按标记行 denyTools）');
    assert.equal(record.status, 'session-restricted', 'restrict 登记表写入（生产对账路径）触发就地重确认（deny 代只发逐会话事实状态）');
    assert.equal(leg11.registry.calls.register, registerBefore,
      '就地复确认：不撤下重注、不反复换代（register 不增）');
    notifySettingsChanged(); // 无关设置变更
    await settle(40);
    assert.equal(leg11.registry.calls.register, registerBefore, '无关设置变更不撤下已可确认候选');
    assert.equal(readApplications()['dsh-async'].status, 'session-restricted');
    await leg11.run.dispose();
    clearSnapshot();
    resetTokenStopState();

    // 腿十二：恢复注册超时 ⇒ 迟到应答后**确能复核**（绑定父尝试）
    // 复核经真实 lateConfirm 路径读回证实恢复。装置：标记异代（mismatch 触发
    // 恢复）＋恢复注册（第 3 次）应答迟到（hang-third）。
    const leg12 = await primeWithChoices(['marker-skew-second', 'hang-third']);
    submitTrusted(passCredential());
    await settle(250);
    record = readApplications()['dsh-async'];
    assert.equal(leg12.registry.calls.register, 3, '失配恢复注册恰一次');
    assert.equal(record.status, 'failed', '迟到应答复核后如实记失败（标记异代）');
    assert.equal(record.restore?.status, 'restored', '恢复注册迟到应答经 lateConfirm 复核读回证实（恢复绑定父尝试）');
    assert.match(String(record.diagnostic), /marker-attempt-mismatch/);
    await leg12.run.dispose();
    clearSnapshot();
    resetTokenStopState();

    // 腿十三：名册持有未确认停用候选时，base 候选（清空选择）不免凭证
    // ——重注回已确认组合仍是正式切换；且无凭证 ⇒ 先清理过期候选并恢复上一
    // 已确认（可用性），不冒充 confirmed。
    const leg13 = await primeWithChoices(['hang-lease-second']);
    submitTrusted(passCredential());
    await settle(250);
    assert.equal(readApplications()['dsh-async'].status, 'unconfirmed',
      '读回超时 ⇒ 在册代是未确认停用候选（前置）');
    seedSnapshot(resolveConfig({ tokenOptimization: true, tokenPresetChoices: {} }));
    notifySettingsChanged();
    await settle(60);
    record = readApplications()['dsh-async'];
    assert.notEqual(record.status, 'confirmed',
      'base ≠ 在册代 ⇒ 免凭证豁免不成立（同组合须在册代就是已确认组合）');
    assert.equal(leg13.registry.calls.register, 3, '过期候选被清理并恢复上一已确认（注册面不滞留旧停用候选）');
    assert.equal(findRow(leg13.registry.definitions.get('dsh-async').plugins, REF.workflowPtc).disabled,
      undefined, '名册回基线');
    await leg13.run.dispose();
    clearSnapshot();
    resetTokenStopState();

    // 腿十四：A→不同 B（**无凭证**）并发三档
    // ——A 已注、确认读回在途时保存异组合 B（无凭证）并广播 ⇒ B 的求值接管：
    // 上一已确认组合在名册保持可用（不空窗）、无冒报、无过期候选滞留。
    // **受控屏障**（waitBarrier——装置进入 await 即唤起，不靠定时猜测）；
    // 健康档带 bind-agent（A 证据齐全，80ms 清单悬置）、失配档用预算内 60ms
    // 异代键装置（明确 mismatch，非超时）、超时档租约悬置 150ms＞预算。
    for (const [leg14Name, leg14Script, leg14Marker] of [
      ['健康', ['bind-agent', 'hang-inventory-second'], 'inventory-hang-2'],
      ['失配', ['bind-agent', 'skew-second-fast'], 'lease-skew-2.2'],
      ['超时', ['bind-agent', 'hang-lease-second'], 'lease-hang-2.2']
    ]) {
      const leg14 = await primeWithChoices(leg14Script);
      submitTrusted(passCredential());
      await leg14.registry.waitBarrier(leg14Marker); // A 确在确认 await 中（受控屏障）
      seedSnapshot(resolveConfig({ tokenOptimization: true, tokenPresetChoices: legBChoices })); // 异组合 B，无 B 凭证
      notifySettingsChanged();
      await settle(400);
      record = readApplications()['dsh-async'];
      assert.ok(leg14.registry.log.includes(leg14Marker),
        `${leg14Name}腿装置自检：A 在确认 await 中（${leg14Marker}）`);
      assert.equal(leg14.registry.calls.register, 3, `${leg14Name}腿：可用性维护照常（恰一次恢复注册）`);
      assert.notEqual(record.status, 'confirmed', `${leg14Name}腿：B 无凭证 ⇒ 不确认（无冒报）`);
      assert.ok(!String(record.diagnostic ?? '').includes('apply failed'),
        `${leg14Name}腿：过期尝试不发布旧失败`);
      assert.match(String(record.diagnostic), /trial-evidence/, `${leg14Name}腿：状态面是 B 的当前读数（缺凭证）`);
      assert.equal(findRow(leg14.registry.definitions.get('dsh-async').plugins, REF.workflowPtc).disabled,
        undefined, `${leg14Name}腿：名册回上一已确认组合（不空窗）`);
      await leg14.run.dispose();
      clearSnapshot();
      resetTokenStopState();
    }

    // 腿十五：恢复未确认（清单悬置）的克隆留在名册
    // 清除停用设置后**不得**因产物摘要相同直接转 confirmed/appliedRevision。
    const leg15 = await primeWithChoices(['broken-second', 'hang-inventory-third']);
    submitTrusted(passCredential());
    await settle(250);
    record = readApplications()['dsh-async'];
    assert.equal(record.status, 'failed', '切换候选坏代 ⇒ 明确失败');
    assert.equal(record.restore?.status, 'restore-unconfirmed',
      '恢复代清单悬置 ⇒ 恢复未确认（克隆未经读回证实——前置）');
    seedSnapshot(resolveConfig({ tokenOptimization: true, tokenPresetChoices: {} }));
    notifySettingsChanged();
    await settle(80);
    record = readApplications()['dsh-async'];
    assert.notEqual(record.status, 'confirmed',
      '恢复未确认的克隆绝不因产物摘要相同转 confirmed（快径须绑实际确认过的 slot）');
    assert.notEqual(record.appliedRevision, 2, '不冒写 appliedRevision');
    assert.equal(leg15.registry.calls.register, 3, 'register 数不变（不抢注、不空窗）');
    await leg15.run.dispose();
    clearSnapshot();
    resetTokenStopState();

    // 腿十六：注册 Promise 迟到 rejection——不长期悬置：排一次复核
    // （按父尝试绑定），读回失配 ⇒ 恢复上一已确认、诊断如实（不留假 confirmed）。
    const leg16 = await primeWithChoices(['hang-reject-second']);
    submitTrusted(passCredential());
    await settle(130);
    assert.match(String(readApplications()['dsh-async'].diagnostic ?? ''),
      /register-observation-timeout/, '注册观察超时（前置）');
    await settle(250);
    record = readApplications()['dsh-async'];
    assert.equal(record.status, 'failed', '迟到 rejection 复核后如实记失败（代未入册）');
    assert.match(String(record.diagnostic), /generation-not-found/, '诊断＝代离开名册（非悬置）');
    assert.equal(record.restore?.status, 'restored', '复核路径恢复上一已确认（读回证实）');
    assert.equal(leg16.registry.calls.register, 3, '恰一次恢复注册');
    await leg16.run.dispose();
    clearSnapshot();
    resetTokenStopState();

    // 腿十七：已核实代收到restrict 登记表证据变化须重核降
    // 级——成功 Agent 之后另一绑定 Agent 失败 ⇒ session-restricted→unconfirmed＋
    // 诊断；失败记录撤销 ⇒ 证据恢复 ⇒ 快径回到逐会话事实状态（register 全程不增）。
    const leg17 = await primeWithChoices(['bind-agent']);
    submitTrusted(passCredential());
    await settle(60);
    assert.equal(readApplications()['dsh-async'].status, 'session-restricted',
      '前置：全部绑定 Agent 证据齐全（deny 代＝逐会话事实状态）');
    const leg17Register = leg17.registry.calls.register;
    const leg17Attempt = readRegistered('dsh-async').attempt;
    const leg17Failed = { id: 'agent-late-failed' };
    restrictLedger.set(leg17Failed, {
      presetId: 'dsh-async', attempt: leg17Attempt, dispose: undefined,
      failed: true, sessionId: 'agent-late-failed'
    });
    notifyRestrictLedgerChanged(); // 失败记录入账（host 对账写点同款通知）
    await settle(60);
    record = readApplications()['dsh-async'];
    assert.equal(record.status, 'unconfirmed', '任一绑定 Agent 失败 ⇒ 降级（不维持正式 confirmed）');
    assert.match(String(record.diagnostic), /agent-restrict-failed/, '诊断点名失败证据');
    assert.equal(leg17.registry.calls.register, leg17Register, '降级不换代（register 不增）');
    restrictLedger.delete(leg17Failed);
    notifyRestrictLedgerChanged();
    await settle(60);
    assert.equal(readApplications()['dsh-async'].status, 'session-restricted',
      '失败记录撤销 ⇒ 证据恢复 ⇒ 快径回到逐会话事实状态');
    assert.equal(leg17.registry.calls.register, leg17Register, '恢复确认同样不换代');
    await leg17.run.dispose();
    clearSnapshot();
    resetTokenStopState();

    // 腿十八：trial-gap 清理遇在册注册仍在途——不抢注（slot busy）、
    // 清理延后如实上报（不被缺凭证诊断掩盖）。
    const leg18 = await primeWithChoices(['hang-second-long']);
    submitTrusted(passCredential());
    await settle(40);
    seedSnapshot(resolveConfig({ tokenOptimization: true, tokenPresetChoices: {
      'dsh-async': { guidance: ['batchFiles'] } } }));
    notifySettingsChanged();
    await settle(300);
    record = readApplications()['dsh-async'];
    assert.equal(leg18.registry.calls.register, 2, '在册注册仍在途 ⇒ 不排恢复注册（避免 slot busy）');
    assert.match(String(record.diagnostic), /stale-cleanup-pending/, '清理延后如实上报');
    await leg18.run.dispose();
    clearSnapshot();
    resetTokenStopState();

    // 腿十九：Agent 证据检查通过后、发布前（finally 的租约释放
    // await 期间）注入失败 ⇒ 发布前重核拦下——不确认、如实降级。
    const leg19 = await primeWithChoices(['bind-agent', 'hang-release-second']);
    submitTrusted(passCredential());
    await settle(10); // barrier：检查已过，租约释放悬置中
    assert.ok(leg19.registry.log.includes('lease-release-hang-2.2'),
      '装置自检：证据检查后处于租约释放 await 窗口');
    const leg19Failed = { id: 'agent-race-failed' };
    restrictLedger.set(leg19Failed, {
      presetId: 'dsh-async', attempt: readRegistered('dsh-async').attempt,
      dispose: undefined, failed: true, sessionId: 'agent-race-failed'
    });
    notifyRestrictLedgerChanged();
    await settle(200);
    record = readApplications()['dsh-async'];
    assert.equal(record.status, 'unconfirmed', '检查后到达的失败在发布前被重核拦下（不得确认）');
    assert.match(String(record.diagnostic), /agent-restrict-failed/, '诊断点名迟到失败');
    assert.equal(record.appliedRevision, undefined, '不冒写 appliedRevision');
    assert.equal(leg19.registry.calls.register, 2, '不额外注册');
    restrictLedger.delete(leg19Failed);
    await leg19.run.dispose();
    clearSnapshot();
    resetTokenStopState();

    // 腿二十：一 Agent 的 restrict 抛错、另一成功——首挂 catch 为
    // 抛错 Agent 落 failed 登记并通知 ⇒ 活绑定全集有代表，不误 confirm。
    const leg20 = await primeWithChoices(['bind-agent-mixed']);
    submitTrusted(passCredential());
    await settle(80);
    record = readApplications()['dsh-async'];
    assert.equal(record.status, 'unconfirmed', '抛错 Agent 有 failed 登记代表 ⇒ 不确认（成功登记不冒充全集）');
    assert.match(String(record.diagnostic), /agent-restrict-failed/, '诊断点名失败 Agent');
    await leg20.run.dispose();
    clearSnapshot();
    resetTokenStopState();

    // 腿二十一：trial-gap 迟到恢复按活保存独立重核——(a) B 仍是当前
    // 保存 ⇒ 迟到恢复如实发布（unconfirmed＋restore restored，凭证缺失不是失
    // 败）；(b) 恢复应答前又换了保存 ⇒ 不写旧结论。装置：hang-third-long（恢复
    // 注册 #3 悬置 400ms ⇒ 恢复观察超时落初始读数，迟到应答后 lateConfirm 复核）。
    const leg21a = await primeWithChoices(['hang-third-long']);
    submitTrusted(passCredential());
    await settle(30); // A（stop）切换完成，在册
    seedSnapshot(resolveConfig({ tokenOptimization: true, tokenPresetChoices: legBChoices }));
    notifySettingsChanged();
    await settle(170); // B 求值：trial 缺 ⇒ 维护 drain＋恢复注册 #3 悬置 ⇒ 观察超时落初始读数（应答 ~445ms 未到）
    record = readApplications()['dsh-async'];
    assert.equal(record.restore?.status, 'restore-unconfirmed', '前置：恢复观察超时（迟到应答待复核）');
    await settle(350); // 迟到应答：活保存仍是 B ⇒ 维护口径如实发布
    record = readApplications()['dsh-async'];
    assert.equal(record.status, 'unconfirmed', '维护路径迟到恢复不写 failed（凭证缺失不是失败）');
    assert.equal(record.restore?.status, 'restored', '迟到恢复经读回证实并如实发布');
    assert.match(String(record.diagnostic), /trial-evidence/, '状态面仍是 B 的缺凭证读数');
    assert.equal(leg21a.registry.calls.register, 3, '恰一次恢复注册');
    await leg21a.run.dispose();
    clearSnapshot();
    resetTokenStopState();

    const leg21b = await primeWithChoices(['hang-third-long']);
    submitTrusted(passCredential());
    await settle(30);
    seedSnapshot(resolveConfig({ tokenOptimization: true, tokenPresetChoices: legBChoices }));
    notifySettingsChanged();
    await settle(100); // 恢复注册悬置中（应答未到）
    seedSnapshot(resolveConfig({ tokenOptimization: true, tokenPresetChoices: {
      'dsh-async': { disabledPlugins: [REF.workflowPtc], disabledTools: [REF.scheduleView] } } })); // 又换保存（不广播）
    await settle(450);
    record = readApplications()['dsh-async'];
    //跨 await 后按活保存重核 ⇒ 过期 B 的维护读数**不落盘**（初始
    // 写被拦；C 未广播 ⇒ 无求值义务，状态面保持上一终态——不短暂发布过期 B）。
    assert.notEqual(record.status, 'failed', '维护口径不误写 failed');
    assert.ok(!String(record.diagnostic ?? '').includes('trial-evidence'),
      '不短暂发布过期 B（无旧缺凭证结论落盘）');
    assert.ok(record.restore === undefined || record.restore.status !== 'restored',
      '迟到恢复不发布旧结论');
    await leg21b.run.dispose();
    clearSnapshot();
    resetTokenStopState();

    // 腿二十二：已知未应用项（skipped/unmatched）不得冒整组
    // office_convert 的父插件行是 !!js 条件（miniBaseline 的 tool-office 即此
    // 形态）⇒ 合成 skipped 非空：即使凭证齐全且在册，也不得 confirmed/
    // appliedRevision；快径（同组合再广播）同口径。
    const leg22 = await primeWithChoices(['bind-agent']);
    seedSnapshot(resolveConfig({ tokenOptimization: true, tokenPresetChoices: {
      'dsh-async': { disabledPlugins: [REF.workflowPtc], disabledTools: [REF.scheduleView, REF.officeConvert] } } }));
    notifySettingsChanged();
    await settle(30); // 修订递增（新保存）
    submitTrusted(passCredential());
    notifySettingsChanged();
    await settle(80);
    record = readApplications()['dsh-async'];
    assert.equal(record.status, 'unconfirmed', '已知未应用项 ⇒ 不 confirmed（不冒整组）');
    assert.equal(record.appliedRevision, undefined, 'appliedRevision 不发布');
    assert.match(String(record.diagnostic), /skipped-unmatched/, '诊断列出未应用项');
    assert.match(String(record.diagnostic), /parent-conditional/, '诊断点名跳过原因');
    const leg22Register = leg22.registry.calls.register;
    notifySettingsChanged();
    await settle(80);
    record = readApplications()['dsh-async'];
    assert.equal(record.status, 'unconfirmed', '快径同口径：skipped 非空 ⇒ 仍不 confirmed');
    assert.equal(record.appliedRevision, undefined, '快径不发布 appliedRevision');
    assert.equal(leg22.registry.calls.register, leg22Register, '不因部分状态反复换代');
    await leg22.run.dispose();
    clearSnapshot();
    resetTokenStopState();

    // 腿二十三（真序列）：A（整组·行停）确认 → B（deny）到
    // session-restricted（部分代在册）→ C（有凭证）切换失败 ⇒ 恢复 **A 整组**
    //（不是 B 部分代）＋凭证 previousConfirmedRevision 绑定回到 A 的修订。
    const legAWhole = { 'dsh-async': { disabledPlugins: [REF.workflowPtc] } };
    // bind-agent 只在标记行 denyTools 非空的代上生效（B＝gen3 取证；C 的切换
    // 落在第 5 次注册——B 之后有一次 trial-gap 维护恢复 A——该代整组无 deny ⇒
    // 标记不装载，marker-skew-fifth 的异代 attempt 保持——失配）。
    const leg23 = await primeWithChoices(['bind-agent', 'marker-skew-fifth']);
    seedSnapshot(resolveConfig({ tokenOptimization: true, tokenPresetChoices: legAWhole }));
    notifySettingsChanged();
    await settle(30); // 候选身份随新保存事件更新
    submitTrusted(passCredential());
    notifySettingsChanged();
    await settle(120); // A：整组确认
    record = readApplications()['dsh-async'];
    assert.equal(record.status, 'confirmed',
      `前置：A（整组·行停）确认（实际 ${record.status}：${String(record.diagnostic)}；register=${leg23.registry.calls.register}）`);
    const leg23ARevision = record.appliedRevision;
    // B：deny 部分代（有凭证）→ session-restricted（不覆盖恢复目标）。
    seedSnapshot(resolveConfig({ tokenOptimization: true, tokenPresetChoices: legBChoices }));
    notifySettingsChanged();
    await settle(30);
    submitTrusted(passCredential());
    notifySettingsChanged();
    await settle(120);
    record = readApplications()['dsh-async'];
    assert.equal(record.status, 'session-restricted', '前置：B（deny）到逐会话事实状态（部分代在册）');
    // C：又一组合（有凭证）——切换落第 5 代、标记失配 ⇒ 明确失败并恢复。
    seedSnapshot(resolveConfig({ tokenOptimization: true, tokenPresetChoices: {
      'dsh-async': { disabledPlugins: [REF.toolSchedule] } } }));
    notifySettingsChanged();
    await settle(30);
    submitTrusted(passCredential());
    notifySettingsChanged();
    await settle(250);
    record = readApplications()['dsh-async'];
    assert.equal(record.status, 'failed',
      `C 切换读回失配 ⇒ 明确失败（实际 ${record.status}：${String(record.diagnostic)}；register=${leg23.registry.calls.register}；restore=${JSON.stringify(record.restore ?? null)}）`);
    assert.equal(record.restore?.status, 'restored', '恢复经读回证实');
    const restoredDef = leg23.registry.definitions.get('dsh-async');
    assert.equal(findRow(restoredDef.plugins, REF.workflowPtc).disabled, true,
      '恢复目标＝A 整组确认（workflow-ptc 行停），不是 B 的 session-restricted 部分代');
    assert.deepEqual(restoredDef.plugins
      .find((row) => row?.id === MARKER_ROW_ID).config.denyTools, [],
      '恢复代 denyTools 为空（整组——deny 部分代不进 confirmedSlot）');
    assert.equal(readCandidate('dsh-async').previousConfirmedRevision, leg23ARevision,
      '凭证身份的 previousConfirmedRevision 绑定回 A 的整组修订（不被 B/C 污染）');
    await leg23.run.dispose();
    clearSnapshot();
    resetTokenStopState();

    // 腿二十四：A→B→A——摘要回潮不等于同一保存事件；以活快照
    // **修订号**绑定：A2（回到停用组合）经自己的求值到达 session-restricted，
    // 不吃 B 的旧结论、也不冒 B 的缺凭证状态。
    const leg24 = await primeWithChoices(['bind-agent']);
    submitTrusted(passCredential());
    await settle(80); // A：session-restricted
    assert.equal(readApplications()['dsh-async'].status, 'session-restricted', '前置：A 到达逐会话事实状态');
    seedSnapshot(resolveConfig({ tokenOptimization: true, tokenPresetChoices: legBChoices }));
    notifySettingsChanged();
    await settle(150); // B：无凭证 ⇒ unconfirmed（trial）
    assert.match(String(readApplications()['dsh-async'].diagnostic), /trial-evidence/,
      '前置：B 的缺凭证读数接管状态面');
    seedSnapshot(resolveConfig({ tokenOptimization: true, tokenPresetChoices: stopChoices }));
    notifySettingsChanged();
    await settle(30); // A2 摘要回到 A 但修订号已前进——新保存事件
    submitTrusted(passCredential()); // A2 的候选身份重新签署（旧凭证按修订失效）
    notifySettingsChanged();
    await settle(200); // A2：自己的求值接管
    record = readApplications()['dsh-async'];
    assert.equal(record.status, 'session-restricted',
      'A→B→A：摘要回潮按修订号识别为新保存事件，A2 经自身求值回到逐会话事实状态');
    assert.ok(!String(record.diagnostic ?? '').includes('trial-evidence'),
      '不吃 B 的旧缺凭证结论');
    assert.equal(leg24.registry.calls.register, 4,
      'A→B→A 全程恰四次注册（A 切换、B 维护恢复、A2 重新切换——B 已把名册恢复整组基线）');
    await leg24.run.dispose();
    clearSnapshot();
    resetTokenStopState();

    // 腿二十四b：ABA 竞态——B 与 A₂ 都
    // 在 A₁ 的确认读回 await 内**经真实 attachSnapshotSource 的 loader/
    // volatile-update 回调连续提交**（每次回调各提交生效一份快照；两个动态 import
    // 广播都只见最终 A₂——通知时刻若按摘要计数，同批会漏掉 B，A₁ 冒充确认
    // attempt=37:s3）；A₁ 不确认、旧凭证不冒充 A₂、A₂ 作为新保存事件自行求值
    //（新签署凭证后确认）。受控连续两份同批快照为设计登记的受控形态（正常
    // 设置页保存带文件锁不同 tick）。
    const sharedSave = captureSettingsSharedState();
    const sharedValidation = captureConfigValidationState();
    const leg24b = await primeWithChoices(['bind-agent', 'hang-inventory-second']);
    const liveConfig = { ...resolveConfig({ tokenOptimization: true, tokenPresetChoices: legAWhole }) };
    const leg24bListeners = new Map();
    const leg24bCtx = {
      on: (name, cb) => { leg24bListeners.set(name, cb); return () => { leg24bListeners.delete(name); }; },
      logger: { warn: () => {} }
    };
    const leg24bWiring = attachSnapshotSource(leg24bCtx, liveConfig); // 首播＝A₁ 提交生效
    assert.equal(leg24bWiring.seeded, true, '装置自检：首播快照提交生效');
    notifySettingsChanged();
    await settle(30); // 候选身份随新保存事件更新
    submitTrusted(passCredential());
    notifySettingsChanged();
    await leg24b.registry.waitBarrier('inventory-hang-2'); // A₁ 确在确认读回 await 中
    liveConfig.tokenPresetChoices = legBChoices; // 原地改（闭包捕获对象本身）
    leg24bListeners.get('loader/volatile-update')(); // B 提交生效（广播 import 迟到只见最终值）
    await settle(4);
    liveConfig.tokenPresetChoices = legAWhole;
    leg24bListeners.get('loader/volatile-update')(); // A₂ 提交生效（摘要回到 A₁）
    await settle(250);
    record = readApplications()['dsh-async'];
    assert.notEqual(record.status, 'confirmed',
      'A₁ 不确认：B→A₂ 在确认 await 窗口内到达 ⇒ 保存身份已前进（修订号口径会吞掉这两次保存）');
    assert.equal(record.appliedRevision, undefined, 'appliedRevision 不发布');
    assert.match(String(record.diagnostic), /trial-evidence/,
      '旧凭证不冒充 A₂（A₂ 候选缺自己的凭证——按修订失效）');
    submitTrusted(passCredential()); // A₂ 的候选身份重新签署
    notifySettingsChanged();
    await settle(200);
    record = readApplications()['dsh-async'];
    assert.equal(record.status, 'confirmed', 'A₂ 作为新保存事件自行求值（新凭证签署后确认）');
    assert.equal(record.appliedRevision, record.savedRevision, 'A₂ 的确认绑定自己的修订');
    assert.equal(record.generationAttempt, readRegistered('dsh-async').attempt,
      'confirmed 记录带在册代标记身份（与装载登记 attempt 同源）');
    leg24bWiring.dispose?.();
    restoreSettingsSharedState(sharedSave);
    restoreConfigValidationState(sharedValidation);
    await leg24b.run.dispose();
    clearSnapshot();
    resetTokenStopState();
    setTrialSigningKeyForTests(null);
  });

  hostTest(HOST_TEST_TITLES[5], async () => {
    resetTokenStopState();
    clearSnapshot();
    resetFullEvaluationsForTests();
    const registry = fakeRegistry();
    const instance = new PresetAssembly(fakeHostCtx(registry), miniBaseline());
    const { dispose } = await runInit(instance);
    assert.equal(readApplications()['dsh-async'].status, 'confirmed',
      '快照缺席时装载基线（宿主行不在本模块实例是合法状态）');
    // 快照在装载之后到达（宿主行首播不广播——提交生效监听排队求值；退避 tick 由
    // 提交生效事件接手撤销，不补第二路）。
    seedSnapshot(resolveConfig({
      tokenOptimization: true,
      tokenPresetChoices: { 'dsh-async': { disabledPlugins: [REF.workflowPtc] } }
    }));
    await new Promise((resolve) => { setTimeout(resolve, 200); });
    const record = readApplications()['dsh-async'];
    assert.equal(record.savedRevision, 1, '后到快照按已存选择计初始修订 1（两个装载顺序都反馈已存选择）');
    assert.equal(record.status, 'unconfirmed', '随后按分阶段协议求值（缺凭证＝未确认缺口）');
    assert.match(String(record.diagnostic), /trial-evidence-missing|试装/);
    assert.equal(fullEvaluationsForTests(), 1,
      '窗口内首播提交生效 ⇒ 恰一次完整求值（提交生效事件接手撤销退避 tick——同保存身份零双排）');
    await dispose();
    clearSnapshot();
    resetTokenStopState();
  });

  hostTest(HOST_TEST_TITLES[6], async () => {
    resetTokenStopState();
    clearSnapshot();
    resetFullEvaluationsForTests();
    // 退避表缩到 [1]：init 后 40ms 窗口已耗尽（重读放弃）——构造「宿主行装载慢于
    // 退避窗口」的冷启动形态（生产约 25.5s 窗口同理，只是时间尺度不同）。
    setLateSnapshotBackoffForTests([1]);
    try {
      const registry = fakeRegistry();
      const instance = new PresetAssembly(fakeHostCtx(registry), miniBaseline());
      const { dispose } = await runInit(instance);
      assert.equal(readApplications()['dsh-async'].status, 'confirmed',
        '快照缺席时装载基线（宿主行不在本模块实例是合法状态）');
      await new Promise((resolve) => { setTimeout(resolve, 40); });
      assert.equal(readApplications()['dsh-async'].status, 'confirmed',
        '窗口耗尽＝只放弃加速重读，不判失败（后到快照的入口保持敞开）');
      // 首播在窗口耗尽后提交生效：宿主行 apply 只 seedSnapshot（不广播
      // loader/volatile-update 只在提交时派发，装载首播没有事件）。
      seedSnapshot(resolveConfig({
        tokenOptimization: true,
        tokenPresetChoices: { 'dsh-async': { disabledPlugins: [REF.workflowPtc] } }
      }));
      await new Promise((resolve) => { setTimeout(resolve, 80); });
      const record = readApplications()['dsh-async'];
      assert.equal(record.savedRevision, 1,
        '提交生效事件本身触发重求值：后到快照按已存选择计初始修订 1（修前：窗口外的提交生效被丢弃，要等下一次设置变更才求值）');
      assert.equal(record.status, 'unconfirmed', '随后按分阶段协议求值（缺凭证＝未确认缺口）');
      assert.match(String(record.diagnostic), /trial-evidence-missing|试装/);
      assert.equal(fullEvaluationsForTests(), 1,
        '窗口耗尽后首播提交生效 ⇒ 恰一次完整求值');
      // 同摘要再提交生效（无关写入形态）：零触发、修订不伪增——提交生效触发器与广播
      // 触发器（T6d）同口径。
      seedSnapshot(resolveConfig({
        tokenOptimization: true,
        tokenPresetChoices: { 'dsh-async': { disabledPlugins: [REF.workflowPtc] } }
      }));
      await new Promise((resolve) => { setTimeout(resolve, 40); });
      assert.equal(readApplications()['dsh-async'].savedRevision, 1,
        '同摘要提交生效零触发（无关写入不伪增——提交生效触发器同口径）');
      assert.equal(fullEvaluationsForTests(), 1,
        '同摘要提交生效零完整求值（计数与 T6d 广播口径同）');
      await dispose();
    } finally {
      setLateSnapshotBackoffForTests(null);
      clearSnapshot();
      resetTokenStopState();
    }
  });

  hostTest(HOST_TEST_TITLES[7], async () => {
    resetTokenStopState();
    const root = new Context();
    const scopeKey = { name: 'attempt-9' };
    const scope = createScope(root, scopeKey);
    assert.equal(scopeOf(scope.ctx), scopeKey, '装置自检：真实 createScope 挂键');
    // 真实 Schemastery schema 腿：缺省 denyTools 经 default 补 []。
    const schemaConfig = TokenStopMarker.Config({
      attempt: 'a9', presetId: 'dsh-async', savedRevision: 4
    });
    assert.deepEqual(schemaConfig.denyTools, [], 'schema default 补空 denyTools');
    const denyAll = ['schedule_view', 'bogus_tool'];
    const marker = new TokenStopMarker(scope.ctx, {
      attempt: 'a9', presetId: 'dsh-async', savedRevision: 4, denyTools: denyAll
    });
    const iterator = marker[Service.init]();
    const first = await iterator.next();
    assert.equal(first.done, false);
    assert.deepEqual(markerRegistry.get(scopeKey), {
      presetId: 'dsh-async', attempt: 'a9', denyTools: denyAll
    }, '行装载即以所在代作用域键登记');
    // agent/created 首挂：整批被拒（bogus_tool 未知名）退化为
    // 逐条——合法项单独挂上，只有真正失败的条目入账。
    const restrictCalls = [];
    const effects = [];
    //假 effect 改**真 Cordis 语义**——注册即执行
    // execute、收集其返回的 disposer；detach 只能触发 disposer。替身若把 fn
    // 当清理延迟执行，会掩盖「清理当 execute ⇒ 注册即自撤」这类根错。
    const realEffect = (fn) => {
      const dispose = fn();
      const run = () => { try { dispose?.(); } catch { /* 幂等 */ } };
      effects.push(run);
      return run;
    };
    const agent = {
      id: 'session-9',
      ctx: {
        tools: {
          restrict: (filter) => {
            if (filter.deny.some((name) => name === 'bogus_tool')) {
              throw new Error('unknown tool');
            }
            restrictCalls.push([...filter.deny]);
            return () => {};
          }
        },
        effect: realEffect
      }
    };
    scope.ctx.emit('agent/created', { agent });
    await new Promise((resolve) => { setTimeout(resolve, 5); });
    assert.deepEqual(restrictCalls, [['schedule_view']],
      '整批被拒后退化为逐条：合法项单独挂上（独立合法项不因邻居被牵连）');
    const held = restrictLedger.get(agent);
    assert.equal(held.presetId, 'dsh-async', 'restrict 登记表条目带预设身份');
    assert.equal(held.attempt, 'a9', 'restrict 登记表条目记尝试身份');
    assert.equal(held.failed, undefined, '部分成功不是失败登记');
    const failure = (readRestrictFailures()['dsh-async'] ?? []).find((r) => r.attempt === 'a9');
    assert.equal(failure.attempt, 'a9', '首挂失败按该代 attempt 入账（分桶）');
    assert.deepEqual(failure.tools, ['bogus_tool'], '只入账真正失败的条目');
    assert.match(String(failure.diagnostic), /unknown tool/);
    assert.equal(held.partial, true, '部分失败的 applied 记录带 partial 标记');
    assert.deepEqual(held.failedTools, ['bogus_tool'], 'failedTools 记该 Agent 真正失败的条目');
    // 同代再加一个**全成功** Agent——detach 成功
    // Agent 不清预设级失败（同代仍有部分失败 Agent ⇒ 保留）；detach 部分失败
    // Agent（该代已无失败代表）才清。再加**另一个部分失败 Agent**
    //（失败 schedule_view、成功 bogus_tool）——两存活部分失败的登记聚合两 Agent
    // 的失败工具集合；detach 其一按存活者重算。
    const secondPartialAgent = {
      id: 'session-9c',
      ctx: {
        tools: {
          restrict: (filter) => {
            if (filter.deny.some((name) => name === 'schedule_view')) {
              throw new Error('denied by policy');
            }
            restrictCalls.push([...filter.deny]);
            return () => {};
          }
        },
        effect: realEffect
      }
    };
    scope.ctx.emit('agent/created', { agent: secondPartialAgent });
    await new Promise((resolve) => { setTimeout(resolve, 5); });
    const aggregated = (readRestrictFailures()['dsh-async'] ?? []).find((r) => r.attempt === 'a9');
    assert.deepEqual(aggregated.tools, ['bogus_tool', 'schedule_view'],
      '两存活部分失败 Agent 的登记聚合并集（不整条覆盖——修前单键只剩最后写入者的工具）');
    const fullSuccessAgent = {
      id: 'session-9b',
      ctx: {
        tools: { restrict: (filter) => { restrictCalls.push([...filter.deny]); return () => {}; } },
        effect: realEffect
      }
    };
    scope.ctx.emit('agent/created', { agent: fullSuccessAgent });
    await new Promise((resolve) => { setTimeout(resolve, 5); });
    const fullHeld = restrictLedger.get(fullSuccessAgent);
    assert.equal(fullHeld.failed, undefined, '全成功 Agent 无失败标记');
    assert.equal(fullHeld.partial, undefined, '全成功 Agent 无 partial 标记');
    // 世代回收：Agent 世代 effect 清理时restrict 登记表条目删除（驻留证据随 Agent 消失）。
    assert.equal(effects.length, 3, 'effect 三个 Agent 各挂一个');
    effects[2](); // detach 全成功 Agent
    assert.equal(restrictLedger.has(fullSuccessAgent), false, '全成功 Agent 世代回收 ⇒ restrict 登记表条目删除');
    assert.deepEqual((readRestrictFailures()['dsh-async'] ?? []).find((r) => r.attempt === 'a9')?.tools,
      ['bogus_tool', 'schedule_view'],
      'detach 全成功 Agent ⇒ 预设级失败聚合不变（两个部分失败 Agent 仍存活）');
    effects[0](); // detach 首个部分失败 Agent（bogus_tool 贡献者——仍存活 schedule_view 贡献者）
    assert.equal(restrictLedger.has(agent), false, 'Agent 世代回收 ⇒ restrict 登记表条目删除');
    assert.deepEqual((readRestrictFailures()['dsh-async'] ?? []).find((r) => r.attempt === 'a9')?.tools,
      ['schedule_view'],
      'detach 部分失败 Agent ⇒ 按存活者重算（只剩另一 Agent 的失败工具，不滞留已回收 Agent 的条目）');
    // 旧代迟到写入腿：旧代登记另立桶，不覆盖当前代 a9 桶。
    recordRestrictFailure('dsh-async', 'a8', ['office_convert'], 'late old generation');
    const bucketsNow = readRestrictFailures()['dsh-async'];
    assert.equal(bucketsNow.length, 2, '旧代迟到写入另立桶（与当前代并存）');
    assert.deepEqual(bucketsNow.find((r) => r.attempt === 'a9')?.tools, ['schedule_view'],
      '当前代桶不受旧代迟到写入影响');
    effects[1](); // detach 第二个部分失败 Agent（a9 已无失败代表）
    assert.equal(restrictLedger.has(secondPartialAgent), false, 'Agent 世代回收 ⇒ restrict 登记表条目删除');
    const afterLast = readRestrictFailures()['dsh-async'];
    assert.equal((afterLast ?? []).some((r) => r.attempt === 'a9'), false,
      'detach 部分失败 Agent（该代已无失败代表）⇒ 预设级失败按代清除');
    assert.equal(afterLast.length, 1, '旧代桶不受当前代清除影响（按代隔离）');
    assert.equal(afterLast[0].attempt, 'a8', '剩余桶是旧代迟到登记');
    //**真实 Cordis 生命周期**回归——Agent ctx 用真
    // createScope 作用域（无 tools ⇒ restrict 不可得 ⇒ 走 catch 落 failed 登记，
    // 清理挂真 ctx.effect）。反例（清理当 execute）：注册即执行 ⇒ restrict 登记表即写即
    // 删、失败登记即写即清；现行：运行中在册、scope.dispose 才回收。
    const liveRoot = new Context();
    const liveScope = createScope(liveRoot, { liveAgent: 1 });
    const liveAgent = { id: 'session-live', ctx: liveScope.ctx };
    scope.ctx.emit('agent/created', { agent: liveAgent });
    await new Promise((resolve) => { setTimeout(resolve, 5); });
    assert.equal(restrictLedger.get(liveAgent)?.failed, true,
      '真 ctx.effect 注册不触发清理：failed 登记在册（修前红＝注册即自撤，restrict 登记表查无）');
    assert.equal((readRestrictFailures()['dsh-async'] ?? []).some((r) => r.attempt === 'a9'), true,
      '真 ctx.effect 注册不触发清理：预设级失败登记在册');
    await liveScope.dispose();
    assert.equal(restrictLedger.has(liveAgent), false, '真 scope dispose ⇒ restrict 登记表条目回收');
    assert.equal((readRestrictFailures()['dsh-async'] ?? []).some((r) => r.attempt === 'a9'), false,
      '真 scope dispose ⇒ 预设级失败按代清除');
    // 处置：登记撤销、监听摘除（新 Agent 不再挂）。
    first.value();
    assert.equal(markerRegistry.has(scopeKey), false, '处置撤销登记');
    const callsBefore = restrictCalls.length;
    scope.ctx.emit('agent/created', { agent: {
      id: 'session-10',
      ctx: {
        tools: { restrict: (filter) => { restrictCalls.push([...filter.deny]); return () => {}; } },
        effect: (fn) => { try { fn?.(); } catch { /* 不再挂 */ } return () => {}; }
      }
    } });
    await new Promise((resolve) => { setTimeout(resolve, 5); });
    assert.equal(restrictCalls.length, callsBefore, '处置后监听已摘（新 Agent 不再挂）');
    await scope.dispose();
    resetTokenStopState();
  });

  hostTest(HOST_TEST_TITLES[8], async () => {
    resetTokenStopState();
    // 实际文档腿：readDocument 回读的注册文档（真实契约 content）驱动 deny 与
    // attempt；行清单镜像取装载登记（本包是同 ID 唯一写者）。
    const registry = fakeRegistry();
    const applied = synthesizeDefinition(miniBaseline(), {
      disabledPlugins: [REF.workflowPtc], disabledTools: [REF.scheduleView]
    }, { attempt: 'e8:1', presetId: 'dsh-async', savedRevision: 1 });
    registry.definitions.set('dsh-async', applied.definition);
    //代健康确证（resolve 读世代——不播种世代即健康 null ⇒ 行级 unknown）。
    registry.generations.set('dsh-async', { number: 1, key: { generation: 1 }, broken: undefined, leaseReads: 0 });
    recordBaseline('dsh-async', miniBaseline());
    recordRegistered('dsh-async', applied.definition);
    // 当前代（e8:1）已对 Agent 实际挂上 schedule_view deny（
    // restrict 条目「已停」＝deny 实际挂上，只在代内登记是 scheduled）。
    const appliedAgent = { id: 'agent-applied' };
    restrictLedger.set(appliedAgent, {
      presetId: 'dsh-async', attempt: 'e8:1', dispose: () => {}, applied: ['schedule_view'],
      sessionId: 'agent-applied'
    });
    // 受控装置无 cordis Service 基座：以原型构造（G11 成例），真实注册面由
    // 宿主行接线与实机验证覆盖。
    const service = Object.create(TokenStopStateService.prototype);
    service.ctx = fakeHostCtx(registry);
    service.readSnapshot = () => undefined;
    service.readHostVersion = () => '0.2.2-rc.5';
    const value = await service.state();
    assert.equal(value.hostVersion, '0.2.2-rc.5', '宿主版本随状态面下发（缺口明细用）');
    assert.deepEqual(Object.keys(value.presets), ['dsh-async']);
    const entry = value.presets['dsh-async'];
    assert.equal(entry.inventoryAvailable, true);
    const byId = Object.fromEntries(entry.items.map((item) => [item.id, item]));
    assert.equal(byId['workflow-ptc'].state, 'stopped', '行覆盖按实际注册文档取证');
    //目录级 stopped 只在整组 confirmed 时产出
    // ——应用状态未确认（或 session-restricted）时 deny 行 scheduled＋reason
    // 保留（client 按 reason 分流，不把仅挂限制当工具实际撤除）。
    assert.equal(byId['schedule_view'].state, 'scheduled',
      '应用未整组 confirmed ⇒ deny 行不冒 stopped（只有会话级证据）');
    assert.equal(byId['schedule_view'].reason, 'session-restriction-applied',
      'restrict 已停口径＝「该会话限制已挂」（会话级证据，不报整组已生效）');
    //单 Agent 挂限制不汇总冒充预设全局事实——逐 Agent 下发运行
    // 证据（会话身份＋applied），客户端按归属呈现。
    assert.deepEqual(entry.appliedEvidence, [{ sessionId: 'agent-applied', applied: ['schedule_view'] }],
      '运行证据按 Agent 下发（会话归属可见）');
    //预设级 stopped **不取并集**——同代另一已绑定 Agent 未挂该工具 ⇒
    // 该工具留在 scheduled（部分/未知），逐会话证据照发。
    const partialAgent = { id: 'agent-partial' };
    restrictLedger.set(partialAgent, {
      presetId: 'dsh-async', attempt: 'e8:1', dispose: () => {}, applied: [], sessionId: 'agent-partial'
    });
    const partialState = await service.state();
    const partialById = Object.fromEntries(partialState.presets['dsh-async'].items
      .map((item) => [item.id, item]));
    assert.equal(partialById['schedule_view'].state, 'scheduled',
      '缺任一已绑定 Agent 的 applied ⇒ 不冒充预设级 stopped（不取并集）');
    assert.deepEqual(partialState.presets['dsh-async'].appliedEvidence,
      [{ sessionId: 'agent-applied', applied: ['schedule_view'] }],
      '未挂任何工具的绑定 Agent 不编造证据行（空 applied 不列）');
    restrictLedger.delete(partialAgent);
    //绑定 Agent 的**失败记录计入分母**——一成功 Agent＋一完全失败
    // Agent 仍不推全局 stopped（行留 scheduled）＋失败会话计数随证据下发。
    const failedAgent = { id: 'agent-failed' };
    restrictLedger.set(failedAgent, {
      presetId: 'dsh-async', attempt: 'e8:1', dispose: undefined,
      failed: true, sessionId: 'agent-failed'
    });
    const failedState = await service.state();
    const failedById = Object.fromEntries(failedState.presets['dsh-async'].items
      .map((item) => [item.id, item]));
    assert.equal(failedById['schedule_view'].state, 'scheduled',
      '任一绑定 Agent 失败 ⇒ 预设级不冒充 stopped（失败计入分母）');
    assert.equal(failedState.presets['dsh-async'].restrictFailedSessions, 1,
      '失败会话计数随证据下发（restrictFailedSessions）');
    assert.deepEqual(failedState.presets['dsh-async'].appliedEvidence,
      [{ sessionId: 'agent-applied', applied: ['schedule_view'] }],
      '失败 Agent 不编造证据行（成功 Agent 的证据照发）');
    restrictLedger.delete(failedAgent);
    assert.equal(byId['subagent_codex'].state, 'absent');
    assert.equal(byId['tool-office'].state, 'absent',
      '条件表达式求值为关（rc.1 Office 探测缺席形态）⇒ 未供应（不列可关闭项）');
    assert.equal(entry.application.status, 'unconfirmed', '未登记应用状态 ⇒ 未确认（不冒充）');
    assert.equal(entry.generations.residentOld, false, '无 Agent 持旧代 ⇒ 驻留旧代不冒称');
    assert.equal(entry.generations.currentAttempt, 'e8:1', '当前代取实际文档标记行 attempt（content 解析）');

    // 文档优先腿：装载登记携带过期 attempt/deny ⇒ 文档定论（不按restrict 登记表推断）。
    recordRegistered('dsh-async', {
      rows: flattenRows(miniBaseline().plugins), denyTools: [], attempt: 'stale:0'
    });
    const driven = await service.state();
    const drivenSchedule = driven.presets['dsh-async'].items
      .find((item) => item.id === 'schedule_view');
    assert.equal(drivenSchedule.state, 'scheduled',
      '实际文档优先于装载登记（deny 名单以 content 为准；应用未整组 confirmed ⇒ scheduled＋reason）');
    //整组 confirmed ⇒ deny 行才 stopped。
    //：确认记录与当前在册代比对的是**在册代标记身份**
    // `generationAttempt`（求值序号 attempt 与在册代标记不必然相等——快径/就地
    // 确认/恢复各路径都会产生求值号≠标记身份的确认记录；任一身份缺席 ⇒ 不放行）。
    recordApplication('dsh-async', { status: 'confirmed', savedRevision: 1, appliedRevision: 1, attempt: '37:s3',
      generationAttempt: 'e8:1' });
    const wholeState = await service.state();
    const wholeById = Object.fromEntries(wholeState.presets['dsh-async'].items
      .map((item) => [item.id, item]));
    assert.equal(wholeById['schedule_view'].state, 'stopped',
      '整组 confirmed（在册代标记身份一致）⇒ deny 行 stopped（求值序号 37:s3 ≠ 在册标记 e8:1 不影响）');
    assert.equal(wholeById['schedule_view'].reason, 'session-restriction-applied');
    assert.equal(wholeState.presets['dsh-async'].application.status, 'confirmed',
      'RPC application 投影经同一整组证据 ⇒ confirmed');
    assert.equal(wholeState.presets['dsh-async'].application.appliedRevision, 1,
      '投影携带 appliedRevision（client「新会话已应用」据此判定）');
    //确认记录属**旧代**（generationAttempt 与当前在册代不一致
    // ——新 deny 代已入册、读回悬置）⇒ 目录与**应用投影**都不冒充（
    // 反例：响应头 application 仍 confirmed——头部/目录证据不同源）。
    recordApplication('dsh-async', { status: 'confirmed', savedRevision: 1, appliedRevision: 1, attempt: 'e8:0',
      generationAttempt: 'e8:0', diagnostic: 'stale-generation whole-group confirmation' });
    const staleGenState = await service.state();
    const staleGenById = Object.fromEntries(staleGenState.presets['dsh-async'].items
      .map((item) => [item.id, item]));
    assert.equal(staleGenById['schedule_view'].state, 'scheduled',
      '旧代 confirmed 不给新代目录放行 stopped（整组确认绑定代）');
    assert.equal(staleGenById['schedule_view'].reason, 'session-restriction-applied');
    assert.equal(staleGenState.presets['dsh-async'].application.status, 'unconfirmed',
      '旧代 confirmed 的 RPC application 投影降级 unconfirmed（头部不冒称）');
    assert.equal(staleGenState.presets['dsh-async'].application.appliedRevision, undefined,
      '降级投影不带 appliedRevision（client 不显示「新会话已应用」）');
    assert.match(String(staleGenState.presets['dsh-async'].application.diagnostic), /stale-generation/,
      '降级投影带 stale-generation 说明');
    //任一身份缺席（旧形态确认记录——无 generationAttempt）
    // ⇒ 不按整组确认（未知不放行）。
    recordApplication('dsh-async', { status: 'confirmed', savedRevision: 1, appliedRevision: 1, attempt: 'legacy:1' });
    const legacyState = await service.state();
    const legacyById = Object.fromEntries(legacyState.presets['dsh-async'].items
      .map((item) => [item.id, item]));
    assert.equal(legacyById['schedule_view'].state, 'scheduled',
      '确认记录无在册代标记身份（旧形态）⇒ 不放行 stopped（未知不放行）');
    assert.equal(legacyState.presets['dsh-async'].application.status, 'unconfirmed',
      '无代身份的 confirmed 投影同样降级 unconfirmed');
    recordApplication('dsh-async', { status: 'unconfirmed', savedRevision: 1 });

    //**版本读取 await 内换代**屏障腿——在册
    // e8:1→e8:2（新代文档已注册、确认读回未返回；应用记录仍是 e8:1 的
    // confirmed）时，最终回执必须按最后一次同步切片：实际文档重读在版本
    // await 之后（见 e8:2），确认记录的 generationAttempt e8:1 ≠ 当前在册
    // e8:2 ⇒ 应用头部与目录**共同降级**（修前：文档在版本 await 之前读 ⇒
    // RPC 仍回 confirmed/savedRevision=1/e8:1）。
    registry.definitions.set('dsh-async', applied.definition); // 复位 e8:1
    recordApplication('dsh-async', { status: 'confirmed', savedRevision: 1, appliedRevision: 1, attempt: 'e8:1',
      generationAttempt: 'e8:1' });
    let releaseVersion;
    const versionGate = new Promise((resolve) => { releaseVersion = resolve; });
    const slowService = Object.create(TokenStopStateService.prototype);
    slowService.ctx = fakeHostCtx(registry);
    slowService.readSnapshot = () => undefined;
    slowService.readHostVersion = () => versionGate;
    const slowState = slowService.state();
    await new Promise((resolve) => { setTimeout(resolve, 10); }); // 进入版本读取 await
    const switched = synthesizeDefinition(miniBaseline(), {
      disabledPlugins: [REF.workflowPtc], disabledTools: [REF.scheduleView]
    }, { attempt: 'e8:2', presetId: 'dsh-async', savedRevision: 2 });
    registry.definitions.set('dsh-async', switched.definition); // 版本窗口内换代（新代已注册）
    releaseVersion('0.2.2-rc.5');
    const slowValue = await slowState;
    const slowEntry = slowValue.presets['dsh-async'];
    assert.equal(slowEntry.application.status, 'unconfirmed',
      '版本 await 内换代 ⇒ 应用头部降级 unconfirmed（不以早读 attempt 配旧确认）');
    assert.equal(slowEntry.application.appliedRevision, undefined, '降级头部不带 appliedRevision');
    assert.match(String(slowEntry.application.diagnostic), /stale-generation/, '降级头部带 stale-generation 说明');
    const slowById = Object.fromEntries(slowEntry.items.map((item) => [item.id, item]));
    assert.equal(slowById['schedule_view'].state, 'scheduled',
      '同一证据下目录 deny 行共同降级（不给新代放行 stopped）');
    recordApplication('dsh-async', { status: 'unconfirmed', savedRevision: 1 });
    registry.definitions.set('dsh-async', applied.definition); // 复位 e8:1（屏障腿只观察、不改变后续腿的在册代）

    //**清单/健康绑定最终切片**屏障腿
    // 版本 await 内换清单（A 整组关 tool-schedule 父插件 → B 恢复父、仅 deny
    // schedule_view）时，目录不得用旧代清单给新代条目判 parent-disabled（修前：
    // 清单在版本 await 之前读 ⇒ schedule_view=parent-disabled）。新码清单在版本
    // 之后读 ⇒ B 的清单（父行 enabled）⇒ deny 行 scheduled；应用记录是换代前
    // 旧代 ⇒ 头部降级。
    const legRegisteredBefore = readRegistered('dsh-async');
    const defA = synthesizeDefinition(miniBaseline(),
      { disabledPlugins: [REF.toolSchedule], disabledTools: [] },
      { attempt: 'e8:3', presetId: 'dsh-async', savedRevision: 3 }).definition;
    const defB = synthesizeDefinition(miniBaseline(),
      { disabledPlugins: [], disabledTools: [REF.scheduleView] },
      { attempt: 'e8:4', presetId: 'dsh-async', savedRevision: 4 }).definition;
    registry.definitions.set('dsh-async', defA);
    recordRegistered('dsh-async', { rows: flattenRows(defA.plugins), denyTools: [], attempt: 'e8:3' });
    recordApplication('dsh-async', { status: 'unconfirmed', savedRevision: 3, diagnostic: 'switch-in-flight' });
    let releaseInventoryVersion;
    const inventoryGate = new Promise((resolve) => { releaseInventoryVersion = resolve; });
    const invService = Object.create(TokenStopStateService.prototype);
    invService.ctx = fakeHostCtx(registry);
    invService.readSnapshot = () => undefined;
    invService.readHostVersion = () => inventoryGate;
    const invState = invService.state();
    await new Promise((resolve) => { setTimeout(resolve, 10); }); // 进入版本 await（旧码在此前已读完旧代清单）
    registry.definitions.set('dsh-async', defB); // 版本窗口内换代：恢复父插件、仅 deny schedule_view
    recordRegistered('dsh-async', { rows: flattenRows(defB.plugins), denyTools: ['schedule_view'], attempt: 'e8:4' });
    releaseInventoryVersion('0.2.2-rc.5');
    const invValue = await invState;
    const invEntry = invValue.presets['dsh-async'];
    const invById = Object.fromEntries(invEntry.items.map((item) => [item.id, item]));
    assert.notEqual(invById['schedule_view'].state, 'parent-disabled',
      '版本窗口内换清单 ⇒ 不得用旧代清单给新代条目判 parent-disabled（修前红）');
    assert.equal(invById['schedule_view'].state, 'scheduled',
      '新代清单（父行 enabled）＋deny 登记 ⇒ deny 行 scheduled（未知不放行 stopped）');
    assert.equal(invEntry.application.status, 'unconfirmed', '应用记录是换代前旧代 ⇒ 头部共同降级');
    recordApplication('dsh-async', { status: 'unconfirmed', savedRevision: 1 });
    registry.definitions.set('dsh-async', applied.definition); // 复位 e8:1
    recordRegistered('dsh-async', legRegisteredBefore); // 复位装载登记

    //**跨第二预设复核屏障**——第一预设
    // （dsh-async）两遍文档读都是 A（换代落在第二预设 readDocument 的 await 内、
    // 且在第一预设复核之后）⇒ 复核遍检不出；修前竞态回执 generation=B/
    // application=unconfirmed 但 schedule_view=parent-disabled。修后：读窗口的
    // **注册变更戳**前后比对——窗口内 recordRegistered（换代注册）即递增 ⇒ 该
    // 预设文档弃用＋清单整体弃用 ⇒ 目录 unknown（不冒 parent-disabled）。
    const leg2RegisteredBefore = readRegistered('dsh-async');
    const defA2 = synthesizeDefinition(miniBaseline(),
      { disabledPlugins: [REF.toolSchedule], disabledTools: [REF.scheduleView] },
      { attempt: 'e8:5', presetId: 'dsh-async', savedRevision: 5 }).definition;
    const defB2 = synthesizeDefinition(miniBaseline(),
      { disabledPlugins: [], disabledTools: [REF.scheduleView] },
      { attempt: 'e8:6', presetId: 'dsh-async', savedRevision: 6 }).definition;
    registry.definitions.set('dsh-async', defA2);
    recordRegistered('dsh-async', { rows: flattenRows(defA2.plugins), denyTools: ['schedule_view'], attempt: 'e8:5' });
    recordApplication('dsh-async', { status: 'unconfirmed', savedRevision: 5, diagnostic: 'switch-in-flight' });
    // 第二预设（在场即触发跨预设 await；文档缺席不影响本腿断言）。
    recordBaseline('dsh-async-create', miniBaseline());
    let createReads = 0;
    let releaseCreateVerify;
    const origReadDocument = registry.readDocument.bind(registry);
    registry.readDocument = (id) => {
      if (id === 'dsh-async-create') {
        createReads += 1;
        if (createReads === 2) {
          // 第二预设的**复核遍**读取悬置——换代插在这个 await 内（第一预设
          // 的复核已经拿到 A）。
          return new Promise((resolve) => { releaseCreateVerify = () => resolve(origReadDocument(id)); });
        }
      }
      return origReadDocument(id);
    };
    const crossService = Object.create(TokenStopStateService.prototype);
    crossService.ctx = fakeHostCtx(registry);
    crossService.readSnapshot = () => undefined;
    crossService.readHostVersion = () => '0.2.2-rc.5';
    const crossState = crossService.state();
    await new Promise((resolve) => { setTimeout(resolve, 20); }); // 进入第二预设复核 await
    assert.notEqual(releaseCreateVerify, undefined, '屏障就位（第二预设复核读取悬置）');
    registry.definitions.set('dsh-async', defB2); // 换代：恢复父插件、仅 deny schedule_view
    recordRegistered('dsh-async', { rows: flattenRows(defB2.plugins), denyTools: ['schedule_view'], attempt: 'e8:6' });
    releaseCreateVerify();
    const crossValue = await crossState;
    const crossEntry = crossValue.presets['dsh-async'];
    const crossById = Object.fromEntries(crossEntry.items.map((item) => [item.id, item]));
    assert.notEqual(crossById['schedule_view'].state, 'parent-disabled',
      '跨第二预设 await 内换代 ⇒ 复核两遍同读旧代也检不出——变更戳按写入时序降级（修前红＝parent-disabled）');
    assert.equal(crossById['schedule_view'].state, 'unknown',
      '读窗口内注册 ⇒ 该预设文档/清单证据链不可信 ⇒ 目录 unknown（不冒停用结论）');
    assert.equal(crossEntry.inventoryAvailable, false, '清单整体弃用（无代身份可绑定）');
    registry.readDocument = origReadDocument; // 还原
    forgetBaseline('dsh-async-create');

    //**复核超时按证据缺失**——第二遍 readDocument 悬置过 3s 上限
    // ⇒ 先读值不被复核确认 ⇒ 弃用（修前：保留先读 ⇒ 沿用旧代文档/清单，
    // schedule_view=parent-disabled）。修后 ⇒ 目录 unknown。
    registry.definitions.set('dsh-async', defA2);
    recordRegistered('dsh-async', { rows: flattenRows(defA2.plugins), denyTools: ['schedule_view'], attempt: 'e8:5' });
    let verifyReads = 0;
    registry.readDocument = (id) => {
      if (id === 'dsh-async') {
        verifyReads += 1;
        if (verifyReads === 2) return new Promise(() => {}); // 复核遍悬置 ⇒ safe() 3s 超时档
      }
      return origReadDocument(id);
    };
    const timeoutState = crossService.state();
    const timeoutValue = await timeoutState;
    const timeoutEntry = timeoutValue.presets['dsh-async'];
    const timeoutById = Object.fromEntries(timeoutEntry.items.map((item) => [item.id, item]));
    assert.notEqual(timeoutById['schedule_view'].state, 'parent-disabled',
      '复核超时 ⇒ 先读值无完整证据链 ⇒ 不冒停用结论（修前红＝保留先读判 parent-disabled）');
    assert.equal(timeoutById['schedule_view'].state, 'unknown', '复核超时按证据缺失 ⇒ 目录 unknown');
    assert.equal(timeoutEntry.inventoryAvailable, false, '复核失败同样弃用清单');
    registry.readDocument = origReadDocument; // 还原
    recordApplication('dsh-async', { status: 'unconfirmed', savedRevision: 1 });
    registry.definitions.set('dsh-async', applied.definition); // 复位 e8:1
    recordRegistered('dsh-async', leg2RegisteredBefore); // 复位装载登记

    //**撤销屏障腿**——第一预设 A 双遍读毕
    // 后仅**撤销**（clearRegistered＋移除 registry 定义，不注册 B、保留原应用
    // confirmed 记录）。修前：删除镜像不递增变更戳 ⇒ 窗口内撤销不被检出 ⇒
    // 已无在册代仍报 confirmed＋parent-disabled。修后：撤销与注册对读窗口同权
    // （戳递增）⇒ 文档/清单弃用＋在册缺席 ⇒ 应用 unconfirmed、目录 unknown。
    const leg3RegisteredBefore = readRegistered('dsh-async');
    registry.definitions.set('dsh-async', defA2);
    recordRegistered('dsh-async', { rows: flattenRows(defA2.plugins), denyTools: ['schedule_view'], attempt: 'e8:5' });
    recordApplication('dsh-async', { status: 'confirmed', savedRevision: 5, appliedRevision: 5, attempt: 'e8:5',
      generationAttempt: 'e8:5' });
    let createReads3 = 0;
    let releaseCreateVerify3;
    registry.readDocument = (id) => {
      if (id === 'dsh-async-create') {
        createReads3 += 1;
        if (createReads3 === 2) {
          return new Promise((resolve) => { releaseCreateVerify3 = () => resolve(Promise.reject(
            Object.assign(new Error('unknown preset: dsh-async-create'), { code: 'agent-preset/not-found' }))); });
        }
      }
      return origReadDocument(id);
    };
    recordBaseline('dsh-async-create', miniBaseline());
    const withdrawService = Object.create(TokenStopStateService.prototype);
    withdrawService.ctx = fakeHostCtx(registry);
    withdrawService.readSnapshot = () => undefined;
    withdrawService.readHostVersion = () => '0.2.2-rc.5';
    const withdrawState = withdrawService.state();
    await new Promise((resolve) => { setTimeout(resolve, 20); }); // 进入第二预设复核 await
    assert.notEqual(releaseCreateVerify3, undefined, '屏障就位（第二预设复核读取悬置）');
    clearRegistered('dsh-async', 'e8:5'); // 撤销镜像（生产同款 API——现递增变更戳）
    registry.definitions.delete('dsh-async'); // 宿主定义一并移除；不注册 B
    releaseCreateVerify3();
    const withdrawValue = await withdrawState;
    const withdrawEntry = withdrawValue.presets['dsh-async'];
    const withdrawById = Object.fromEntries(withdrawEntry.items.map((item) => [item.id, item]));
    assert.notEqual(withdrawEntry.application.status, 'confirmed',
      '在册代已撤销（镜像删除＋宿主定义移除）⇒ 应用投影不按已删代报 confirmed（修前红＝confirmed e8:5）');
    assert.notEqual(withdrawById['schedule_view'].state, 'parent-disabled',
      '撤销落在读窗口内 ⇒ 变更戳检出 ⇒ 目录不冒 parent-disabled（修前红）');
    assert.equal(withdrawById['schedule_view'].state, 'unknown', '撤销在途 ⇒ 证据链不可信 ⇒ 目录 unknown');
    assert.equal(withdrawEntry.inventoryAvailable, false, '清单整体弃用');
    registry.readDocument = origReadDocument; // 还原
    forgetBaseline('dsh-async-create');
    recordApplication('dsh-async', { status: 'unconfirmed', savedRevision: 1 });
    registry.definitions.set('dsh-async', applied.definition); // 复位 e8:1
    recordRegistered('dsh-async', leg3RegisteredBefore); // 复位装载登记

    //**撤销先于 RPC 屏障**——drain 已发起
    // （bump＋markWithdrawing 均在 RPC 开始**之前**——变更戳窗口比对检不出）、
    // 宿主已同步删定义（rc.5 registry:497-505 同步 definitions.delete 后 await
    // ready/collect——窗口真实存在）、release Promise 悬置、clear 未调用 ⇒ 在册
    // 镜像残旧（ledger 仍在 e8:5）＋文档 not-found。修前：currentAttempt 回退
    // 旧 ledger.attempt、整组检查只要求 ledger 存在 ⇒ 报 confirmed e8:5。修后：
    // **撤销中**持久标识在场 ⇒ 文档/清单按证据缺失＋整组检查不放行。
    registry.definitions.delete('dsh-async'); // 宿主注销已同步发生
    recordRegistered('dsh-async', { rows: flattenRows(defA2.plugins), denyTools: ['schedule_view'], attempt: 'e8:5' });
    recordApplication('dsh-async', { status: 'confirmed', savedRevision: 5, appliedRevision: 5, attempt: 'e8:5',
      generationAttempt: 'e8:5' });
    markWithdrawing('dsh-async'); // drain 已发起（先于 RPC；generations 残留 ⇒ resolve ok ⇒ healthy true）
    const stampsBeforeLeg = readRegistryStamps(); // RPC 前最后快照——此后零 bump
    const midStamps = readRegistryStamps();
    assert.equal(midStamps.get('dsh-async'), stampsBeforeLeg.get('dsh-async'),
      '装置核验：本轮 bump 全部发生在 RPC 开始之前（戳窗口比对不适用——检验的是撤销中标识）');
    const midService = Object.create(TokenStopStateService.prototype);
    midService.ctx = fakeHostCtx(registry);
    midService.readSnapshot = () => undefined;
    midService.readHostVersion = () => '0.2.2-rc.5';
    const midValue = await midService.state();
    const midEntry = midValue.presets['dsh-async'];
    const midById = Object.fromEntries(midEntry.items.map((item) => [item.id, item]));
    assert.notEqual(midEntry.application.status, 'confirmed',
      '撤销中（drain 已发起、宿主已删定义、release 未返回）⇒ 不按残旧镜像报 confirmed（修前红＝confirmed e8:5）');
    assert.equal(midById['schedule_view'].state, 'unknown', '撤销中 ⇒ 文档/清单证据缺失 ⇒ 目录 unknown');
    assert.equal(midEntry.inventoryAvailable, false, '撤销中同样弃用清单');
    recordApplication('dsh-async', { status: 'unconfirmed', savedRevision: 1 });
    registry.definitions.set('dsh-async', applied.definition); // 复位 e8:1
    recordRegistered('dsh-async', leg3RegisteredBefore); // 新代确证 ⇒ 撤销中标识解除＋复位装载登记
    // 查看者会话身份匹配旧代驻留会话时成立（residentOldForViewer）。
    const resident = { id: 'agent-old' };
    restrictLedger.set(resident, { presetId: 'dsh-async', attempt: 'e8:0', dispose: () => {}, sessionId: 'agent-old' });
    const residentState = await service.state();
    assert.equal(residentState.presets['dsh-async'].generations.residentOld, true,
      '活 Agent 持旧代限制 ⇒ 驻留证据为真');
    assert.deepEqual(residentState.presets['dsh-async'].generations.oldSessions, ['agent-old'],
      '旧代驻留会话身份随驻留证据下发');
    assert.equal(residentState.presets['dsh-async'].generations.residentOldForViewer, undefined,
      '查看者身份不可得（无 invocation）⇒ 保守不判定（客户端不显示「此会话」）');
    const viewerService = Object.create(TokenStopStateService.prototype);
    //查看者身份定论——rc.5 RemoteInvocation 只有 peer.id（连接期 Peer
    // 身份，types:353-381），与restrict 登记表的 sessionId（agent.id）异源；peer.id 即使字面
    // 等于驻留旧代会话 id 也不冒认（不做异源标识比较）⇒ 注记保守省略。
    viewerService.ctx = { ...fakeHostCtx(registry), invocation: { peer: { id: 'agent-old' } } };
    viewerService.readSnapshot = () => undefined;
    viewerService.readHostVersion = () => '0.2.2-rc.5';
    const viewerMatch = await viewerService.state();
    assert.notEqual(viewerMatch.presets['dsh-async'].generations.residentOldForViewer, true,
      'peer.id 字面同值也不置匹配（异源标识不比较——「此会话」注记不可达，失效安全）');
    viewerService.ctx = { ...fakeHostCtx(registry), invocation: { peer: { id: 'someone-else' } } };
    const viewerOther = await viewerService.state();
    assert.notEqual(viewerOther.presets['dsh-async'].generations.residentOldForViewer, true,
      '查看者不是驻留旧代会话 ⇒ 不匹配（不冒认）');
    assert.deepEqual(residentState.presets['dsh-async'].generations.oldAttempts, ['e8:0']);
    assert.deepEqual(residentGenerationEvidence('dsh-async').oldAttempts, ['e8:1', 'e8:0'],
    '无当前代对照时全部restrict 登记表条目计入（保守）；服务端按文档 attempt 过滤');
  assert.deepEqual(residentGenerationEvidence('dsh-async', 'e8:1').oldAttempts, ['e8:0'],
    '带当前代（服务端口径）核对：当前代登记条目不算驻留旧代');
    restrictLedger.delete(resident);

    // restrict 失败按当前代过滤：旧代失败不污染新代。
    recordRestrictFailure('dsh-async', 'e8:0', ['schedule_view'], 'old generation failure');
    const staleFailure = await service.state();
    assert.equal(staleFailure.presets['dsh-async'].restrictFailed, undefined, '旧代失败不外显');
    recordRestrictFailure('dsh-async', 'e8:1', ['schedule_view'], 'restrict unavailable');
    const failedProjection = await service.state();
    assert.deepEqual(failedProjection.presets['dsh-async'].restrictFailed.tools, ['schedule_view']);
    assert.match(String(failedProjection.presets['dsh-async'].restrictFailed.diagnostic), /restrict unavailable/);

    // 清单缺席：deny 路线与行路线都降级 unknown（行级 stopped 不再由
    // 登记镜像单独推出：读取失败不是反证也不是证据）。
    const degradedRegistry = fakeRegistry(['inventory-throw']);
    degradedRegistry.definitions.set('dsh-async', applied.definition);
    recordRegistered('dsh-async', applied.definition);
    const degradedService = Object.create(TokenStopStateService.prototype);
    degradedService.ctx = fakeHostCtx(degradedRegistry);
    degradedService.readSnapshot = () => undefined;
    const degraded = await degradedService.state();
    assert.equal(degraded.presets['dsh-async'].inventoryAvailable, false);
    const degradedById = Object.fromEntries(degraded.presets['dsh-async'].items
      .map((item) => [item.id, item]));
    assert.equal(degradedById['schedule_view'].state, 'unknown', 'deny 路线在清单缺席时降级 unknown');
    assert.equal(degradedById['workflow-ptc'].state, 'unknown',
      '行路线清单缺席同样 unknown（注册登记镜像单独不冒充运行证据）');
    assert.equal(degradedById['workflow-ptc'].reason, 'inventory-unavailable');

    // 外预设区分：名册在场、不在本包基线 ⇒ foreign——不冒充
    // 读取失败、不套用本包候选表。
    degradedRegistry.definitions.set('rwkv', { id: 'rwkv', plugins: [] });
    const withForeign = await degradedService.state();
    assert.equal(withForeign.presets.rwkv.foreign, true, '自建/第三方预设标记 foreign');
    assert.deepEqual(withForeign.presets.rwkv.items, []);

    // 候选身份与试装凭证入口（设计:988 分阶段①②）：state
    // 暴露候选三元组；trial RPC 入账（形态不符拒绝）、入账后可读。
    recordCandidate('dsh-async', { hostVersion: '0.2.2-rc.5', savedRevision: 2, digest: 'D2' });
    const withCandidate = await service.state();
    assert.deepEqual(withCandidate.presets['dsh-async'].candidate,
      { presetId: null, hostVersion: '0.2.2-rc.5', savedRevision: 2, digest: 'D2',
        declarationDigest: null, baseConfigDigest: null, artifactDigest: null,
        previousConfirmedRevision: null, at: withCandidate.presets['dsh-async'].candidate.at },
      '候选身份（身份八字段规范化形态）随状态面下发（试装工具按此交凭证）');
    await assert.rejects(() => service.trial({ verdict: { targetsOk: true } }),
      /presetId/, '无 presetId 的凭证拒绝入账');
    const trialReceipt = await service.trial({
      presetId: 'dsh-async', hostVersion: '0.2.2-rc.5', savedRevision: 2, digest: 'D2',
      verdict: { targetsOk: true, nonTargetsOk: true, rollbackOk: true }, at: Date.now()
    });
    assert.equal(trialReceipt.ok, true, 'trial 入账回执');
    assert.equal(readTrialCredential('dsh-async').digest, 'D2', '凭证可读（运行时只核对不试装）');
    //Remote 形态（invocation 在场）的 trial 走**核签路径**——真实
    // signer 签署才可信；无签名提交在 Remote 形态下不可信（进程内直调才免签）。
    setTrialSigningKeyForTests(Buffer.from('22'.repeat(32), 'hex'));
    const unsignedRemote = await viewerService.trial({
      presetId: 'dsh-async', hostVersion: '0.2.2-rc.5', savedRevision: 3, digest: 'D3',
      verdict: passVerdict, at: Date.now()
    });
    assert.equal(unsignedRemote.trusted, false, 'Remote 形态无签名 ⇒ 不可信（不因进程内测试装置免签）');
    const signedRemote = await viewerService.trial(signTrialCredential({
      presetId: 'dsh-async', hostVersion: '0.2.2-rc.5', savedRevision: 2, digest: 'D2',
      verdict: passVerdict, at: Date.now()
    }));
    assert.equal(signedRemote.trusted, true, 'Remote 形态真实 signer 签署 ⇒ 核签通过（sign→verify 往返成立）');
    assert.equal(signedRemote.accepted, true);
    setTrialSigningKeyForTests(null);
    resetTokenStopState();
  });

  // 两预设真实基线声明行的供应判定（T7/T8 供应判定腿）：候选表行身份
  // 锚必须与真实补丁声明行逐字命中——async_agent 是**顶层**行（dsh-async.patch.yml
  // :104 与 dsh-async-create.patch.yml:102，与 async-run/async-wait 并列，不在
  // delegation 组）；async_workflow 才在 delegation 组内。同时核清单 entryId 的
  // 两种宿主形态（挂载形 `组:子` 全路径／声明形裸子 id——见 rowMatchesRef 头注）
  // ——修前红＝锚指 delegation 组 ⇒ retained async_agent supplied:false
  // ＋声明形组行（workflow-ptc 等）一律 unknown。
  hostTest(HOST_TEST_TITLES[9], async () => {
    resetTokenStopState();
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const { loadYaml } = await import('../tools/validate-preset.mjs');
    const YAML = await loadYaml();
    const cases = [
      ['dsh-async.patch.yml', 'preset-dsh-async', 'dsh-async'],
      ['dsh-async-create.patch.yml', 'preset-dsh-async-create', 'dsh-async-create']
    ];
    // 清单两形态：挂载形（装载器 `父代:子` 组合，owner 前缀已由宿主剥去）／
    // 声明形（registry flattenRows 递归组只带裸子 id，实机清单即此形态）。
    const inventoryOf = (baselineRows, form) => baselineRows.map((r) => ({
      entryId: form === 'mounted' ? r.path.join(':') : r.path[r.path.length - 1],
      moduleName: r.module,
      enabled: r.disabled === 'expr' ? 'conditional' : r.disabled !== true
    }));
    for (const [file, rowId, presetId] of cases) {
      const doc = YAML.load(readFileSync(join(import.meta.dirname, '..', 'presets', file), 'utf8'));
      const row = (doc?.[0]?.insert ?? []).find((r) => r?.id === rowId);
      assert.ok(row !== undefined, `${file}：预设声明行在场`);
      const baselineRows = flattenRows(row.config.plugins);
      // 装置锚：真实声明行的位置形态（顶层/delegation 组）与本测试判据同源。
      assert.ok(baselineRows.some((r) => r.path.join('/') === 'async-agent' && r.module === 'dsh-async-tools' && r.tool === 'async_agent'),
        `${file}：async_agent 真实基线行在顶层（无 delegation 前缀）`);
      assert.ok(baselineRows.some((r) => r.path.join('/') === 'delegation/async-workflow' && r.module === 'dsh-async-tools' && r.tool === 'async_workflow'),
        `${file}：async_workflow 真实基线行在 delegation 组内`);
      for (const form of ['mounted', 'declared']) {
        const catalog = synthesizeCatalog({
          baselineRows,
          inventoryRows: inventoryOf(baselineRows, form),
          registeredRows: [], registeredDenyTools: [], appliedDenyTools: []
        });
        const byId = Object.fromEntries(catalog.items.map((item) => [item.id, item]));
        assert.equal(byId['workflow-ptc'].state, 'enabled',
          `${file}·${form} 形：workflow-ptc 组内行读得到（修前红＝${form === 'declared' ? '声明形 unknown' : '锚形态失配'}）`);
        assert.deepEqual(byId['workflow-ptc'].affects, [{ id: 'async_workflow', supplied: true }],
          `${file}·${form} 形：async_workflow delegation 锚 supplied:true`);
        assert.deepEqual(byId['workflow-ptc'].retained, [{ id: 'async_agent', supplied: true }],
          `${file}·${form} 形：async_agent 顶层锚 supplied:true（修前红＝锚指 delegation 组 ⇒ supplied:false）`);
        // 行级（基线声明面）供应判定：顶层锚在真实基线里命中。
        assert.equal(byId['schedule_view'].state, 'enabled', `${file}·${form} 形：无停用选择且行清单在场 ⇒ enabled（非 unknown）`);
      }
    }
    // rowMatchesRef 严格全路径（全路径不变量保持）——确认与级联
    // （preset-assembly inventoryProblem）沿用它：声明形裸 id **不命中**
    //（若把布尔并入裸行回退匹配，`.find` 首命中会误认组外同名末段行——
    // 确认/级联在声明形（无全路径）读不到目标行 ⇒ 按缺口不确认、不操作）。
    assert.equal(rowMatchesRef({ entryId: 'delegation:async-agent', moduleName: 'dsh-async-tools' },
      { path: ['delegation', 'async-agent'], module: 'dsh-async-tools' }), true, '挂载形全路径命中');
    assert.equal(rowMatchesRef({ entryId: 'async-agent', moduleName: 'dsh-async-tools' },
      { path: ['async-agent'], module: 'dsh-async-tools' }), true, '顶层行两形态同串命中');
    assert.equal(rowMatchesRef({ entryId: 'workflow-ptc', moduleName: '@deepseek-ai/dsh-workflow-ptc' },
      { path: ['delegation', 'workflow-ptc'], module: '@deepseek-ai/dsh-workflow-ptc' }), false,
      'rowMatchesRef 严格全路径：声明形裸 id 不命中（确认/级联不取末段回退）');
    assert.equal(rowMatchesRef({ entryId: 'other:workflow-ptc', moduleName: '@deepseek-ai/dsh-workflow-ptc' },
      { path: ['delegation', 'workflow-ptc'], module: '@deepseek-ai/dsh-workflow-ptc' }), false, '挂载形跨组同末段不互认');
    assert.equal(rowMatchesRef({ entryId: null, moduleName: '@deepseek-ai/dsh-workflow-ptc' },
      { path: ['delegation', 'workflow-ptc'], module: '@deepseek-ai/dsh-workflow-ptc' }), false, 'entryId 缺席不命中');
    // matchInventoryRow（目录专用）：全清单全路径优先＋声明形单一末段回退＋
    // 冲突 unknown。
    assert.equal(matchInventoryRow([
      { entryId: 'workflow-ptc', moduleName: '@deepseek-ai/dsh-workflow-ptc', enabled: false },
      { entryId: 'delegation:workflow-ptc', moduleName: '@deepseek-ai/dsh-workflow-ptc', enabled: true }
    ], { path: ['delegation', 'workflow-ptc'], module: '@deepseek-ai/dsh-workflow-ptc' })?.enabled, true,
      '全路径命中优先（裸行在前不抢——修前红＝.find 首命中误认）');
    assert.equal(matchInventoryRow([
      { entryId: 'workflow-ptc', moduleName: '@deepseek-ai/dsh-workflow-ptc', enabled: false }
    ], { path: ['delegation', 'workflow-ptc'], module: '@deepseek-ai/dsh-workflow-ptc' },
    [{ path: ['delegation', 'workflow-ptc'], module: '@deepseek-ai/dsh-workflow-ptc' }])?.enabled, false,
      '声明形单一末段回退命中（基线身份唯一过判）');
    assert.equal(matchInventoryRow([
      { entryId: 'workflow-ptc', moduleName: '@deepseek-ai/dsh-workflow-ptc', enabled: false }
    ], { path: ['delegation', 'workflow-ptc'], module: '@deepseek-ai/dsh-workflow-ptc' },
    [
      { path: ['workflow-ptc'], module: '@deepseek-ai/dsh-workflow-ptc' },
      { path: ['delegation', 'workflow-ptc'], module: '@deepseek-ai/dsh-workflow-ptc' }
    ]), undefined, '声明形末段回退须基线身份唯一：基线含顶层同名行 ⇒ 歧义 unknown');
    assert.equal(matchInventoryRow([
      { entryId: 'workflow-ptc', moduleName: '@deepseek-ai/dsh-workflow-ptc', enabled: false },
      { entryId: 'workflow-ptc', moduleName: '@deepseek-ai/dsh-workflow-ptc', enabled: true }
    ], { path: ['delegation', 'workflow-ptc'], module: '@deepseek-ai/dsh-workflow-ptc' }), undefined,
      '跨组声明形同 id 同模块两条 ⇒ 冲突 unknown（不冒称）');
    assert.equal(matchInventoryRow([
      { entryId: 'other:workflow-ptc', moduleName: '@deepseek-ai/dsh-workflow-ptc', enabled: false },
      { entryId: 'delegation:workflow-ptc', moduleName: '@deepseek-ai/dsh-workflow-ptc', enabled: true }
    ], { path: ['delegation', 'workflow-ptc'], module: '@deepseek-ai/dsh-workflow-ptc' })?.enabled, true,
      '跨组全路径行不参与末段回退计数（唯一全路径命中即用）');
    assert.equal(matchInventoryRow([
      { entryId: 'workflow-ptc', moduleName: 'some/other-module' }
    ], { path: ['delegation', 'workflow-ptc'], module: '@deepseek-ai/dsh-workflow-ptc' }), undefined,
      'module 不同串不命中');
    // 目录端到端回归腿：
    const baselineRows2 = flattenRows(miniBaseline().plugins);
    // ①同模块裸行 disabled 在前＋真实全路径 enabled 在后 ⇒ 目录
    // enabled/stoppable——修前红＝.find 首命中按裸行误报 stopped。
    const priorityInventory = [
      { entryId: 'workflow-ptc', moduleName: '@deepseek-ai/dsh-workflow-ptc', enabled: false },
      { entryId: 'delegation:workflow-ptc', moduleName: '@deepseek-ai/dsh-workflow-ptc', enabled: true },
      { entryId: 'delegation:tool-subagent', moduleName: '@deepseek-ai/dsh-tool-subagent', enabled: true },
      { entryId: 'tool-schedule', moduleName: '@deepseek-ai/dsh-tool-schedule', enabled: true },
      { entryId: 'time-context', moduleName: '@deepseek-ai/dsh-time-context', enabled: true },
      { entryId: 'tool-office', moduleName: '@deepseek-ai/dsh-tool-office', enabled: true },
      { entryId: 'present', moduleName: '@deepseek-ai/dsh-tool-present', enabled: true },
      { entryId: 'async-agent', moduleName: 'dsh-async-tools', enabled: true }
    ];
    const priorityCatalog = synthesizeCatalog({
      baselineRows: baselineRows2, inventoryRows: priorityInventory,
      registeredRows: baselineRows2, registeredDenyTools: []
    });
    const priorityById = Object.fromEntries(priorityCatalog.items.map((item) => [item.id, item]));
    assert.equal(priorityById['workflow-ptc'].state, 'enabled',
      '目录全路径优先：裸 disabled 行在前不误报 stopped（修前红）');
    assert.equal(priorityById['workflow-ptc'].stoppable, true, '全路径优先 ⇒ 可停用照常');
    assert.deepEqual(priorityById['workflow-ptc'].retained, [{ id: 'async_agent', supplied: true }],
      'retained 供应同走 matchInventoryRow（顶层行唯一命中）');
    // ②跨组声明形同 id 同模块两条 ⇒ 目录 unknown（不冒称）——修前红＝
    // .find 首命中（disabled 条）误报 stopped。
    const conflictInventory = [
      { entryId: 'workflow-ptc', moduleName: '@deepseek-ai/dsh-workflow-ptc', enabled: false },
      { entryId: 'workflow-ptc', moduleName: '@deepseek-ai/dsh-workflow-ptc', enabled: true },
      { entryId: 'tool-schedule', moduleName: '@deepseek-ai/dsh-tool-schedule', enabled: true },
      { entryId: 'time-context', moduleName: '@deepseek-ai/dsh-time-context', enabled: true },
      { entryId: 'tool-office', moduleName: '@deepseek-ai/dsh-tool-office', enabled: true },
      { entryId: 'present', moduleName: '@deepseek-ai/dsh-tool-present', enabled: true },
      { entryId: 'async-agent', moduleName: 'dsh-async-tools', enabled: true }
    ];
    const conflictCatalog = synthesizeCatalog({
      baselineRows: baselineRows2, inventoryRows: conflictInventory,
      registeredRows: baselineRows2, registeredDenyTools: []
    });
    const conflictById = Object.fromEntries(conflictCatalog.items.map((item) => [item.id, item]));
    assert.equal(conflictById['workflow-ptc'].state, 'unknown',
      '清单冲突（同末段同模块两行）⇒ 目录 unknown（修前红＝首命中误报 stopped）');
    assert.equal(conflictById['workflow-ptc'].stoppable, false, 'unknown ⇒ 不可停用（不操作）');
    // ③确认/级联严格全路径：声明形清单（裸 id）下 rowMatchesRef 不命中
    //（preset-assembly inventoryProblem 沿用 ⇒ 按缺口不确认不操作）。
    const declaredOnly = [{ entryId: 'async-workflow', moduleName: 'dsh-async-tools', enabled: false }];
    const wfRef = { path: ['delegation', 'workflow-ptc'], module: '@deepseek-ai/dsh-workflow-ptc' };
    assert.equal(declaredOnly.some((item) => rowMatchesRef(item, wfRef)), false,
      '确认/级联严格全路径：声明形（无全路径）读不到目标行 ⇒ 不确认不操作');
    assert.equal(rowMatchesRef(declaredOnly[0], {
      path: ['delegation', 'async-workflow'], module: 'dsh-async-tools', tool: 'async_workflow'
    }), false, '级联行同样严格全路径（真同名裸 async-workflow 不触发级联判定）');
    // ④目标缺席＋仅另一条裸行 ⇒ unknown/不可停用
    //（两顺序）——实际基线含顶层及两组 workflow-ptc（同末段同模块三行），
    // 声明形裸行身份不唯一 ⇒ 不冒认（修前红＝目录误报 stopped/stoppable:true）。
    const dupBaseline = flattenRows([
      { id: 'workflow-ptc', name: '@deepseek-ai/dsh-workflow-ptc' },
      {
        id: 'delegation', name: 'cordis:group', group: true,
        config: [
          { id: 'workflow-ptc', name: '@deepseek-ai/dsh-workflow-ptc' },
          {
            id: 'other', name: 'cordis:group', group: true,
            config: [{ id: 'workflow-ptc', name: '@deepseek-ai/dsh-workflow-ptc', disabled: true }]
          }
        ]
      }
    ]);
    assert.equal(dupBaseline.length, 3, '装置：基线同名行三行（顶层＋两组）');
    const bareWfRow = { entryId: 'workflow-ptc', moduleName: '@deepseek-ai/dsh-workflow-ptc', enabled: false };
    for (const [order, inventory] of [['前', [bareWfRow,
      { entryId: 'tool-schedule', moduleName: '@deepseek-ai/dsh-tool-schedule', enabled: true },
      { entryId: 'time-context', moduleName: '@deepseek-ai/dsh-time-context', enabled: true }]],
    ['后', [
      { entryId: 'tool-schedule', moduleName: '@deepseek-ai/dsh-tool-schedule', enabled: true },
      { entryId: 'time-context', moduleName: '@deepseek-ai/dsh-time-context', enabled: true }, bareWfRow]]]) {
      const absent = synthesizeCatalog({
        baselineRows: dupBaseline, inventoryRows: inventory,
        registeredRows: dupBaseline, registeredDenyTools: []
      });
      const absentById = Object.fromEntries(absent.items.map((item) => [item.id, item]));
      assert.equal(absentById['workflow-ptc'].state, 'unknown',
        `目标缺席＋仅另一条裸行（${order}序）⇒ unknown（修前红＝stopped/stoppable:true）`);
      assert.equal(absentById['workflow-ptc'].stoppable, false, `unknown ⇒ 不可停用（${order}序）`);
    }
    // ⑤挂载清单含全路径行：禁用裸行与组前缀行都不能
    // 顶替缺席的 delegation:workflow-ptc ⇒ unknown。
    const mountedNoTarget = [
      { entryId: 'workflow-ptc', moduleName: '@deepseek-ai/dsh-workflow-ptc', enabled: false, fiberState: 2 },
      { entryId: 'other:workflow-ptc', moduleName: '@deepseek-ai/dsh-workflow-ptc', enabled: true },
      { entryId: 'tool-schedule', moduleName: '@deepseek-ai/dsh-tool-schedule', enabled: true }
    ];
    const mountedAbsent = synthesizeCatalog({
      baselineRows: dupBaseline, inventoryRows: mountedNoTarget,
      registeredRows: dupBaseline, registeredDenyTools: []
    });
    const mountedAbsentById = Object.fromEntries(mountedAbsent.items.map((item) => [item.id, item]));
    assert.equal(mountedAbsentById['workflow-ptc'].state, 'unknown',
      '挂载清单（含全路径行）目标缺席 ⇒ 裸行不进入末段回退 ⇒ unknown（修前红＝stopped, stoppable:true）');
    assert.equal(mountedAbsentById['workflow-ptc'].stoppable, false, 'unknown ⇒ 不可停用');
    // ⑥同根反例：声明形裸 async-agent 表面精确，但基线同时
    // 有顶层与组内同名同模块行 ⇒ 不被误认顶层 ⇒ retained 不冒 supplied:true。
    const agentDupBaseline = flattenRows([
      { id: 'async-agent', name: 'dsh-async-tools', config: { toolName: 'async_agent' } },
      {
        id: 'delegation', name: 'cordis:group', group: true,
        config: [
          { id: 'workflow-ptc', name: '@deepseek-ai/dsh-workflow-ptc' },
          { id: 'async-agent', name: 'dsh-async-tools', config: { toolName: 'async_agent' } }
        ]
      }
    ]);
    const agentDeclaredInventory = [
      { entryId: 'async-agent', moduleName: 'dsh-async-tools', enabled: true },
      { entryId: 'workflow-ptc', moduleName: '@deepseek-ai/dsh-workflow-ptc', enabled: true }
    ];
    const agentCatalog = synthesizeCatalog({
      baselineRows: agentDupBaseline, inventoryRows: agentDeclaredInventory,
      registeredRows: agentDupBaseline, registeredDenyTools: []
    });
    const agentById = Object.fromEntries(agentCatalog.items.map((item) => [item.id, item]));
    assert.deepEqual(agentById['workflow-ptc'].retained, [{ id: 'async_agent', supplied: false }],
      '声明形组内同名 async-agent ⇒ 顶层表面串歧义 ⇒ retained 保守不冒 supplied:true（修前红＝true）');
    assert.equal(agentById['workflow-ptc'].state, 'enabled',
      '组内行（基线身份唯一）照常经声明形末段回退读出');
    // ⑦真机 pluginInventory/list 导出形态＝声明形裸行＋本包 owner 前缀行
    // `async-tools:token-stop`（清单中唯一含 `:` 的 entryId）。修前红＝「任意
    // `:` 即挂载形」被 owner 前缀行误触发 ⇒ 裸 workflow-ptc 不能回退命中 ⇒
    // unknown/stoppable:false。现行按**组前缀**逐行判定（首段∈基线组 id 集才计
    // 签名）⇒ owner 前缀行不计 ⇒ 声明形规则照常。
    const realExportInventory = [
      { entryId: 'workflow-ptc', moduleName: '@deepseek-ai/dsh-workflow-ptc', enabled: true, fiberPhase: 'active' },
      { entryId: 'tool-workflow', moduleName: '@deepseek-ai/dsh-tool-workflow', enabled: false, fiberPhase: null },
      { entryId: 'async-workflow', moduleName: 'dsh-async-tools', enabled: true, fiberPhase: 'active' },
      { entryId: 'async-agent', moduleName: 'dsh-async-tools', enabled: true, fiberPhase: 'active' },
      { entryId: 'async-tools:token-stop', moduleName: 'dsh-async-tools/lib/token-marker', enabled: true, fiberPhase: 'active' }
    ];
    const realExportCatalog = synthesizeCatalog({
      baselineRows: baselineRows2, inventoryRows: realExportInventory,
      registeredRows: baselineRows2, registeredDenyTools: []
    });
    const realExportById = Object.fromEntries(realExportCatalog.items.map((item) => [item.id, item]));
    assert.equal(realExportById['workflow-ptc'].state, 'enabled',
      '真机导出形态：owner 前缀行不误触挂载签名 ⇒ 裸 workflow-ptc 经声明形末段回退读出（修前红＝unknown）');
    assert.equal(realExportById['workflow-ptc'].stoppable, true, '可停用照常（修前红＝false）');
    assert.deepEqual(realExportById['workflow-ptc'].retained, [{ id: 'async_agent', supplied: true }],
      'retained async_agent supplied:true（修前红＝保守 false）');
    assert.deepEqual(realExportById['workflow-ptc'].affects, [{ id: 'async_workflow', supplied: true }],
      'affects async_workflow supplied:true（裸 async-workflow 基线身份唯一）');
    assert.equal(matchInventoryRow(realExportInventory,
      { path: ['delegation', 'token-stop'], module: 'dsh-async-tools/lib/token-marker' }, baselineRows2), undefined,
      'owner 前缀行 `async-tools:token-stop` 不被当 `delegation:token-stop` 全路径命中（也非裸末段串）');
    // ⑦b owner 前缀行不设挂载签名的直接判据（同一清单、组前缀行才设）：
    assert.equal(matchInventoryRow(realExportInventory,
      { path: ['delegation', 'workflow-ptc'], module: '@deepseek-ai/dsh-workflow-ptc' }, baselineRows2)?.enabled, true,
      'owner 前缀行在场不阻断声明形末段回退（matchInventoryRow 直判）');
    const withGroupPrefix = [
      { entryId: 'async-tools:token-stop', moduleName: 'dsh-async-tools/lib/token-marker', enabled: true },
      { entryId: 'delegation:workflow-ptc', moduleName: '@deepseek-ai/dsh-workflow-ptc', enabled: true }
    ];
    assert.equal(matchInventoryRow(withGroupPrefix,
      { path: ['delegation', 'workflow-ptc'], module: '@deepseek-ai/dsh-workflow-ptc' }, baselineRows2)?.enabled, true,
      '真实组前缀行（首段∈基线组 id 集）照常触发挂载形并按全路径命中');
    // ⑧基线含名为 `async-tools` 的**合法组**时，标记行 `async-tools:token-stop`
    // 首段撞组 id 集——修前红＝被当组前缀行 ⇒ 误计挂载签名 ⇒ 声明形裸行不能
    // 回退命中 ⇒ 两预设 unknown/stoppable:false。处理＝标记行按具名身份（entryId
    // ＋MARKER_MODULE）排除：不计签名、不参与任何命中（含 ref.path 恰为
    // ['async-tools','token-stop'] 的防御腿）。
    const markerTrapBaseline = flattenRows([
      { id: 'async-agent', name: 'dsh-async-tools', config: { toolName: 'async_agent' } },
      {
        id: 'async-tools', name: 'cordis:group', group: true,
        config: [{ id: 'unrelated', name: 'example/other' }]
      },
      {
        id: 'delegation', name: 'cordis:group', group: true,
        config: [
          { id: 'workflow-ptc', name: '@deepseek-ai/dsh-workflow-ptc' },
          { id: 'async-workflow', name: 'dsh-async-tools', config: { toolName: 'async_workflow' } }
        ]
      }
    ]);
    const markerTrapInventory = [
      { entryId: 'workflow-ptc', moduleName: '@deepseek-ai/dsh-workflow-ptc', enabled: true },
      { entryId: 'async-agent', moduleName: 'dsh-async-tools', enabled: true },
      { entryId: 'async-workflow', moduleName: 'dsh-async-tools', enabled: true },
      { entryId: 'async-tools:token-stop', moduleName: 'dsh-async-tools/lib/token-marker', enabled: true }
    ];
    const markerTrapCatalog = synthesizeCatalog({
      baselineRows: markerTrapBaseline, inventoryRows: markerTrapInventory,
      registeredRows: markerTrapBaseline, registeredDenyTools: []
    });
    const markerTrapById = Object.fromEntries(markerTrapCatalog.items.map((item) => [item.id, item]));
    assert.equal(markerTrapById['workflow-ptc'].state, 'enabled',
      '基线含 `async-tools` 合法组＋标记行在场：具名排除优先 ⇒ 声明形照常走末段回退（修前红＝unknown）');
    assert.equal(markerTrapById['workflow-ptc'].stoppable, true, '可停用照常（修前红＝false）');
    assert.deepEqual(markerTrapById['workflow-ptc'].retained, [{ id: 'async_agent', supplied: true }],
      'retained supplied:true 照常（标记行不阻断声明形判读）');
    assert.deepEqual(markerTrapById['workflow-ptc'].affects, [{ id: 'async_workflow', supplied: true }],
      'affects supplied:true 照常');
    // 防御腿：标记行对任何 ref 不命中（含恰为 ['async-tools','token-stop'] 的
    // ref——修前当组内精确命中；裸形 `token-stop` 同排除）。
    const markerRows = [
      { entryId: 'async-tools:token-stop', moduleName: 'dsh-async-tools/lib/token-marker', enabled: true },
      { entryId: 'token-stop', moduleName: 'dsh-async-tools/lib/token-marker', enabled: true }
    ];
    assert.equal(matchInventoryRow(markerRows,
      { path: ['async-tools', 'token-stop'], module: 'dsh-async-tools/lib/token-marker' }, markerTrapBaseline),
      undefined, '标记行不被当 `async-tools:token-stop` 组内精确命中（具名排除）');
    assert.equal(matchInventoryRow(markerRows,
      { path: ['token-stop'], module: 'dsh-async-tools/lib/token-marker' }, markerTrapBaseline),
      undefined, '声明形裸 `token-stop` 标记行同样不命中（具名排除含裸形）');
    assert.equal(matchInventoryRow(markerRows,
      { path: ['delegation', 'token-stop'], module: 'dsh-async-tools/lib/token-marker' }, markerTrapBaseline),
      undefined, '标记行对任意多段 ref 不命中');
    resetTokenStopState();
  });
} else {
  // 离线形态：宿主半边入口不执行（三个宿主链模块不可解析），逐条按同一标题
  // 登记统一理由的 skip；不静默少跑用例，也不放宽在线判据。
  for (const title of HOST_TEST_TITLES) hostTest(title, () => {});
}
