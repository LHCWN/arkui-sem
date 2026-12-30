# Tech debt and known gaps

- Cross-file lookups (project index) follow relative imports, project packages and `Index.ets` re-exports; not `oh_modules` packages or namespace imports (`import * as m`), so a class or `@ObjectLink` child reached that way is missed and a correct parent write is flagged. An imported child counts only when the parent file calls it.
- V2 nested writes are judged only when the owner of the written property (and each class it extends) is declared in the file; owners from other files or of unknown type are skipped, so a missing `@ObservedV2` or `@Trace` there goes unreported. Cross-file owners are a follow-up through the project index.
- V1 nested writes don't use the V2 owner logic: no inherited `@Observed`, and an owner of unknown type, or from another file the project index cannot resolve, is flagged, where V2 skips it.
- Plain objects are known only from initializers: arrays of literals (`User[] = [{…}]`) and literals assigned later are not detected, and an interface-typed value from a factory call is skipped (it may be a class instance).
- Type inference covers `new X(…)` and object-literal initializers only (not factory calls or `as` casts); an inline object type is followed one level deep; a type alias of a class (`type U = User`) is not resolved, so writes through it are skipped.
- Judge slices still describe the field's class from the edited file only (`type_is_observed_class`, `object_link_types_in_file`), even when the project index resolved it elsewhere.
- The direct-render check for `@ObjectLink` sees only `this.<field>.<path>` reads: not reads through a `ForEach` item variable or a local alias, and for an array call not `ForEach(this.<field>.<array>, …)` in the parent.
- `foreach-key-stale` (R1) is V1 only. It follows an array through one `const`/`let` local assigned once in the writing
  method, not through other aliases, helpers or fields; elements bound by destructuring (`({ id, liked }) => …`) count
  as unknown; a key property is kept only as `p: e.p`, a spread of the element, or `p: X` under a guard `e.p === X`.
- `lazyforeach-source-rebuilt` (R1) is V1 only and sees writes in the component. Not followed: a method that creates
  the source once and caches it (reported), a source switched through other state (`this.m.get(this.k)`,
  `c ? this.a : this.b`), a nested holder (`this.vm.ds = …`), a `@Prop`/`@Link`/`@StorageLink` source changed outside,
  a local `const ds = new DS()` in build(). A reassignment counts as the same object only when its call's text equals
  the initializer's: other spellings of the same call still fire, and a factory call repeated as written goes quiet.
  A first load after an await counts only for a loop outside any `if`: under one, the arm may open only after the load
  (a loading flag), so a loop drawn before the load ends goes quiet too.
  The evidence doesn't say when the source class's `registerDataChangeListener` keeps no listener.
- `builder-value-arg` (R1) is V1 only and reports the clear shape: a call drawn straight from build(). Left silent,
  because the behaviour isn't checked on a device: a call in a loop, in an `if` that reads the same state, or a change
  inside an object passed whole. Also silent: calls in a closure or an attribute (`.bindSheet(show, this.Panel(this.n))`)
  and in a builder used there or never called; every write of the first load, also one after an await that lands after
  the first draw; state changed only outside the component (`@Prop`, `@StorageLink`); a write whose own method or handler
  also writes a field the enclosing `if` tests. When a handler opens that `if` and a method it calls writes the state,
  or the other way round, the call is reported though it may be drawn only after the write. A value read through a getter or
  method has no property path, so a write to another property of the same object is reported too.
- `foreach-index-key` (R1) is V1 only and sees writes in the component, and outside it only those of an AppStorage key
  behind a `@StorageLink` or `@StorageProp`: a source a parent changes (`@Prop`, `@Link`) or a `LocalStorage` value is
  not followed. A constant key is matched by its name, so a string in one file and a constant for it in another don't
  meet. A write directly in `onCreate`, `onWindowStageCreate` or `aboutToAppear` counts as startup; one in a helper
  they call doesn't, so a value set only that way still fires.
  A write through an `AppStorage.link` handle is not seen. A helper `aboutToAppear` calls from a promise continuation (`.then(() => this.load())`) doesn't
  count as the first load, so its writes fire. The if-arm exclusion follows @Builders and methods back to build()
  through `this.m` uses in the component only: a builder passed as `@BuilderParam` or a method other code also calls
  gets no arms, and a write in a timer started in the other arm, which may run after the switch, is still excluded. A
  constant key generator under the ForEach index join (`(t) => 'row'`) is not taken as an index key. Every write of
  the first load counts as before the first render, also one after an await over a field that starts with items
  (`= ['a', 'b']`), whose rows then keep the old items. A source reorders the array (an append moves its items) only
  through a sort, reverse or cut from the end written in its chain or a helper's `return`, not through a local.
