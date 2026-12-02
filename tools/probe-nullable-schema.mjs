/**
 * schema 方言探针 2（已定论）：dsh 自有 DSL 里「可空数字/可空字符串」的写法。
 *
 * 结论（现行产品采用）：`async_run` 的完成分支对 `exit_code`／`signal` 取
 * **可选＋缺省**——字段声明为单类型、不进条目级 required，值不是该类型时整个键
 * 不出现（lib/jobs.js 完成分支：`exit_code`／`signal` 只在真的是该类型时
 * 才出现）。裸 type 收 `null` 会过不了宿主校验；type 数组同样被宿主校验器
 * 拒绝（"type arrays are not supported"）；节点级 oneOf 的接受情况由本探针
 * 逐项打印，供方言对照。
 *
 * 样本纪律（LEG-C3）：全部对照样本用宿主支持的合法 schema——必填键走
 * **条目级** `required: [...]`；属性级 `required: true` 是宿主校验器明确拒绝
 * 的写法（第 0 组显式登记为负例），修前它混入全部样本，使每组都按「样本
 * 格式错误」FAIL，方言矩阵读不出可空行为本身。
 *
 * 为什么还要这个探针：包内单测已经借宿主校验器验输出（`_host-hooks` 装真件，
 * 把 null 传给单类型字段的形态会被测试抓住）；但**方言对照**——type 数组与
 * 节点级 oneOf 在宿主校验器下的接受面——不是单测的断言对象。本探针用
 * `assertSupportedJsonSchema`＋`validateJsonSchemaValue` 把方言矩阵逐项
 * 打印出来，供可空写法的对照与取舍。
 *
 * 用法：node --import ./tools/_host-hooks.mjs tools/probe-nullable-schema.mjs
 */
import { assertSupportedJsonSchema, validateJsonSchemaValue } from '@deepseek-ai/dsh-tools';

/** 试一种 schema 对一组值，打印每种值是否通过。 */
function trySchema(label, schema, samples) {
  let supported = true;
  let why = '';
  try {
    assertSupportedJsonSchema(schema);
  } catch (error) {
    supported = false;
    why = error.message;
  }
  if (!supported) {
    console.log(`FAIL  ${label}\n      assertSupportedJsonSchema: ${why}`);
    return;
  }
  const results = samples.map(({ name, value }) => {
    const violations = validateJsonSchemaValue(schema, value);
    return `${name}=${violations.length === 0 ? 'OK' : 'NO(' + violations[0] + ')'}`;
  });
  console.log(`OK    ${label}\n      ${results.join('  ')}`);
}

const COMPLETED = (exitCodeSchema, signalSchema, extraKey) => ({
  type: 'object',
  additionalProperties: false,
  // 必填键走条目级 required（LEG-C3：属性级 required:true 宿主拒绝，不混入
  // 样本）；exit_code／signal 恒不进 required——「可选＋缺省」的可空面就在这里。
  required: ['status', 'output', 'truncated'],
  properties: {
    status: { type: 'string', const: 'completed' },
    exit_code: exitCodeSchema,
    signal: signalSchema,
    output: { type: 'string' },
    truncated: { type: 'boolean' },
    ...(extraKey === undefined ? {} : { note: { type: 'string' } })
  }
});

// 样板值只用合法形态（signal 用字符串、exit_code 用数字）；null 样本在各组
// 里显式给出——它就是「可空」要回答的问题本身，不藏在样板默认值里。
const withExit = (extra) => ({ status: 'completed', output: 'x', truncated: false, signal: 'term', ...extra });
const withSignal = (extra) => ({ status: 'completed', output: 'x', truncated: false, exit_code: 0, ...extra });

// 0) 反例：属性级 required（宿主校验器拒绝的写法——修前曾混入全部样本使整
//    个矩阵按「样本格式错误」FAIL；显式登记为负例，不再混入对照样本）。
trySchema('反例 属性级 required:true（宿主拒绝的写法）', {
  type: 'object', additionalProperties: false,
  properties: { status: { type: 'string', required: true } }
}, []);

// 1) 反例：裸 number / 裸 string（现行产品**不采用**——显式展示 null 的失败
//    形态，说明为什么不能把 null 直接喂给单类型字段）。
trySchema('反例 exit_code={number} signal={string}（null 被拒）', COMPLETED({ type: 'number' }, { type: 'string' }), [
  { name: 'exit=0', value: withExit({ exit_code: 0 }) },
  { name: 'exit=null', value: withExit({ exit_code: null }) },
  { name: 'signal=null', value: withSignal({ signal: null }) }
]);

// 2) 可空写法 A：type 数组（宿主校验器拒绝——"type arrays are not supported"；
//    方言矩阵如实打印，不是样本错误）。
trySchema('type: ["number","null"]', COMPLETED({ type: ['number', 'null'] }, { type: ['string', 'null'] }), [
  { name: 'exit=0', value: withExit({ exit_code: 0 }) },
  { name: 'exit=null', value: withExit({ exit_code: null }) },
  { name: 'signal=null', value: withSignal({ signal: null }) }
]);

// 3) 可空写法 B：节点级 oneOf（宿主接受与否及逐值结果由探针打印）。
trySchema('oneOf [{number},{null}]', COMPLETED(
  { oneOf: [{ type: 'number' }, { type: 'null' }] },
  { oneOf: [{ type: 'string' }, { type: 'null' }] }
), [
  { name: 'exit=0', value: withExit({ exit_code: 0 }) },
  { name: 'exit=null', value: withExit({ exit_code: null }) },
  { name: 'signal=null', value: withSignal({ signal: null }) }
]);

// 4) 可空写法 C（**现行产品采用**）：可选 + 缺省——字段声明单类型、不进
//    required，值不是该类型时整个键不出现；样板里不再混入 null 假装它在测
//    缺省（null 配单类型本来就是 1) 的反例）。
trySchema('可选＋缺省（现行产品写法：键整个不出现）', COMPLETED({ type: 'number' }, { type: 'string' }), [
  { name: 'exit=0', value: withExit({ exit_code: 0 }) },
  { name: 'exit 缺省', value: { status: 'completed', output: 'x', truncated: false, signal: 'term' } },
  { name: 'signal 缺省', value: { status: 'completed', output: 'x', truncated: false, exit_code: 0 } }
]);

// 5) note 是否会破坏 additionalProperties:false
trySchema('带 note 的完成分支（note 已声明）', COMPLETED({ oneOf: [{ type: 'number' }, { type: 'null' }] }, { oneOf: [{ type: 'string' }, { type: 'null' }] }, 'with-note'), [
  { name: '无 note', value: withExit({ exit_code: 0 }) },
  { name: '有 note', value: withExit({ exit_code: 0, note: 'n' }) }
]);
