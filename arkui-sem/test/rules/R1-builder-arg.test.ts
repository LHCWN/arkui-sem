// R1 builder-value-arg: state passed by value to a @Builder that draws it.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { checkFiles } from '../../src/engine.js';
import type { CandidateOf } from '../../src/rules/candidate.js';
import { found, put, tempDir } from '../helpers.js';

const BADGE = `  @Builder Badge(label: string, value: string) {
    Row() { Text(label); Text(value) }
  }`;
const add = "      Button('add').onClick(() => { this.count++ })";

/** A V1 cart page with `members` and a build() body. */
const page = (body: string, members = BADGE) => `class Cart { title: string = ''; note: string = '' }
@Entry
@Component
struct CartPage {
  @State count: number = 0
  @State open: boolean = false
  @State items: string[] = []
  @State cart: Cart = new Cart()
${members}
  build() {
    Column() {
${body}
    }
  }
}`;

const stale = (src: string, path?: string) =>
  found(src, path).filter((c): c is CandidateOf<'builder-value-arg'> => c.kind === 'builder-value-arg');

const fires = (body: string, members?: string) => assert.equal(stale(page(body, members)).length, 1, body);
const silent = (body: string, members?: string) => assert.deepEqual(stale(page(body, members)), [], body);

describe('builder-value-arg fires', () => {
  test('a count drawn by a builder with two parameters', () => {
    const src = page(`${add}\n      this.Badge('Items', \`\${this.count}\`)`);
    const [c, ...rest] = stale(src);
    assert.equal(rest.length, 0);
    assert.equal(c.line, src.split('\n').findIndex((l) => l.includes('this.Badge(')) + 1);
    assert.equal(c.field.name, 'count');
    assert.equal(c.calls[0].onlyUse, true);
    assert.equal(c.fingerprint, 'T.ets#CartPage#R1-builder-arg@this.Badge(count)');
  });

  test('one report per builder, with every stale call', () => {
    const [c, ...rest] = stale(
      page(`${add}
      this.Badge('Items', this.count.toString())
      this.Badge('Help', 'none')
      this.Badge('Double', (this.count * 2).toString())`),
    );
    assert.equal(rest.length, 0);
    assert.equal(c.calls.length, 2);
    assert.equal(c.changes.length, 1);
    assert.equal(c.calls[0].onlyUse, false);
  });

  test('another field passed to a builder that already has a stale one: a new report, which names both', () => {
    const old = `${add}\n      this.Badge('Items', this.count.toString())`;
    const more = `      Button('open').onClick(() => { this.open = true })\n      this.Badge('Open', \`\${this.open}\`)`;
    const ids = (body: string) => stale(page(body)).map((c) => c.fingerprint);
    const both = ['T.ets#CartPage#R1-builder-arg@this.Badge(count,open)'];
    assert.deepEqual(ids(old), ['T.ets#CartPage#R1-builder-arg@this.Badge(count)']);
    assert.deepEqual(ids(`${old}\n${more}`), both);
    assert.deepEqual(ids(`${more}\n${old}`), both);
  });

  test('a value read through a method or a getter', () => {
    const helpers = `${BADGE}\n  total(): string { return \`\${this.count}\` }\n  get label(): string { return this.total() }`;
    fires(`${add}\n      this.Badge('Items', this.total())`, helpers);
    fires(`${add}\n      this.Badge('Items', this.label)`, helpers);
  });

  test('a sole argument that is no object literal, and an object literal next to another argument', () => {
    fires(`${add}\n      this.One(this.count)`, '  @Builder One(value: number) { Text(value.toString()) }');
    fires(
      `${add}\n      this.Two({ n: this.count }, 'x')`,
      '  @Builder Two(o: Count, label: string) { Text(label + o.n) }',
    );
  });

  test('a parameter drawn by a nested builder or a child', () => {
    const nested = `${BADGE}\n  @Builder Outer(value: string, pad: number) { this.Badge('Items', value) }`;
    fires(`${add}\n      this.Outer(\`\${this.count}\`, 4)`, nested);
    fires(
      `${add}\n      this.Card(this.count, 'x')`,
      '  @Builder Card(value: number, label: string) { Counter({ value: value }) }',
    );
  });

  test('a call inside another builder that build() calls', () => {
    fires(`${add}\n      this.Header()`, `${BADGE}\n  @Builder Header() { this.Badge('Items', \`\${this.count}\`) }`);
  });

  test('a file-level builder', () => {
    const builder = '@Builder function Tag(label: string, value: number) { Text(label + value) }\n';
    const [c] = stale(builder + page(`${add}\n      Tag('Items', this.count)`));
    assert.equal(c.method, false);
  });

  test('an if on another field', () => {
    fires(`${add}\n      if (this.open) { this.Badge('Items', \`\${this.count}\`) }`);
  });

  test('an array: an item added to one the argument is computed from, or the whole array replaced', () => {
    const list = '  @Builder List2(items: string[], label: string) { Text(label + items.length) }';
    fires("      Button('a').onClick(() => { this.items.push('x') })\n      this.Badge('n', '' + this.items.length)");
    fires("      Button('a').onClick(() => { this.items = ['x'] })\n      this.List2(this.items, 'n')", list);
  });
});