- `foreach-index-key` (R1), source shapes. A source is read by its syntax only, by the field it starts from; these
  rarer shapes are left as they are:
  - An array below a holder (`this.trip.tags`, `this.trips[this.sel].tags`) is judged by the holder field: a
    reassignment of the holder fires, an object spread that keeps the array too (`{ ...this.trip, name: x }`); a write
    below it (`this.trip.tags.sort()`, `this.trips[0].tags = …`) goes quiet.
  - A source with no single root field: a conditional between two fields (`c ? this.a : this.b`), a fallback
    (`this.F ?? []`), an array literal of several items (`[...this.a, ...this.b]`), a source over a helper call
    (`this.visible().slice().reverse()`) or a getter that returns another helper. Its fields count as a selection:
    written in place, a write of a field or one level below it fires, an append too; through a method or getter, a
    write that keeps positions (append, clear, copy) goes quiet. The rules for every source still apply: under a
    reorder an append fires, and a `.slice(0, n)` bound never counts. A move in a method is a finding, not a question.
    A `null` or `undefined` write counts as a reassignment.
  - Under `this.a.concat(this.b)` written in place, an append or a clear of `a` goes quiet though it moves the items
    of `b`, and an append to `b` fires.
  - The bound of a `.slice(0, n)` counts as a window end anywhere in the chain: under a later reorder or concat
    (`this.F.slice(0, this.n).reverse()`), a change of `n` goes quiet.
  - The `if` arms around the loop exclude a write in the other arm also inside an outer loop row, a @Builder called
    more than once or a `Repeat` row, where another row or call takes that arm at the same time: it goes quiet. The
    same holds for `lazyforeach-source-rebuilt`, which shares the arms. Reads in a `Repeat(…).each` or `.template` row
    are not marked as inside a loop (`inForEach`).
  - `&&` is not split into arms (`this.ready && this.a`).
- R4 input kinds are V1 only and see whole-field writes of the typed text (`this.f = value`), in the onChange or one
  method only inputs use and the onChange hands the text to: a path write (`this.form.name = value`) is not followed,
  and a helper that hands the text on again counts as an effect. Typed writes are matched to the field's writes by
  line, so another write of the field on the input's line is taken for typing. A write of the field in the input's own
  onChange that isn't the text (`value.slice(0, -1) + '*'`) counts as code setting it, so the finding says another
  handler sets the field. A constant set by code (`this.title = 'Untitled'`) counts as a reset, so an input that never
  shows it is not asked about; a field rendered anywhere is not asked about either. The `$$` fix is offered also when
  the onChange stores the text normalized (`this.f = value.trim()`), which `$$` would drop.
- `selection-never-written` (R4) is V1 only and sees comparisons written in the ForEach/LazyForEach row itself: rows
  drawn by a `@Builder` (`this.Cell(item, index)`) and comparisons with a converted index (`index.toString()`,
  `String(index)`) are not followed. A write in a `set` accessor is not recorded, so a field set only through a setter
  fires. `(this.f)!!` is not recorded as a two-way binding.
- Writes in callbacks another field's initializer registers (`new Options().onChange((i) => { this.f = i })`) are
  kept apart (`FieldFact.initializerWrites`) and also listed as reads; only `selection-never-written` reads them, so
  the other kinds miss these writes.
- The judge fallback chain is decided but not implemented (`docs/design-docs/decisions.md`).
- The fact extractor reads one file's syntax tree, with no type checker: types come from annotations and `new X(…)` initializers, and writes through an alias (`const self = this; self.x = …`) are missed. Typed values from the ohos-typescript checker are planned (`docs/exec-plans/completed/cross-file-facts.md`, PR 2b); aliasing needs dataflow.
- The project index caches facts by mtime only (an edit within the same mtime tick, or a tool that keeps mtimes, serves
  stale facts), and cached `FileFacts` are mutable and shared across checks; size + mtime keys and
  `readonly` fact types would close both.
- Struct getters and setters are not scanned: a write in `set v(x) { this.a = x }` and reads through a getter used in
  `build()` are not recorded.
  - `v2Gap` handles index writes (unknown container, nested container, container in a plain object, other calls) as separate branches; one rule (walk up to the nearest non-container owner, then classify it) would cover them.
