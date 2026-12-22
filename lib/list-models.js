/**
 * `async_list_subagent_models`: read-only discovery of subagent model routes.
 *
 * Lists/searches the live LLM catalog merged with the current DSH subagent
 * model-selection policy. It never creates a subagent, executes inference, or
 * changes configuration. The target tool applicability is checked in three
 * distinct layers (registered, scope-visible, current-step allowed) and is
 * reported as allowed / not allowed / not confirmed.
 */
import { createHash } from 'node:crypto';
import { parameterSchemaSpecToJsonSchema, defineTool, ToolArgsError } from '@deepseek-ai/dsh-tools';
import { parentAgentOptionsForDelegation } from '@deepseek-ai/dsh-subagent';
import { buildToolText } from './descriptions.js';
import { namedText } from './text.js';
import { scopeChainOf, scopeOf } from '@deepseek-ai/dsh-scope';
import { originalTool, toolView } from './preset-binding.js';
import { knownBinding, observePrograms } from './config-view.js';

const nativePlugin = await import('@deepseek-ai/dsh-tool-subagent').catch(() => undefined);

const TOOL_NAME = 'async_list_subagent_models';
const DEFAULT_PAGE_SIZE = 20;
const MIN_PAGE_SIZE = 1;
const MAX_PAGE_SIZE = 100;
const EXCLUDED_CANDIDATES = new Set(['async_list_subagent_models', 'async_wait', 'async_run', 'async_workflow', 'async_goal']);

function line(lang, key, variant, vars) {
  return namedText(lang, key, variant, vars);
}
function invalid(lang, name) {
  return new ToolArgsError([line(lang, 'param.error', 0, { 参数: name })]);
}
function conflict(lang, names) {
  return new ToolArgsError([line(lang, 'param.error', 2, { 参数: names })]);
}

function stateFrom(configView, overrides = {}) {
  const settings = configView?.settings ?? configView ?? {};
  return {
    lang: settings.agentLang === 'zh' ? 'zh' : 'en',
    settings,
    degradedDetail: configView?.degradedDetail,
    ...overrides,
  };
}

function normalizeArgs(args, lang) {
  if (args.model !== undefined && args.provider === undefined) {
    throw new ToolArgsError([line(lang, 'agent.routePair')]);
  }
  for (const key of ['provider', 'model', 'target_tool']) {
    if (args[key] !== undefined && (typeof args[key] !== 'string' || args[key].length === 0)) {
      throw invalid(lang, key);
    }
  }
  let query;
  if (args.query !== undefined) {
    if (typeof args.query !== 'string') throw invalid(lang, 'query');
    const trimmed = args.query.trim();
    if (trimmed !== '') query = trimmed;
  }
  if (args.model !== undefined && query !== undefined) {
    throw conflict(lang, 'model, query');
  }
  let page = 1;
  if (args.page !== undefined) {
    if (typeof args.page !== 'number' || !Number.isInteger(args.page) || args.page < 1) {
      throw invalid(lang, 'page');
    }
    page = args.page;
  }
  let pageSize = DEFAULT_PAGE_SIZE;
  if (args.page_size !== undefined) {
    if (typeof args.page_size !== 'number' || !Number.isInteger(args.page_size)
      || args.page_size < MIN_PAGE_SIZE || args.page_size > MAX_PAGE_SIZE) {
      throw invalid(lang, 'page_size');
    }
    pageSize = args.page_size;
  }
  let version;
  if (args.version !== undefined) {
    if (typeof args.version !== 'string' || args.version.length === 0) throw invalid(lang, 'version');
    version = args.version;
  }
  if (page > 1 && version === undefined) {
    throw new ToolArgsError([line(lang, 'version.missing')]);
  }
  return {
    provider: args.provider,
    model: args.model,
    query,
    targetTool: args.target_tool,
    page,
    pageSize,
    version,
  };
}

function isCreationTool(def) {
  if (!def || typeof def.name !== 'string') return false;
  if (EXCLUDED_CANDIDATES.has(def.name)) return false;
  const params = def.parameters?.properties;
  if (!params || typeof params !== 'object') return false;
  const desc = params.description;
  const prompt = params.prompt;
  const asyncAgent = def.name === 'async_agent' && def.output?.schema?.properties?.agent_id?.type === 'string';
  return (asyncAgent || isNative(def)) && desc !== undefined && prompt !== undefined
    && desc.type === 'string' && prompt.type === 'string';
}

