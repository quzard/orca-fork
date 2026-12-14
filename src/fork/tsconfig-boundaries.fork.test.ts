import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { builtinModules } from 'node:module'
import { dirname, join, relative, resolve } from 'node:path'
import ts from 'typescript-api'
import { describe, expect, it } from 'vitest'
import {
  globToRegExp,
  parseTsconfig,
  readForkProjects,
  violations
} from './tsconfig-boundaries.mjs'

const ROOT = resolve(import.meta.dirname, '../..')

const ALL_NODE_BUILTINS = new Set(
  builtinModules.flatMap((mod) => {
    const bare = mod.replace(/^node:/, '')
    return [bare, `node:${bare}`]
  })
)

const FORBIDDEN_RENDERER_BUILTINS = new Set(
  [
    'net',
    'tls',
    'http',
    'https',
    'http2',
    'dns',
    'dgram',
    'fs',
    'fs/promises',
    'child_process',
    'os',
    'stream',
    'worker_threads',
    'cluster',
    'vm',
    'v8'
  ].flatMap((mod) => [mod, `node:${mod}`, 'ws'])
)

const RENDERER_RUNTIME_ENTRIES = [
  'src/renderer/src/main.tsx',
  'src/renderer/src/popout.tsx',
  'src/renderer/src/space.tsx',
  'src/renderer/src/web/main.tsx',
  'src/fork/register-renderer.tsx',
  'src/fork/register.ts',
  'src/shared/remote-runtime/remote-runtime-connect-bound.ts'
]

function extractRuntimeImportSpecifiers(filePath: string, sourceText: string): string[] {
  const kind = filePath.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  const sf = ts.createSourceFile(filePath, sourceText, ts.ScriptTarget.Latest, false, kind)
  const specifiers: string[] = []
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const clause = node.importClause
      if (!clause) {
        specifiers.push(node.moduleSpecifier.text)
      } else if (!clause.isTypeOnly) {
        let hasValueBinding = Boolean(clause.name)
        const bindings = clause.namedBindings
        if (bindings) {
          if (ts.isNamespaceImport(bindings)) {
            hasValueBinding = true
          } else if (
            ts.isNamedImports(bindings) &&
            bindings.elements.some((element) => !element.isTypeOnly)
          ) {
            hasValueBinding = true
          }
        }
        if (hasValueBinding) {
          specifiers.push(node.moduleSpecifier.text)
        }
      }
    } else if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier) &&
      !node.isTypeOnly
    ) {
      const clause = node.exportClause
      if (
        !clause ||
        ts.isNamespaceExport(clause) ||
        (ts.isNamedExports(clause) && clause.elements.some((element) => !element.isTypeOnly))
      ) {
        specifiers.push(node.moduleSpecifier.text)
      }
    } else if (ts.isCallExpression(node)) {
      if (
        node.expression.kind === ts.SyntaxKind.ImportKeyword &&
        node.arguments.length === 1 &&
        ts.isStringLiteral(node.arguments[0]!)
      ) {
        specifiers.push(node.arguments[0]!.text)
      } else if (
        ts.isIdentifier(node.expression) &&
        node.expression.text === 'require' &&
        node.arguments.length === 1 &&
        ts.isStringLiteral(node.arguments[0]!)
      ) {
        specifiers.push(node.arguments[0]!.text)
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return specifiers
}

function resolveLocalModule(fromFile: string, specifier: string): string | null {
  let base: string
  if (specifier.startsWith('.')) {
    base = resolve(dirname(fromFile), specifier)
  } else if (specifier.startsWith('@renderer/')) {
    base = join(ROOT, 'src/renderer/src', specifier.slice('@renderer/'.length))
  } else if (specifier.startsWith('@/')) {
    base = join(ROOT, 'src/renderer/src', specifier.slice(2))
  } else {
    return null
  }
  const candidates = base.endsWith('.js') ? [base, base.slice(0, -3)] : [base]
  for (const candidateBase of candidates) {
    for (const suffix of [
      '',
      '.ts',
      '.tsx',
      '.mts',
      '.cts',
      '.js',
      '.mjs',
      '.cjs',
      '/index.ts',
      '/index.tsx',
      '/index.js'
    ]) {
      const candidate = candidateBase + suffix
      if (
        /\.(?:[cm]?[tj]sx?)$/.test(candidate) &&
        existsSync(candidate) &&
        statSync(candidate).isFile()
      ) {
        return candidate
      }
    }
  }
  return null
}

function listJsFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      return listJsFiles(full)
    }
    return entry.name.endsWith('.js') ? [full] : []
  })
}