- Only the undecorated-mutated-rendered kind of R1 is measured with a model; nested-write has only a small offline contract benchmark (`bench/docs/plans/r1-nested.md`).
- Writes inside functions in field initializers (arrow-function properties, listener objects) are not scanned.
- Comparing with DevEco's built-in `arkts_check` needs DevEco Studio 6.0+ and `DEVECO_HOME`, not installed yet (deferred).
- Call-site edges (`ProjectIndex.callSites`):
  - The time budget stops the scan between files, but listing the project can't be interrupted: on a cold OS file cache
    the listing alone can exceed the budget.
  - A scan cut short lists fewer sites and reports `unscanned`, so it can't support an absence claim. For one struct,
    `searchCallSites` gives complete edges without the scan (below).
  - A file with parser errors counts as `unscanned`. What the parser recovered is still listed, and sites may be missing
    or wrong: an unclosed object or string can swallow later calls as arguments, and a stray `}` can lose a builder. Some
    valid ArkTS reports an error too (`.attr()` after the closure of `Child() { … }`).
  - A module outside the build-profile root is tied to its project through the session's directory. Opened from anywhere
    else, the scan covers that module alone.
  - A directory link to a folder the listing also walks directly lists its files twice, so their sites appear twice. Only
    cycles are cut.
  - The budget is checked between files, so resolving one file's uses can overrun it by the files those imports parse.
  - No signal catches a half-typed line that still parses: `this.` above `Child()` reads as `this.Child()`, so the site is
    lost with no parser error.
- R2 event unwired (`unwiredCallbacks`):
  - Not measured: the bench has no positives for it (the removed-`onX` mutation, roadmap phase 5).
  - An optional callback (a default, `onX?:`, a nullable type, a checked call) is never reported, also when no call
    site passes it and the child renders the value it would report. A judge for it is planned (roadmap phase 4).
  - A lookup that outlasts the wait after an edit is dropped from that check; the idle gate repeats it.
  - Call sites are `Child({ … })` in UI code, field initializers and dialog-controller builders. A struct created some
    other way (a `builder` passed through a variable, a navigation or router destination) has no site there: with no
    site at all nothing is reported, but one such hidden site next to a visible one that omits the callback gives a
    false "no call site passes it".
  - A site in a file with syntax errors can list wrong arguments; a callback that throws is still reported for it.
  - A call is "checked" when it uses `?.` or its method reads the field anywhere else, not only in a test before the
    call, so a callback that can still throw on another path is skipped. An unchecked call of an optional callback is
    left to the compiler.
  - Only `this.onX(…)` counts as a call: a callback passed on (`.onClick(this.onX)`, `Grand({ onX: this.onX })`) or
    called through a local alias is not seen, so such a field is never asked about.
  - `@Preview` structs count as call sites.
  - The finding is anchored on the child's field, also when the parent was the edited file.
- Call sites of one struct from a text search (`ProjectIndex.searchCallSites`, `src/search.ts`):
  - Each lookup walks the project tree, and each struct runs its own search: a check that asks about several structs
    walks it several times at once. On a very large project one walk can take most of the plugin's 1 s wait after an
    edit.
  - The work follows how many files mention the name. A struct with a common name (`Index`, a word used in many files)
    parses all of them; `budgetMs` stops the parsing and counts the rest as `unscanned`.
  - Each check searches again (the result is kept for one check only), and a default export searches at least twice.
  - A default import is found by the file name, directory name or package name in its path, matched with the letter
    case of the file system entry. An import written in another case resolves on Windows and macOS, so the scan lists
    it and the search does not.
  - Package names come from the project's modules, their `oh-package.json5` names and the dependency keys of the
    modules and scanned roots. A key declared only in a nested package that is no module is not searched for.
  - The Node fallback lists the project synchronously before it reads files, so it blocks for the listing.
  - The ripgrep run has no timeout, and the budget does not cover the search itself.
  - A refresh while a search runs is not detected: files parsed after it are read in their newer state.
  - Sites are ordered by file path, the scan's by directory listing.
  - `declaration()` follows `import { X } from './G'` when `G` only imports `X` and doesn't export it, which ArkTS
    rejects. The scan lists such a site; the search doesn't look for `G`'s local names.
- R1 "rendered" follows `this.m(…)` calls and getter reads from `build()` within the component only: a helper reached
  through a local alias, passed as a function value, or in another class or file doesn't count.
- Handler reads (`BuildRead.inHandler`, `ets/callbacks.ts`) are decided by syntax, not by what the callee does: an
  `on…` call's closure is a handler (except `onDragStart`) even if it draws; an option property (`on…` anywhere, any
  property of an object given to a child component or a constructor) is a handler unless it calls a capitalized
  function or a builder (other than in an `on…` property), so a `@BuilderParam` closure that only calls a plain helper
  counts as a handler; other option callbacks not
  named `on…` (`.bindSheet(…, { shouldDismiss: … })`) and method-shorthand properties (`Child({ onChange(v) { … } })`)
  count as rendering.
- No licence yet: the owner picks one before the repo goes public.