function supportsExplicitRoute(def) {
  const params = def?.parameters?.properties;
  return params !== undefined && typeof params === 'object'
    && params.provider?.type === 'string' && params.model?.type === 'string';
}

function readPolicy(ctx) {
  let service;
  try { service = ctx.get('subagentModelSelection'); } catch { return { state: 'unavailable' }; }
  if (service === undefined) return { state: 'absent' };
  try {
    const raw = service.allowedRoutes();
    if (raw === undefined) return { state: 'disabled', routes: undefined };
    if (!Array.isArray(raw) || raw.length === 0 || raw.some(route => route === null || typeof route !== 'object'
      || typeof route.provider !== 'string' || route.provider.length === 0
      || typeof route.model !== 'string' || route.model.length === 0)) {
      return { state: 'invalid', routes: undefined };
    }
    const unique = [];
    const seen = new Set();
    for (const route of raw) {
      const key = `${route.provider}\u0000${route.model}`;
      if (seen.has(key)) return { state: 'invalid' };
      seen.add(key);
      unique.push({ provider: route.provider, model: route.model });
    }
    unique.sort((a, b) => a.provider.localeCompare(b.provider) || a.model.localeCompare(b.model));
    return { state: 'enabled', routes: unique };
  } catch (error) {
    const code = error?.code;
    if (code === 'INVALID_MODEL_SELECTION_SETTINGS') return { state: 'invalid', routes: undefined, reason: String(error?.message ?? error) };
    return { state: 'unavailable', routes: undefined, reason: String(error?.message ?? error) };
  }
}

function isNative(def) {
  return def.guidance?.section === 'tool:subagent'
    && def.output?.schema?.properties?.kind?.const === 'activation';
}

// The native provider registers one creation definition in its own scope.
// A nearer replacement can have identical parameters and guidance.
function nativeSource(ctx, tools, scope, entry) {
  if (!nativePlugin?.apply) return false;
  const providers = ctx.registry.get(nativePlugin.apply)?.fibers ?? [];
  for (const key of [...scopeChainOf(scope), undefined]) {
    const matches = [...providers].filter(fiber => fiber.uid != null && fiber.state === 2
      && scopeOf(fiber.ctx) === key && (fiber.effectiveConfig?.toolName ?? 'subagent') === entry.name);
    if (!matches.length) continue;
    const provider = matches[0];
    // The native mount owns register() through a wrapping ctx.effect().
    const registers = effect => effect.label === 'tools.register()' || effect.children.some(registers);
    return matches.length === 1 && provider.getEffects().some(effect => effect.children.some(registers))
      && provider.ctx.get('tools').registrations === tools.registrations
      && tools.registrations.get(entry.name, key) === originalTool(entry)
      && !!provider.ctx.get('subagents')?.getProvider(provider.effectiveConfig.provider);
  }
  return false;
}

export function trustedCreationTool(ctx, tools, scope, def, ptc) {
  if (!isCreationTool(def)) return false;
  if (!ptc && !tools.selectBaseRoot) return true;
  const original = ptc ? def : originalTool(def);
  if (tools.registrations?.get(def.name, scope) !== original) return false;
  return isNative(def) ? nativeSource(ctx, tools, scope, original) : knownBinding(ctx, original);
}