describe('builder-value-arg stays silent', () => {
  const badge = "this.Badge('Items', this.count.toString())";

  test('by reference: one object literal, or makeBinding', () => {
    silent(`${add}\n      this.One({ n: this.count })`, '  @Builder One($$: Count) { Text($$.n.toString()) }');
    silent(
      `${add}\n      this.Bound(UIUtils.makeBinding(() => this.count), 'x')`,
      '  @Builder Bound(n: Binding<number>, label: string) { Text(label + n.value) }',
    );
  });

  test('a function argument, and a parameter only handlers use', () => {
    const tap = '  @Builder Tap(label: string, run: () => void) { Button(label).onClick(() => { run() }) }';
    silent("      this.Tap('add', () => { this.count++ })", tap);
    silent(
      `${add}\n      this.Log('n', this.count)`,
      '  @Builder Log(label: string, n: number) { Button(label).onClick(() => { console.info(label + n) }) }',
    );
  });

  test('state written only in the first load, only as the page goes away, or never', () => {
    silent(`      ${badge}`, `${BADGE}\n  async aboutToAppear() { this.count = await load() }`);
    silent(`      ${badge}`, `${BADGE}\n  aboutToDisappear() { this.count = 0 }`);
    const reset = `${BADGE}\n  private reset() { this.count = 0 }\n  aboutToDisappear() { this.reset() }`;
    silent(`      ${badge}`, reset);
    fires(`      Button('reset').onClick(() => { this.reset() })\n      ${badge}`, reset);
    const next = "      Button('next').onClick(() => { this.day++ })";
    fires(`${next}\n      ${badge}`, `${reset}\n  @State @Watch('reset') day: number = 0`);
    fires(
      `      ${badge}`,
      `${reset.replace('aboutToDisappear', 'aboutToAppear')}\n  @Prop @Watch('reset') day: number`,
    );
    silent(`      ${badge}`);
  });

  test('a loop, an attribute or a closure around the call, or around the builder that holds it', () => {
    const header = `${BADGE}\n  @Builder Header() { ${badge} }`;
    silent(`${add}\n      ForEach(this.items, (i: string) => { this.Badge(i, \`\${this.count}\`) }, (i: string) => i)`);
    silent(`${add}\n      ForEach(this.items, (i: string) => { this.Header() }, (i: string) => i)`, header);
    silent(`${add}\n      Text('x').bindSheet($$this.open, this.Header())`, header);
    silent(`${add}\n      Card({ content: () => { ${badge} } })`);
  });

  test('an if that reads the same state, in build() or around the outer builder', () => {
    silent(`${add}\n      if (this.count > 0) { ${badge} }`);
    silent(`${add}\n      if (this.count > 0) { this.Header() }`, `${BADGE}\n  @Builder Header() { ${badge} }`);
  });

  test('an if the writing method or handler opens: the call is drawn after the write', () => {
    const show = `${BADGE}\n  show(n: number) { this.count = n; this.open = true }`;
    silent(`      Button('a').onClick(() => { this.show(2) })\n      if (this.open) { ${badge} }`, show);
    silent(`      Button('a').onClick(() => { this.count = 2; this.open = true })\n      if (this.open) { ${badge} }`);
    fires(`      Button('a').onClick(() => { this.open = true })\n${add}\n      if (this.open) { ${badge} }`);
  });

  test('a write in the other arm of the if', () => {
    silent(`      if (this.open) { ${badge} } else { Button('a').onClick(() => { this.count++ }) }`);
  });

  test('a write to another property, or inside an object passed whole', () => {
    const cart = '  @Builder Show(cart: Cart, label: string) { Text(label + cart.title) }';
    const note = "      Button('a').onClick(() => { this.cart.note = 'x' })";
    const title = "      Button('a').onClick(() => { this.cart.title = 'x' })";
    silent(`${note}\n      this.Badge('t', this.cart.title)`);
    fires(`${title}\n      this.Badge('t', this.cart.title)`);
    silent(`${title}\n      this.Show(this.cart, 't')`, cart);
    const list = '  @Builder List2(items: string[], label: string) { Text(label + items.length) }';
    silent("      Button('a').onClick(() => { this.items.push('x') })\n      this.List2(this.items, 'n')", list);
  });

  test('V2, a plain field, a builder that can’t be found', () => {
    const src = page(`${add}\n      ${badge}`);
    assert.deepEqual(stale(src.replace('@Component', '@ComponentV2').replace(/@State/g, '@Local')), []);
    assert.deepEqual(stale(src.replace('@State count', 'count')), []);
    assert.deepEqual(stale(`import { Tag } from './Tag'\n${page(`${add}\n      Tag('Items', this.count)`)}`), []);
  });

  test('a disable comment above the call or the field', () => {
    const off = '// arkui-sem-disable-next-line R1 -- a snapshot';
    silent(`${add}\n      ${off}\n      ${badge}`);
    assert.deepEqual(stale(page(`${add}\n      ${badge}`).replace('  @State count', `  ${off}\n  @State count`)), []);
  });
});

