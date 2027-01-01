import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  documentLanguage,
  isDataTablePath,
  isLatexDocument,
  isProseDocument
} from '../../shared/documentLanguage'

describe('document language', () => {
  it.each([
    [null, 'latex'],
    ['/p/main.tex', 'latex'],
    ['C:\\p\\REFS.BIB', 'bibtex'],
    ['/p/train.py', 'python'],
    ['/p/run.slurm', 'shell'],
    ['/p/config.yaml', 'yaml'],
    ['/p/metrics.jsonl', 'json'],
    ['/p/Dockerfile', 'dockerfile'],
    ['/home/u/.bashrc', 'shell'],
    ['/p/results.csv', 'plaintext'],
    ['/p/v1.py/notes', 'plaintext'],
    ['/p/constructor', 'plaintext']
  ])('maps %s to %s', (path, language) => {
    expect(documentLanguage(path)).toBe(language)
  })

  it('limits LaTeX features, spelling, and tables to the files they suit', () => {
    expect(isLatexDocument('/p/main.tex')).toBe(true)
    expect(isLatexDocument('/p/main.aux')).toBe(false)
    expect(isProseDocument('/p/notes.md')).toBe(true)
    expect(isProseDocument('/p/train.py')).toBe(false)
    expect(isProseDocument('/p/results.csv')).toBe(false)
    expect(isDataTablePath('/p/results.TSV')).toBe(true)
    expect(isDataTablePath('/p/train.py')).toBe(false)
  })

  it('has a registered tokenizer for every language it assigns', () => {
    const read = (path: string): string => readFileSync(resolve(process.cwd(), path), 'utf8')
    const assigned = new Set(
      [...read('src/shared/documentLanguage.ts').matchAll(/: '(\w+)',?$/gmu)].map((m) => m[1])
    )
    const setup = read('src/renderer/data/monacoSetup.ts')
    const own = read('src/renderer/data/monacoConfig.ts')
    expect(assigned.size).toBeGreaterThan(15)
    for (const language of assigned) {
      expect(
        setup.includes(`languages/definitions/${language}/register`) ||
          own.includes(`register({ id: '${language}' })`),
        language
      ).toBe(true)
    }
  })
})