function resolveTarget(ctx, requested, exec, policy, settings, lang, programBindings) {
  let name = requested;
  const result = (verdict, basis, routes = []) => ({ name, verdict, basis, routes });
  const unknown = basis => result('unconfirmed', basis);
  const denied = basis => result('notAllowed', basis);
  const scope = exec?.agent;
  try {
    const tools = ctx.get('tools');
    if (!tools || !scope) return unknown(namedText(lang, 'target.unconfirmed'));
    const current = toolView(tools, scope);
    const trusted = def => trustedCreationTool(ctx, tools, scope, def, current.ptc);
    if (name === undefined) {
      const candidates = current.entries.filter(trusted);
      if (candidates.length !== 1) return { ...unknown(line(lang, 'target.specify', candidates.length > 1 ? 0 : 1)), multiple: candidates.length > 1 };
      name = candidates[0].name;
    }
    if (!!exec.parent !== current.ptc || (exec.toolStep?.agent && exec.toolStep.agent !== scope)) return unknown(namedText(lang, 'target.unconfirmed'));
    const pinned = current.ptc ? programBindings(exec, current) : undefined;
    if (current.ptc && !pinned) return unknown(namedText(lang, 'target.unconfirmed'));
    const def = current.ptc ? current.entries.find(entry => entry.name === name) : tools.get(name, scope);
    if (!def) {
      if (!current.ptc && current.entries.length === 1 && current.entries[0].name === 'run_code') return unknown(namedText(lang, 'target.unconfirmed'));
      return denied(line(lang, 'target.specify', 1));
    }
    if (!trusted(def)) return unknown(line(lang, 'target.specify', 1));
    if (!supportsExplicitRoute(def)) return denied('parameters.properties: ' + Object.keys(def.parameters.properties).join(', '));
    const declared = current.ptc ? pinned.includes(def) : exec.toolStep?.declares?.(def);
    if (declared === false) return denied(namedText(lang, 'target.stepUnavailable'));
    if (declared !== true) return unknown(namedText(lang, 'target.unconfirmed'));
    const native = isNative(def);
    const { provider: providerParam, model: modelParam } = def.parameters.properties;
    const accepts = (param, value) => (param.const === undefined || param.const === value)
      && (param.enum === undefined || param.enum.includes(value));
    const permitted = (basis, routes) => {
      const supported = routes.filter(route => accepts(providerParam, route.provider) && accepts(modelParam, route.model));
      if (!supported.length) return denied(basis + ' / parameters.properties');
      return result('allowed', supported.length === routes.length ? basis : basis + ' / parameters.properties', supported);
    };
    if (!native) {
      const backend = ctx.get('subagents')?.getProvider(settings.subagentProvider?.trim() || 'spawn');
      if (!backend) return denied(line(lang, 'backend.unavailable', 0));
      if (backend.continuable !== true || backend.capabilities?.agentOptions !== true) return denied(line(lang, 'backend.unsupported', 1));
    }
    if (policy.state === 'enabled') return permitted('subagentModelSelection.allowedRoutes()', policy.routes);
    if (policy.state === 'disabled' || (native && policy.state === 'absent')) {
      if (!native) return denied(line(lang, 'model.selectionDisabled', 0));
      const { provider, model } = parentAgentOptionsForDelegation(scope);
      if (!provider || !model) return unknown('agent.model.current()');
      return permitted('agent.model.current(): ' + provider + '/' + model, [{ provider, model }]);
    }
    return policy.state === 'invalid' ? denied(line(lang, 'selection.invalid', 0)) : unknown(line(lang, 'selection.unconfirmed', 1));
  } catch {
    return unknown(namedText(lang, 'target.unconfirmed'));
  }
}

function routeVerdict(target, provider, model) {
  if (target.verdict !== 'allowed') return target.verdict;
  return target.routes.some(route => route.provider === provider && route.model === model) ? 'allowed' : 'notAllowed';
}

function verdictLine(lang, name, verdict) {
  return line(lang, 'target.verdict', verdict === 'allowed' ? 0 : verdict === 'notAllowed' ? 1 : 2, { 工具: name });
}

