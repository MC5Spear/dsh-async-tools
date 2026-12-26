import { writeFile } from 'node:fs/promises'
import { build } from 'esbuild'

const outfile = process.argv.find(arg => arg.startsWith('--out='))?.slice(6) ?? 'client.js'
const { outputFiles } = await build({
  entryPoints: ['client/index.js'],
  outfile,
  bundle: true,
  write: false,
  platform: 'browser',
  target: 'es2022',
  format: 'cjs',
  jsx: 'automatic',
  external: ['react', '@deepseek-ai/dsh-client-ui-primitives/client'],
  charset: 'utf8',
  minify: true,
  legalComments: 'none',
})

const script = outputFiles.find(file => file.path.endsWith('.js')).text
const styles = outputFiles.find(file => file.path.endsWith('.css')).text
await writeFile(outfile, `window.__ModuleLoader__.load({
  id: "dsh-async-tools",
  factory: require => {
    const module = { exports: {} }, exports = module.exports;
    ${script}
    return module.exports;
  },
  meta: () => ({ stylesheets: { "client.css": { text: () => ${JSON.stringify(styles)} } } })
});
`)
