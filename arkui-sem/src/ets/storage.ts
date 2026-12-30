// AppStorage: the keys that @StorageLink and @StorageProp fields bind, and the calls that change a key.
import type { StorageKey, StorageWriteFact } from '../facts.js';
import { ts } from './parse.js';
import type { FileScan } from './scan.js';
import { expressionName, isFunction, unwrap } from './syntax.js';

/** The capitalized names are the deprecated spellings. */
const WRITES = new Set(['set', 'setOrCreate', 'Set', 'SetOrCreate']);
const READS = new Set(['get', 'Get']);
const BINDINGS = new Set(['StorageLink', 'StorageProp']);
/** They run before the UI they start is drawn. */
const STARTUP = new Set(['onCreate', 'onWindowStageCreate', 'aboutToAppear']);

/** The key a field's decorator binds: `@StorageLink('cart')`, `@StorageProp(Keys.CART)`. */
export function boundKey(field: ts.PropertyDeclaration): StorageKey | undefined {
  for (const { expression } of ts.getDecorators(field) ?? []) {
    if (ts.isCallExpression(expression) && BINDINGS.has(expressionName(expression.expression) ?? '')) {
      return keyOf(expression.arguments[0]);
    }
  }
  return undefined;
}

/** The calls in the file that may change a key after the first render. */
export function storageWrites(scan: FileScan): StorageWriteFact[] {
  const out: StorageWriteFact[] = [];
  const visit = (node: ts.Node) => {
    const key = ts.isCallExpression(node) ? storageKey(node, WRITES) : undefined;
    if (key && ts.isCallExpression(node) && !keepsValue(node, key) && !runsAtStartup(node)) {
      out.push({
        key,
        line: scan.line(node),
        call: expressionName(node.expression) ?? '',
        disabledRules: scan.disabledFor(node),
      });
    }
    ts.forEachChild(node, visit);
  };
  visit(scan.sf);
  return out;
}

/** The key of an AppStorage call to one of the methods. */
function storageKey(call: ts.CallExpression, methods: Set<string>): StorageKey | undefined {
  const callee = call.expression;
  return ts.isPropertyAccessExpression(callee) &&
    expressionName(callee.expression) === 'AppStorage' &&
    methods.has(callee.name.text)
    ? keyOf(call.arguments[0])
    : undefined;
}

function keyOf(argument: ts.Expression | undefined): StorageKey | undefined {
  if (argument === undefined) {
    return undefined;
  }
  const value = unwrap(argument);
  if (ts.isStringLiteralLike(value)) {
    return { text: value.text, literal: true };
  }
  const text = expressionName(value);
  return text === undefined ? undefined : { text, literal: false };
}

/** `AppStorage.setOrCreate(K, AppStorage.get(K) ?? fallback)` creates a missing key and changes no existing one. */
function keepsValue(call: ts.CallExpression, key: StorageKey): boolean {
  const value = call.arguments[1] && unwrap(call.arguments[1]);
  if (!value || !ts.isBinaryExpression(value) || value.operatorToken.kind !== ts.SyntaxKind.QuestionQuestionToken) {
    return false;
  }
  const current = unwrap(value.left);
  return ts.isCallExpression(current) && storageKey(current, READS)?.text === key.text;
}

/** At the file's top level or directly in a startup hook, not in a callback the hook sets up. */
function runsAtStartup(node: ts.Node): boolean {
  let scope: ts.Node | undefined = node.parent;
  while (scope && !isFunction(scope) && !ts.isClassElement(scope)) {
    scope = scope.parent;
  }
  return (
    scope === undefined ||
    (ts.isMethodDeclaration(scope) && ts.isIdentifier(scope.name) && STARTUP.has(scope.name.text))
  );
}