async function readCatalog(ctx, lang, signal, onlyProvider) {
  const llm = ctx.get('llm');
  if (llm === undefined) {
    throw new Error(line(lang, 'read.failed', undefined, { 对象: lang === 'zh' ? '模型目录' : 'model catalog' }));
  }
  let providers;
  try {
    providers = llm.listProviders();
  } catch (error) {
    throw new Error(line(lang, 'read.failed', undefined, { 对象: lang === 'zh' ? '模型目录' : 'model catalog' }));
  }
  // A provider- or model-scoped query only reads that provider's directory;
  // listing every provider would serialize unrelated catalog reads. The full
  // provider list still feeds the version token below, so added, removed or
  // renamed providers invalidate a scoped page even when their models were
  // never read (8.4).
  const allProviders = [...providers].sort((a, b) => String(a.id).localeCompare(String(b.id)));
  const sortedProviders = allProviders
    .filter(provider => onlyProvider === undefined || provider.id === onlyProvider);
  const modelsByProvider = new Map();
  const failedProviders = [];
  for (const provider of sortedProviders) {
    try {
      const models = await llm.listModels(provider.id);
      modelsByProvider.set(provider.id, [...models].sort((a, b) => String(a.id).localeCompare(String(b.id))));
    } catch (error) {
      if (signal?.aborted) throw error;
      failedProviders.push(provider.id);
      modelsByProvider.set(provider.id, undefined);
    }
  }
  return {
    providers: sortedProviders,
    allProviders,
    modelsByProvider,
    failedProviders,
    resolve: async (provider, model) => {
      if (typeof llm.resolveModelInfo === 'function') {
        return await llm.resolveModelInfo(provider, model, signal);
      }
      const list = modelsByProvider.get(provider);
      if (list !== undefined) {
        const found = list.find(entry => entry.id === model);
        if (found !== undefined) return found;
      }
      const error = new Error('model not listed in catalog');
      error.code = 'UNKNOWN_MODEL';
      throw error;
    },
  };
}

function normalizeModel(provider, entry, source) {
  return {
    provider,
    id: entry.id,
    name: entry.name ?? entry.id,
    ...(entry.description !== undefined ? { description: entry.description } : {}),
    ...(source === 'allow-list' ? { source } : {}),
  };
}

function modelKey(provider, id) {
  return `${provider}\u0000${id}`;
}

function buildEntries(query, catalog, policy, target) {
  const allowed = policy.state === 'enabled' ? policy.routes : target.routes;
  const allowedByProvider = new Map();
  for (const route of allowed) {
    if (!allowedByProvider.has(route.provider)) allowedByProvider.set(route.provider, []);
    allowedByProvider.get(route.provider).push(route.model);
  }
  const providers = new Map();
  for (const provider of catalog.providers) {
    providers.set(provider.id, { id: provider.id, name: provider.name ?? provider.id });
  }
  for (const providerId of allowedByProvider.keys()) {
    if (!providers.has(providerId)) providers.set(providerId, { id: providerId });
  }
  const providerList = [...providers.values()].sort((a, b) => a.id.localeCompare(b.id));

  if (query.provider !== undefined && query.model !== undefined) {
    return { mode: 'detail', provider: query.provider };
  }
  if (query.provider !== undefined) {
    const provider = providers.get(query.provider);
    const catalogModels = catalog.modelsByProvider.get(query.provider);
    const listed = catalogModels ?? [];
    const entries = listed.map(model => normalizeModel(query.provider, model, 'catalog'));
    const known = new Set(entries.map(entry => entry.id));
    for (const modelId of allowedByProvider.get(query.provider) ?? []) {
      if (!known.has(modelId)) {
        entries.push({ provider: query.provider, id: modelId, name: modelId, source: 'allow-list' });
        known.add(modelId);
      }
    }
    if (query.query !== undefined) {
      const needle = query.query.toLowerCase();
      return {
        mode: 'models',
        provider: query.provider,
        entries: entries.filter(entry => matchModel(entry, needle, provider?.name)),
        providerListed: provider !== undefined,
        providerFailed: catalog.failedProviders.includes(query.provider),
      };
    }
    return {
      mode: 'models',
      provider: query.provider,
      entries,
      providerListed: provider !== undefined,
      providerFailed: catalog.failedProviders.includes(query.provider),
    };
  }

  if (query.query !== undefined) {
    const needle = query.query.toLowerCase();
    const entries = [];
    for (const provider of providerList) {
      if (provider.id.toLowerCase().includes(needle)
        || String(provider.name ?? '').toLowerCase().includes(needle)) {
        entries.push(providerEntry(provider));
      }
      const catalogModels = catalog.modelsByProvider.get(provider.id) ?? [];
      const seen = new Set();
      for (const model of catalogModels) {
        const entry = normalizeModel(provider.id, model, 'catalog');
        seen.add(entry.id);
        if (matchModel(entry, needle, provider.name)) entries.push({ kind: 'model', ...entry });
      }
      for (const modelId of allowedByProvider.get(provider.id) ?? []) {
        if (seen.has(modelId)) continue;
        const entry = { provider: provider.id, id: modelId, name: modelId, source: 'allow-list' };
        if (matchModel(entry, needle, provider.name)) entries.push({ kind: 'model', ...entry });
      }
    }
    entries.sort((a, b) => `${a.kind}\u0000${a.provider}\u0000${a.id}`.localeCompare(`${b.kind}\u0000${b.provider}\u0000${b.id}`));
    return { mode: 'search', entries };
  }

  function providerEntry(provider) {
    const catalogModels = catalog.modelsByProvider.get(provider.id);
    const failed = catalog.failedProviders.includes(provider.id);
    const allowedCount = target.verdict === 'allowed'
      ? target.routes.filter(route => route.provider === provider.id).length || undefined : undefined;
    const countKind = failed ? 'unknown' : allowedCount !== undefined ? 'allowed' : 'catalog';
    const count = countKind === 'allowed' ? allowedCount
      : countKind === 'catalog' ? (catalogModels?.length ?? 0) : undefined;
    return {
      kind: 'provider',
      id: provider.id,
      provider: provider.id,
      ...(provider.name !== undefined ? { name: provider.name } : {}),
      countKind,
      ...(count !== undefined ? { count } : {}),
      source: catalog.providers.some(p => p.id === provider.id) ? 'catalog' : 'allow-list',
    };
  }
  return { mode: 'providers', entries: providerList.map(providerEntry) };
}

