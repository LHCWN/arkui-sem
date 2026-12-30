// R1 foreach-index-key over an AppStorage value that code outside the component changes.
// biome-ignore-all lint/suspicious/noTemplateCurlyInString: the strings are ArkTS sources, whose key generators are templates
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { checkFiles, type Finding } from '../../src/engine.js';
import { put, tempDir } from '../helpers.js';

const INDEX_KEY = '(_: string, i: number) => `shelf-${i}`';

/** A page that lists shelves built from a stored value. */
const shelves = ({
  field = "@StorageLink('books') books: string = ''",
  source = 'this.shelves()',
  key = INDEX_KEY,
  members = '',
} = {}) => `import { Keys } from './Keys'
@Component
export struct Shelves {
  ${field}
  @Prop width: number
${members}
  shelves(): string[] {
    const out: string[] = []
    for (const title of parse(this.books)) {
      out.push(title)
    }
    return out
  }
  build() {
    Column() {
      ForEach(${source}, (shelf: string) => { Text(shelf) }, ${key})
    }
  }
}`;

const store = (body: string) => `import { Keys } from './Keys'
export class Library {
  static add(titles: string) {
    ${body}
  }
}`;

const SAVE = store("AppStorage.setOrCreate<string>('books', titles)");

/** Checks Shelves.ets in a project with the other files. */
async function check(page: string, others: Record<string, string> = {}): Promise<Finding[]> {
  const dir = tempDir();
  put(join(dir, 'build-profile.json5'), { modules: [{ name: 'entry', srcPath: './entry' }] });
  put(join(dir, 'entry/oh-package.json5'), { name: 'entry' });
  const ets = join(dir, 'entry/src/main/ets');
  for (const [name, text] of Object.entries(others)) {
    put(join(ets, name), text);
  }
  const backend = { name: 'none', systemOne: async () => assert.fail('no judge call') };
  const { findings, errors } = await checkFiles([put(join(ets, 'Shelves.ets'), page)], { backend });
  assert.deepEqual(errors, []);
  return findings.filter((f) => f.kind === 'foreach-index-key');
}

describe('foreach-index-key over a stored value', () => {
  test('a finding when a method builds the rows from a value another file writes', async () => {
    for (const decorator of ['@StorageLink', '@StorageProp']) {
      const [f, ...rest] = await check(shelves({ field: `${decorator}('books') books: string = ''` }), {
        'Library.ets': SAVE,
      });
      assert.equal(rest.length, 0);
      assert.equal(f.band, 'finding');
      assert.equal(f.subject, 'Shelves.books');
      assert.match(
        f.evidence,
        /reads this\.books from AppStorage, which other code changes \(AppStorage\.setOrCreate\(…\) in Library\.ets line 4\)/,
      );
      assert.deepEqual(
        f.related?.map((r) => r.line),
        [4],
      );
    }
  });

  test('a key given as a constant, in either spelling', async () => {
    const page = shelves({ field: "@StorageLink(Keys.BOOKS) books: string = ''" });
    for (const key of ['Keys.BOOKS', 'BOOKS', 'this.BOOKS']) {
      const found = await check(page, { 'Library.ets': store(`AppStorage.set(${key}, titles)`) });
      assert.equal(found.length, 1, key);
    }
    assert.deepEqual(await check(page, { 'Library.ets': store('AppStorage.set(Films.BOOKS, titles)') }), []);
  });

  test("another component's write of a @StorageLink to the key", async () => {
    const editor = (write: string) => `@Component
struct Editor {
  @StorageLink('books') text: string = ''
  build() { Button('add').onClick(() => { ${write} }) }
}`;
    const [f] = await check(shelves(), { 'Editor.ets': editor("this.text = 'new'") });
    assert.equal(f.band, 'finding');
    assert.match(f.evidence, /this\.text = … in Editor\.ets line 4/);
    assert.deepEqual(await check(shelves(), { 'Editor.ets': editor('log(this.text)') }), []);
  });

  test('a question when the loop shows the stored array itself', async () => {
    const page = shelves({ field: "@StorageLink('books') books: string[] = []", source: 'this.books' });
    const [f] = await check(page, { 'Library.ets': SAVE });
    assert.equal(f.band, 'question');
  });

  test('a finding when a getter splits a stored string', async () => {
    const page = shelves({
      members: "  get titles(): string[] {\n    return this.books.split(',')\n  }",
      source: 'this.titles',
    });
    const [f] = await check(page, { 'Library.ets': SAVE });
    assert.equal(f.band, 'finding');
  });

  test('each write named with the field it changes when the source reads two stored values', async () => {
    const field = "@StorageLink('books') books: string = ''\n  @StorageLink('order') order: string = ''";
    const members = '  sorted(): string[] {\n    const by = this.order\n    return sortBooks(this.books, by)\n  }';
    const [f] = await check(shelves({ field, members, source: 'this.sorted()' }), {
      'Library.ets': SAVE,
      'Order.ets': store("AppStorage.set('order', titles)"),
    });
    assert.match(f.evidence, /this\.books: AppStorage\.setOrCreate\(…\) in Library\.ets line 4/);
    assert.match(f.evidence, /this\.order: AppStorage\.set\(…\) in Order\.ets line 4/);
  });

  test('one report when the component changes the value too', async () => {
    const members = "  sync() {\n    this.books = 'a'\n  }";
    assert.equal((await check(shelves({ members }), { 'Library.ets': SAVE })).length, 1);
  });
});

describe('foreach-index-key over a stored value stays silent', () => {
  test('without code that changes the key', async () => {
    const others = [
      {},
      { 'Library.ets': store("AppStorage.setOrCreate('films', titles)") },
      { 'Library.ets': store("AppStorage.get<string>('books')") },
      { 'Library.ets': store("AppStorage.link<string>('books')?.get()") },
      { 'Library.ets': store("AppStorage.setOrCreate('books', AppStorage.get<string>('books') ?? '')") },
    ];
    for (const files of others) {
      assert.deepEqual(await check(shelves(), files), []);
    }
  });

  test('when every write is under a disable comment', async () => {
    const off = '// arkui-sem-disable-next-line R1 -- set before the page opens';
    const editor = `@Component
struct Editor {
  @StorageLink('books') text: string = ''
  save() {
    ${off}
    this.text = 'new'
  }
  build() {}
}`;
    for (const text of [store(`${off}\n    AppStorage.set('books', titles)`), editor]) {
      assert.deepEqual(await check(shelves(), { 'Other.ets': text }), []);
    }
  });

  test('when only startup code sets the key', async () => {
    const ability = `AppStorage.setOrCreate('books', '')
export default class EntryAbility extends UIAbility {
  onCreate() { AppStorage.setOrCreate('books', load()) }
}`;
    assert.deepEqual(await check(shelves(), { 'EntryAbility.ets': ability }), []);
  });

  test('with a key from the row, a disable comment, or no stored value in the source', async () => {
    const pages = [
      shelves({ key: '(shelf: string) => shelf' }),
      shelves({ field: "// arkui-sem-disable-next-line R1 -- fixed\n  @StorageLink('books') books: string = ''" }),
      shelves({ field: "@Prop books: string = ''" }),
      shelves({ field: "@StorageLink('books') books: string = ''", source: 'fixedShelves()' }),
    ];
    for (const page of pages) {
      assert.deepEqual(await check(page, { 'Library.ets': SAVE }), []);
    }
  });
});
