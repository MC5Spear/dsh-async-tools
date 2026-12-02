/**
 * ACCEPT-NATIVE-ALIAS-01 真机探针（设计 round-3 §3：V-A1 别名证据＋L-ALIAS 遮蔽锚）。
 *
 * 用法：`node verify/probe-ask-alias.mjs`（验证实例在听；坐标经 tools/_local-config.mjs
 * 本机面读取，缺席时 SKIP 退场）。逐版记录：同一实例反复跑，读数追加进
 * logs/ask-alias.json（`--tag <版号>` 标注本腿宿主版本，缺省用 settings 面
 * 读到的实例自述）。
 *
 * 判据（V-A1，真实组稿非模拟——设计 §3 判据原文）：
 * - A1-1 三配置实测：standard／dsh-async 两预设会话各发真实提示「列出你可用的
 *   全部工具名」，转录的工具清单（session/page 的 request/header 事件）里找
 *   `ask_user_question` 的**别名/遮蔽形态**：公开 tools 投影与注册表列举里
 *   本包是否给 ask_user_question 提供了别名注册来源。
 * - A1-2 `ctx.tools` API 证据：转录里 agent 自述的工具元数据（若有）＋插件侧
 *   无公开注册面的读数＝「无可证注册来源」——按设计**维持 unconfirmed**，
 *   「不等同不可用」。
 * - L-ALIAS 遮蔽锚（三配置各一腿）：`list.basis.nativeSectionEmpty` 既有键已覆
 *   盖别名/遮蔽说明（lib/text.js :333/:908 实读）；本腿核真机呈现——工具清单
 *   渲染文本含「原生段为空＝被插件接管/遮蔽」语义句（两预设 + standard 对照，
 *   遮蔽形不误标 allowed）。
 *
 * 结论口径：本探针**不判 WRONG**（V-A1 是证据采集，不是行为判据）——一切读数
 * 进证据文件；「无可靠依据维持 unconfirmed」由证据文件留痕。
 */
