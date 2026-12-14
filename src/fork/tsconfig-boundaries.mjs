// A fork file must only reach files its TypeScript projects include, otherwise `pnpm tc` fails
// with TS6307 while vitest stays green. Convention: fork code that imports the renderer is .tsx
// (the node project includes only src/fork/**/*.ts); main-process-only code lives under
// src/fork/main/, and *.fork.test.ts are node tests, both excluded from the web projects.
// src/fork/tsconfig-boundaries.fork.test.ts runs it with the fork tests, ahead of tsc.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { parse as parseJsonc, printParseErrorCode } from 'jsonc-parser'

const ROOT = resolve(import.meta.dirname, '../..')
const CONFIG_DIR = join(ROOT, 'config')

export function globToRegExp(glob) {
  let source = ''
  for (let index = 0; index < glob.length; index++) {
    const char = glob[index]
    if (glob.startsWith('**/', index)) {
      source += '(?:.*/)?'
      index += 2
    } else if (glob.startsWith('**', index)) {
      source += '.*'
      index += 1
    } else if (char === '*') {
      source += '[^/]*'
    } else {
      source += char.replace(/[.+?^${}()|[\]\\]/g, '\\$&')
    }
  }
  // A pattern that names a directory also covers everything under it.
  return new RegExp(`^${source}(?:/.*)?$`)
}

// tsconfig files are JSONC: upstream comments them. jsonc-parser recovers from syntax errors
// instead of throwing, so a broken tsconfig would otherwise pass the check with partial data.
export function parseTsconfig(text, label) {
  const errors = []
  const config = parseJsonc(text, errors, { allowTrailingComma: true })
  if (errors.length > 0) {
    const detail = errors.map((e) => `${printParseErrorCode(e.error)} at offset ${e.offset}`)
    throw new Error(`${label} is not valid JSONC: ${detail.join(', ')}`)
  }
  return config
}

export function readProject(file, name) {
  const load = (path) => parseTsconfig(readFileSync(path, 'utf8'), relative(ROOT, path))
  let config = load(join(CONFIG_DIR, file))
  let include = config.include
  let exclude = config.exclude
  // include/exclude in a child replace the parent's.
  while ((!include || !exclude) && config.extends?.startsWith('./')) {
    config = load(join(CONFIG_DIR, config.extends))
    include ??= config.include
    exclude ??= config.exclude
  }
  const toRoot = (pattern) => relative(ROOT, resolve(CONFIG_DIR, pattern)).split('\\').join('/')
  return {
    name,
    include: (include ?? []).map((pattern) => globToRegExp(toRoot(pattern))),
    exclude: (exclude ?? []).map((pattern) => globToRegExp(toRoot(pattern))),
    aliases: name !== 'node'
  }
}

function inProject(project, file) {
  if (file.endsWith('.d.ts') && file.startsWith('src/types/')) {
    return true
  }
  return (
    project.include.some((pattern) => pattern.test(file)) &&
    !project.exclude.some((pattern) => pattern.test(file))
  )
}

function listFiles(dir) {
  return readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry)
    if (statSync(path).isDirectory()) {
      return listFiles(path)
    }
    return /\.tsx?$/.test(entry) ? [relative(ROOT, path).split('\\').join('/')] : []
  })
}

const IMPORT_PATTERN = /(?:\bfrom\s+|\bimport\s*\(\s*|\bimport\s+|\bvi\.mock\(\s*)['"]([^'"]+)['"]/g

function resolveImport(project, file, specifier) {
  let base
  if (specifier.startsWith('.')) {
    base = join(dirname(join(ROOT, file)), specifier)
  } else if (project.aliases && /^@(?:renderer)?\//.test(specifier)) {
    base = join(ROOT, 'src/renderer/src', specifier.replace(/^@(?:renderer)?\//, ''))
  } else {
    return null
  }
  for (const suffix of ['', '.ts', '.tsx', '.d.ts', '/index.ts', '/index.tsx']) {
    const candidate = base + suffix
    if (/\.tsx?$/.test(candidate) && existsSync(candidate) && statSync(candidate).isFile()) {
      return relative(ROOT, candidate).split('\\').join('/')
    }
  }
  return null
}

/** `from -> to` for every import of an included fork or fork-hook file that the project does not include. */
export function violations(project) {
  const found = []
  for (const rootDir of ['src/fork', 'src/shared/fork-hooks']) {
    for (const file of listFiles(join(ROOT, rootDir))) {
      if (!inProject(project, file)) {
        continue
      }
      const source = readFileSync(join(ROOT, file), 'utf8')
      for (const match of source.matchAll(IMPORT_PATTERN)) {
        const target = resolveImport(project, file, match[1])
        if (target && !inProject(project, target)) {
          found.push(`${file} -> ${target}`)
        }
      }
    }
  }
  return found
}

export function readForkProjects() {
  return [
    readProject('tsconfig.node.json', 'node'),
    readProject('tsconfig.web.json', 'web'),
    readProject('tsconfig.tc.web.json', 'tc.web')
  ]
}