function matchModel(entry, needle, providerName) {
  return String(providerName ?? '').toLowerCase().includes(needle)
    || entry.id.toLowerCase().includes(needle)
    || String(entry.name ?? '').toLowerCase().includes(needle)
    || entry.provider.toLowerCase().includes(needle);
}

function catalogSummary(catalog, extra = '') {
  const parts = [];
  for (const provider of catalog.allProviders ?? catalog.providers) {
    const models = catalog.modelsByProvider.get(provider.id);
    parts.push(`p:${provider.id}:${provider.name ?? ''}:${models === undefined ? '!' : models.map(m => `${m.id}:${m.name ?? ''}`).join(',')}`);
  }
  parts.push(`failed:${catalog.failedProviders.join(',')}`);
  return parts.join('|') + extra;
}

function policySummary(policy) {
  return `${policy.state}:${(policy.routes ?? []).map(r => `${r.provider}/${r.model}`).join(',')}`;
}

function targetSummary(target) {
  return JSON.stringify({
    name: target?.name ?? '',
    verdict: target?.verdict ?? '',
    basis: target?.basis ?? '',
    multiple: target?.multiple === true,
    routes: target.routes,
  });
}

function versionToken(query, target, policy, catalog) {
  const input = [
    query.provider ?? '', query.model ?? '', query.query ?? '',
    query.pageSize,
    policySummary(policy),
    catalogSummary(catalog),
    targetSummary(target),
  ].join('\u0001');
  return createHash('sha256').update(input).digest('hex').slice(0, 24);
}

function renderProviderCount(lang, entry) {
  if (entry.countKind === 'allowed') return line(lang, 'count.allowed', 0, { 数量: entry.count });
  if (entry.countKind === 'catalog') return line(lang, 'count.catalog', 1, { 数量: entry.count });
  return line(lang, 'count.unknown', 2);
}

function renderDetailModel(lang, info) {
  const lines = [];
  lines.push(`${info.provider}/${info.id}${info.name && info.name !== info.id ? ` — ${info.name}` : ''}`);
  lines.push(line(lang, 'effort.label', 0));
  const efforts = info.reasoning?.efforts;
  if (!Array.isArray(efforts) || efforts.length === 0) {
    lines.push(line(lang, 'effort.none', 2));
  } else {
    for (const effort of efforts) {
      const mark = info.reasoning?.defaultEffort === effort.id ? ` (${line(lang, 'effort.default', 1)})` : '';
      lines.push(`- ${effort.id}${mark}${effort.name ? ` — ${effort.name}` : ''}${effort.description ? `: ${effort.description}` : ''}`);
    }
  }
  return lines;
}

