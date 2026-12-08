/**
 * 模型文案检查的**使用点豁免表**：文件 ＋ 候选字面量 ＋ 完整使用点（含出现次数）。
 *
 * 同一条串可以在同一文件的另一个位置被写成模型文案；只按文件＋字面量放行会把
 * 那处新文案一起放过。这里每条豁免都锚定一个**核准源码段**：默认是包含该
 * 字面量与实际去向（writeStatus／diagnostic／logger／audit／effect 等）的完整
 * 行；嵌套模板与 effect 标签登记整段表达式（后者闭合到外层模板／调用的收尾
 * 行）。运行时核对：
 *
 * 1. 命中字面量必须与登记候选逐字（空白归一）一致；
 * 2. 命中偏移必须落在登记源码段的出现范围内；
 * 3. 该源码段在当前文件中的出现次数必须与登记次数一致——同文件复制一份
 *    相同使用点会因次数不符而变红，同串出现在别处则因不在核准段内而变红；
 * 4. 嵌套模板按外模板闭合的完整表达式核对，不接受截断前缀独立匹配。
 *
 * 内部决定来源等不宜复述的串只登记字面量与源码行摘要（SHA-256），不写原文。
 * 表项与源码的对应关系由 test/check-model-text-exemptions.test.mjs 核对。
 *
 * @module dsh-async-tools/tools/model-text-exemptions
 */
import { createHash } from 'node:crypto';

