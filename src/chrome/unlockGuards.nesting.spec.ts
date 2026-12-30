// @vitest-environment node
// Password checks on one wallet run one at a time (`exclusive` in unlockGuards.ts), and that
// lock is not re-entrant: a check started and awaited inside another check of the same wallet
// waits for itself until the worker restarts. No type or lint rule sees that, so this spec
// follows the calls each check makes, through the source, and fails when one reaches another.
//
// It resolves names, not types: `x.verify()` is followed into every worker-side function called
// `verify`. To keep unrelated code out, one call chain gets a single step through a name that
// several files define (MAX_GUESSES), and names of built-in methods (`get`, Dexie's `open`) are
// not followed at all. So a check nested deeper than that, behind a method with such a name, or
// behind a computed name, is not seen.
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import Dexie from 'dexie';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const SRC = join(__dirname, '..');
/** Where code that runs inside a check lives. */
const ROOTS = ['chrome', 'services', 'db', 'shared/utils', 'modules/gerovault'];
/** What takes the lock. `throttle` and `throttled` are the names flows take it under as a dependency. */
const LOCKING = ['withUnlockThrottle', 'throttledOpen', 'throttle', 'throttled'];
/** `map.get()`, `promise.then()`, `db.open()`…: nearly always the library's own, so not followed by name. */
const BUILT_IN = new Set([Map, Set, Array, String, Promise, Uint8Array, Dexie].flatMap((type) => Object.getOwnPropertyNames(type.prototype)));

/** Steps per call chain through a property name that more than one file defines. */
const MAX_GUESSES = 1;

interface Source {
  path: string;
  file: ts.SourceFile;
  /** Functions, methods and function-valued properties by name; a renamed one is its identifier. */
  members: Map<string, ts.Node[]>;
  /** The same without methods and properties: what a bare name can mean. */
  locals: Map<string, ts.Node[]>;
  /** Local name to where it is imported from, static or `await import()`. */
  imports: Map<string, { from: string; name: string }>;
}

const isFunction = (node: ts.Node | undefined): node is ts.ArrowFunction | ts.FunctionExpression =>
  !!node && (ts.isArrowFunction(node) || ts.isFunctionExpression(node));

function add(map: Map<string, ts.Node[]>, name: string, node: ts.Node) {
  map.set(name, [...(map.get(name) ?? []), node]);
}

function moduleOf(node: ts.Node | undefined): string | undefined {
  if (node && ts.isAwaitExpression(node)) return moduleOf(node.expression);
  if (node && ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
    const [target] = node.arguments;
    return target && ts.isStringLiteralLike(target) ? target.text : undefined;
  }
  return undefined;
}

function read(path: string, text: string): Source {
  const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const source: Source = { path, file, members: new Map(), locals: new Map(), imports: new Map() };
  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const from = node.moduleSpecifier.text;
      const bindings = node.importClause?.namedBindings;
      if (bindings && ts.isNamedImports(bindings)) {
        for (const item of bindings.elements) source.imports.set(item.name.text, { from, name: (item.propertyName ?? item.name).text });
      }
    } else if (ts.isVariableDeclaration(node)) {
      const from = moduleOf(node.initializer);
      if (from && ts.isObjectBindingPattern(node.name)) {
        for (const item of node.name.elements) {
          if (ts.isIdentifier(item.name)) source.imports.set(item.name.text, { from, name: (item.propertyName ?? item.name).getText() });
        }
      } else if (ts.isIdentifier(node.name) && isFunction(node.initializer)) {
        add(source.locals, node.name.text, node.initializer);
      }
    } else if (ts.isFunctionDeclaration(node) && node.name && node.body) {
      add(source.locals, node.name.text, node);
    } else if (ts.isMethodDeclaration(node) && node.body) {
      add(source.members, node.name.getText(), node);
    } else if (ts.isPropertyAssignment(node) || ts.isPropertyDeclaration(node)) {
      if (node.initializer && (isFunction(node.initializer) || ts.isIdentifier(node.initializer))) add(source.members, node.name.getText(), node.initializer);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return source;
}

const calledName = (call: ts.CallExpression): string | undefined => {
  if (ts.isIdentifier(call.expression)) return call.expression.text;
  return ts.isPropertyAccessExpression(call.expression) ? call.expression.name.text : undefined;
};

