import { readdirSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import type { Plugin } from 'vite'

/** pdf.js appends the file name itself, so these cannot be hashed assets. */
const DIRECTORY = 'pdf-cmaps'

/** Ships the character maps that pdf.js reads for CJK fonts a PDF does not embed. */
export function pdfCharacterMaps(): Plugin {
  const source = resolve(dirname(require.resolve('pdfjs-dist/package.json')), 'cmaps')
  return {
    name: 'textex-pdf-character-maps',
    configureServer(server) {
      const names = new Set(readdirSync(source))
      server.middlewares.use(`/${DIRECTORY}/`, (request, response, next) => {
        const name = (request.url ?? '').split('?')[0].replace(/^\//, '')
        if (!names.has(name)) return next()
        response.end(readFileSync(resolve(source, name)))
      })
    },
    generateBundle() {
      for (const name of readdirSync(source)) {
        this.emitFile({
          type: 'asset',
          fileName: `${DIRECTORY}/${name}`,
          source: readFileSync(resolve(source, name))
        })
      }
    }
  }
}
