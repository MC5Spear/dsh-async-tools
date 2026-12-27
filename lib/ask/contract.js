const namespace = 'asyncToolsAsk'

export function questionTitle({ header, question }) {
  return header ? `${header} · ${question}` : question
}

const inputs = {
  sessionId: value => typeof value === 'string' && value.length > 0,
  enabled: value => typeof value === 'boolean',
  op: value => typeof value?.batchId === 'string' && typeof value.type === 'string',
}

export function checkInput(name, value) {
  if (!inputs[name](value)) throw new TypeError(`Invalid ${name}`)
  return value
}

function parameter(name) {
  return {
    name, wire: name, source: 'json',
    codec: {
      mode: 'strict', typeSymbol: `${namespace}#${name}`,
      create: () => ({ parse: value => checkInput(name, value) }),
    },
  }
}

export const contribution = {
  package: 'dsh-async-tools',
  descriptors: Object.entries({
    state: [], watch: [], setSessionOverride: ['enabled'], operate: ['op'],
  }).map(([method, args]) => ({
    id: `${namespace}#${method}`, service: namespace, namespace, method,
    invocation: { kind: 'direct' }, result: { mode: 'src-json' },
    parameters: ['sessionId', ...args].map(parameter),
    ...(method === 'watch' && { mode: 'stream', cancellation: { parameter: 'signal' } }),
  })),
}
