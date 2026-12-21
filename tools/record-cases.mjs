import report from './test-reporter.mjs';
export default async function* record(source) {
  yield* report(source, true);
}
