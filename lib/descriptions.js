/**
 * 五个工具的描述构建器（设计 §5.2）：主描述与**每个参数说明**都在这里整段构建。
 *
 * 构造处（各 `create*Tool`）与刷新处（`lib/index.js` 的 `refreshToolDescriptions`）
 * 调**同一个函数**，两处不可能漂移；数字取自传入的生效配置，文案取自
 * `t(config.agentLang, …)`（`lib/text.js` 的双语表）。
 *
 * `async_run` 的 `sandbox_permissions` / `justification` 只在有约束执行器时出现：
 * 这个条件分支留在调用方（`lib/jobs.js` 现读执行器状态），经 `options.escalationModes`
 * 传入；未传时按"无约束执行器"处理（不声明这两个键）。
 *
 * 静默失败 b 防线警示段（`tool.run.warnCapture`）按 `options.warnCapture` 拼接
 * （设计 §6.2（机制）／需求 §6.3（范围）＋9.4（按名单匹配））：执行器在场、
 * 开关开，且**读取描述的会话**满足「会话实际预设 ∈ 当场绑定名单」时才在场。
 * 描述警示按会话隔离（PRESET-ISOLATION-02）：共享的工具定义对象永远只承载
 * 不含警示段的基础文本；绑定会话看到的警示段由 `lib/index.js` 在 agent 作用域
 * 注册的遮蔽定义提供——其 `description` 为 getter，每次投影现读会话预设与
 * 名单（`guardPresetFor`，与结果诊断同一条 `sessions.get` →
 * `agentPresets.presetForSession` 域读路径，设计 1.3）。未传 `warnCapture`
 * （基础构造与全行刷新）恒不拼
 * （失效安全＝防护关，未绑定会话任何时点不见警示段）。
 *
 * @module dsh-async-tools/descriptions
 */
import { DEFAULT_BOUND_PRESETS } from './config.js';
import { subagentContract } from './host-contract.js';
import { t } from './text.js';
import { readDegraded } from './settings.js';

/**
 * 预设功能绑定的判定基件（需求 9.4）：`boundPresets` 名单的读取与成员判定。
 *
 * 定义在本模块而非 ask-takeover：纪律上下文、静默失败 c 防线（descriptions/
 * jobs/host）与提问接管都要静态引用它，而 ask-takeover 静态依赖宿主链
 * （dsh-llm/dsh-typert-protocol）——离线守卫禁止测试闭包经静态 import 触达
 * 宿主链，无宿主依赖的本模块（连同常量所在的 `lib/config.js`）是全部引用方
 * 共同可达的家。
 */

/**
 * 生效绑定名单（快照缺席或字段非数组时回退默认两预设——resolveConfig 归一
 * 保证快照在场时恒为数组，回退只覆盖缺席形态）。
 * @param {object} configOrSnap - 生效配置或设置快照。
 * @returns {string[]} 绑定的预设 ID 名单。
 */
export function boundList(configOrSnap) {
  return Array.isArray(configOrSnap?.boundPresets) ? configOrSnap.boundPresets : DEFAULT_BOUND_PRESETS;
}

/**
 * 某预设是否在生效绑定名单内（需求 9.4：按会话当前实际预设 ID 匹配）。
 * @param {object} configOrSnap - 生效配置或设置快照。
 * @param {unknown} id - 会话实际预设 ID。
 * @returns {boolean}
 */
export function isPresetBound(configOrSnap, id) {
  return boundList(configOrSnap).includes(id);
}

/** 生效配置里的预算数字投影（插值变量）。 */
function budgetVars(config) {
  return {
    defaultYieldMs: config.defaultYieldMs,
    minYieldMs: config.minYieldMs,
    maxYieldMs: config.maxYieldMs,
    minWaitMs: config.minWaitMs,
    maxWaitMs: config.maxWaitMs,
    // wait_agent 的覆盖口径句随 pollIntervalMs 现值插值。
    pollIntervalMs: config.pollIntervalMs
  };
}

