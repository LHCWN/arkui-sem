// Builder calls drawn straight from build(): `this.B(…)` or `B(…)` as a statement, with the fields each argument reads.
import type { ArgumentRead, Branch, BuilderArgument, BuilderCall } from '../facts.js';
import { type BuilderNames, climb, isBuilderCall } from './callbacks.js';
import { fieldsRead, type Members } from './loops.js';
import { ts } from './parse.js';
import type { FileScan } from './scan.js';
import { argumentOf, branchesOf, calleeName, isFunction, isWrapper, pathBelow, thisMember, unwrap } from './syntax.js';

/** A method that draws, with the `if` arms of build() it runs in. */
export interface DrawnMethod {
  name: string;
  body: ts.Node;
  arms: Branch[];
}

/** The builder calls written as statements in build(), and in the builders whose every use is such a call: not in a
 *  loop, an attribute (`.bindSheet(show, this.Panel(this.n))`) or a closure, which may draw the builder again. */
export function builderCalls(
  methods: DrawnMethod[],
  scan: FileScan,
  names: BuilderNames,
  members: Members,
): BuilderCall[] {
  const conditions = new Map<number, ts.Expression>();
  const found = methods.flatMap((method) => {
    const out: { node: ts.CallExpression; method: DrawnMethod; branches: Branch[]; plain: boolean }[] = [];
    const visit = (node: ts.Node) => {
      if (ts.isIfStatement(node)) {
        conditions.set(node.getStart(scan.sf), node.expression);
      } else if (ts.isCallExpression(node) && isBuilderCall(node, names)) {
        const plain = ts.isExpressionStatement(node.parent) && climb(node, method.body, names).functions.length === 0;
        out.push({ node, method, branches: [...method.arms, ...branchesOf(node, method.body, scan.sf)], plain });
      }
      ts.forEachChild(node, visit);
    };
    visit(method.body);
    return out;
  });
  const mentions = memberMentions(methods);
  const straight = straightMethods(methods, found, mentions);
  return found
    .filter(({ method, plain }) => plain && straight.has(method.name))
    .map(({ node, branches }) => {
      const own = thisMember(node.expression);
      const tests = branches.flatMap(({ at }) => conditions.get(at) ?? []);
      return {
        line: scan.line(node),
        builder: own ?? calleeName(node) ?? '',
        method: own !== undefined,
        onlyUse: own !== undefined && mentions.get(own) === 1,
        arguments: builderArguments(node, scan, members),
        branches,
        testedFields: [...new Set(tests.flatMap((test) => fieldsRead(test, members)))],
        disabledRules: scan.disabledFor(node),
      };
    });
}

/** How often the methods mention each `this.<member>`. */
function memberMentions(methods: DrawnMethod[]): Map<string, number> {
  const out = new Map<string, number>();
  const count = (node: ts.Node) => {
    const member = thisMember(node);
    if (member !== undefined) {
      out.set(member, (out.get(member) ?? 0) + 1);
    }
    ts.forEachChild(node, count);
  };
  for (const { body } of methods) {
    count(body);
  }
  return out;
}

/** build(), and the builders every mention of which is a plain call in such a method. */
function straightMethods(
  methods: DrawnMethod[],
  found: { node: ts.CallExpression; method: DrawnMethod; plain: boolean }[],
  mentions: Map<string, number>,
): Set<string> {
  const straight = new Set(methods.map((method) => method.name));
  for (let changed = true; changed; ) {
    changed = false;
    for (const name of straight) {
      const calls = found.filter(({ node, method, plain }) => {
        return plain && straight.has(method.name) && thisMember(node.expression) === name;
      });
      if (name !== 'build' && (calls.length === 0 || calls.length !== mentions.get(name))) {
        straight.delete(name);
        changed = true;
      }
    }
  }
  return straight;
}

function builderArguments(call: ts.CallExpression, scan: FileScan, members: Members): BuilderArgument[] {
  return call.arguments.map((argument) => {
    const value = unwrap(argument);
    // One object literal is passed by reference; with a second argument everything goes by value.
    const byReference = call.arguments.length === 1 && ts.isObjectLiteralExpression(value);
    return { reads: byReference || isFunction(value) ? [] : argumentReads(argument, scan, members) };
  });
}

function argumentReads(argument: ts.Expression, scan: FileScan, members: Members): ArgumentRead[] {
  const out: ArgumentRead[] = [];
  const visit = (node: ts.Node) => {
    if (isFunction(node) && !runsNow(node)) {
      return;
    }
    const member = thisMember(node);
    if (member !== undefined && ts.isPropertyAccessExpression(node)) {
      if (members.fields.has(member)) {
        const { top, path } = pathBelow(node, scan.sf, isWrapper);
        const called = ts.isCallExpression(top.parent) && top.parent.expression === top;
        out.push({
          field: member,
          path: called ? path.slice(0, -1) : path,
          ...(top === argument ? { whole: true as const } : {}),
        });
      } else if (members.isHelper(member, ts.isCallExpression(node.parent) && node.parent.expression === node)) {
        out.push(...members.fieldsOf(member).map((field) => ({ field })));
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(argument);
  return out;
}

/** The function runs to compute the argument (`this.items.filter((i) => i.tag === this.tag)`), unlike a property's
 *  (`{ onTap: () => … }`) or a binding's (`makeBinding(() => this.x)`). */
function runsNow(fn: ts.Node): boolean {
  const call = argumentOf(fn);
  return call !== undefined && ts.isCallExpression(call) && calleeName(call) !== 'makeBinding';
}