function renderResult(lang, result) {
  const lines = [];
  if (result.mode === 'providers') {
    lines.push(line(lang, 'result.providers', 0));
  } else if (result.mode === 'models') {
    lines.push(line(lang, 'result.providerModels', 1, { 供应商: result.provider }));
  } else if (result.mode === 'search') {
    lines.push(line(lang, 'result.search', 2, { 搜索词: result.query }));
  } else if (result.mode === 'detail') {
    lines.push(line(lang, 'result.model', 3, { 模型: result.model }));
  }
  if (result.partial) {
    const failed = result.failedProviders ?? [];
    if (failed.length > 0) lines.push(line(lang, 'partial.failed', undefined, { 供应商列表: failed.join(', ') }));
  }
  if (result.mode === 'detail') {
    if (result.modelInfo !== undefined) {
      const detail = renderDetailModel(lang, result.modelInfo);
      if (result.unlisted) detail[0] += ` (${line(lang, 'source.allowlist')})`;
      lines.push(...detail);
    } else {
      lines.push(line(lang, 'empty.notListed', 1, { 名称: `${result.provider}/${result.model}` }));
    }
  } else if (result.entries.length === 0 && !result.partial && !result.beyond_end) {
    if (result.mode === 'models' && !result.query) {
      lines.push(result.providerListed ? line(lang, 'empty.providerNoModels', 2) : line(lang, 'empty.notListed', 1, { 名称: result.provider }));
    } else {
      lines.push(line(lang, 'empty.noMatch', 0));
    }
  } else {
    for (const entry of result.entries) {
      if (entry.kind === 'provider') {
        const count = renderProviderCount(lang, entry);
        const name = entry.name && entry.name !== entry.id ? ` — ${entry.name}` : '';
        const mark = entry.source === 'allow-list' ? ` (${line(lang, 'source.allowlist')})` : '';
        lines.push(`- ${entry.id}${name}${mark} (${count})`);
      } else {
        const label = `${entry.provider}/${entry.id}`;
        const name = entry.name && entry.name !== entry.id ? ` — ${entry.name}` : '';
        const mark = entry.source === 'allow-list' ? ` (${line(lang, 'source.allowlist')})` : '';
        const verdict = result.target ? ' — ' + verdictLine(lang, result.target, entry.verdict) : '';
        lines.push(`- ${label}${name}${mark}${verdict}`);
      }
    }
  }
  if (result.targetLine) lines.push(result.targetLine);
  if (result.explanation) lines.push(result.explanation);
  if (result.complete === false) {
    lines.push(line(lang, 'incomplete.count', 1, { 数量: result.total }));
  } else if (result.mode !== 'detail') {
    const total = result.total;
    const pages = Math.max(1, Math.ceil(total / result.page_size));
    const dispPage = result.beyond_end ? result.page : result.page;
    if (result.beyond_end) {
      lines.push(line(lang, 'page.beyondEnd', undefined, { 页码: result.page, 总页数: Math.max(1, Math.ceil(total / result.page_size)) }));
    } else {
      lines.push(line(lang, 'page.summary', 0, { 页码: dispPage, 总页数: pages, 总数: total }));
    }
  }
  if (result.next !== undefined) lines.push(JSON.stringify(result.next));
  return lines.join('\n');
}

/**
 * Create the read-only model discovery tool.
 * @param {object} ctx - Cordis context
 * @param {object} configView - live settings view
 */
