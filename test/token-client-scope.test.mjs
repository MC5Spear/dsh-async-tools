/**
 * TOKEN-CLIENT-SCOPE-01 的回归防线（公开问题清单 issues.md 的 TOKEN-CLIENT-SCOPE-01
 * 条目：client 渲染不得向浏览器全局写入计数变量；缺陷与判据见下）。
 *
 * ## 缺陷与修复形态
 *
 * client.js 的 CJS 包装使 :3 的 `"use strict"` 不构成指令序言（:2 的
 * `var module/exports` 先行），整文件非严格模式——计数器循环若写裸标识符
 * （`for (i = 0; …`），每次渲染都向全局对象写 `i`（浏览器侧＝`window.i`）。
 * 修复＝TokenChoicesBlock 的 :1874 声明计数器；全文件其余 4 处裸计数器循环
 * 均在所在函数内有合法 `var i` 声明覆盖（presetCandidateRows :1609 覆盖
 * :1611/:1625/:1626；PresetBindingBlock :1675 覆盖 :1676），是函数局部合法用法。
 *
 * ## 两道防线
 *
 * | 防线 | 挡的缺陷形态 |
 * |---|---|
 * | C1 作用域感知静态守卫 | 新增裸计数器循环未被所在函数 `var` 声明覆盖 ⇒ 回归 |
 * | C2 vm 冒烟（两条渲染路径） | 守卫判据漏判（字符串/箭头等盲区）⇒ 渲染真实写全局 |
 *
 * C1 **不得**用扁平正则禁裸形态——它必误报上述 4 处合法用法；判据是「裸循环变量
 * 必须被所在函数的 var 声明覆盖」，按括号深度定位
 * 最近包围函数（本文件全文件 `function` 声明/表达式风格、无箭头函数体承载
 * 裸循环；字符串与注释先剥除，避免假阳/假阴）。
 *
 * C2 在 Node `vm` 的 Proxy 全局里加载 client.js（sloppy 语义与浏览器一致：
 * 裸赋值落全局），分别驱动绑定块（PresetBindingBlock，经 presetCandidateRows
 * 覆盖目录/已存/草稿三源循环）与 Token 块（TokenChoicesBlock）渲染路径，
 * 断言执行后 Proxy 上没有新全局键。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import vm from 'node:vm';
import { stripComments } from '../tools/check-public-surface.mjs';
import { makePrimitivesDouble } from './_primitives-double.mjs';

const ROOT = resolve(import.meta.dirname, '..');

// ─── C1 作用域感知静态守卫 ───────────────────────────────────────────────

/**
 * 跳过字符串与注释的括号配对扫描（自 `{` 起找到配对的 `}`）。
 * 字典串里有大量 `{占位符}`，裸数括号必错位——必须逐字符感知引号与注释。
 * @param {string} code - 已剥注释的源码。
 * @param {number} open - 起始 `{` 的下标。
 * @returns {number} 配对 `}` 的下标；不配对返回 -1。
 */
function matchBrace(code, open) {
  let depth = 0;
  for (let at = open; at < code.length; at += 1) {
    const ch = code[at];
    if (ch === '"' || ch === "'" || ch === '`') {
      const quote = ch;
      at += 1;
      while (at < code.length) {
        if (code[at] === '\\') { at += 1; continue; }
        if (code[at] === quote) break;
        at += 1;
      }
      continue;
    }
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return at;
    }
  }
  return -1;
}

/**
 * 收集全部函数体的 [start, end) 区间（`function` 关键字后的首个 `{` 起配对）。
 * @param {string} code - 已剥注释的源码。
 * @returns {[number, number][]} 函数体区间（含 `{` 与 `}`）。
 */
