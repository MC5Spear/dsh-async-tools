/**
 * 代内标记行（需求 §3.6.2，设计 §1.2 第 5 条/§1.4.1）：每个经私有装配入口
 * （`lib/preset-assembly.js`）注册的预设代都在行清单末尾携带本行——
 *
 * - **代身份锚**：行装载即以 `dsh-scope` 的 `scopeOf` 把所在代的作用域键登
 *   进 `lib/token-stop.js` 的 `markerRegistry`（`{presetId, attempt, denyTools}`），
 *   随行处置撤销（代退役回收时自然消失）；确认协议与 restrict 对账都从这里
 *   读「Agent 实际加入的那一代」的尝试身份，不按预设 ID 推断（design :1007）。
 * - **restrict 落点**：本行挂在代作用域内，经 dsh-scope 祖先路由只收到加入
 *   **本代**的 Agent（`agent/created`）；对它们按代内 `denyTools` 调
 *   `agent.ctx.tools.restrict({deny})`（单工具停用路线，设计 §1.4.1）。句柄
 *   挂 Agent 自己的 effect（lib/index.js installJobOutputHide 同款：行卸载不
 *   影响在世 Agent 的限制，Agent 结束随其作用域层回收）。空白会话被宿主
 *   recompose/select 换代时 `agent/created` 不重发（design :1007）——换代对账
 *   由宿主行组稿侧的 reconcile 承接（`lib/host.js`），本行只负责首挂。
 *
 * 配置只有可序列化数据（合成时由 `synthesizeDefinition` 写入行 config）；
 * `Config` 形状与写入侧约定一致。零服务依赖（`inject` 空）。
 *
 * @module dsh-async-tools/lib/token-marker
 */
import { Service } from '@deepseek-ai/cordis';
import { scopeOf } from '@deepseek-ai/dsh-scope';
import z from '@deepseek-ai/schemastery';
import { applyDeny, markerRegistry, notifyRestrictLedgerChanged, recordRestrictFailure,
  refreshRestrictFailureRepresentation, restrictLedger } from './token-stop.js';

export class TokenStopMarker {
  /** 无服务依赖：标记与 restrict 都走事件与 ctx 方法，不注入任何服务。 */
  static inject = [];

  /**
   * @param {object} ctx - 本行装载上下文（代作用域内）。
   * @param {object} config - `{attempt, presetId, savedRevision, denyTools}`。
   */
  constructor(ctx, config) {
    this.ctx = ctx;
    this.config = config;
  }

  /**
   * 形状与 `lib/token-stop.js` 的 `synthesizeDefinition` 写入侧一致；缺省
   * `denyTools` 为空数组（基线代无停用）。装载侧必填 `savedRevision`
   * （rc.5 Schemastery 实调要求——盲审阻断③：恢复路径已随置换分支停用移除，
   * 本 schema 仍是注册代标记的装载契约）。
   */
  static Config = z.object({
    attempt: z.string().required(),
    presetId: z.string().required(),
    savedRevision: z.number().required(),
    denyTools: z.array(z.string()).default([])
  });