const USE_EXEMPTIONS = {
  'preset-assembly.js': [
    {
      channel: "status-rpc",
      why: "应用状态诊断：writeStatus/recordApplication → async-tools-token-stop/state()（lib/host.js）→ client.js 设置卡片（zh 显示原文；en 隐藏中文原文、保留 [code]，client.js:2655-2676）。无工具/系统提示消费。",
      uses: [
        { literal: "agentPresets service unavailable [registry-unavailable]", anchors: [
          { text: "return { ok: false, soft: true, error: 'agentPresets service unavailable [registry-unavailable]' };", count: 1 },
          { text: "if (presets === null) return { ok: false, kind: 'unknown', reason: 'agentPresets service unavailable [registry-unavailable]' };", count: 2 },
        ] },
        { literal: "registration slot busy [registration-slot-busy]", anchors: [
          { text: "if (slot !== null) return { ok: false, soft: true, error: 'registration slot busy [registration-slot-busy]' };", count: 1 },
        ] },
        { literal: "late unregister failed: ${oneLine(error)}", anchors: [
          { text: "record.release().catch((error) => warn(`late unregister failed: ${oneLine(error)}`));", count: 1 },
        ] },
        { literal: "generation unhealthy: ${oneLine(error?.message ?? error)} [generation-broken]", anchors: [
          { text: "return { ok: false, kind: 'mismatch', reason: `generation unhealthy: ${oneLine(error?.message ?? error)} [generation-broken]` };", count: 1 },
        ] },
        { literal: "generation left the registry [generation-not-found]", anchors: [
          { text: "return { ok: false, kind: 'mismatch', reason: 'generation left the registry [generation-not-found]' };", count: 1 },
        ] },
        { literal: "document read failed", anchors: [
          { text: "return leaseProblem(error, 'document read failed');", count: 1 },
        ] },
        { literal: "document observation timeout [document-observation-timeout]", anchors: [
          { text: "if (doc === 'timeout') return { ok: false, kind: 'timeout', reason: 'document observation timeout [document-observation-timeout]' };", count: 1 },
        ] },
        { literal: "registered document unreadable [document-unreadable]", anchors: [
          { text: "if (!parsed.readable) return { ok: false, kind: 'unknown', reason: 'registered document unreadable [document-unreadable]' };", count: 1 },
        ] },
        { literal: "marker row absent from registered document [marker-absent-document]", anchors: [
          { text: "if (parsed.marker === null) return { ok: false, kind: 'mismatch', reason: 'marker row absent from registered document [marker-absent-document]' };", count: 1 },
        ] },
        { literal: "registered marker carries unexpected ${parsed.marker.extraKeys[0]} [marker-extra-key]", anchors: [
          { text: "return { ok: false, kind: 'mismatch', reason: `registered marker carries unexpected ${parsed.marker.extraKeys[0]} [marker-extra-key]` };", count: 1 },
        ] },
        { literal: "registered marker mismatch at ${key} [marker-mismatch-document]", anchors: [
          { text: "return { ok: false, kind: 'mismatch', reason: `registered marker mismatch at ${key} [marker-mismatch-document]` };", count: 1 },
        ] },
        { literal: "generation has no live bound Agent with the deny applied [agent-binding-missing]", anchors: [
          { text: "return 'generation has no live bound Agent with the deny applied [agent-binding-missing]';", count: 1 },
        ] },
        { literal: "a bound Agent failed to apply the session restriction [agent-restrict-failed]", anchors: [
          { text: "return 'a bound Agent failed to apply the session restriction [agent-restrict-failed]';", count: 1 },
        ] },
        { literal: "not every bound Agent has the deny applied [agent-binding-partial]", anchors: [
          { text: "return 'not every bound Agent has the deny applied [agent-binding-partial]';", count: 1 },
        ] },
        { literal: "acquireScope unavailable: host version unknown [lease-unavailable]", anchors: [
          { text: "return { ok: false, kind: 'unknown', reason: 'acquireScope unavailable: host version unknown [lease-unavailable]' };", count: 1 },
        ] },
        { literal: "registered generation carries no in-generation marker [marker-absent]", anchors: [
          { text: "if (marker === undefined) return 'registered generation carries no in-generation marker [marker-absent]';", count: 1 },
        ] },
        { literal: "registered marker belongs to another attempt (${String(marker.attempt)}) [marker-attempt-mismatch]", anchors: [
          { text: "return `registered marker belongs to another attempt (${String(marker.attempt)}) [marker-attempt-mismatch]`;", count: 1 },
        ] },
        { literal: "registered marker denyTools differ from the candidate [marker-deny-mismatch]", anchors: [
          { text: "return 'registered marker denyTools differ from the candidate [marker-deny-mismatch]';", count: 1 },
        ] },
        { literal: "inventory lacks stopped row ${refKey(ref)} [inventory-row-missing]", anchors: [
          { text: "if (row === undefined) return `inventory lacks stopped row ${refKey(ref)} [inventory-row-missing]`;", count: 1 },
        ] },
        { literal: "inventory row ${refKey(ref)} is not disabled [inventory-target-enabled]", anchors: [
          { text: "if (row.enabled !== false) return `inventory row ${refKey(ref)} is not disabled [inventory-target-enabled]`;", count: 1 },
        ] },
        { literal: "inventory still carries removed row ${refKey(ref)} [inventory-cascade-present]", anchors: [
          { text: "return `inventory still carries removed row ${refKey(ref)} [inventory-cascade-present]`;", count: 1 },
        ] },
        { literal: "inventory lacks the in-generation marker row [inventory-marker-missing]", anchors: [
          { text: "if (markerRow === undefined) return 'inventory lacks the in-generation marker row [inventory-marker-missing]';", count: 1 },
        ] },
        { literal: "inventory marker row is disabled [inventory-marker-disabled]", anchors: [
          { text: "if (markerRow.enabled === false) return 'inventory marker row is disabled [inventory-marker-disabled]';", count: 1 },
        ] },
        { literal: "lease read failed", anchors: [
          { text: "return leaseProblem(error, 'lease read failed');", count: 1 },
        ] },
        { literal: "lease observation timeout [lease-observation-timeout]", anchors: [
          { text: "if (answer === 'timeout') return { ok: false, kind: 'timeout', reason: 'lease observation timeout [lease-observation-timeout]' };", count: 1 },
        ] },
        { literal: "lease malformed [lease-malformed]", anchors: [
          { text: "return { ok: false, kind: 'unknown', reason: 'lease malformed [lease-malformed]' };", count: 1 },
        ] },
        { literal: "resolve unavailable: host version unknown [health-unavailable]", anchors: [
          { text: "return { ok: false, kind: 'unknown', reason: 'resolve unavailable: host version unknown [health-unavailable]' };", count: 1 },
        ] },
        { literal: "health observation timeout [health-observation-timeout]", anchors: [
          { text: "if (health === 'timeout') return { ok: false, kind: 'timeout', reason: 'health observation timeout [health-observation-timeout]' };", count: 1 },
        ] },
        { literal: "health read malformed [health-malformed]", anchors: [
          { text: "return { ok: false, kind: 'unknown', reason: 'health read malformed [health-malformed]' };", count: 1 },
        ] },
        { literal: "generation broken: ${oneLine(health.broken)} [generation-broken]", anchors: [
          { text: "return { ok: false, kind: 'mismatch', reason: `generation broken: ${oneLine(health.broken)} [generation-broken]` };", count: 1 },
        ] },
        { literal: "health read failed", anchors: [
          { text: "return leaseProblem(error, 'health read failed');", count: 1 },
        ] },
        { literal: "inventory read failed", anchors: [
          { text: "return leaseProblem(error, 'inventory read failed');", count: 1 },
        ] },
        { literal: "inventory observation timeout [inventory-observation-timeout]", anchors: [
          { text: "if (inventory === 'timeout') return { ok: false, kind: 'timeout', reason: 'inventory observation timeout [inventory-observation-timeout]' };", count: 1 },
        ] },
        { literal: "inventory unavailable for this preset [inventory-unavailable]", anchors: [
          { text: "if (!Array.isArray(inventory)) return { ok: false, kind: 'unknown', reason: 'inventory unavailable for this preset [inventory-unavailable]' };", count: 1 },
        ] },
        { literal: "second lease read failed", anchors: [
          { text: "return leaseProblem(error, 'second lease read failed');", count: 1 },
        ] },
        { literal: "second lease observation timeout [lease-observation-timeout]", anchors: [
          { text: "if (answer === 'timeout') return { ok: false, kind: 'timeout', reason: 'second lease observation timeout [lease-observation-timeout]' };", count: 1 },
        ] },
        { literal: "generation replaced during confirmation [generation-replaced]", anchors: [
          { text: "return { ok: false, kind: 'mismatch', reason: 'generation replaced during confirmation [generation-replaced]' };", count: 1 },
        ] },
        { literal: "（新会话可能不可建或无法确认——保持驻留代，恢复后请核对版本并新建）", anchors: [
          { text: "const tail = '（新会话可能不可建或无法确认——保持驻留代，恢复后请核对版本并新建）';", count: 1 },
        ] },
        { literal: "${cause}；恢复失败：无可恢复的已确认配置${tail} [restore-no-confirmed-config]", anchors: [
          { text: "return { status: 'restore-failed', diagnostic: `${cause}；恢复失败：无可恢复的已确认配置${tail} [restore-no-confirmed-config]` };", count: 1 },
        ] },
        { literal: "${cause}；恢复失败：已确认配置克隆不保真（${cloned.problem}）${tail} [restore-clone-unfaithful]", anchors: [
          { text: "return { status: 'restore-failed', diagnostic: `${cause}；恢复失败：已确认配置克隆不保真（${cloned.problem}）${tail} [restore-clone-unfaithful]` };", count: 1 },
        ] },
        { literal: "${cause}；恢复失败：已确认配置缺代内标记行${tail} [restore-marker-missing]", anchors: [
          { text: "return { status: 'restore-failed', diagnostic: `${cause}；恢复失败：已确认配置缺代内标记行${tail} [restore-marker-missing]` };", count: 1 },
        ] },
        { literal: "${cause}；恢复未执行：声明已卸载 [restore-aborted-unload]", anchors: [
          { text: "if (disposed) return { status: 'restore-failed', diagnostic: `${cause}；恢复未执行：声明已卸载 [restore-aborted-unload]` };", count: 1 },
        ] },
        { literal: "${cause}；恢复中止：声明已卸载 [restore-aborted-unload]", anchors: [
          { text: "return { status: 'restore-failed', diagnostic: `${cause}；恢复中止：声明已卸载 [restore-aborted-unload]` };", count: 1 },
        ] },
        { literal: "${cause}；恢复失败：${result.error}${tail}", anchors: [
          { text: "return { status: 'restore-failed', diagnostic: `${cause}；恢复失败：${result.error}${tail}` };", count: 2 },
        ] },
        { literal: "agent evidence degraded during release await: ${lateProblem}", anchors: [
          { text: "reason: `agent evidence degraded during release await: ${lateProblem}` };", count: 2 },
        ] },
        { literal: "${cause}；恢复读回未证实：${verified.reason}${tail}", anchors: [
          { text: "? { status: 'restore-failed', diagnostic: `${cause}；恢复读回未证实：${verified.reason}${tail}` }", count: 1 },
          { text: "return { status: 'restore-failed', diagnostic: `${cause}；恢复读回未证实：${verified.reason}${tail}` };", count: 1 },
        ] },
        { literal: "${cause}；恢复读回未完成：${verified.reason}", anchors: [
          { text: ": { status: 'restore-unconfirmed', diagnostic: `${cause}；恢复读回未完成：${verified.reason}` };", count: 1 },
          { text: "return { status: 'restore-unconfirmed', diagnostic: `${cause}；恢复读回未完成：${verified.reason}` };", count: 1 },
        ] },
        { literal: "${cause}；恢复注册观察超时——迟到应答后复核${tail} [restore-observation-timeout]", anchors: [
          { text: "return { status: 'restore-unconfirmed', diagnostic: `${cause}；恢复注册观察超时——迟到应答后复核${tail} [restore-observation-timeout]` };", count: 1 },
        ] },
        { literal: "baseline rejected: ${synth.problem} [baseline-rejected]", anchors: [
          { text: "writeStatus(attempt, { ...base, status: 'failed', diagnostic: `baseline rejected: ${synth.problem} [baseline-rejected]` });", count: 1 },
        ] },
        { literal: "baseline generation not confirmed: ${verified.reason}", anchors: [
          { text: "diagnostic: `baseline generation not confirmed: ${verified.reason}`,", count: 1 },
        ] },
        { literal: "恢复失败：无可恢复的已确认配置（新会话可能不可建或无法确认——保持驻留代，恢复后请核对版本并新建） [restore-no-confirmed-config]", anchors: [
          { text: "restore: { status: 'restore-failed', diagnostic: `恢复失败：无可恢复的已确认配置（新会话可能不可建或无法确认——保持驻留代，恢复后请核对版本并新建） [restore-no-confirmed-config]` } });", count: 1 },
        ] },
        { literal: "baseline confirmation incomplete: ${verified.reason}", anchors: [
          { text: "writeStatus(attempt, { ...base, status: 'unconfirmed', diagnostic: `baseline confirmation incomplete: ${verified.reason}` });", count: 1 },
        ] },
        { literal: "switch not attempted: ${result.error}", anchors: [
          { text: "writeStatus(attempt, { ...base, status: 'unconfirmed', diagnostic: `switch not attempted: ${result.error}` });", count: 1 },
          { text: "unconfirmed(`switch not attempted: ${result.error}`);", count: 1 },
        ] },
        { literal: "register observation timeout; confirmation follows the late answer [register-observation-timeout]", anchors: [
          { text: "writeStatus(attempt, { ...base, status: 'unconfirmed', diagnostic: 'register observation timeout; confirmation follows the late answer [register-observation-timeout]' });", count: 1 },
        ] },
        { literal: "register failed: ${result.error}", anchors: [
          { text: "writeStatus(attempt, { ...base, status: 'failed', diagnostic: `register failed: ${result.error}` });", count: 1 },
        ] },
        { literal: "candidate rejected: ${synth.problem} [candidate-rejected]", anchors: [
          { text: "writeStatus(attempt, { ...base, status: 'failed', diagnostic: `candidate rejected: ${synth.problem} [candidate-rejected]` });", count: 1 },
        ] },
        { literal: "candidate has known-unapplied items: ${partialItems\n        .map((item) => ", anchors: [
          { text: "const partialProblem = partialItems.length > 0 ? `candidate has known-unapplied items: ${partialItems .map((item) => `${refLabel(item.ref)} (${item.reason})`).join('; ')} [skipped-unmatched]` : null;", count: 1, multiline: true },
        ] },
        { literal: "marker row unreadable [marker-unreadable]", anchors: [
          { text: "? agentEvidenceProblem(expectationsOf(slot.definition, slotMarkerConfig)) : 'marker row unreadable [marker-unreadable]';", count: 1 },
        ] },
        { literal: "confirmed composition agent evidence degraded: ${degraded}", anchors: [
          { text: "diagnostic: `confirmed composition agent evidence degraded: ${degraded}` });", count: 1 },
        ] },
        { literal: "single-tool stops verified per session only; whole-group effect unprovable on dispatch faces [session-restricted]", anchors: [
          { text: "diagnostic: 'single-tool stops verified per session only; whole-group effect unprovable on dispatch faces [session-restricted]' });", count: 2 },
        ] },
        { literal: "partial registration without session-level stops [partial-inconsistent]", anchors: [
          { text: "unconfirmed('partial registration without session-level stops [partial-inconsistent]');", count: 1 },
        ] },
        { literal: "独立试装证据未核证 [${trial.reason}]——过期候选 ${String(staleAttempt)} 的在册注册仍在途，清理延后 [stale-cleanup-pending]", anchors: [
          { text: "unconfirmed(`独立试装证据未核证 [${trial.reason}]——过期候选 ${String(staleAttempt)} 的在册注册仍在途，清理延后 [stale-cleanup-pending]`);", count: 1 },
        ] },
        { literal: "candidate superseded while trial evidence missing [${trial.reason}]", anchors: [
          { text: "const restored = await restoreConfirmed(attempt, `candidate superseded while trial evidence missing [${trial.reason}]`, base,", count: 1 },
        ] },
        { literal: "独立试装证据未核证 [${trial.reason}]——正式切换不进行；由验收侧受控试装工具提交凭证后重求值", anchors: [
          { text: "diagnostic: `独立试装证据未核证 [${trial.reason}]——正式切换不进行；由验收侧受控试装工具提交凭证后重求值`,", count: 2 },
          { text: "unconfirmed(`独立试装证据未核证 [${trial.reason}]——正式切换不进行；由验收侧受控试装工具提交凭证后重求值`);", count: 1 },
        ] },
        { literal: "候选已通过独立试装核对；正式切换等待绑定窗口专项决定 [decision-pending]", anchors: [
          { text: "writeStatus(attempt, { ...base, status: 'pending-decision', diagnostic: '候选已通过独立试装核对；正式切换等待绑定窗口专项决定 [decision-pending]' });", count: 1 },
        ] },
        { literal: "candidate matches the confirmed composition", anchors: [
          { text: "restored = { status: 'restored', diagnostic: 'candidate matches the confirmed composition' };", count: 1 },
        ] },
        { literal: "confirmation overtaken by a newer snapshot or credential; restore deferred: previous registration still pending [apply-superseded-restore-pending]", anchors: [
          { text: "diagnostic: 'confirmation overtaken by a newer snapshot or credential; restore deferred: previous registration still pending [apply-superseded-restore-pending]' };", count: 1 },
        ] },
        { literal: "confirmation overtaken by a newer snapshot or credential [apply-superseded]", anchors: [
          { text: "restored = await restoreConfirmed(attempt, 'confirmation overtaken by a newer snapshot or credential [apply-superseded]', base, stillCurrent);", count: 1 },
        ] },
        { literal: "confirmation overtaken by a newer snapshot or credential; previous confirmed composition restored [apply-superseded-restored]", anchors: [
          { text: "? 'confirmation overtaken by a newer snapshot or credential; previous confirmed composition restored [apply-superseded-restored]'", count: 1 },
        ] },
        { literal: "confirmed composition agent evidence degraded: ${lateProblem}", anchors: [
          { text: "diagnostic: `confirmed composition agent evidence degraded: ${lateProblem}` });", count: 1 },
        ] },
        { literal: "confirmation incomplete: ${verified.reason}", anchors: [
          { text: "unconfirmed(`confirmation incomplete: ${verified.reason}`);", count: 1 },
        ] },
        { literal: "apply failed: ${verified.reason}", anchors: [
          { text: "const restored = await restoreConfirmed(attempt, `apply failed: ${verified.reason}`, base, stillCurrent);", count: 1 },
        ] },
        { literal: "formal switch in progress; previous whole-group confirmation does not speak for the incoming generation [switch-in-flight]", anchors: [
          { text: "diagnostic: 'formal switch in progress; previous whole-group confirmation does not speak for the incoming generation [switch-in-flight]' });", count: 1 },
        ] },
        { literal: "previous registration still pending; switch not attempted [previous-registration-pending]", anchors: [
          { text: "unconfirmed('previous registration still pending; switch not attempted [previous-registration-pending]');", count: 1 },
        ] },
        { literal: "switch aborted before registration [apply-aborted-superseded]", anchors: [
          { text: "const restored = await restoreConfirmed(attempt, 'switch aborted before registration [apply-aborted-superseded]', base, stillCurrent);", count: 1 },
        ] },
        { literal: "switch register observation timeout; confirmation follows the late answer [register-observation-timeout]", anchors: [
          { text: "unconfirmed('switch register observation timeout; confirmation follows the late answer [register-observation-timeout]');", count: 1 },
        ] },
        { literal: "apply failed: ${result.error}", anchors: [
          { text: "const restored = await restoreConfirmed(attempt, `apply failed: ${result.error}`, base, stillCurrent);", count: 1 },
        ] },
        { literal: "apply failed: ${oneLine(error)}", anchors: [
          { text: ".catch((error) => { warn(`apply failed: ${oneLine(error)}`); });", count: 1 },
        ] },
      ]
    },
    {
      channel: "operator-log",
      why: "操作者一侧：ctx.logger.warn 或 audit() → process.stderr（lib/ask-takeover.js:191-193）；不进模型上下文。",
      uses: [
        { literal: "token 停用：清理过期候选 ${String(staleAttempt)} 并恢复上一已确认组合（${restored.status}）", anchors: [
          { text: "warn(`token 停用：清理过期候选 ${String(staleAttempt)} 并恢复上一已确认组合（${restored.status}）`);", count: 1 },
        ] },
      ]
    },
    {
      channel: "internal-annotation",
      why: "内部决定来源标注：只登记字面量与所在源码行摘要（SHA-256），不复制原文；该常量不进入任何输出。",
      uses: [
        { literalHash: "2024c0ee4658cfdd05007c3f70302457ab61ccec894df08af351bb504840202a", anchors: [
          { hash: "2fb5e528d034a271846f3012739fe2b702834be8ceb18a5cac036f4d3244a89a", count: 1 },
        ] },
      ]
    },
  ],
  'token-stop.js': [
    {
      channel: "status-rpc",
      why: "应用状态诊断：writeStatus/recordApplication → async-tools-token-stop/state()（lib/host.js）→ client.js 设置卡片（zh 显示原文；en 隐藏中文原文、保留 [code]，client.js:2655-2676）。无工具/系统提示消费。",
      uses: [
        { literal: "${at}: nesting deeper than 64 (cycle?)", anchors: [
          { text: "if (depth > 64) return { ok: false, problem: `${at}: nesting deeper than 64 (cycle?)` };", count: 1 },
        ] },
        { literal: "${at}: unfaithful value of type ${type}", anchors: [
          { text: "if (type !== 'object') return { ok: false, problem: `${at}: unfaithful value of type ${type}` };", count: 1 },
        ] },
        { literal: "${at}: unfaithful object of class ${value?.constructor?.name ?? '(unknown)'}", anchors: [
          { text: "return { ok: false, problem: `${at}: unfaithful object of class ${value?.constructor?.name ?? '(unknown)'}` };", count: 1 },
        ] },
        { literal: "baseline config has no plugins list", anchors: [
          { text: "return { ok: false, problem: 'baseline config has no plugins list' };", count: 1 },
        ] },
        { literal: "relative or empty row name ${JSON.stringify(row?.name)} would be reinterpreted from this package", anchors: [
          { text: "return { ok: false, problem: `relative or empty row name ${JSON.stringify(row?.name)} would be reinterpreted from this package` };", count: 1 },
        ] },
        { literal: "preset config", anchors: [
          { text: "const cloned = cloneTree(baseline, 'preset config');", count: 1 },
        ] },
        { literal: "baseline already carries marker row ${MARKER_ROW_ID}", anchors: [
          { text: "return { ok: false, problem: `baseline already carries marker row ${MARKER_ROW_ID}` };", count: 1 },
        ] },
        { literal: "restrict returned no disposer", anchors: [
          { text: "if (dispose === undefined || dispose === null) throw new Error('restrict returned no disposer');", count: 2 },
        ] },
      ]
    },
    {
      channel: "rpc-input-error",
      why: "RPC/试装入口报错：回给调用方（验收侧受控试装工具/网关错误体），不进 Agent。",
      uses: [
        { literal: "trial signing key unavailable (set ${TRIAL_KEY_ENV})", anchors: [
          { text: "if (key === null) throw new Error(`trial signing key unavailable (set ${TRIAL_KEY_ENV})`);", count: 1 },
        ] },
      ]
    },
  ],
  'host.js': [
    {
      channel: "status-rpc",
      why: "应用状态诊断：writeStatus/recordApplication → async-tools-token-stop/state()（lib/host.js）→ client.js 设置卡片（zh 显示原文；en 隐藏中文原文、保留 [code]，client.js:2655-2676）。无工具/系统提示消费。",
      uses: [
        { literal: "agent.ctx.tools.restrict unavailable", anchors: [
          { text: "if (typeof restrict !== 'function') throw new Error('agent.ctx.tools.restrict unavailable');", count: 1 },
        ] },
        { literal: "reconcile restrict failed: ${outcome.error ?? 'unknown'}", anchors: [
          { text: "`reconcile restrict failed: ${outcome.error ?? 'unknown'}`);", count: 1 },
        ] },
        { literal: "restrict applied nothing", anchors: [
          { text: "throw new Error(outcome.error ?? 'restrict applied nothing');", count: 1 },
        ] },
        { literal: "reconcile restrict failed: ${message}", anchors: [
          { text: "`reconcile restrict failed: ${message}`);", count: 1 },
        ] },
        { literal: "confirmed record does not match the registered generation [stale-generation]", anchors: [
          { text: "diagnostic: 'confirmed record does not match the registered generation [stale-generation]' };", count: 1 },
        ] },
      ]
    },
    {
      channel: "operator-log",
      why: "操作者一侧：ctx.logger.warn 或 audit() → process.stderr（lib/ask-takeover.js:191-193）；不进模型上下文。",
      uses: [
        { literal: "[async-tools] token 停用对账 restrict 部分未挂（工具照常可见）：${String(outcome.error ?? '')}", anchors: [
          { text: "`[async-tools] token 停用对账 restrict 部分未挂（工具照常可见）：${String(outcome.error ?? '')}`);", count: 1 },
        ] },
        { literal: "[async-tools] token 停用对账 restrict 未挂（工具照常可见）：${message}", anchors: [
          { text: "`[async-tools] token 停用对账 restrict 未挂（工具照常可见）：${message}`);", count: 1 },
        ] },
      ]
    },
    {
      channel: "effect-label",
      why: "ctx.effect 的处置器登记名（完整调用表达式闭合到标签行），进 Fiber 树与宿主日志，不进模型上下文。",
      uses: [
        { literal: "async-tools: token tool stop (failed)", anchors: [
          { text: "agent?.ctx?.effect?.(() => () => { const held = restrictLedger.get(agent); if (held?.attempt === attempt) { restrictLedger.delete(agent); refreshRestrictFailureRepresentation(presetId, attempt); try { notifyRestrictLedgerChanged(); } catch { } } }, 'async-tools: token tool stop (failed)');", count: 1, multiline: true },
        ] },
        { literal: "async-tools: token tool stop (reconciled)", anchors: [
          { text: "agent.ctx.effect?.(() => () => { dispose(); const held = restrictLedger.get(agent); if (held?.attempt === current.attempt) { restrictLedger.delete(agent); refreshRestrictFailureRepresentation(current.presetId, current.attempt); try { notifyRestrictLedgerChanged(); } catch { } } }, 'async-tools: token tool stop (reconciled)');", count: 1, multiline: true },
        ] },
      ]
    },
    {
      channel: "rpc-input-error",
      why: "RPC/试装入口报错：回给调用方（验收侧受控试装工具/网关错误体），不进 Agent。",
      uses: [
        { literal: "trial credential requires presetId", anchors: [
          { text: "throw new Error('trial credential requires presetId');", count: 1 },
        ] },
      ]
    },
  ],
  'token-marker.js': [
    {
      channel: "status-rpc",
      why: "应用状态诊断：writeStatus/recordApplication → async-tools-token-stop/state()（lib/host.js）→ client.js 设置卡片（zh 显示原文；en 隐藏中文原文、保留 [code]，client.js:2655-2676）。无工具/系统提示消费。",
      uses: [
        { literal: "agent.ctx.tools.restrict unavailable", anchors: [
          { text: "if (typeof restrict !== 'function') throw new Error('agent.ctx.tools.restrict unavailable');", count: 1 },
        ] },
        { literal: "first-mount restrict failed: ${outcome.error ?? 'unknown'}", anchors: [
          { text: "`first-mount restrict failed: ${outcome.error ?? 'unknown'}`);", count: 1 },
        ] },
        { literal: "first-mount restrict failed: ${error instanceof Error ? error.message : String(error)}", anchors: [
          { text: "`first-mount restrict failed: ${error instanceof Error ? error.message : String(error)}`);", count: 1 },
        ] },
      ]
    },
    {
      channel: "operator-log",
      why: "操作者一侧：ctx.logger.warn 或 audit() → process.stderr（lib/ask-takeover.js:191-193）；不进模型上下文。",
      uses: [
        { literal: "[async-tools] token 停用 restrict 部分未挂（工具照常可见，按缺口呈现）：${String(outcome.error ?? '')}", anchors: [
          { text: "`[async-tools] token 停用 restrict 部分未挂（工具照常可见，按缺口呈现）：${String(outcome.error ?? '')}`);", count: 1 },
        ] },
        { literal: "[async-tools] token 停用 restrict 未挂（工具照常可见，按缺口呈现）：${error instanceof Error ? error.message : String(error)}", anchors: [
          { text: "`[async-tools] token 停用 restrict 未挂（工具照常可见，按缺口呈现）：${error instanceof Error ? error.message : String(error)}`);", count: 1 },
        ] },
      ]
    },
    {
      channel: "effect-label",
      why: "ctx.effect 的处置器登记名（完整调用表达式闭合到标签行），进 Fiber 树与宿主日志，不进模型上下文。",
      uses: [
        { literal: "async-tools: token tool stop (failed)", anchors: [
          { text: "agent.ctx.effect?.(() => () => { const held = restrictLedger.get(agent); if (held?.attempt === attempt) { restrictLedger.delete(agent); refreshRestrictFailureRepresentation(presetId, attempt); try { notifyRestrictLedgerChanged(); } catch { } } }, 'async-tools: token tool stop (failed)');", count: 2, multiline: true },
        ] },
        { literal: "async-tools: token tool stop", anchors: [
          { text: "agent.ctx.effect?.(() => () => { dispose(); const held = restrictLedger.get(agent); if (held?.attempt === attempt) { restrictLedger.delete(agent); refreshRestrictFailureRepresentation(presetId, attempt); try { notifyRestrictLedgerChanged(); } catch { } } }, 'async-tools: token tool stop');", count: 1, multiline: true },
        ] },
      ]
    },
  ],
  'ask-takeover.js': [
    {
      channel: "operator-log",
      why: "操作者一侧：ctx.logger.warn 或 audit() → process.stderr（lib/ask-takeover.js:191-193）；不进模型上下文。",
      uses: [
        { literal: "status notice for batch ${batch.batchId} accepted (${via}); idle watch unavailable on this agent shape — record visible via state(), no reminder", anchors: [
          { text: "audit(`status notice for batch ${batch.batchId} accepted (${via}); idle watch unavailable on this agent shape — record visible via state(), no reminder`);", count: 1 },
        ] },
        { literal: "status notice for batch ${batch.batchId} accepted (${via}); pending-claim watch armed", anchors: [
          { text: "audit(`status notice for batch ${batch.batchId} accepted (${via}); pending-claim watch armed`);", count: 1 },
        ] },
        { literal: "normal accept", anchors: [
          { text: "acceptedPending(channel, 'normal accept');", count: 1 },
        ] },
        { literal: "status notice for batch ${batch.batchId} accepted (normal accept via followup)", anchors: [
          { text: "audit(`status notice for batch ${batch.batchId} accepted (normal accept via followup)`);", count: 1 },
        ] },
        { literal: "accepted after error", anchors: [
          { text: "acceptedPending(lastChannel, 'accepted after error');", count: 1 },
        ] },
        { literal: "status notice for batch ${batch.batchId} acceptance unknown (${lastChannel === 'followup' ? 'followup queue not reconcilable' : 'inbox absent or unreadable'}): ${String(error?.message ?? error)}", anchors: [
          { text: "audit(`status notice for batch ${batch.batchId} acceptance unknown (${lastChannel === 'followup' ? 'followup queue not reconcilable' : 'inbox absent or unreadable'}): ${String(error?.message ?? error)}`);", count: 1 },
        ] },
        { literal: "late ${kind} ${viaFollowup ? 'followup' : 'inject'} threw for batch ${batchId}: ${String(error?.message ?? error)}${acceptedAnyway ? ' (notice found in the inbox; treated as delivered)' : ''}", anchors: [
          { text: "audit(`late ${kind} ${viaFollowup ? 'followup' : 'inject'} threw for batch ${batchId}: ${String(error?.message ?? error)}${acceptedAnyway ? ' (notice found in the inbox; treated as delivered)' : ''}`);", count: 1 },
        ] },
        { literal: "status claim for batch ${item.batchId} remains unknown at expiry (TTL)", anchors: [
          { text: "audit(`status claim for batch ${item.batchId} remains unknown at expiry (TTL)`);", count: 1 },
        ] },
        { literal: "status claim for batch ${item.batchId} remains unknown at expiry (TTL sweep)", anchors: [
          { text: "audit(`status claim for batch ${item.batchId} remains unknown at expiry (TTL sweep)`);", count: 1 },
        ] },
        { literal: "status pending watch degraded to failed for agent ${String(agent.id)} (${String(degraded)} record(s) — model delivery unknown)", anchors: [
          { text: "audit(`status pending watch degraded to failed for agent ${String(agent.id)} (${String(degraded)} record(s) — model delivery unknown)`);", count: 1 },
        ] },
      ]
    },
  ],
  'goal.js': [
    {
      channel: "internal-sentinel",
      why: "同栈 catch 立即换成双语 goal.error.unconfirmed 词典键的内部哨兵，消息不进模型上下文。",
      uses: [
        { literal: "bad receipt", anchors: [
          { text: "try { const snapshot = receiptSnapshot(resumed); if (snapshot === null || receiptProblem(snapshot) !== null) { throw new Error('bad receipt'); } return goalValue(snapshot); } catch { throw goalError('goal.error.unconfirmed'); }", count: 1, multiline: true },
        ] },
      ]
    },
  ],
};