/** `verifySpendingPassword(password, { counted: false })`: the caller holds the lock already. */
const isUncounted = (call: ts.CallExpression) => call.arguments.some((arg) => ts.isObjectLiteralExpression(arg)
  && arg.properties.some((p) => ts.isPropertyAssignment(p) && p.name.getText() === 'counted' && p.initializer.kind === ts.SyntaxKind.FalseKeyword));

/** Every check in `sources`, and those that reach another one. */
function scan(sources: Source[]) {
  const byPath = new Map(sources.map((source) => [source.path, source]));
  const where = (source: Source, node: ts.Node) =>
    `${relative(SRC, source.path)}:${source.file.getLineAndCharacterOfPosition(node.getStart()).line + 1}`;

  function named(source: Source, name: string, seen = new Set<string>()): { source: Source; node: ts.Node }[] {
    const local = source.locals.get(name);
    if (local) return local.map((node) => ({ source, node }));
    const imported = source.imports.get(name);
    if (!imported || seen.has(`${source.path}#${name}`)) return [];
    seen.add(`${source.path}#${name}`);
    const base = imported.from.startsWith('@/') ? join(SRC, imported.from.slice(2)) : join(dirname(source.path), imported.from);
    const target = byPath.get(`${base}.ts`) ?? byPath.get(join(base, 'index.ts'));
    if (!target) return [];
    const found = named(target, imported.name, seen);
    // An index re-exports: look in its folder.
    return found.length > 0 || !target.path.endsWith('index.ts') ? found : sources
      .filter((s) => dirname(s.path) === dirname(target.path))
      .flatMap((s) => (s.locals.get(imported.name) ?? []).map((node) => ({ source: s, node })));
  }

  function resolve(source: Source, expression: ts.Expression): { source: Source; node: ts.Node; guess?: boolean }[] {
    if (isFunction(expression)) return [{ source, node: expression }];
    if (ts.isIdentifier(expression)) return named(source, expression.text);
    if (!ts.isPropertyAccessExpression(expression)) return [];
    const name = expression.name.text;
    const own = expression.expression.kind === ts.SyntaxKind.ThisKeyword ? source.members.get(name) : undefined;
    if (own) return own.map((node) => ({ source, node }));
    if (BUILT_IN.has(name)) return [];
    const defining = sources.filter((s) => s.members.has(name));
    const guess = defining.length > 1;
    return defining.flatMap((s) => (s.members.get(name) ?? [])
      .flatMap((node) => (ts.isIdentifier(node) ? named(s, node.text) : [{ source: s, node }]))
      .map((target) => ({ ...target, guess })));
  }

  /** Helpers that run a function they are given inside a check are checks themselves. */
  const locking = new Set(LOCKING);
  const checks: { source: Source; call: ts.CallExpression }[] = [];
  const collect = (source: Source, node: ts.Node) => {
    if (ts.isCallExpression(node) && locking.has(calledName(node) ?? '')) {
      checks.push({ source, call: node });
      for (let up: ts.Node | undefined = node.parent; up; up = up.parent) {
        if (!ts.isFunctionDeclaration(up) || !up.name) continue;
        const given = new Set(up.parameters.map((p) => p.name.getText()));
        const runs = (n: ts.Node): boolean => (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && given.has(n.expression.text))
          || !!ts.forEachChild(n, (child) => runs(child) || undefined);
        if (node.arguments.some(runs)) locking.add(up.name.text);
      }
    }
    ts.forEachChild(node, (child) => collect(source, child));
  };
  let known: number;
  do {
    known = locking.size;
    checks.length = 0;
    for (const source of sources) collect(source, source.file);
  } while (locking.size > known);

  const nested: string[] = [];
  for (const { source, call } of checks) {
    /** The fewest guesses each function was reached with: a surer way there is followed again. */
    const seen = new Map<ts.Node, number>();
    const walk = (at: Source, node: ts.Node, path: string[], uncounted: boolean, guesses: number): void => {
      // Not awaited: it waits its turn without holding this one up.
      if (ts.isVoidExpression(node)) return;
      if (ts.isCallExpression(node)) {
        const name = calledName(node) ?? '';
        if (locking.has(name)) {
          if (!uncounted) nested.push([...path, `${where(at, node)} ${name}`].join(' > '));
          return;
        }
        follow(at, node.expression, [...path, `${where(at, node)} ${name}`], isUncounted(node), guesses);
      }
      ts.forEachChild(node, (child) => walk(at, child, path, uncounted, guesses));
    };
    const follow = (at: Source, expression: ts.Expression, path: string[], uncounted: boolean, guesses: number) => {
      for (const target of resolve(at, expression)) {
        const spent = guesses + (target.guess ? 1 : 0);
        if (spent > MAX_GUESSES || (seen.get(target.node) ?? Infinity) <= spent) continue;
        if (!uncounted) seen.set(target.node, spent);
        ts.forEachChild(target.node, (child) => walk(target.source, child, path, uncounted, spent));
      }
    };
    const start = [`${where(source, call)} ${calledName(call)}`];
    for (const arg of call.arguments) {
      if (ts.isIdentifier(arg)) {
        follow(source, arg, start, false, 0);
      } else {
        walk(source, arg, start, false, 0);
      }
    }
  }
  return { checks: checks.map(({ source, call }) => `${where(source, call)} ${calledName(call)}`), nested: [...new Set(nested)] };
}