  async *[Service.init]() {
    const { attempt, presetId } = this.config;
    const denyTools = Array.isArray(this.config.denyTools) ? [...this.config.denyTools] : [];
    // 代身份登记：scopeOf(本行 ctx)＝所在代的作用域键（行不另立作用域）。
    // 同键重挂（理论不可达：同代只装载一次）以尝试身份守卫，后写不改先登。
    let key;
    try {
      key = scopeOf(this.ctx);
    } catch {
      key = undefined;
    }
    if (key !== undefined && markerRegistry.get(key)?.attempt !== attempt) {
      markerRegistry.set(key, { presetId, attempt, denyTools });
    }
    // 首挂 restrict（设计 §1.4.1）：只处理加入本代的 Agent；整批 deny 被宿主
    // 整批拒绝时退化为逐条（applyDeny），独立合法项不因邻居被牵连；仍失败的
    // 条目逐条投影到该预设**的这一代**（盲审 P1③增量——不再只告警）。任何
    // 失败不外抛（created 监听器失败会阻断 Agent 创建）。
    const off = this.ctx.on('agent/created', ({ agent } = {}) => {
      try {
        if (agent === undefined || agent === null) return;
        const current = key === undefined ? undefined : markerRegistry.get(key);
        if (current?.attempt !== attempt) return;
        if (restrictLedger.has(agent)) return;
        if (denyTools.length === 0) return;
        const restrict = agent.ctx?.tools?.restrict?.bind(agent.ctx.tools);
        if (typeof restrict !== 'function') throw new Error('agent.ctx.tools.restrict unavailable');
        const outcome = applyDeny(denyTools, (deny) => restrict({ deny }));
        if (outcome.failed.length > 0) {
          recordRestrictFailure(presetId, attempt, outcome.failed,
            `first-mount restrict failed: ${outcome.error ?? 'unknown'}`);
          this.ctx.logger?.warn?.(
            `[async-tools] token 停用 restrict 部分未挂（工具照常可见，按缺口呈现）：${String(outcome.error ?? '')}`);
          if (outcome.applied.length === 0) {
            // 九轮补充②：失败与成功同生命周期——Agent effect 停止/卸载时按本代
            // 条件清掉失败登记并通知，不长期污分母。十一轮P1（701d27e2 终审）：
            // 真 Cordis `ctx.effect(execute)` 在注册时**执行 execute、收集其返回
            // 的 disposer**——清理必须作为返回值（`() => cleanup`），直接把清理
            // 当 execute 会在注册瞬间自撤（限制即挂即撤、restrict 登记表即写即删）。
            restrictLedger.set(agent, { presetId, attempt, dispose: undefined, failed: true,
              failedTools: [...outcome.failed] });
            agent.ctx.effect?.(() => () => {
              const held = restrictLedger.get(agent);
              if (held?.attempt === attempt) {
                restrictLedger.delete(agent);
                // 十一轮P2：预设级失败按存活 Agent 的失败工具集合重算。
                refreshRestrictFailureRepresentation(presetId, attempt);
                try { notifyRestrictLedgerChanged(); } catch { /* 通知失败不阻断清理 */ }
              }
            }, 'async-tools: token tool stop (failed)');
            notifyRestrictLedgerChanged();
            return;
          }
        }
        const dispose = () => { for (const item of outcome.disposes) { try { item?.(); } catch { /* 幂等 */ } }; };
        // 八轮新③：effect 清理按**本代**条件删除并通知——换代后旧 effect 触发时
        // 不得清掉该 Agent 在新代的登记。十一轮P1：清理作为 disposer 返回（同上）。
        agent.ctx.effect?.(() => () => {
          dispose();
          const held = restrictLedger.get(agent);
          if (held?.attempt === attempt) {
            restrictLedger.delete(agent);
            // 十一轮P2：预设级失败按存活 Agent 的失败工具集合重算。
            refreshRestrictFailureRepresentation(presetId, attempt);
            try { notifyRestrictLedgerChanged(); } catch { /* 通知失败不阻断清理 */ }
          }
        }, 'async-tools: token tool stop');
        // `applied` 记实际挂上的工具名（状态 RPC 据此判「已停」而非「已登记」）；
        // `sessionId` 记该 Agent 的会话身份（五轮返修⑦——运行证据按会话归属，
        // 「此会话仍按原配置」只在身份匹配时呈现）。十轮复审 P2（sol 701d27e2）：
        // 部分失败的 applied 记录带 partial＋failedTools——失败代表判定覆盖该形态
        //（同代尚有部分失败 Agent ⇒ 预设级失败登记不清）。
        restrictLedger.set(agent, { presetId, attempt, dispose, applied: [...outcome.applied],
          sessionId: typeof agent.id === 'string' ? agent.id : null,
          ...(outcome.failed.length > 0 ? { partial: true, failedTools: [...outcome.failed] } : {}) });
        // 六轮返修②：Agent 绑定证据到达即触发对该候选的重确认（不等下一次
        // 无关设置变更）。
        notifyRestrictLedgerChanged();
      } catch (error) {
        recordRestrictFailure(presetId, attempt, denyTools,
          `first-mount restrict failed: ${error instanceof Error ? error.message : String(error)}`);
        this.ctx.logger?.warn?.(
          `[async-tools] token 停用 restrict 未挂（工具照常可见，按缺口呈现）：${error instanceof Error ? error.message : String(error)}`);
        // 八轮新②（6ff825a6 终审）：restrict 缺失/抛错同样为该 Agent 落 **failed
        // 登记条目**并通知（与真实 restrict 返回失败同形）——否则该 Agent 在确认
        // 判据的「活绑定全集」里无代表，成功登记＋无失败记录会误 confirm。
        // 九轮补充②：失败登记同样挂 effect 清理（失败与成功同生命周期）。十一轮
        // P1：清理作为 disposer 返回；失败条目带 failedTools（重算口径）。
        try {
          if (!restrictLedger.has(agent)) {
            restrictLedger.set(agent, { presetId, attempt, dispose: undefined, failed: true,
              failedTools: [...denyTools] });
            agent.ctx.effect?.(() => () => {
              const held = restrictLedger.get(agent);
              if (held?.attempt === attempt) {
                restrictLedger.delete(agent);
                // 十一轮P2：预设级失败按存活 Agent 的失败工具集合重算。
                refreshRestrictFailureRepresentation(presetId, attempt);
                try { notifyRestrictLedgerChanged(); } catch { /* 通知失败不阻断清理 */ }
              }
            }, 'async-tools: token tool stop (failed)');
            notifyRestrictLedgerChanged();
          }
        } catch { /* restrict 登记表写入失败只告警，不阻断 Agent 创建 */ }
      }
    });
    yield () => {
      off();
      if (key !== undefined && markerRegistry.get(key)?.attempt === attempt) {
        markerRegistry.delete(key);
      }
    };
  }
}

export default TokenStopMarker;
