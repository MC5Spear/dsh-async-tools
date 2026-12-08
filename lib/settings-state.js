/**
 * 运行时设置状态 RPC（READOUT-01，设计 §4.1；CFG-STARTUP-RECOVERY-022 扩展）。
 *
 * ## 为什么单独成模块
 *
 * 服务类需要静态继承 `@deepseek-ai/dsh-typert-protocol` 的 `TypertRemoteService`
 * 并挂 `Remote` 标记；但 `lib/settings.js` 被大量**不依赖宿主锚**的测试与模块
 * 静态引用（描述构建、Token 装配、测试文件经 `lib/descriptions.js` 等触达）。
 * 把 peer 依赖留在 `lib/settings.js` 会让这些静态闭包整体变成「宿主链模块」，
 * 离线作业（不安装 peer）整片 `ERR_MODULE_NOT_FOUND`，`offline-import-guard`
 * 也会判红。因此服务类单独放这里，只由宿主行 `lib/host.js` 静态引用；设置
 * 快照与降级模式仍由 `lib/settings.js` 提供（该文件保持零 peer 依赖）。
 *
 * ## 回执契约
 *
 * 命名空间 `async-tools-settings`，单方法 `state()` →
 * `{settings, degraded, issues, fixLocations?}`：
 * - `settings` 是运行时快照按 `SETTING_FIELD_KEYS` 的逐键投影（深复制），
 *   快照缺席时为 `null`；不投影行级键（`toolName`/`owningPreset`/
 *   `agentOptions`/`allowedAgentPresets`/`agentPreset`）——比 `settings/describe`
 *   窄，只回答「现在实际用什么」。
 * - `degraded` ∈ `'none' | 'startup' | 'runtime'`（`lib/settings.js` 的降级
 *   模式：启动失败＝出厂默认值、运行中拒绝＝上一合法值）。
 * - `issues`：启动降级的结构化坏值明细，恒为数组；非 `startup` 时为空数组。
 *   条目 `{key, kind, raw?, rawReadable, peers?, message}`——`key: null` 表示
 *   `settings` 整体损坏；`rawReadable: false` 时省略 `raw`（不可序列化）。
 * - `fixLocations`：仅 `startup` 且至少取到一项时在场，值为
 *   `{profilePatch?, homePatch?, cliPatches?}` 的真实文件路径。
 *
 * 只读投影：确认只能由装配侧读取更新，本服务不写。
 *
 * @module dsh-async-tools/lib/settings-state
 */
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol';
import { SETTING_FIELD_KEYS } from './config.js';
import { readDegradedIssues, readDegradedMode, readFixLocations, readSnapshot } from './settings.js';

/** 普通值深复制（RPC 回执不得把模块级冻结快照的引用交出去）。 */
function plainValue(value) {
  if (Array.isArray(value)) return value.map(plainValue);
  if (value !== null && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value)) out[key] = plainValue(value[key]);
    return out;
  }
  return value;
}

/** 深复制一条降级明细；`rawReadable: false` 时省略 `raw`（不可序列化值不传）。 */
function plainIssue(issue) {
  if (issue === null || typeof issue !== 'object') return issue;
  const out = {
    key: issue.key === null ? null : String(issue.key),
    kind: String(issue.kind),
    rawReadable: issue.rawReadable !== false,
    message: String(issue.message)
  };
  if (out.rawReadable) out.raw = plainValue(issue.raw);
  if (Array.isArray(issue.peers)) out.peers = issue.peers.map(String);
  return out;
}

/** 深复制修复位置（只带字符串与字符串数组项）。 */
function plainFixLocations(locations) {
  if (locations === null || typeof locations !== 'object') return undefined;
  const out = {};
  for (const key of ['profilePatch', 'homePatch']) {
    if (typeof locations[key] === 'string' && locations[key] !== '') out[key] = locations[key];
  }
  if (Array.isArray(locations.cliPatches)) {
    const cliPatches = locations.cliPatches.filter((path) => typeof path === 'string' && path !== '');
    if (cliPatches.length > 0) out.cliPatches = [...cliPatches];
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * 运行时设置状态 RPC（设计 §4.1）：命名空间 `async-tools-settings`。
 * 两个读取口都不抛，`error` 分支只覆盖传输层（网关包装）。
 */
export class SettingsStateService extends TypertRemoteService {
  /**
   * @param {object} ctx - 宿主行 Context（服务随 ctx 处置）。
   * @param {object} [parts] - `{readSnapshot, readDegradedMode, readDegradedIssues,
   *   readFixLocations}` 供值方（测试注入）。
   */
  constructor(ctx, parts = {}) {
    super(ctx, 'asyncToolsSettings', { namespace: 'async-tools-settings' });
    this.readSnapshot = typeof parts.readSnapshot === 'function' ? parts.readSnapshot : readSnapshot;
    this.readMode = typeof parts.readDegradedMode === 'function' ? parts.readDegradedMode : readDegradedMode;
    this.readIssues = typeof parts.readDegradedIssues === 'function'
      ? parts.readDegradedIssues : readDegradedIssues;
    this.readLocations = typeof parts.readFixLocations === 'function'
      ? parts.readFixLocations : readFixLocations;
    // 远端标记（GoalStateService／TokenStopStateService 同款成例）：无资源
    // reader，state 是全局读；缺标记时网关端点枚举不可见。
    Remote(function () {}, {
      name: 'state',
      private: false,
      static: false,
      addInitializer: (fn) => fn.call(this)
    });
  }

  /** 当前运行时设置、降级模式与启动降级明细（网关回执经 `{ok:true,value}` 包装）。 */
  async state() {
    const current = this.readSnapshot();
    let settings = null;
    if (current !== null && typeof current === 'object') {
      settings = {};
      for (const key of SETTING_FIELD_KEYS) settings[key] = plainValue(current[key]);
    }
    const mode = this.readMode() ?? 'none';
    const issues = mode === 'startup' && Array.isArray(this.readIssues())
      ? this.readIssues().map(plainIssue)
      : [];
    const out = { settings, degraded: mode, issues };
    if (mode === 'startup') {
      const fixLocations = plainFixLocations(this.readLocations());
      if (fixLocations !== undefined) out.fixLocations = fixLocations;
    }
    return out;
  }
}