function filesIn(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return filesIn(path);
    return /\.ts$/.test(entry.name) && !/\.(spec|d)\.ts$/.test(entry.name) ? [path] : [];
  });
}

const example = (files: Record<string, string>) => scan(Object.entries(files).map(([name, text]) => read(join(SRC, 'chrome', name), text)));

describe('no password check runs inside another one', () => {
  it('in the worker and the flows it runs', () => {
    const { checks, nested } = scan(ROOTS.flatMap((root) => filesIn(join(SRC, root))).map((path) => read(path, readFileSync(path, 'utf8'))));
    expect(nested).toEqual([]);
    // It did look: the handlers, the wallet, the unlock and the flows that take the lock as a dependency.
    for (const file of ['chrome/background.ts', 'chrome/walletBg.ts', 'chrome/ownershipProof.ts', 'chrome/addAccountKeys.ts',
      'services/walletManager.service.ts', 'modules/gerovault/create/ownAccountKeyFlow.ts']) {
      expect(checks.filter((check) => check.startsWith(`${file}:`)), file).not.toEqual([]);
    }
  });
});

describe('the scan itself', () => {
  const wallet = `
    import { withUnlockThrottle } from '@/chrome/unlockGuards';
    export class Wallet {
      async verify(password, { counted = true } = {}) {
        if (!counted) return this.check(password);
        return withUnlockThrottle(this.id, () => this.check(password), {});
      }
      async check(password) { return password === 'x'; }
    }`;

  it.each([
    ['directly', { 'a.ts': 'withUnlockThrottle(1, async () => withUnlockThrottle(1, open, {}), {});' }],
    ['through a method of another file', { 'wallet.ts': wallet, 'a.ts': 'withUnlockThrottle(1, async () => { await wallet.verify(password); }, {});' }],
    ['through an imported function', {
      'b.ts': 'export async function open(p) { return throttledOpen(1, decrypt)(p); }',
      'a.ts': "import { open as openIt } from './b';\nwithUnlockThrottle(1, () => openIt(p), {});",
    }],
    ['through a function loaded on demand', {
      'b.ts': 'export const open = async (p) => throttledOpen(1, decrypt)(p);',
      'a.ts': "withUnlockThrottle(1, async () => { const { open } = await import('./b'); await open(p); }, {});",
    }],
    ['in a function handed over by name', { 'a.ts': 'const attempt = async () => deps.throttle(1, open, {});\nthrottledOpen(1, attempt);' }],
    ['through a helper that takes the lock for its caller', {
      'a.ts': 'function guarded(id, open) { return withUnlockThrottle(id, () => open(), {}); }\nguarded(1, () => guarded(1, read));',
    }],
  ])('finds a check nested %s', (_name, files) => {
    expect(example(files).nested).not.toEqual([]);
  });

  it.each([
    ['one after the other', { 'a.ts': 'async function run() { await withUnlockThrottle(1, a, {}); await withUnlockThrottle(1, b, {}); }' }],
    ['a check whose caller counts it', { 'wallet.ts': wallet, 'a.ts': 'withUnlockThrottle(1, () => wallet.verify(password, { counted: false }), {});' }],
    ['a check that is not awaited', { 'wallet.ts': wallet, 'a.ts': 'withUnlockThrottle(1, async () => { void wallet.verify(password); }, {});' }],
  ])('accepts %s', (_name, files) => {
    const { checks, nested } = example(files);
    expect(checks).not.toEqual([]);
    expect(nested).toEqual([]);
  });
});