/** 空白归一：连续空白折成一个空格并去首尾；两侧都归一后再逐字比较。 */
export function normalizeLiteral(text) {
  return String(text).replace(/\s+/g, ' ').trim();
}

/** 字面量／源码行的 SHA-256 摘要（用于不复制原文的登记项与诊断）。 */
export function hashOf(text) {
  return createHash('sha256').update(normalizeLiteral(text)).digest('hex');
}

/** 归一化并保留“归一位置 → 原文偏移”的映射。 */
function normalizeWithMap(source) {
  let out = '';
  const map = [];
  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i];
    if (/\s/.test(ch)) {
      let j = i;
      while (j < source.length && /\s/.test(source[j])) j += 1;
      if (out.length > 0) { out += ' '; map.push(i); }
      i = j - 1;
    } else {
      out += ch;
      map.push(i);
    }
  }
  return { normalized: out, map };
}

/** 在一段归一文本里找全部出现（返回归一位置）。 */
function findAll(normalized, needle) {
  const hits = [];
  let from = 0;
  for (;;) {
    const at = normalized.indexOf(needle, from);
    if (at === -1) break;
    hits.push(at);
    from = at + 1;
  }
  return hits;
}

/**
 * 为某个文件建立使用点索引（一次扫描内复用）。
 * @param {string} file - lib 下文件名。
 * @param {string} stripped - 已剥注释的源码（与检查器扫描同一份文本）。
 * @returns {{check: (literal: string, start: number) => object, describe: () => object[]}} 索引。
 */
