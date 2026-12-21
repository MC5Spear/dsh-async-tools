const ROOT_GUARD_VAR = '__dshAsyncWorkflowRootValue';

export function wrapScriptWithRootGuard(script, guardMessage) {
  return `const ${ROOT_GUARD_VAR} = await (async () => {${script}\n})();\n`
    + `if (${ROOT_GUARD_VAR} === undefined) {\n`
    + `  throw new Error(${JSON.stringify(guardMessage)});\n`
    + `}\n`
    + `return ${ROOT_GUARD_VAR};`;
}

// Error text from the engine may carry stack lines (an embedded inner stack
// included), nested cause headers, and source positions:
// "(file:///D:/…)", "(D:\…)", "(node:internal/…)".
const WORKFLOW_POSITION_SUFFIX = /\s*\((?:[A-Za-z]:[\\/][^()]*|file:\/\/\/[^()]*|node:internal\/[^()]*)\)\s*$/;
const WORKFLOW_STACK_INDENT = /^[^\S\r\n]*at\s+(?:\S|$|\()/;
const WORKFLOW_CAUSE_LINE = /^\s*(?:\[cause\]:|cause:\s)/;

export function cleanWorkflowError(value) {
  const lines = String(value ?? '').replace(/\r\n?/g, '\n').split('\n');
  const kept = lines
    .filter(line => !WORKFLOW_STACK_INDENT.test(line) && !WORKFLOW_CAUSE_LINE.test(line))
    .map(line => line.replace(WORKFLOW_POSITION_SUFFIX, ''));
  while (kept.length > 0 && kept.at(-1).trim() === '') kept.pop();
  return kept.join('\n');
}