/**
 * 构建一个工具的主描述与参数说明。
 *
 * 构建时刻若模块快照源报告**配置自检失败降级**（`lib/settings.js` 的
 * `readDegraded`，需求 §5.1「保留上一合法值并告警」的模型可见侧），
 * 在描述尾部拼一段警示（en/zh 随 `agentLang`）——模型每次看到工具描述
 * 都知道「当前配置非法、数字来自回退快照（启动失败＝出厂默认值，运行中
 * 失败＝上一合法值）」。自愈（合法提交）后降级清空、
 * refresh-bus 重拼，警示段消失（行为差异而非"存在但空"，与 b 防线同款纪律）。
 *
 * @param {string} name - 工具名（五个之一）。
 * @param {object} config - 生效配置（活视图即可；`agentLang` 现读）。
 * @param {object} [options]
 * @param {string[]} [options.escalationModes] - 本组合声明的提权目标（仅 `async_run`）。
 * @param {boolean} [options.warnCapture] - 读取描述的会话满足「实际预设 ∈ 绑定名单」
 *   且开关开（仅 `async_run`；会话遮蔽定义的 getter 现算传入，未传＝不拼警示段）。
 * @returns {{description: string, parameters: object}} 描述与参数表。
 */
export function buildToolText(name, config, options = {}) {
  const base = buildToolTextBase(name, config, options);
  const degraded = readDegraded();
  if (degraded === undefined) return base;
  return {
    ...base,
    description: base.description + t(config.agentLang, 'desc.degraded', { detail: degraded })
  };
}

/**
 * 基础描述构建（`buildToolText` 的降级装饰之前的全部内容）。
 *
 * @param {string} name - 工具名（五个之一）。
 * @param {object} config - 生效配置。
 * @param {object} options - 透传选项（`escalationModes`／`warnCapture`／`presetChoices`／`presetSupported`）。
 * @returns {{description: string, parameters: object}} 描述与参数表。
 */