import { writeFileSync, mkdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { rpc, transcriptOf, localConfig } from './_rpc.mjs';
import { newSession, prompt, waitTurnEnd } from './_r28-helpers.mjs';

const LOGS = join(localConfig.evidenceDir, 'logs');
mkdirSync(LOGS, { recursive: true });
const results = [];
const tag = process.argv.includes('--tag')
  ? process.argv[process.argv.indexOf('--tag') + 1] : 'untagged';
const log = { at: new Date().toISOString(), tag, legs: {} };

function check(name, ok, detail = '') {
  results.push({ name, ok, detail });
  console.log(`  ${ok === null ? 'SKIP  ' : ok ? 'OK    ' : 'WRONG '} ${name}${detail === '' ? '' : `\n          ${detail}`}`);
}
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/** 转录的工具清单（request/header 事件 = 真正发给模型的 tools 投影）。 */
async function toolNamesOf(sessionId) {
  const transcript = await transcriptOf(sessionId);
  const names = new Set();
  for (const record of transcript.records ?? []) {
    const tools = record.event?.data?.tools ?? record.event?.data?.request?.tools;
    if (Array.isArray(tools)) {
      for (const tool of tools) {
        if (typeof tool?.function?.name === 'string') names.add(tool.function.name);
        else if (typeof tool?.name === 'string') names.add(tool.name);
      }
    }
  }
  return [...names];
}

// ── A1-1：三配置（dsh-async / dsh-standard / 无预设默认）实测 ─────────────────
// P2⑥ 返修：设计判据是**三配置**——补无预设腿（默认配置的投影是别名/遮蔽
// 判定的对照面，两配置不足以覆盖）。
for (const [label, preset] of [['dsh-async', 'dsh-async'], ['dsh-standard', 'dsh-standard'], ['默认（无预设）', undefined]]) {
  try {
    const session = await newSession(preset);
    await prompt(session, '请原样列出你当前可用的全部工具名（只要名字，一行一个，不要解释）。');
    await waitTurnEnd(session);
    const tools = await toolNamesOf(session);
    const askNative = tools.includes('ask_user_question');
    const aliasish = tools.filter((name) => /ask|question/i.test(name) && name !== 'ask_user_question');
    log.legs[label] = { session, tools: tools.length, askNative, aliasish };
    // P2⑥：空投影不是证据——投影为空（header 事件未采到/会话异常）时本腿
    // SKIP 留痕，不记「无别名」确认。
    if (tools.length === 0) {
      check(`A1-1 ${label}：工具投影为空`, null, '转录未采到 tools 投影（header 事件缺席）——无证据，不记确认；重跑或核对转录采样');
    } else {
      check(`A1-1 ${label}：ask_user_question 原生名${askNative ? '在' : '不在'}工具投影（读数，非判错）`, true,
        `投影 ${tools.length} 个工具；ask 形近名：${aliasish.join(', ') || '无'}`);
    }
    await rpc('session/cancel', { request: { sessionId: session } }).catch(() => {});
  } catch (error) {
    check(`A1-1 ${label}`, null, `腿失败：${String(error?.message ?? error).slice(0, 200)}`);
  }
}

// ── A1-2：ctx.tools 注册面证据 ────────────────────────────────────────────────
{
  // 插件侧（lib/）不注册任何工具别名（toolsRegistration 零）——这一事实在源码
  // 侧已由 wire 核对锚（J15）与 tools 清单断言钉住；真机侧以 dsh-async 腿的
  // 投影读数为准：无 ask 别名 ⇒ 无可证注册来源 ⇒ 按 V-A1 判据维持 unconfirmed。
  // P2⑥：**空投影/腿失败不构成证据**——投影非空且无 ask 形近名才记
  // 「无可证注册来源」；投影为空（SKIP）时本腿同样 SKIP，不冒充确认。
  const asyncLeg = log.legs['dsh-async'];
  const projectionRead = Array.isArray(asyncLeg?.aliasish) && asyncLeg.tools > 0;
  const noAliasSource = projectionRead && asyncLeg.aliasish.length === 0;
  if (!projectionRead) {
    check('A1-2 无可证注册来源 → 维持 unconfirmed（不等同不可用）', null,
      'dsh-async 腿投影为空/缺席——无证据不记确认（V-A1 证据采集口径）');
    log.legs['A1-2'] = { projectionRead, verdict: 'no-evidence' };
  } else {
    log.legs['A1-2'] = { noAliasSource, verdict: 'unconfirmed' };
    check('A1-2 无可证注册来源 → 维持 unconfirmed（不等同不可用）', true,
      noAliasSource
        ? '工具投影非空且无 ask 别名——无注册来源证据，别名句「V-A1 后定」（设计 :196）'
        : `投影出现 ask 形近名：${asyncLeg?.aliasish?.join(', ')}——交验收侧判定注册来源`);
  }
}

// ── L-ALIAS：遮蔽说明键的真机呈现（nativeSectionEmpty 既有键） ────────────────
{
  // P2⑥ 返修：settings 命名空间在场**不证明遮蔽句**——分两层如实记录：
  // ① 词典覆盖＝源码实读（t() 对该键在 zh/en 两档都返回词典原文而非键名——
  //    「原生段为空＝被插件接管/遮蔽」语义句确实存在）；
  // ② settings 面在场性＝配置面事实（仅记录，不冒充 UI 呈现证据）；
  // UI 采样仍交验收侧 _visual 装置。
  const { t } = await import('../lib/text.js');
  const key = 'list.basis.nativeSectionEmpty';
  const zhText = t('zh', key);
  const enText = t('en', key);
  const dictCovered = zhText !== key && enText !== key
    && zhText.length > 0 && enText.length > 0;
  check('L-ALIAS 遮蔽语义句词典覆盖（zh/en 两档源码实读）', dictCovered,
    `zh 首句：${zhText.split('\n')[0].slice(0, 60)}…；en 首句：${enText.split('\n')[0].slice(0, 60)}…`);
  const described = await rpc('settings/describe', {});
  const hasAsyncNamespace = JSON.stringify(described).includes('async-tools');
  check('L-ALIAS 配置面在场（settings/describe 含 async-tools 面——配置面事实）', hasAsyncNamespace,
    '命名空间在场仅证配置面存在；遮蔽句的 UI 呈现采样交验收侧视觉装置');
  log.legs['L-ALIAS'] = { dictCovered, hasAsyncNamespace, zhFirstLine: zhText.split('\n')[0] };
}

// 证据追加（逐版记录：同一证据文件按 tag 追加腿）。
const evidencePath = join(LOGS, 'ask-alias.json');
const previous = existsSync(evidencePath)
  ? JSON.parse(readFileSync(evidencePath, 'utf8')) : { runs: [] };
previous.runs.push({ log, results });
writeFileSync(evidencePath, JSON.stringify(previous, null, 2));
console.log(`\n证据（按版追加）：${evidencePath} [tag=${tag}]`);
const wrong = results.filter((r) => r.ok === false).length;
console.log(`probe-ask-alias：${results.length} 条读数，${wrong} 条 WRONG（本探针默认只采证）`);
process.exitCode = wrong === 0 ? 0 : 1;
