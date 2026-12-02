/**
 * 探针（已定论）：**手写替身**的注册接口对 `description` 是注册时快照还是引用读取？
 *
 * 结论（只对替身成立）：替身的 register() 把 description 当**值**传走（字符串
 * 快照）——就地改已注册对象的 description 对替身记录无效。
 *
 * 这**不是**真实宿主的换描述口径：本包产品路径是就地刷新——`lib/index.js` 的
 * `refreshToolDescriptions` 就地改写已注册工具对象（`tool.description = …`，
 * 参数说明经递归同步就地写回借用 schema），宿主工具表按引用借用、投影时现读
 * 字段，就地改写即对下一次投影生效，**不要求重新注册**。需求 §5.1 的「预算
 * 数字跟着变」即按就地刷新路径实现。
 *
 * 边界（如实声明）：本探针用的是手写替身注册接口，只能证明「这个替身把
 * description 当值传走」；对真实 dsh-tools 工具表没有证明力（既不证明、也不
 * 推翻产品的就地刷新口径），真实宿主上的验证由 settings/language 类真机探针
 * 承担。
 *
 * 用法：node --import ./tools/_host-hooks.mjs tools/probe-description-liveness.mjs
 */
import { Context } from '@deepseek-ai/cordis';
import { defineTool } from '@deepseek-ai/dsh-tools';

const ctx = new Context();
const captured = [];

ctx.provide('tools', {
  register(definition) {
    // 记下**注册那一刻**宿主能看到的东西，以及它是否持有对象引用。
    captured.push({ at: captured.length, name: definition.name, description: definition.description, ref: definition });
    return () => {};
  }
});

const tool = defineTool({
  name: 'probe_tool',
  description: 'ORIGINAL_DESCRIPTION',
  parameters: { x: { type: 'string', required: true } },
  output: { schema: { type: 'object', additionalProperties: false, properties: { ok: { type: 'boolean', required: true } } } },
  execute() { return { ok: true }; }
});

ctx.tools.register(tool);
console.log(`注册后宿主记录到的描述: ${JSON.stringify(captured[0].description)}`);
console.log(`宿主记录的是同一个对象吗: ${captured[0].ref === tool}`);

// 就地改描述，再问宿主"它现在看到什么"。
tool.description = 'MUTATED_DESCRIPTION';
console.log('');
console.log('就地改对象后：');
console.log(`  宿主记录的字符串: ${JSON.stringify(captured[0].description)}`);
console.log(`  通过引用读到的值: ${JSON.stringify(captured[0].ref.description)}`);
console.log('');
if (captured[0].description === 'ORIGINAL_DESCRIPTION') {
  console.log('替身结论：替身 register() 持有字符串快照 → 就地改 description 对替身记录无效。');
} else {
  console.log('替身结论：替身按引用读取 → 就地改 description 即对替身记录生效。');
}
console.log('（注意：本探针用的是手写替身，上面的结论只覆盖替身自身的记录方式；');
console.log('  真实工具表由 dsh-tools 实现，本包产品按「宿主按引用借用、投影现读字段」的口径');
console.log('  就地刷新描述（lib/index.js 的 refreshToolDescriptions），不由本探针证明或推翻，');
console.log('  也不能据此声称真实宿主要求重新注册。）');