function buildToolTextBase(name, config, options = {}) {
  const lang = config.agentLang;
  const v = budgetVars(config);

  if (name === 'async_run') {
    const escalationModes = Array.isArray(options.escalationModes) ? options.escalationModes : [];
    // 静默失败 b 防线（需求 §6.3）：三项条件都通过才拼——组合内有约束执行器、
    // `silentFailureGuard` 开、且**读取描述的会话**满足「实际预设 ∈ 当场绑定
    // 名单」（`options.warnCapture`，由 `lib/index.js` 的会话遮蔽定义在每次
    // 投影时经 `guardPresetFor` 现算传入；未传＝基础构造与全行刷新，恒不拼）。
    // OFF/缺席 = 该段从描述里消失（行为差异而非"存在但空"）；失效安全＝防护
    // 关——未绑定会话任何时点不见警示段，共享定义对象永不被按会话改写
    // （PRESET-ISOLATION-02）。
    const warnCapture = options.warnCapture === true;
    return {
      description: [
        t(lang, 'tool.run.p1'),
        t(lang, 'tool.run.p2', v),
        t(lang, 'digest.yield', v),
        t(lang, 'digest.wait', v),
        ...(escalationModes.length > 0 && config.silentFailureGuard === true && warnCapture
          ? [t(lang, 'tool.run.warnCapture')]
          : [])
      ].join(''),
      parameters: {
        command: { type: 'string', required: true, description: t(lang, 'param.run.command') },
        description: { type: 'string', required: true, description: t(lang, 'param.run.description') },
        yield_ms: { type: 'number', description: t(lang, 'param.run.yield_ms', v) },
        workdir: { type: 'string', description: t(lang, 'param.run.workdir') },
        // 单次提权两个键成对出现，且只在有约束执行器时声明。
        ...escalationModes.length > 0 ? {
          sandbox_permissions: {
            type: 'string',
            enum: [...escalationModes],
            description: t(lang, 'param.run.sandbox_permissions')
          },
          justification: {
            type: 'string',
            description: t(lang, 'param.run.justification')
          }
        } : {}
      }
    };
  }

  if (name === 'async_wait') {
    // 子代理目标 id 的说明按宿主契约形态分档（设计 §7.4.4）：嵌套形态
    // list_agents 显示 id；扁平形态（rc.2+）list_agents 显示树名（path ?? id），
    // 但等待目标仍填 async_agent 回执的稳定 agent_id——idFlat 键专述该口径。
    const idKey = subagentContract() === 'flat' ? 'param.wait.targets.idFlat' : 'param.wait.targets.id';
    return {
      description: [
        t(lang, 'tool.wait.p1'),
        t(lang, 'tool.wait.p2'),
        t(lang, 'tool.wait.p3'),
        t(lang, 'tool.wait.p4'),
        t(lang, 'digest.wait', v)
      ].join(''),
      parameters: {
        wait_ms: { type: 'number', required: true, description: t(lang, 'param.wait.wait_ms', v) },
        targets: {
          type: 'array',
          description: t(lang, 'param.wait.targets'),
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              kind: { type: 'string', required: true, enum: ['job', 'agent'], description: t(lang, 'param.wait.targets.kind') },
              id: { type: 'string', required: true, description: t(lang, idKey) }
            }
          }
        }
      }
    };
  }

  if (name === 'async_agent') {
    // agent_preset 与路由三键的在场和文案随行配置与当前后端能力取值（需求
    // §2.3.1：条件参数与原生工具同一条件；options 由 agent.js 的闭包经
    // `agentConditionalKeys` 现算，构造、刷新与 execute 校验同一重算函数——
    // 路由三键按后端 agentOptions 声明条件在场，UI-SETTINGS-AX-DESCRIPTION）。
    const presetChoices = Array.isArray(options.presetChoices) ? options.presetChoices : undefined;
    const presetExposed = presetChoices !== undefined && options.presetSupported !== false;
    // 上下文可见性两套文案（需求 §2.3.1／设计 §5.2）：继承型后端（fork 类，
    // inheritsParentContext）如实说明子代理可见父对话；独立新子代理保留自包含
    // 要求。后端未注册时取自包含档（spawn 是默认后端）。
    const inherits = options.inheritsParentContext === true;
    // 路由三键与 p4 说明按后端 agentOptions 能力条件在场（UI-SETTINGS-AX-
    // DESCRIPTION）：不支持的后端上这些键在 execute 属零容忍拒绝——描述与参数
    // 表不得宣告不可用的输入面（缺省按支持档，与 agentConditionalKeys 的
    // 「后端未注册＝默认后端口径」一致）。
    const routeSupported = options.agentOptionsSupported !== false;
    // name 仅扁平形态（rc.2+）暴露（设计 §7.4.3）：并入条件键重算（构造、刷新、
    // execute 校验同一函数），嵌套形态缺席——模型传入落在未知键拒绝通路。
    const nameExposed = subagentContract() === 'flat';
    return {
      description: [
        t(lang, 'tool.agent.p1'),
        t(lang, 'tool.agent.p2'),
        t(lang, 'tool.agent.p3', { provider: config.subagentProvider }),
        t(lang, routeSupported ? 'tool.agent.p4' : 'tool.agent.p4NoRoute'),
        t(lang, inherits ? 'tool.agent.p5Inherit' : 'tool.agent.p5'),
        t(lang, 'tool.agent.p6'),
        t(lang, 'digest.wait', v)
      ].join(''),
      parameters: {
        description: {
          type: 'string', required: true,
          description: t(lang, 'param.agent.description')
        },
        prompt: {
          type: 'string', required: true,
          description: t(lang, inherits ? 'param.agent.promptInherit' : 'param.agent.prompt')
        },
        ...(nameExposed ? {
          name: {
            type: 'string',
            description: t(lang, 'param.agent.name')
          }
        } : {}),
        cwd: {
          type: 'string',
          description: t(lang, 'param.agent.cwd')
        },
        ...(routeSupported ? {
          provider: {
            type: 'string',
            description: t(lang, 'param.agent.provider')
          },
          model: {
            type: 'string',
            description: t(lang, 'param.agent.model')
          },
          reasoning_effort: {
            type: 'string',
            // 参数说明按宿主契约形态选键（COPY-RC-EFFORT-01，设计 §7.4.3——与
            // 上方 param.wait.targets.idFlat 同款分档）：嵌套形态（rc.1）可单独
            // 提供；扁平形态（rc.2+）与 provider＋model 成对、单独提供在创建前
            // 被拒绝（effortRequiresRoute）。
            description: t(
              lang,
              subagentContract() === 'flat'
                ? 'param.agent.reasoning_effort.flat'
                : 'param.agent.reasoning_effort.nested'
            )
          }
        } : {}),
        ...(presetExposed
          ? {
              agent_preset: {
                type: 'string',
                description: t(lang, 'param.agent.agent_preset')
                  + t(lang, 'param.agent.agentPresetChoices', { choices: presetChoices.join(', ') })
              }
            }
          : {})
      }
    };
  }

  if (name === 'async_list_subagent_models') {
    return {
      description: [
        t(lang, 'tool.list.p1'),
        t(lang, 'tool.list.p2'),
        t(lang, 'tool.list.p3'),
        t(lang, 'tool.list.p4')
      ].join(''),
      parameters: {
        provider: {
          type: 'string',
          description: t(lang, 'param.list.provider')
        },
        model: {
          type: 'string',
          description: t(lang, 'param.list.model')
        },
        query: {
          type: 'string',
          description: t(lang, 'param.list.query')
        },
        target_tool: {
          type: 'string',
          description: t(lang, 'param.list.target_tool')
        },
        page: {
          type: 'number',
          description: t(lang, 'param.list.page')
        },
        page_size: {
          type: 'number',
          description: t(lang, 'param.list.page_size')
        },
        version: {
          type: 'string',
          description: t(lang, 'param.list.version')
        }
      }
    };
  }

  if (name === 'async_workflow') {
    return {
      description: [
        t(lang, 'tool.workflow.p1'),
        t(lang, 'tool.workflow.p2', v)
      ].join(''),
      parameters: {
        script: {
          type: 'string', required: true,
          description: t(lang, 'param.workflow.script')
        },
        meta: {
          type: 'object',
          additionalProperties: true,
          required: true,
          description: t(lang, 'param.workflow.meta'),
          properties: {
            name: {
              type: 'string', required: true,
              description: t(lang, 'param.workflow.meta.name')
            },
            description: {
              type: 'string', required: true,
              description: t(lang, 'param.workflow.meta.description')
            },
            whenToUse: {
              type: 'string',
              description: t(lang, 'param.workflow.meta.whenToUse')
            },
            phases: {
              type: 'array',
              description: t(lang, 'param.workflow.meta.phases'),
              items: {
                type: 'object',
                additionalProperties: true,
                properties: {
                  title: {
                    type: 'string', required: true,
                    description: t(lang, 'param.workflow.meta.phases.title')
                  },
                  detail: {
                    type: 'string',
                    description: t(lang, 'param.workflow.meta.phases.detail')
                  },
                  provider: {
                    type: 'string',
                    description: t(lang, 'param.workflow.meta.phases.provider')
                  },
                  model: {
                    type: 'string',
                    description: t(lang, 'param.workflow.meta.phases.model')
                  }
                }
              }
            }
          }
        },
        args: {
          type: 'object',
          additionalProperties: true,
          description: t(lang, 'param.workflow.args')
        },
        yield_ms: {
          type: 'number',
          description: t(lang, 'param.workflow.yield_ms', v)
        }
      }
    };
  }

  throw new Error(`[async-tools] buildToolText: unknown tool name ${JSON.stringify(name)}`);
}