export function createListModelsTool(ctx, configView) {
  const programBindings = observePrograms(ctx);
  const textState = () => stateFrom(configView);
  const built = buildToolText(TOOL_NAME, textState());
  const tool = defineTool({
    name: TOOL_NAME,
    description: built.description,
    parameters: built.parameters,
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{
        type: 'text',
        text: renderResult(value.lang === 'zh' ? 'zh' : 'en', value),
      }],
    },
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      const lang = textState().lang;
      const query = normalizeArgs(args ?? {}, lang);
      const policy = readPolicy(ctx);
      const target = resolveTarget(ctx, query.targetTool, exec, policy, textState().settings, lang, programBindings);
      const catalog = await readCatalog(ctx, lang, exec?.signal, query.provider);
      if (exec?.signal?.aborted) throw exec.signal.reason ?? new Error('aborted');

      let result;
      if (query.provider !== undefined && query.model !== undefined) {
        const allowed = (policy.routes ?? target.routes).some(route => route.provider === query.provider && route.model === query.model);
        target.verdict = routeVerdict(target, query.provider, query.model);
        let info;
        let unlisted = false;
        try {
          info = await catalog.resolve(query.provider, query.model);
        } catch (error) {
          if (exec?.signal?.aborted) throw error;
          if (error?.code === 'UNKNOWN_MODEL' || error?.code === 'NO_ADAPTER') {
            unlisted = true;
            if (!allowed) info = undefined;
            else info = { provider: query.provider, id: query.model, name: query.model };
          } else {
            throw new Error(line(lang, 'read.failed', undefined, { 对象: `${query.provider}/${query.model}` }));
          }
        }
        const token = versionToken(query, target, policy, catalog);
        if (query.version !== undefined && query.version !== token) {
          throw new Error(line(lang, 'version.changed'));
        }
        result = {
          mode: 'detail',
          provider: query.provider,
          model: query.model,
          ...(info !== undefined ? { modelInfo: info } : {}),
          unlisted,
          version: token,
          page: 1,
          page_size: 1,
          total: info === undefined ? 0 : 1,
          complete: true,
          entries: info === undefined ? [] : [{ provider: query.provider, id: query.model, name: info.name ?? query.model, source: allowed && unlisted ? 'allow-list' : 'catalog' }],
        };
      } else {
        const token = versionToken(query, target, policy, catalog);
        if (query.version !== undefined && query.version !== token) {
          throw new Error(line(lang, 'version.changed'));
        }
        const builtEntries = buildEntries(query, catalog, policy, target);
        const allEntries = builtEntries.entries ?? [];
        const total = allEntries.length;
        const pages = Math.max(1, Math.ceil(total / query.pageSize));
        const beyondEnd = query.page > pages;
        const start = (query.page - 1) * query.pageSize;
        const pageEntries = beyondEnd ? [] : allEntries.slice(start, start + query.pageSize);
        result = {
          mode: builtEntries.mode,
          ...(builtEntries.providerListed !== undefined ? { providerListed: builtEntries.providerListed } : {}),
          ...(builtEntries.provider !== undefined ? { provider: builtEntries.provider } : {}),
          ...(query.query !== undefined ? { query: query.query } : {}),
          entries: pageEntries,
          total,
          page: query.page,
          page_size: query.pageSize,
          has_next: query.page < pages,
          beyond_end: beyondEnd,
          version: token,

        };
        if (query.page < pages) {
          result.next = {
            ...(query.provider !== undefined ? { provider: query.provider } : {}),
            ...(query.query !== undefined ? { query: query.query } : {}),
            ...(query.targetTool !== undefined ? { target_tool: query.targetTool } : {}),
            page: query.page + 1,
            page_size: query.pageSize,
            version: token,
          };
        }
      }

      result.failedProviders = catalog.failedProviders.filter(id => !query.provider || query.provider === id);
      result.failed_providers = result.failedProviders;
      result.partial = result.failedProviders.length > 0;
      result.complete = !result.partial;
      for (const entry of result.entries) {
        if (entry.kind === 'provider') continue;
        entry.model = entry.id;
        entry.verdict = routeVerdict(target, entry.provider, entry.id);
      }
      if (target.verdict === 'allowed' && result.mode === 'models'
        && !target.routes.some(route => route.provider === result.provider)) target.verdict = 'notAllowed';
      const targetLine = target.name !== undefined
        ? verdictLine(lang, target.name, target.verdict)
        : line(lang, 'target.specify', target.multiple ? 0 : 1);
      result.basis = target.basis;
      result.target = target.name ?? '';
      result.verdict = target.verdict;
      const perModel = result.mode !== 'detail' && result.entries.some(entry => entry.model !== undefined);
      result.explanation = targetLine === target.basis ? targetLine
        : (perModel && target.name ? target.name : targetLine) + ' (' + target.basis + ')';
      if (target.name && target.verdict === 'notAllowed' && query.model) {
        result.explanation += ' async_list_subagent_models(' + JSON.stringify({ target_tool: target.name }) + ')';
      }
      result.lang = lang;
      return result;
    },
  });
  tool.rebuildText = (state) => {
    const next = buildToolText(TOOL_NAME, state ?? textState());
    tool.description = next.description;
    tool.parameters = parameterSchemaSpecToJsonSchema(next.parameters);
    return next;
  };
  return tool;
}