export function createUseIndex(file, stripped) {
  const lines = stripped.split('\n');
  const lineStarts = [];
  let offset = 0;
  for (const line of lines) { lineStarts.push(offset); offset += line.length + 1; }
  const lineNorm = lines.map(normalizeLiteral);
  const lineHashes = lineNorm.map((text) => hashOf(text));
  const lineHashCounts = new Map();
  for (const lineHash of lineHashes) lineHashCounts.set(lineHash, (lineHashCounts.get(lineHash) ?? 0) + 1);
  const { normalized, map } = normalizeWithMap(stripped);
  const uses = [];
  for (const group of USE_EXEMPTIONS[file] ?? []) {
    for (const use of group.uses) uses.push({ ...use, channel: group.channel, why: group.why });
  }
  for (const use of uses) {
    use.literalKey = use.literalHash !== undefined ? use.literalHash : hashOf(use.literal);
    use.spans = [];
    use.invalid = null;
    for (const anchor of use.anchors) {
      if (anchor.hash !== undefined) {
        const actual = lineHashCounts.get(anchor.hash) ?? 0;
        if (actual !== anchor.count) { use.invalid = `批准源码行出现 ${String(actual)} 次（批准 ${String(anchor.count)} 次）`; continue; }
        for (let i = 0; i < lines.length; i += 1) {
          if (lineHashes[i] === anchor.hash) use.spans.push({ start: lineStarts[i], end: lineStarts[i] + lines[i].length });
        }
        continue;
      }
      if (anchor.multiline === true) {
        const needle = normalizeLiteral(anchor.text);
        const hits = findAll(normalized, needle);
        if (hits.length !== anchor.count) { use.invalid = `批准源码段出现 ${String(hits.length)} 次（批准 ${String(anchor.count)} 次）`; continue; }
        for (const at of hits) use.spans.push({ start: map[at], end: map[at + needle.length - 1] + 1 });
        continue;
      }
      const needle = normalizeLiteral(anchor.text);
      const actual = lineHashCounts.get(hashOf(needle)) ?? 0;
      if (actual !== anchor.count) { use.invalid = `批准源码行出现 ${String(actual)} 次（批准 ${String(anchor.count)} 次）`; continue; }
      for (let i = 0; i < lines.length; i += 1) {
        if (lineNorm[i] === needle) use.spans.push({ start: lineStarts[i], end: lineStarts[i] + lines[i].length });
      }
    }
  }
  const matches = (use, literal) => hashOf(literal) === use.literalKey;
  return {
    check(literal, start) {
      const hitUses = uses.filter((use) => matches(use, literal));
      if (hitUses.length === 0) return { status: 'unregistered' };
      const reasons = [];
      for (const use of hitUses) {
        if (use.invalid !== null) { reasons.push(use.invalid); continue; }
        if (use.spans.some((span) => start >= span.start && start < span.end)) {
          return { status: 'exempt', channel: use.channel, why: use.why };
        }
        reasons.push('同串不在批准使用点内');
      }
      return { status: 'mismatch', reason: reasons[0] };
    },
    describe() {
      return uses.map((use) => ({ channel: use.channel, why: use.why, invalid: use.invalid, spans: use.spans.length }));
    }
  };
}

/** 摊平全部使用点登记（测试与诊断用；不输出不宜复述的原文）。 */
export function listExemptions() {
  const out = [];
  for (const [file, groups] of Object.entries(USE_EXEMPTIONS)) {
    for (const group of groups) {
      for (const use of group.uses) {
        out.push({
          file, channel: group.channel, why: group.why,
          literal: use.literal, literalHash: use.literalHash,
          anchors: use.anchors.map((anchor) => ({ ...anchor }))
        });
      }
    }
  }
  return out;
}

/** 使用点条目数。 */
export function exemptionCount() {
  return listExemptions().length;
}
