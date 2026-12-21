import assert from 'node:assert/strict';
import { hostTestFor, loadOfflineSafe } from './_host-gate.mjs';

for (const [module, factory] of [['agent', 'createAgentTool'], ['wait', 'createWaitTool'], ['workflow', 'createWorkflowTool'], ['list-models', 'createListModelsTool']]) {
  const path = `../lib/${module}.js`;
  const hostTest = await hostTestFor(path);
  const api = await loadOfflineSafe(path);
  hostTest(`${module}: refreshed declaration matches fresh registration in each language`, () => {
    const ctx = { get: () => undefined, on: () => () => {} };
    const config = { agentLang: 'en', escalationModes: [], boundPresets: [], settings: { defaultYieldMs: 20000, minYieldMs: 20000, maxYieldMs: 600000, defaultWaitMs: 30000, minWaitMs: 20000, maxWaitMs: 600000 } };
    const make = () => api[factory](ctx, config, {});
    const tool = make();
    const initial = tool.description;
    for (const lang of ['zh', 'en']) {
      config.agentLang = config.settings.agentLang = lang;
      if (module === 'wait') config.settings.defaultWaitMs = lang === 'zh' ? 41234 : 52345;
      tool.rebuildText(tool.rebuildState?.());
      const fresh = make();
      assert.equal(tool.parameters.type, 'object');
      assert.deepEqual(tool.parameters, fresh.parameters);
      if (module === 'wait') {
        assert.ok(tool.parameters.required.includes('wait_ms'));
        const parameter = tool.parameters.properties.wait_ms;
        assert.ok(parameter.description.includes(`wait_ms=${config.settings.defaultWaitMs}`));
        assert.equal(Object.hasOwn(parameter, 'default'), false);
      }
      assert.equal(tool.description, fresh.description);
      if (lang === 'zh') assert.notEqual(tool.description, initial);
    }
  });
}