describe('fork files stay inside their TypeScript projects', () => {
  const projects = readForkProjects()

  it.each(projects.map((project) => [project.name, project] as const))(
    '%s: every import of an included fork file is in the project',
    (_name, project) => {
      expect(violations(project)).toEqual([])
    }
  )

  it('catches a fork file that reaches outside its project', () => {
    // Renderer-only fork modules are .tsx, which the node project does not include.
    const node = projects[0]!
    const fake = { ...node, include: [...node.include, globToRegExp('src/fork/**/*.tsx')] }
    expect(violations(fake).some((entry) => entry.includes('src/renderer/'))).toBe(true)
  })

  it('throws on a tsconfig with a syntax error instead of reading part of it', () => {
    const broken = '{\n  // comment\n  "include": ["src/fork/**/*.ts"\n  "exclude": []\n}\n'
    expect(() => parseTsconfig(broken, 'config/tsconfig.broken.json')).toThrow(
      /config\/tsconfig\.broken\.json is not valid JSONC: CommaExpected/
    )
    expect(() => parseTsconfig('{ "include": [', 'config/tsconfig.cut.json')).toThrow(
      /not valid JSONC/
    )
  })

  it('still reads comments and trailing commas', () => {
    const text = '{\n  // upstream comment\n  "include": ["src/**/*.ts",],\n}\n'
    expect(parseTsconfig(text, 'config/tsconfig.ok.json')).toEqual({ include: ['src/**/*.ts'] })
  })
})

describe('renderer runtime and thin fork-hook boundaries', () => {
  it('distinguishes runtime imports from import type when scanning modules', () => {
    const sample = [
      "import type { Agent } from 'node:http'",
      "import { type Socket } from 'node:net'",
      "export type { Duplex } from 'node:stream'",
      "import { BlockList } from 'node:net'",
      "import { helper } from './node/proxy'"
    ].join('\n')
    expect(extractRuntimeImportSpecifiers('sample.ts', sample)).toEqual([
      'node:net',
      './node/proxy'
    ])
  })

  it('keeps top-level src/shared/fork-hooks registries free of Node built-ins and node-only modules', () => {
    const hooksDir = join(ROOT, 'src/shared/fork-hooks')
    const hookFiles = readdirSync(hooksDir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && /\.tsx?$/.test(entry.name))
      .map((entry) => join(hooksDir, entry.name))

    const leaks: string[] = []
    for (const file of hookFiles) {
      const rel = relative(ROOT, file).split('\\').join('/')
      const text = readFileSync(file, 'utf8')
      if (/\bBlockList\b/.test(text)) {
        leaks.push(`${rel} references BlockList`)
      }
      for (const spec of extractRuntimeImportSpecifiers(file, text)) {
        if (ALL_NODE_BUILTINS.has(spec) || spec === 'ws') {
          leaks.push(`${rel} -> ${spec}`)
          continue
        }
        const target = resolveLocalModule(file, spec)
        if (!target) {
          continue
        }
        const targetRel = relative(ROOT, target).split('\\').join('/')
        if (
          targetRel.startsWith('src/shared/fork-hooks/node/') ||
          targetRel.startsWith('src/fork/main/') ||
          targetRel.startsWith('src/main/')
        ) {
          leaks.push(`${rel} -> ${targetRel}`)
        }
      }
    }
    expect(leaks).toEqual([])
  })

  it('prevents renderer entries from transitively importing node:net, BlockList, or fork node-only modules', () => {
    const roots = RENDERER_RUNTIME_ENTRIES.map((entry) => join(ROOT, entry))
    const visited = new Set<string>(roots)
    const parentOf = new Map<string, string>()
    const queue = [...roots]
    const leaks: string[] = []

    const formatChain = (file: string): string => {
      const chain: string[] = []
      let current: string | undefined = file
      while (current) {
        chain.push(relative(ROOT, current).split('\\').join('/'))
        current = parentOf.get(current)
      }
      return chain.toReversed().join(' -> ')
    }

    while (queue.length > 0) {
      const file = queue.shift()!
      const rel = relative(ROOT, file).split('\\').join('/')
      if (rel.startsWith('src/fork/main/') || rel.startsWith('src/shared/fork-hooks/node/')) {
        leaks.push(`node-only module reachable: ${formatChain(file)}`)
      }
      const text = readFileSync(file, 'utf8')
      if (/\bBlockList\b/.test(text)) {
        leaks.push(`BlockList reachable: ${formatChain(file)}`)
      }
      for (const spec of extractRuntimeImportSpecifiers(file, text)) {
        if (FORBIDDEN_RENDERER_BUILTINS.has(spec)) {
          leaks.push(`${spec} reachable: ${formatChain(file)}`)
          continue
        }
        const target = resolveLocalModule(file, spec)
        if (target && !visited.has(target)) {
          visited.add(target)
          parentOf.set(target, file)
          queue.push(target)
        }
      }
    }

    expect(leaks).toEqual([])
  })

  it.skipIf(!existsSync(join(ROOT, 'out/renderer/assets')))(
    'emits zero BlockList references in built out/renderer chunks',
    () => {
      const rendererDir = join(ROOT, 'out/renderer')
      const hits = listJsFiles(rendererDir)
        .filter((file) => /\bBlockList\b/.test(readFileSync(file, 'utf8')))
        .map((file) => relative(ROOT, file).split('\\').join('/'))
      expect(hits).toEqual([])
    }
  )
})