function functionIntervals(code) {
  const intervals = [];
  const seen = new Set();
  const re = /\bfunction\b/g;
  for (let m = re.exec(code); m !== null; m = re.exec(code)) {
    let at = m.index + m.length;
    let open = -1;
    while (at < code.length) {
      const ch = code[at];
      if (ch === '"' || ch === "'" || ch === '`') {
        const quote = ch;
        at += 1;
        while (at < code.length) {
          if (code[at] === '\\') { at += 1; continue; }
          if (code[at] === quote) break;
          at += 1;
        }
      } else if (ch === '{') { open = at; break; } else if (ch === ';' || ch === '}') break;
      at += 1;
    }
    if (open === -1 || seen.has(open)) continue;
    const close = matchBrace(code, open);
    if (close !== -1) { intervals.push([open, close]); seen.add(open); }
  }
  return intervals;
}

/** 裸计数器 for 的守卫判据（C1：裸循环变量必须被所在函数的 var 声明覆盖）。 */
function bareLoopViolations(code, intervals) {
  const violations = [];
  const re = /\bfor\s*\(\s*([A-Za-z_$][\w$]*)\s*(?=[=;])/g;
  for (let m = re.exec(code); m !== null; m = re.exec(code)) {
    const ident = m[1];
    if (ident === 'var' || ident === 'let' || ident === 'const') continue;
    // 最近包围函数＝包含该循环位置且起点最深的函数体区间。
    let enclosing = null;
    for (const [start, end] of intervals) {
      if (start < m.index && m.index < end) {
        if (enclosing === null || start > enclosing[0]) enclosing = [start, end];
      }
    }
    const where = `offset ${m.index}（for (${ident} …）`;
    if (enclosing === null) {
      violations.push(`${where}：找不到包围函数（守卫判据按函数体扫描，顶层裸循环同样非法）`);
      continue;
    }
    // 声明检查只在**同函数层**做：把嵌套在包围函数内的子函数体整段屏蔽，
    // 否则兄弟子函数里的 var 会假覆盖本循环（正则不得把内层 var
    // 当外层覆盖）。
    let body = code.slice(enclosing[0], enclosing[1]);
    for (const [start, end] of intervals) {
      if (start > enclosing[0] && end < enclosing[1]) {
        body = body.slice(0, start - enclosing[0]) + ' '.repeat(end - start) + body.slice(end - enclosing[0]);
      }
    }
    const declared = new RegExp(`\\bvar\\s[^;\\n]*\\b${ident}\\b(?=[\\s,;=)])`).test(body);
    if (!declared) violations.push(`${where}：所在函数没有覆盖「${ident}」的 var 声明`);
  }
  return violations;
}

/** C1：client.js 全文判据（裸循环变量必须被所在函数 var 声明覆盖）。 */
test('C1：作用域感知守卫——裸计数器循环的变量必须被所在函数的 var 声明覆盖', () => {
  const code = stripComments(readFileSync(resolve(ROOT, 'client.js'), 'utf8'));
  const violations = bareLoopViolations(code, functionIntervals(code));
  assert.deepEqual(violations, [],
    `裸计数器守卫违规 ${violations.length} 处（改法：声明计数器或加函数级 var 声明，不用扁平正则口径）：\n${violations.join('\n')}`);
});

/**
 * 守卫自证（不再手抄判据——红/绿两腿都经**同一** bareLoopViolations
 * 扫描器，含「兄弟子函数 var 假覆盖」反例）。
 */
test('C1b：守卫判据自证——对未覆盖的裸循环红、对函数级 var 覆盖绿、兄弟子函数 var 不算覆盖', () => {
  const bad = 'function f(a) {\n  for (k = 0; k < a.length; k += 1) a[k] = 1;\n  return a;\n}\n';
  assert.deepEqual(bareLoopViolations(bad, functionIntervals(bad)).length, 1,
    '未声明形态：同一扫描器必须报红');
  const covered = 'function g(b) {\n  var k;\n  for (k = 0; k < b.length; k += 1) b[k] = 2;\n  return b;\n}\n';
  assert.deepEqual(bareLoopViolations(covered, functionIntervals(covered)), [],
    '函数级 var 覆盖形态：同一扫描器必须放行');
  const sibling = 'function h(c) {\n  function inner() { var k = 9; return k; }\n  for (k = 0; k < c.length; k += 1) c[k] = inner();\n  return c;\n}\n';
  assert.deepEqual(bareLoopViolations(sibling, functionIntervals(sibling)).length, 1,
    '兄弟子函数里的 var 不覆盖外层裸循环（屏蔽嵌套体后必须仍红）');
});

// ─── C2 vm 冒烟（Proxy 全局＋两条渲染路径）───────────────────────────────

/**
 * 最小 React 替身（two-planes T18 的 makeReactShim 同款裁剪：卡片需要的
 * createElement/useState/useSyncExternalStore；useEffect/useRef 备齐防字段壳触）。
 * @returns {{react: object, begin: Function, flush: Function, unmount: Function}} 替身与驱动。
 */
function makeReactShim() {
  const stores = new Map();
  let store = [];
  let cursor = 0;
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
        const own = store;
        if (!(index in own)) own[index] = typeof initial === 'function' ? initial() : initial;
        return [own[index], (next) => { own[index] = typeof next === 'function' ? next(own[index]) : next; }];
      },
      useEffect() { cursor += 1; },
      useRef(initial) {
        const index = cursor;
        cursor += 1;
        const own = store;
        if (!(index in own)) own[index] = { current: initial };
        return own[index];
      },
      useSyncExternalStore(subscribe, getSnapshot) {
        const index = cursor;
        cursor += 1;
        const own = store;
        if (!(index in own)) {
          own[index] = { snapshot: getSnapshot(), disposer: subscribe(() => { own[index].snapshot = getSnapshot(); }) };
        }
        return own[index].snapshot;
      }
    },
    begin(component, key) {
      cursor = 0;
      if (!stores.has(component)) stores.set(component, new Map());
      const byKey = stores.get(component);
      const slotKey = String(key ?? '');
      if (!byKey.has(slotKey)) byKey.set(slotKey, []);
      store = byKey.get(slotKey);
    },
    flush() {},
    unmount() {
      for (const byKey of stores.values()) {
        for (const slots of byKey.values()) {
          for (const slot of slots) {
            if (slot && typeof slot.disposer === 'function') slot.disposer();
          }
        }
      }
      stores.clear();
      store = [];
    }
  };
}