/** `async_agent` 的基础参数声明集合（未声明键的对照基准）；`agent_preset` 按条件追加。 */
const BASE_DECLARED_ARGUMENTS = ['description', 'prompt', 'cwd'];
// 路由三键按后端能力条件在场（UI-SETTINGS-AX-DESCRIPTION）：后端未声明
// agentOptions 支持时，携带任何路由键的请求都会在 execute 被拒（agent.js 步
// 9b 的零容忍）——参数表与描述保留它们只会诱导模型输入不可用的键。
const ROUTE_DECLARED_ARGUMENTS = ['provider', 'model', 'reasoning_effort'];
// `name` 仅扁平形态（rc.2+）在场（设计 §7.4.3）：嵌套形态（rc.1）收到 name
// 走未知键拒绝——宿主 schema 层不拒未声明键，条件暴露＋自报未知键是唯一
// 可靠拒绝层。
const FLAT_ONLY_ARGUMENTS = ['name'];

/**
 * `async_agent` 的条件键与上下文可见性重算（设计 §5.2：构造、描述刷新与
 * execute 的未知键校验共用本函数——模型侧 schema、参数校验、描述与实际请求
 * 四处由同一份重算结果驱动，不各持漂移副本）。
 *
 * - `presetExposed`：`agent_preset` 是否作为参数暴露——行配置了允许集合且当前后端
 *   支持独立预设选择（`capabilities.agentPreset` 且非 `inheritsParentContext`，
 *   宿主 `assertProvider` 同判据）；后端未注册时先按支持处理，execute 按真实
 *   能力可读拒绝——注册时序不吞合法参数。
 * - `inheritsParentContext`：当前后端是否继承父对话上下文（fork 类），驱动
 *   描述与 `prompt` 参数说明的两套文案；后端未注册时按 false（spawn 默认）。
 * - `declaredArguments`：未知键校验的对照集合，与 `presetExposed` 同一重算
 *   （后端能力变化即时反映——不支持时 `agent_preset` 是未声明键）。
 *
 * 行级委托键（`allowedAgentPresets`）非 volatile、装载期不变，重算结果中该
 * 分量稳定；后端分量随 `getProvider` 现读，注册、替换或移除随任意重算点生效。
 *
 * @param {object} ctx - cordis 上下文（`ctx.subagents.getProvider` 按调用读取）。
 * @param {object} cfg - 生效配置（`subagentProvider`／`allowedAgentPresets` 现读）。
 * @returns {{presetChoices: string[]|undefined, presetExposed: boolean,
 *   inheritsParentContext: boolean, agentOptionsSupported: boolean,
 *   declaredArguments: string[]}}
 */