describe('builder-value-arg finding', () => {
  const check = async (src: string) => {
    const file = put(join(tempDir(), 'CartPage.ets'), src);
    const { findings } = await checkFiles([file], {
      backend: { name: 'none', systemOne: () => Promise.reject(new Error('not judged')) },
    });
    return findings.filter((f) => f.kind === 'builder-value-arg');
  };

  test('names the call, the write and the fixes that apply', async () => {
    const [f] = await check(page(`${add}\n      this.Badge('Items', \`\${this.count}\`)`));
    assert.equal(f.band, 'finding');
    assert.match(f.evidence, /this\.Badge\(…\) \(line 15\) gets this\.count by value/);
    assert.match(f.evidence, /in build\(\) line 14/);
    assert.match(f.fix, /^read this\.count inside Badge\(\)/);
    assert.match(f.fix, /one object literal/);
    assert.match(f.fix, /makeBinding\(\(\) => this\.count\)/);
    assert.deepEqual(
      f.related?.map((r) => r.line),
      [14],
    );
  });

  test('a file-level or shared builder can’t read the field itself', async () => {
    const tag = '@Builder function Tag(label: string, value: number) { Text(label + value) }\n';
    const shared = page(`${add}\n      this.Badge('a', \`\${this.count}\`)\n      this.Badge('b', 'none')`);
    for (const src of [tag + page(`${add}\n      Tag('Items', this.count)`), shared]) {
      const [f] = await check(src);
      assert.match(f.fix, /^give (Tag|Badge) one parameter/);
    }
  });
});