/**
 * 在 vm 的 Proxy 全局里加载 client.js：裸赋值会经 set/defineProperty 落进
 * Proxy，新键被记录——修复后两条渲染路径都不得产生任何新全局键。
 * @param {object} react - React 替身。
 * @param {object} primitives - 平台控件假件。
 * @returns {{product: object, newGlobals: string[]}} 模块导出与新全局键清单。
 */
function loadClientInVmc(react, primitives) {
  const writes = [];
  const target = {};
  const proxy = new Proxy(target, {
    has: () => true,
    get(t, key) {
      if (key in t) return t[key];
      if (key === Symbol.unscopables) return undefined;
      // 宿主原始对象透传（Promise/Object/JSON…）：vm 代码跨 realm 使用宿主
      // primordials——本冒烟只观察「新全局键」，不构造隔离的词法环境。
      const value = Reflect.get(globalThis, key);
      return value;
    },
    set(t, key, value) {
      if (!(key in t)) writes.push(String(key));
      t[key] = value;
      return true;
    },
    defineProperty(t, key, descriptor) {
      if (!(key in t)) writes.push(String(key));
      Object.defineProperty(t, key, descriptor);
      return true;
    }
  });
  let loaded;
  const boot = { __ModuleLoader__: { load: (spec) => { loaded = spec; } } };
  // window 经 defineProperty 预置到目标对象上（不经过 Proxy 的记录陷阱）——
  // 装载通道本身不算「渲染产生的新全局」。
  Object.defineProperty(target, 'window', { value: boot, writable: true, configurable: true, enumerable: true });
  vm.createContext(proxy);
  vm.runInContext(readFileSync(resolve(ROOT, 'client.js'), 'utf8'), proxy, { timeout: 10000 });
  const product = loaded.factory((name) => (name === 'react' ? react : primitives));
  return { product, newGlobals: writes };
}