export function agentConditionalKeys(ctx, cfg) {
  const presetChoices = Array.isArray(cfg.allowedAgentPresets) ? cfg.allowedAgentPresets : undefined;
  let provider;
  try {
    provider = ctx?.subagents?.getProvider?.(cfg.subagentProvider);
  } catch {
    provider = undefined;
  }
  const presetSupported = provider === undefined
    || (provider.capabilities?.agentPreset === true && provider.inheritsParentContext !== true);
  // 后端未注册时按默认后端（spawn）口径保留路由键——执行期对真实后端做零容忍
  // 校验（agent.js 步 9b），描述侧不提前收紧到报错形态。
  const agentOptionsSupported = provider === undefined || provider.capabilities?.agentOptions === true;
  const baseDeclared = [
    ...BASE_DECLARED_ARGUMENTS,
    ...(agentOptionsSupported ? ROUTE_DECLARED_ARGUMENTS : []),
    ...(subagentContract() === 'flat' ? FLAT_ONLY_ARGUMENTS : [])
  ];
  return {
    presetChoices,
    presetExposed: presetChoices !== undefined && presetSupported,
    inheritsParentContext: provider?.inheritsParentContext === true,
    agentOptionsSupported,
    // 未知键校验的对照集合与参数表同一重算结果（四处同步）：后端不支持时
    // agent_preset 与路由三键都是未声明键——execute 按真实能力拒绝，静默吞键
    // 没有窗口。
    declaredArguments: presetChoices !== undefined && presetSupported
      ? [...baseDeclared, 'agent_preset']
      : baseDeclared
  };
}