/** 计数节点树里指定类型的元素个数（渲染确实执行的 sanity 锚）。 */
function countByType(node, type) {
  if (node === null || node === undefined || typeof node !== 'object') return 0;
  if (Array.isArray(node)) return node.reduce((sum, child) => sum + countByType(child, type), 0);
  const self = node.type === type ? 1 : 0;
  return self + countByType(node.props?.children, type);
}

test('C2：vm 冒烟——绑定块与 Token 块渲染路径执行后无新全局键', async () => {
  const { react, begin, unmount } = makeReactShim();
  const primitives = makePrimitivesDouble(react);
  const { product, newGlobals } = loadClientInVmc(react, primitives);
  const dictionary = product.DICTIONARIES.zh;
  const t = (key) => dictionary[key];

  // 目录模型置 ready（两预设项），让 presetCandidateRows 的目录源循环真实执行。
  const catalog = product.createPresetCatalog();
  catalog.attach({
    list: () => Promise.resolve({ ok: true, value: { presets: [
      { id: 'dsh-async', name: '异步模式' }, { id: 'dsh-async-create', name: '异步创造模式' }
    ] } })
  });
  await new Promise((done) => setImmediate(done));
  const actions = { edit() {} };

  // 路径一：绑定块（presetCandidateRows 的目录/已存/草稿三源循环＋draftIndex 循环）。
  begin(product.PresetBindingBlock, 'binding');
  const boundTree = product.PresetBindingBlock({
    state: {
      shell: { writable: true },
      fields: { boundPresets: { text: JSON.stringify(['dsh-async', 'extra-2']), overridden: true, invalid: false } },
      effective: { boundPresets: ['dsh-async'] },
      userHas: { boundPresets: true }
    },
    model: { actions: () => actions },
    t, catalog
  });
  const checkboxes = countByType(boundTree, 'input');
  assert.ok(checkboxes >= 2, `绑定块渲染了目录∪已存∪草稿行（实得 ${checkboxes} 个 checkbox）——循环真实执行`);

  // 路径二：Token 块（TokenChoicesBlock 的 guidanceIndex 循环＝原 :1874 泄漏点）。
  begin(product.TokenChoicesBlock, 'token');
  const tokenTree = product.TokenChoicesBlock({
    state: {
      shell: { writable: true },
      fields: {
        tokenPresetChoices: {
          text: JSON.stringify({ 'dsh-async': { guidance: ['checkKeyFact', 'stayInScope'] } }),
          overridden: true, invalid: false
        },
        agentLang: { text: 'zh' }
      },
      effective: { tokenPresetChoices: { 'dsh-async': { guidance: ['checkKeyFact'] } }, agentLang: 'zh' },
      userHas: { tokenPresetChoices: true }
    },
    model: { actions: () => actions },
    t, catalog
  });
  const switches = countByType(tokenTree, 'button');
  assert.ok(switches >= 1, 'Token 块渲染出纪律开关行——guidanceIndex 循环真实执行');

  // 重渲染腿：恢复/换代后同组件再渲染一轮——旧泄漏点（裸 `i`）
  // 在任何一轮后都不得出现在全局记录里。
  begin(product.TokenChoicesBlock, 'token');
  product.TokenChoicesBlock({
    state: {
      shell: { writable: true },
      fields: {
        tokenPresetChoices: {
          text: JSON.stringify({ 'dsh-async': { guidance: [], disabledTools: [
            { path: ['tool-schedule'], module: '@deepseek-ai/dsh-tool-schedule', tool: 'schedule_view' }
          ] } }),
          overridden: true, invalid: false
        },
        agentLang: { text: 'en' }
      },
      effective: { tokenPresetChoices: {}, agentLang: 'en' },
      userHas: { tokenPresetChoices: true }
    },
    model: { actions: () => actions },
    t, catalog
  });

  unmount();
  assert.deepEqual(newGlobals, [],
    `渲染路径产生了新全局键 ${JSON.stringify(newGlobals)}（含 window 装载键以外的键即为全局泄漏回归）`);
  assert.equal(newGlobals.includes('i'), false,
    '旧泄漏形态（裸 i）定向断言：重渲染后同样不得出现');
});
