# Crownfall engine & designer review — 2026-07-31

Five parallel reviewers (engine / editor / card designer / runner + shared contract /
authoring friction) over `src/engine`, `src/editor`, `src/designer`, `src/runner`,
`src/shared`, `src/storage`, `src/examples`, `src/forge`, and `docs/`. Engine findings
marked **[verified]** were confirmed by executing probe tests against the live engine;
the top storage/editor/designer/runner claims were independently re-checked against the
source before this document was written. Baseline health at review time: **1566/1566
tests green across 81 files, `tsc --noEmit` clean, zero TODO/FIXME debt markers** — so
everything below is a latent bug, a contract gap, or a capability gap, not broken CI.
Effort: S = small, M = medium, L = large.

Numbering: **E** engine · **S** shared contract/validation/storage · **ED** editor ·
**D** card designer · **R** runner · **F** authoring friction (evidence from the
example games and the seeded Dominion).

---

## The ten highest-leverage moves

1. **Def-wide undo/redo** (ED1, D1). The undo history covers only the table screen
   layout. Block scripts, actions, templates, cards, phases, and variables are all
   one misclick + a 400 ms autosave away from permanent loss. This is the single
   biggest trust gap in the authoring surface.
2. **Stop deleting user data in storage** (S1). Forward-version docs are silently
   filtered on load and erased on the next persist; a `SEED_VERSION` bump overwrites
   the keeper's edited Dominion with no backup (F1).
3. **Batch engine notifications** (E15). `notify()` deep-clones the entire
   `GameState` on every visible mutation — O(game-length²) work. It's why a single
   Dominion playthrough test takes 45–72 s. One clone per settle plus an indexed
   `cardId → zone` map (E16) would transform engine and test throughput.
4. **First-class markers instead of block-shape sniffing** (F2). The Dominion setup
   picker, Potion, and Prosperity transforms recognize their own blocks by shape
   (including a trivially-true `if` used as a tag). Any editor touch to those blocks
   silently breaks setup. A `Block.marker` field (or declarative `setupOptions`)
   fixes the round-trip landmine.
5. **Cost/legality contribution hooks on shared actions** (F3). The single largest
   producer of rule deviations in the Dominion corpus: modules can't add per-pile
   costs, per-player discounts, or extra legality clauses to the central buy action.
   Same primitive as the wishlist's "guard rules."
6. **Fix the verified stack × phase-machine seams** (E1–E5): `endPhase` lost from
   `onEnter` under a stacked trigger, turn-end triggers resolving after the seat
   rotates, `turnStart` racing phase `onEnter`, phantom response windows after a
   cancel empties the stack.
7. **Close the keyboard/validation legality holes** (R1, S2, R2, R3). Enter bypasses
   `enabledWhen`; `discardTo` is never validated; slotless children of slotted
   containers and collapsed panels can strand the only legal move off every surface.
8. **Image pipeline** (ED3/D3). Unbounded base64 data URLs go straight into the def
   and a single shared localStorage key. Downscale on upload, store assets by id,
   and the quota/perf/export problems all shrink together.
9. **Scoped script state** (F4). ~100 hand-declared bookkeeping variables, 18
   hand-maintained cleanup-reset hooks, and a numeric-only scratch. Script-local
   bindings plus a declared variable lifetime (`resetAt: 'cleanup'`) delete hundreds
   of lines of module boilerplate.
10. **Unify the two designer canvases** (D2). The card designer re-implements a
    worse stepper, color field, and drag canvas than the table editor already has —
    and lacks its undo, guides, snapping, and layers panel. One shared controls
    package pays down both surfaces.

---

## E. Engine (`src/engine/`)

### E1. `endPhase`/`endTurn` from a phase's `onEnter` is silently lost when a stacked `phaseStart` trigger opens a response window
**bug [verified]** · severity: HIGH · effort: M · `src/engine/engine.ts:334-346`

`maybeOpenWindow` returns from `proceed()` *before* `consumeControl` runs; the stale
`core.control` is then destroyed by `resolveTop` (`engine.ts:208`, `core.control =
'none'`). Probe: a phase with `onEnter: [endPhase]` plus a stacked phaseStart trigger
ends with `phaseIdx = 0` — the phase that must be skipped (per `flow.test.ts:156` and
docs) waits for input instead.

*Suggested fix:* mirror `performAction` (`engine.ts:496-506`): consume control before
opening the window and encode it into `afterStack` (`endTurn`/`advancePhase`).

### E2. Stacked `turnEnd`/`phaseEnd` triggers resolve after the turn has already passed
**bug [verified]** · severity: MEDIUM · effort: M · `src/engine/engine.ts:130-165`

`advance()` settles `turnEnd` and immediately rotates the seat; callers open the
deferred window only afterwards (`engine.ts:507-514`, `230-239`). A stacked turnEnd
trigger observes `currentPlayer` = the *next* seat and `turnNumber` already bumped —
"at end of turn" stacked effects execute in the wrong player's turn context.

*Suggested fix:* open the response window right after the phaseEnd/turnEnd settle when
`pendingStack` is non-empty and resume the transition once the stack empties; or
document the shifted context explicitly.

### E3. `turnStart` triggers run after the new phase's `onEnter` script
**bug [verified]** · severity: MEDIUM · effort: S · `src/engine/engine.ts:160,328-330`

turnStart is queued with no settle; phase entry runs `onEnter`, *then* settles the
queue. A turnStart trigger that initializes per-turn state is invisible to — and can
clobber — phase 0's `onEnter`. The doc's wording (`engine-semantics.md:19`) hides this.

*Suggested fix:* `await settle(core)` after pushing `turnStart` in `advance()`/`start()`
before phase entry (watch the E1-style control interaction), or pin the ordering in the
events table.

### E4. After `cancelTopEffect` empties the stack, the response window lingers
**bug [verified]** · severity: MEDIUM · effort: S · `src/engine/exec.ts:739-765`, `src/engine/engine.ts:482-494`

Cancel pops the stack without touching the window; the response branch rotates priority
without checking `pendingStack.length === 0`. Players holding an always-legal response
action get prompted to respond to *nothing* (recovery works, but the phantom prompt is
real).

*Suggested fix:* in `performAction`'s window branch, when the stack is empty after the
response resolves, close the window and run `resumeAfterStack`.

### E5. Response-speed actions listed in a phase's `actionIds` are offered during normal play
**bug [verified]** · severity: MEDIUM · effort: S · `src/engine/legality.ts:53-57`

`enumerateMoves` never checks `action.speed`, contradicting the doc ("offered ONLY
while a response window is open", `engine-semantics.md:140-143`). A "trap" becomes
castable at sorcery speed whenever an author lists it in a phase.

*Suggested fix:* skip `speed === 'response'` actions in `enumerateMoves` (or amend the
doc if the behavior is intended).

### E6. `passPriority`/control plumbing can downgrade a pending `endTurn`
**bug** · severity: MEDIUM · effort: S · `src/engine/engine.ts:265-267`

A resolution that issues `endPhase` overwrites `core.afterStack = 'endTurn'` with
`'advancePhase'`, losing the escalation. Same class as E1's un-consumed control.

*Suggested fix:* merge rather than assign (`endTurn` dominates `advancePhase`); audit
every `maybeOpenWindow` site for un-consumed control.

### E7. Mandatory `chooseCards` with zero candidates is a completely silent no-op
**bug [verified]** · severity: LOW · effort: S · `src/engine/exec.ts:621-624`

`min` is clamped to `candidates.length` *before* the `if (min > 0) report(...)` check,
so the "no cards to choose from" report is dead code (contrast `choose`'s card case,
`exec.ts:375-378`).

*Suggested fix:* test the unclamped requested min.

### E8. `pushStackEntry` drops entries over `STACK_CAP` after the announce already ran
**bug** · severity: LOW · effort: S · `src/engine/internals.ts:88-92`, `src/engine/engine.ts:463-474`

Costs are paid and the card moved, but the effect evaporates with only a script
warning.

*Suggested fix:* refuse the stacked action up front (implicit legality `stackSize <
STACK_CAP`) instead of dropping post-announce.

### E9. `performMove` doesn't verify `ids ⊆ from.cardIds`
**hardening** · severity: LOW · effort: S · `src/engine/exec.ts:128-137`

A wrong caller would duplicate a card into two zones, breaking the "exactly one zone"
invariant `findZoneOfCard` relies on. All current callers are safe, but the function is
exported and unguarded.

### E10. Zone-key collision for ids containing `:`
**hardening** · severity: LOW · effort: S · `src/engine/internals.ts:142-144`

A shared zone id like `"hand:p0"` collides with perPlayer instance keys. Validate `:`
out of zone/player ids at def-validation time.

### E11. `usesTurnNumber` detection is a JSON string sniff
**hardening** · severity: LOW · effort: S · `src/engine/engine.ts:396`

`JSON.stringify(def).includes('"kind":"turnNumber"')` is fragile against serialization
changes. Walk the Expr trees instead.

### E12. `'' contains ''` evaluates true
**bug** · severity: LOW · effort: S · `src/engine/expr.ts:210-217`

`''.trim().split(/\s+/)` yields `['']`, so an empty right operand matches an
empty/whitespace left. Return false when either side trims to `''`.

### E13. `fallbackAnswer` for `yesNo` is `true`
**bug** · severity: LOW · effort: S · `src/engine/exec.ts:278`

After three provider failures the engine answers *yes* to e.g. "Discard your hand?".
A decline-biased fallback (`false`; `null` for optional cards) is safer.

### E14. End-condition and winner expressions run on the game RNG with no binding frames
**bug** · severity: LOW · effort: S · `src/engine/engine.ts:67,107`

A `random` inside an end condition perturbs the game RNG stream at every settle, and a
`binding` inside an `EndConditionDef` winner evaluates to null → forced draw (the
`endGame` *block* pre-resolves bindings, `exec.ts:810-820`; end-condition winners don't
get that fix). Use a forked RNG for condition checks; document the no-bindings rule.

### E15. `notify()` deep-clones the whole GameState on every visible mutation
**perf** · severity: HIGH · effort: M · `src/engine/internals.ts:117-120`

`performMove` notifies per move (`exec.ts:149`), so drawing 5 cards = ≥6
`structuredClone`s of all cards, zones, and the ever-growing log — O(game-length²)
total. `getState()` and the choice provider clone again (`engine.ts:531`,
`exec.ts:324`). Measured symptom: full-game Dominion playthrough tests take 45–72 s
each (~19 min of suite time).

*Suggested fix:* batch to one notify per settle (dirty flag); deliver the log
incrementally (append-only) or exclude it from the clone.

### E16. `findZoneOfCard` is an O(zones × cards) linear scan
**perf** · severity: MEDIUM · effort: S · `src/engine/internals.ts:147-153`

Hit per `cardOwner`/`cardZoneId` evaluation (`expr.ts:177-187`), per ability event
(`events.ts:90`), and per specific-card move (`exec.ts:443`). Maintain a
`cardId → zoneKey` index updated inside `performMove`.

### E17. The choice provider receives the full unredacted state
**design** · severity: LOW · effort: M · `src/engine/exec.ts:324`

Including opponents' hidden hands and face-down cards. Fine for hot-seat; a landmine
for AI/remote providers. Provide a visibility-filtered snapshot helper built on
`isCardVisibleTo`.

### E18. `report()` is a no-op when `onScriptError` isn't wired
**design** · severity: LOW · effort: S · `src/engine/internals.ts:113-115`

Every engine diagnostic silently disappears by default. Add a `console.warn` fallback.

### E19. `display.ts` casts a 3-field shim to `Core`
**design** · severity: LOW · effort: S · `src/engine/display.ts:17-24`

Any future Expr kind touching other `Core` fields will crash-into-null with zero
signal. Extract the minimal read-only interface `evalExpr` needs.

### E20. Rejected choice answers give the provider no feedback
**design** · severity: LOW · effort: S · `src/engine/exec.ts:321-330`

`askChoice` re-asks with an identical request; a remote/AI provider can't tell attempt
2 from attempt 1 or why it failed. Add attempt/reason fields to `ChoiceRequest`.

### E21. `deal` into full zones: doc says "skips", engine warns per card per round
**doc/bug** · severity: LOW · effort: S · `src/engine/exec.ts:118-127,513-526` vs `docs/engine-semantics.md:204`

Functionally a skip, but noisy and mislabeled.

### E22. Doc divergences in `docs/engine-semantics.md`
**doc** · severity: MEDIUM · effort: S

- Four shipped, tested behaviors are undocumented: `repeatWhile` (and its
  500-iteration cap, `exec.ts:560-575`), `discardTo` (`exec.ts:643-665`),
  forced-answer auto-resolution (`exec.ts:291-317`), and auto-pass of moveless
  windows (`engine.ts:287-297`).
- "Response actions offered ONLY while a window is open" is false today (E5).
- Doc names window fields `{ holderIdx, consecutivePasses }` (line 138); the shipped
  type is `{ holderId, passes }` (`types.ts:1195-1199`).
- Trigger/ability ordering across multiple cards on turn/phase events (zone-map
  insertion order, `events.ts:124-139`) is deterministic but unspecified; pin it —
  authors are already relying on drain order (see F8).

### E23. Engine test coverage gaps
**testing** · severity: MEDIUM · effort: M

No tests for: stacked triggers × phase machinery (E1/E2/E3 — exactly where the
verified bugs live); the lingering-window-after-cancel case (E4); two simultaneous
stack entries (LIFO across a response *stacked* action, window reopen at depth ≥2);
`STACK_CAP` overflow; `DRAIN_ROUNDS` with stacked cascades; `discardTo`'s actual
player-choice branch (`blocks.test.ts:25-37` covers keep-0/no-op only); `chooseCards`
with zero candidates; capacity × deal/draw refill; `cancelTopEffect` into a perPlayer
zone; `effectResolved` after a resolution that ends the phase.

---

## S. Shared contract, validation & storage (`src/shared/`, `src/storage/`)

### S1. Forward-version documents are silently deleted from storage
**bug** · severity: CRITICAL · effort: S · `src/storage/storage.ts:31,58,64-76`

`isStructurallySound` hard-rejects any `schemaVersion` other than 1|2, `loadGames`
filters unsound docs out, and the next `persistGames` writes the *filtered* list back.
A doc saved by a future build (v3) is not just unreadable on an older build — it is
permanently erased the first time the older build persists anything.

*Suggested fix:* preserve-not-parse — keep unknown-version blobs verbatim in the
stored array (or a sidecar key) and only hide them from the UI; and/or accept
`schemaVersion >= 1` structurally and let validation gate play.

### S2. `validate.ts` never validates `discardTo` blocks at all
**bug** · severity: HIGH · effort: S · `src/shared/validate.ts:514-596`

The `walkBlock` switch covers every `Block` kind except `discardTo` (`types.ts:1018`):
its `from`/`to` ZoneRefs, `who`, and `keep` expressions are never walked — a
`discardTo` pointing at a deleted zone passes validation and only fails at runtime.
`scanTags` (`validate.ts:73-87`) also misses the `'discard'` tag it emits at runtime
(`exec.ts:663`), producing false "nothing emits this tag" warnings. Root cause: no
exhaustiveness guard on the switches.

*Suggested fix:* add the `discardTo` case; add `default: assertNever(b)` to
`walkBlock`/`walkExpr`/`scanTags` so the next block kind can't be forgotten.

### S3. Duplicate ids inside def collections are never validated
**bug** · severity: MEDIUM · effort: S · `src/shared/validate.ts:10-21`

All ref checks build `Set`s, so two zones/actions/phases sharing an id validate clean
while every `find()` silently resolves to the first. Screen-element ids get a
duplicate check (`validate.ts:240-241`); def collections deserve the same.

### S4. `migratePhaseDots` skips the mobile variant
**bug** · severity: MEDIUM · effort: S · `src/shared/migrate.ts:229-237`

`migrateTabbedGroups` right below handles both variants (`migrate.ts:239-256`); the
phaseDots pass converts only `screenLayout.elements`. A legacy `phaseDots` in the
mobile tree reaches `ElementBody`, whose switch has no case for it — renders nothing,
silently. The recursion also only descends `group` children while children are legal
on every element kind (`types.ts:300`).

*Suggested fix:* run the pass over both trees with a generic child walk.

### S5. tableLayout→screenLayout migration silently drops zones with a dangling `groupId`
**bug** · severity: MEDIUM · effort: S · `src/shared/migrate.ts:88-91`

The leftover sweep skips anything with `groupId != null`; a board zone whose group was
deleted (validate only warns: `validate.ts:185-187`) disappears from the migrated
screen with no trace. Place group-orphaned zones as top-level elements.

### S6. `VariableDef.initial` is never type-checked against `type`
**bug** · severity: MEDIUM · effort: S · `src/shared/types.ts:641-649`

`{ type: 'number', initial: 'banana' }` validates clean; the static comparison checker
then reasons from the declared type while runtime holds a string.

### S7. `newGameDef` stamps `schemaVersion: 1` while `SCHEMA_VERSION` is 2
**bug** · severity: MEDIUM · effort: S · `src/shared/defaults.ts:28`

A freshly created in-memory def is v1 until a storage round-trip migrates it. Stamp
`SCHEMA_VERSION`.

### S8. `SeatRef` caps at `opp3` while `maxPlayers` is unbounded
**gap** · severity: MEDIUM · effort: S · `src/shared/types.ts:180`, `src/runner/layoutGeometry.ts:66-75`

Seats 5+ silently render nothing at the table. At minimum warn when
`meta.maxPlayers > 4` and a `screenLayout` exists.

### S9. `ChoiceAnswer` is stringly-typed for multi-select
**design** · severity: MEDIUM · effort: M · `src/shared/types.ts:1241-1254`

`'cards'` answers are a JSON array serialized into a string, decoded ad hoc
(`exec.ts:258`) and produced in two places. Widen `ChoiceAnswer` with `string[]`
(version-bump-worthy but far safer).

### S10. Contract fields nothing enforces or renders
**design** · severity: MEDIUM · effort: M · `src/shared/types.ts:239-245,560`

- `SlotDef.accepts` / `SlotDef.single` — enforced by neither validate nor the
  renderer. Dead contract.
- `ScreenElementBase.layout`/`slots` are typed on every element kind but honored only
  for `group`/`panelSwitcher` (`ScreenRenderer.tsx:422-439`); validate warns only for
  `zone.layout`.
- `panelSwitcher.selectorGroup` is never read by the runner and never cross-checked.

*Suggested fix:* enforce (validate + render) or narrow the types to where the features
exist.

### S11. Breakpoint documentation contradicts the code
**doc** · severity: LOW · effort: S · `src/shared/types.ts:588,612` vs `src/runner/ScreenRenderer.tsx:82`

Docs say the mobile variant applies "below 1024px"; the actual query is 720px.
Centralize the constant in `shared/` and fix the doc.

### S12. Miscellaneous validation gaps
**gap** · severity: LOW · effort: S–M

- Binding names are never validated (`validate.ts:671`) — `$crad` passes authoring
  and only reports at runtime. A per-context whitelist would catch typos.
- `motion.byTag` keys aren't checked against `emittedTags` — a typo'd tag is silently
  inert (`types.ts:585`).
- The "game can never finish" scan (`validate.ts:418-431`) walks `a.script` but not
  `a.announce` — an `endGame` living only in an announce script still warns.
- `cardField`/`bestCard`/`sumCards` referencing a fieldId no template declares
  silently NaNs out candidate scoring (evidence: `examples/interrupts.test.ts:217`);
  warn on unknown fieldIds and non-numeric field types.
- Unchecked: duplicate option ids in `ChoiceSpec 'option'`; `aspect <= 0`; negative
  `MotionSpec` numbers; element rects with zero/negative w/h.
- Choices from hidden zones rely on authors remembering `revealed: true` (kit-doc
  convention, F10) — a validator rule could enforce it.

### S13. Contract hygiene
**cleanup** · severity: LOW · effort: S–M

- Optional-field sprawl survives migration: `cardTypes`/`cardTags`/`filters` are
  seeded `[]` by migrate (`migrate.ts:259-266`) yet stay optional in `GameDef`,
  forcing `?? []` everywhere. A post-migrate type with the fields required would
  delete that noise.
- Null-vs-undefined conventions are mixed throughout `types.ts` (`capacity?: number |
  null` vs plain optionals); pick one.
- `uid` can collide under burst generation (counter wraps at 1296/ms,
  `defaults.ts:10-14`) — add a random suffix before bulk import/stamping features
  land.
- `phaseTrackGroup`'s first label rect goes negative at x=0
  (`screenTemplates.ts:89`).

---

## ED. Game editor (`src/editor/`)

### ED1. One misclick permanently destroys block scripts — no undo for def edits, autosave persists the loss in 400 ms
**bug** · severity: CRITICAL · effort: M · `src/editor/tabs/TableTab.tsx:229-231,653`, `src/editor/blocks/SentenceScript.tsx:234-243`, `src/editor/GameEditorPage.tsx:60`

The undo history covers only `screenLayout` plus compound canvas snapshots; the global
key handler explicitly ignores Ctrl+Z inside slide-over panels, and
`GraphCanvas`/`SentenceScript` have no history at all. Sentence view's ✕ on a
container row deletes the block and every nested step in one click; `ActionsTab.tsx:44`
admits "there is no undo for def edits." Deleting an `if` with a 30-block
Dominion-scale subtree is instant, confirm-free, and saved before the user can react.

*Suggested fix:* a per-script bounded undo stack inside `BlockScriptEditor` (the
`Block[]` tree is already immutable), or at minimum a ConfirmModal when a removed
block's lanes are non-empty (mirroring GraphCanvas's `exprWeight >= 2` pattern).
Longer term: one def-wide history (see D1 — the designer needs the same thing).

### ED2. Phase and variable deletion still has no confirm
**bug** · severity: HIGH · effort: S · `src/editor/tabs/SystemsTab.tsx:115-122,266-273`

The one residual from the site review's "five unguarded kinds": phases (including
their `onEnter` script and action whitelist) and variables delete instantly. Zones in
the same file get a ConfirmModal. Reuse the `countExprRefs` idiom from
`TypesTab.tsx:16-28`.

### ED3. Every def-affecting keystroke JSON-stringifies the whole GameDef and runs a full headless engine game
**perf** · severity: HIGH · effort: S · `src/editor/tabs/table/sampleState.ts:43-46`, `src/editor/tabs/table/ScreenCanvas.tsx:93-110`

`sampleSignature` stringifies everything except the layouts, so typing in the
game-name field mints a new signature per keystroke; the always-mounted canvas
(`GameEditorPage.tsx:284-289`) then cache-misses and runs `createEngine(def).start()`
per keypress. On the seeded Dominion (293 piles, MB-class JSON) that is a large
stringify plus a full deck-spawn per keystroke while typing in *any* panel.

*Suggested fix:* debounce the sample rebuild (~300 ms, like autosave); exclude
`meta.name`/`meta.description` from the signature; consider per-section hashing.

### ED4. Image upload embeds unbounded data URLs into the def
**bug** · severity: HIGH · effort: S · `src/editor/tabs/table/PropertiesPanel.tsx:2066-2078`

`FileReader.readAsDataURL` with no size check, no downscale, no `onerror`. One phone
photo can blow the localStorage quota (the save-error banner now surfaces it, but the
def also becomes un-exportable and ED3's stringify gets dramatically worse). Same
problem in the card designer (D3) — fix once, share it: canvas-downscale to a max
edge, reject past a threshold, show resulting size.

### ED5. Read-only mode doesn't disable the canvases
**bug** · severity: HIGH · effort: S · `src/editor/GameEditorPage.tsx:124,325`, `src/editor/tabs/TableTab.tsx:308-311`

`fieldset[disabled]` covers only the slide-over panels; `TableTab` renders outside
it. In a built-in example, drags visually snap back with zero feedback — and
`pushHistory()` ran before the no-op `onChange`, so the undo button lights up over
entries that revert nothing. The card designer's `TemplateCanvas` has the same hole
(`GameEditorPage.tsx:123-124` swallows the commit silently).

*Suggested fix:* thread `readOnly` into both canvases (suppress drags + history), and
skip history pushes when `onChange` is a no-op.

### ED6. Inspector steppers write no-op edits at their bounds
**bug** · severity: HIGH · effort: S · `src/editor/tabs/table/PropertiesPanel.tsx:2856-2898`

`Stepper`'s −/＋ are never disabled and `set()` calls `onChange` even when the clamped
value equals the current one — dirtying the def, triggering autosave, and polluting
undo history. The `ZoneAnatomy` knob explicitly guards this (`ScreenCanvas.tsx:2024-2033`);
the main Stepper doesn't. Early-return when `snapStep(v) === value`; disable at bounds.

### ED7. Selecting a selector button in the editor rewrites the player's persisted tab choice
**bug** · severity: MEDIUM · effort: S · `src/editor/tabs/table/PropertiesPanel.tsx:1609-1611`

Mere selection (canvas click, marquee) calls `writeSelection` on the same
`cardsmith.sel.<defId>.<group>` key the runner reads — editing changes which supply
tab a player sees at their next real game. Keep the live-preview override in editor
memory (`previewShownMap`'s `sel`-override path exists, `screenModel.ts:1278-1305`)
and persist only from explicit context-bar tab buttons.

### ED8. Cross-game clipboard paste silently creates broken bindings
**bug** · severity: MEDIUM · effort: S · `src/editor/tabs/TableTab.tsx:213-217,581-602`

The clipboard is module-scoped and survives navigating between games; `pasteClipboard`
never runs `missingDefRefs`, while `insertComponent` does and confirms
(`TableTab.tsx:510-530`). Run the same check + confirm on paste.

### ED9. "Custom path" shape is offered but is a dead end
**bug** · severity: MEDIUM · effort: S · `src/editor/tabs/table/PropertiesPanel.tsx:1777-1802`, `src/shared/types.ts:509-517`

The schema promises "edited on canvas via vertex handles" but no vertex editor exists
(CHANGES #9 tracks the pen tool). Picking it produces a shape with no geometry and no
way to give it one. Hide `'path'` from the picker until #9 lands.

### ED10. Schema capabilities with no editor surface at all
**gap** · severity: MEDIUM · effort: S–M

Engine/runner support these; a designer cannot reach them:

- `styleRules` — per-element conditional style patches (`types.ts:265-271`); only
  full `states` are editable (`PropertiesPanel.tsx:2363-2421`).
- `ScreenLayout.statusBar` `'pinned' | 'peek'` (`types.ts:614-619`) — absent from
  `ScreenProps`.
- `MotionSpec.byTag` per-move-tag flight overrides (`types.ts:580-585`) —
  "def-authored, not stepper-edited" (`screenModel.ts:674-677`).
- `ZoneDef.capacity` (`types.ts:666-671`) — no field in SystemsTab's zone editor; a
  Yu-Gi-Oh-style 5-slot zone cannot be authored (only the palette "Slot" hardcodes 1).
- `ElementState.style` is `LayoutStyle` only — a "my turn" state can't change
  typography.

Capacity and statusBar are near-free wins.

### ED11. Backdrop click cancels and discards in-progress builder-modal work
**bug** · severity: MEDIUM · effort: S · `src/editor/common/Modal.tsx:81`, `src/editor/blocks/ConditionBuilder.tsx:89-124`

A stray click outside a half-built 10-clause condition throws it away without
confirmation. The `dirty` flag already exists — confirm on backdrop close when dirty.

### ED12. Saved-component delete is one click, permanent, confirm-free
**bug** · severity: MEDIUM · effort: S · `src/editor/tabs/table/Palette.tsx:204-215`

The component library is device-global with no undo or trash. ConfirmModal or a
5-second undo snackbar.

### ED13. FiltersTab runs full whole-def validation synchronously on every keystroke
**perf** · severity: MEDIUM · effort: S · `src/editor/tabs/FiltersTab.tsx:27-34`

`validateGameDef(def)` in a `useMemo` keyed on `def` — the exact work
`GameEditorPage.tsx:132-137` deliberately defers ("far too heavy for every
keystroke"). It also matches issues by filter *name*, so two same-named filters
cross-attribute issues. Reuse the page's deferred issues.

### ED14. Live preview re-renders the entire runner per drag pointermove
**perf** · severity: MEDIUM · effort: S · `src/editor/tabs/table/ScreenCanvas.tsx:773,1390-1407`

`setLive` fires per pointermove and `PreviewStage`/`ScreenRenderer` are un-memoized,
so the full Dominion table re-renders per mouse move with identical props. Wrap
`PreviewStage` in `React.memo` (one line, high leverage); memoize
`indexElements(fullElements)` (`ScreenCanvas.tsx:304`).

### ED15. Reparenting is canvas-drag-only; canvas elements aren't keyboard-operable
**gap/a11y** · severity: MEDIUM · effort: M · `src/editor/tabs/table/screenModel.ts:364-376,394-420`, `src/editor/tabs/table/LayersPanel.tsx:76-81`, `src/editor/tabs/table/ScreenCanvas.tsx:1146-1148`

Layers drag can't move an element into/out of a container (drops gated to
same-sibling `seq`), and element divs get `role="button"` with no `tabIndex`/keydown —
the whole selection/move/resize model is pointer-only. Allow Layers drops onto a group
row; add "Move to…" in the inspector; `tabIndex={0}` + Enter-to-select connects
elements to the existing arrow-key nudge system.

### ED16. Compound undo entries snapshot whole def slices
**bug** · severity: MEDIUM · effort: M · `src/editor/tabs/TableTab.tsx:257-287`

Undoing a canvas-side "create zone" entry also silently reverts a later rename of an
unrelated zone in the same slice. Store minimal diffs (created ids to remove on undo).

### ED17. Monoliths and prop drilling
**code health** · severity: MEDIUM · effort: L · `src/editor/tabs/table/PropertiesPanel.tsx` (2,980 lines), `src/editor/tabs/table/ScreenCanvas.tsx` (2,324 lines)

PropertiesPanel holds ~30 components (screen props, 11 per-kind sections, deck
editor, gradient/shadow editors, states, modals, generic inputs), each receiving the
entire props object; ScreenCanvas mixes viewport gestures, drag machinery, marquee, 10
element bodies, anatomy panel, and toolbar behind 25 props. Split into
`sections/*.tsx` and `bodies/*.tsx` with a small inspector context.

### ED18. Resize is bottom-right-corner only
**gap** · severity: MEDIUM · effort: M · `src/editor/tabs/table/ScreenCanvas.tsx:753-762,1191-1197`

No edge handles, no Shift-to-preserve-aspect, no multi-resize. Growing an element
upward requires resize-then-reposition. (Same gap in the card designer's canvas.)

### ED19. Silent no-op child factories
**bug** · severity: LOW · effort: S · `src/editor/tabs/table/PropertiesPanel.tsx:891-895`

"Variable"/"Counter" child options are enabled with no variables defined and silently
do nothing; the palette's `hasVars` disable pattern is right there.

### ED20. Editor polish batch
**polish** · severity: LOW · effort: S each

- Move-tag inputs are free text with tooltip-only vocabulary
  (`NodeBody.tsx:108-125`, `RulesTab.tsx:383-393`) — a `datalist` over `MOVE_TAGS`
  prevents silent `"dicard"` typos.
- Inline `NewVariableModal` can't create booleans (`PropertiesPanel.tsx:2566-2627`)
  though SystemsTab can.
- Escape doesn't close the ⌨ shortcuts popover (`ScreenCanvas.tsx:1675-1723`).
- Issues modal opens the right panel but never scrolls/highlights the offending item
  (`GameEditorPage.tsx:399-406`).
- LayersPanel: `role="list"` with `role="button"` children, no filter box for large
  trees (`LayersPanel.tsx:187`).
- ColorPicker scrubs are pointer-only, no `role=slider`/arrow keys; the recents push
  uses a stale ref on unparseable finals (`ColorPicker.tsx:45-65,78,92-97`).
- GraphCanvas data-pin "connect" is actually a deep copy — nothing tells the user the
  wire duplicated the value (`GraphCanvas.tsx:176-181`).
- No Select All / no snap-off modifier (`ScreenCanvas.tsx:700-715,966-978`);
  Alt-to-bypass snapping would help dense layouts.
- `openPanel` calls `setWide` inside a `setPanel` updater — impure, double-fires
  under StrictMode (`GameEditorPage.tsx:74-80`).
- Dead code: `displayHex` (`ColorPicker.tsx:203-208`); `clearDesignerKeysForGame`'s
  docstring claims the store calls it — it doesn't (`components.ts:105-125` vs
  `store.ts:89-105`, hand-synced prefix lists).
- `Check` for "Show zone name" writes `showName: true` instead of pruning the default
  (`PropertiesPanel.tsx:761`).
- InfoTab doesn't cross-validate min ≤ max players inline (`InfoTab.tsx:38-55`).
- Image bodies/previews have no error state for broken URLs
  (`ScreenCanvas.tsx:1771-1784`).

---

## D. Card designer (`src/designer/`)

### D1. No undo/redo anywhere in the card designer, while every edit commits instantly and autosaves
**bug** · severity: CRITICAL · effort: M · `src/designer/TemplatesSection.tsx:74-82,126,159-178`, `src/editor/GameEditorPage.tsx:123-130`

Every designer mutation calls `onChange(def)` into the 400 ms-debounced autosave;
element deletion has no confirm either — delete-element → autosave = unrecoverable.
The table editor's history pattern (burst-coalesced snapshots, cap 100) fits here:
drag commits are already single-shot via `onCommitRect` (`TemplateCanvas.tsx:89-97`).
Long term, hoist a shared `useDefHistory(sliceKeys)` both editors use (see ED1).

### D2. Wholesale duplication with `src/editor` — two steppers, two color UIs, two drag canvases, and the designer's are all worse
**code health** · severity: HIGH · effort: M · `src/designer/controls.tsx:12-85`, `src/designer/TemplateCanvas.tsx:60-97`

The designer stepper commits per keystroke (typing "25" transiently commits 2) where
the editor's blur-commits with Enter/Escape (`PropertiesPanel.tsx:2857-2898`);
`ColorField` can't build the gradients `CardView` accepts (`CardView.tsx:127`) while
the editor has a gradient-capable `ColorPicker`; `TemplateCanvas` re-implements a
subset of `ScreenCanvas`'s drag without guides or snapping. Extract a
`src/components/controls/` package (Stepper, ColorRow+ColorPicker, Segmented) and a
shared `usePercentDrag` hook.

### D3. Default template binds its title to a custom "Name" field — every new card renders blank, and the modal shows two "Name" inputs
**bug** · severity: HIGH · effort: S · `src/shared/defaults.ts:76-99`, `src/designer/CardEditorModal.tsx:50-92`

The modal's top "Name" input edits `card.name` while the template renders the custom
field (initialized to `''`), so the face stays blank until the user discovers the
second, identically-labeled input. `cardPreview` deliberately exposes built-in `name`
(`designerUtils.ts:37-44`) but the default template never uses it. Bind the default
title element to `'name'` and drop the redundant field.

### D4. Image handling: raw base64 into a single shared localStorage key, no downscaling, no dedup
**bug** · severity: HIGH · effort: M · `src/designer/CardEditorModal.tsx:229-259`, `src/storage/storage.ts:8,64-76`

Upload commits `readAsDataURL` verbatim (the only guard is a passive chip past ~200 KB);
all games share one localStorage entry, so a few phone photos hard-cap the whole app;
duplicating a card/template copies the string again. Downscale on upload; add a
per-game asset table (`assets: Record<id, dataUrl>`) referenced by id; consider
IndexedDB for blobs. (Shared fix with ED4.)

### D5. A card can never change its template; deleting a template force-deletes its cards
**gap** · severity: HIGH · effort: S · `src/designer/CardEditorModal.tsx:47-49`, `src/designer/designerUtils.ts:213-223`

The missing-template advice is literally "recreate the card"; no `templateId` control
exists anywhere. Add a template select to the modal and offer "move N cards to
template X" in the delete-template confirm.

### D6. All designer state is lost on any panel/section switch
**bug** · severity: HIGH · effort: S · `src/editor/GameEditorPage.tsx:327-333`, `src/designer/CardsTab.tsx:46-48`

Opening any other rail section unmounts everything — selection, search, filter,
scroll, even an open card editor modal. Lift sticky UI state into a module store keyed
by game id (the table editor already does this for its clipboard), or keep panels
mounted with `display:none`.

### D7. Retyping a card field leaves stale element binds that silently mis-render; template binds are never validated
**bug** · severity: MEDIUM · effort: S · `src/designer/TemplateSettings.tsx:90-99`, `src/shared/validate.ts:604-624`

A text element bound to a now-`image` field renders the raw data-URL as text;
`validateGameDef` contains zero checks on `TemplateElement.bind` (no template-element
walk exists). On retype, unbind mismatched elements with a confirm (the `removeField`
pattern exists, `designerUtils.ts:247-262`); add validation warnings for
missing/mismatched binds.

### D8. Inspector steppers allow off-card geometry the canvas forbids
**bug** · severity: MEDIUM · effort: S · `src/designer/controls.tsx:12-24`, `src/designer/ElementInspector.tsx:19-22`, `src/designer/TemplateCanvas.tsx:73-85`

`Stepper` defaults `max=100` regardless of the other axis (X=90/W=80 is enterable);
canvas drags clamp to `100 - w`. The table editor's inspector already does this right
(`PropertiesPanel.tsx:434-437`). Also `x + w` can reach 101 via the resize min-clamp.

### D9. Changing a template's aspect silently distorts every element
**bug** · severity: MEDIUM · effort: S · `src/designer/TemplateSettings.tsx:38-55`, `src/designer/designerUtils.ts:103-137`

Circle/stat presets compute `h = w * aspect` at creation to be pixel-square; an aspect
change remaps every `h` percentage with no warning or compensation. Offer to rescale
element heights by `oldAspect/newAspect`.

### D10. `CardEditorModal` hand-rolls its dialog and loses every manner the shared `Modal` implements
**bug** · severity: MEDIUM · effort: S · `src/designer/CardEditorModal.tsx:36-41` vs `src/editor/common/Modal.tsx:26-75`

No Escape, no focus trap, no `aria-modal`, no focus return — and a text-selection drag
that ends on the backdrop closes the modal. The shared `Modal` (already imported in
the same file for the confirm) has all of it.

### D11. Card template schema is far behind what card faces need — and behind what screen elements already have
**gap** · severity: MEDIUM · effort: M–L · `src/components/CardView.tsx`, `src/shared/types.ts:785-837`

- Text overflow is hard clip only — no ellipsis, no shrink-to-fit, no vertical align
  (`CardView.tsx:157-169`); long rules text truncates mid-line.
- No `fontFamily`/`letterSpacing`/`lineHeight` on template text although `TextStyle`
  exists and screen text elements spread it (`types.ts:93-105,422-436`).
- No conditional visibility (`visible`/`states`/`styleRules` equivalents): an empty
  bound image renders a ghost placeholder on the table (`CardView.tsx:196-198`); an
  unbound stat renders a fully-styled empty chip.
- No icon element, no inline symbol substitution, and no way to render the card's
  type/tags — the whole Types tab data model cannot appear on a card face
  (`BindSelect` offers only fields + `name`, `ElementInspector.tsx:184-214`).
- No rotation/border/gradient-picker/opacity/shadow on template elements (all present
  in `LayoutStyle`).
- The card back is hardcoded (`CardView.tsx:53-74`) — not designable per template.

*Priority order:* overflow mode → vertical align → `typeLine` pseudo-bind →
hide-when-empty flags → designable card back.

### D12. No preview at realistic sizes or with real card data
**gap** · severity: MEDIUM · effort: S · `src/designer/TemplateCanvas.tsx:29-40`, `src/designer/designerUtils.ts:24-30`

Canvas is fixed ~320 px; sample data is synthetic (every number is `3`, every text is
the field's own name), so two-digit stats and long names are never exercised. Add a
size toggle (table ≈ 90 px / hand ≈ 160 px / full), a "sample card" picker fed by real
`CardDef`s, and a face-down toggle.

### D13. No bulk operations and no sub-game import/export
**gap** · severity: MEDIUM · effort: M · `src/designer/CardsSection.tsx`, `src/storage/storage.ts:78-86`

Only per-card duplicate/delete exists; no multi-select, no bulk tag/type/template
assignment, no CSV import, no per-template export/import between games.

### D14. `AbilitiesEditor` can't author `stacked`/`tagFilter` and hides four runtime bindings
**gap** · severity: HIGH · effort: S · `src/designer/AbilitiesEditor.tsx:14`, `src/shared/types.ts:766-775`, `src/engine/events.ts:42-44,89-96,113-146`

The engine honors both for abilities and `RulesTab` gives triggers the same controls
("via the stack" checkbox, move-tag filter, `RulesTab.tsx:227-228,384-391`); worse,
`validate.ts:126-131` emits ability-`tagFilter` warnings the UI gives no way to fix.
Enter/leave-zone abilities run with `$card/$fromZone/$toZone/$tag` bound but the
builders only offer `$self`/`$owner` — "when this enters play *from the discard*" is
expressible in the schema but not authorable. Abilities also can't be duplicated,
reordered (order is execution-relevant, `events.ts:109-117`), or copied between cards.

### D15. Designer perf and z-order/keyboard polish
**polish** · severity: LOW–MEDIUM · effort: S each

- No `React.memo`/`useMemo` anywhere in `src/designer/`; one keystroke in the card
  modal re-renders the whole card grid plus the always-mounted table canvas
  (`CardsSection.tsx:96-107`). Memoize `CardView` and `cardPreview`.
- "▲ Front"/"▼ Back" move one step despite reading as to-front/to-back
  (`TemplatesSection.tsx:155-170`); covered elements are selectable only via
  icon-only chips (three text elements = three identical "T"s). Replace with a
  compact layer list using the already-written `elementLabel()`.
- Zero keyboard support on the canvas: no arrow-nudge, no Delete, no Escape, hit
  areas not focusable, coordinate-only aria-labels (`TemplateCanvas.tsx:113-135`).
- The "Line" preset (h = 1.5%) is below the 2% minimum every other path enforces —
  one touch and it can never be thin again (`designerUtils.ts:113-115`).
- Drags snap to 0.5% while steppers accept 0.01 — a hand-tuned 33.33% shifts on first
  drag (`designerUtils.ts:13-17` vs `controls.tsx:24`).
- Static image elements are URL-only, unlike card image fields' upload flow
  (`ElementInspector.tsx:143-152`).
- `CardView` `<img>` has no `onError` fallback — broken URLs show the browser glyph
  mid-game (`CardView.tsx:199-207`).
- Stat elements can't display static text; unbound = permanently empty chip
  (`types.ts:799-807`).
- Dead code: `ELEMENT_KINDS`/`ELEMENT_ICON` exported, never imported
  (`designerUtils.ts:50-55`).
- Wireframe borders can't be toggled off to see the clean card; template tiles don't
  show card-use counts though `cardsUsingTemplate` exists.

---

## R. Runner (`src/runner/`)

### R1. Enter bypasses the authored `enabledWhen` gate
**bug** · severity: HIGH · effort: S · `src/runner/keyboard.tsx:306-332`

`firstEnabledButtonMove` checks visibility, selector gates, and collapse — never
`enabledWhen`. The renderer disables the same button and shows a "requires …" tag
(`ScreenRenderer.tsx:889-899`), yet Enter performs the engine-legal move anyway: the
authored rules layer is circumventable from the keyboard.

### R2. Slotted-container children without a `slotId` silently vanish — and can strand a legal move
**bug** · severity: HIGH · effort: S · `src/runner/ScreenRenderer.tsx:693`, `src/runner/layout.ts:294-312`

The renderer shows only children matching a slot, but `visibleButtonActionIds` counts
*all* children as visible — an un-slotted button renders nowhere yet its action is
excluded from the fallback action bar. Validation warns only when `slotId` names a
missing slot (`validate.ts:284-291`), not when it's absent. Warn in validate; make the
exclusion walk mirror slot routing.

### R3. Collapsed panels break the "always reachable" move invariant
**bug** · severity: HIGH · effort: S · `src/runner/layout.ts:281-285`, `src/runner/ScreenRenderer.tsx:382-395`, `src/runner/keyboard.tsx:526-531`

`visibleButtonActionIds` promises hidden buttons leave their move in the bar but never
checks collapse state, while the renderer mounts only the dock tab and Enter skips
collapsed subtrees. A collapsed panel holding the only legal move's button is
reachable only if the player thinks to expand it. Treat collapsed like
selector-hidden (subscribe the exclusion set to collapse toggles as it already does to
selector flips, `TableScreen.tsx:183-196`).

### R4. AI randomness is unseeded, contradicting the replay promise
**bug** · severity: MEDIUM · effort: S · `src/runner/session.ts:88-126,421`, `src/runner/SetupScreen.tsx:383`

Session AI uses `Math.random()` while SetupScreen advertises "Same seed, same shuffles
— handy for replays." Any game with an AI seat is not reproducible from its seed.
Derive an AI RNG from the game seed (separate stream from the engine RNG).

### R5. `groupPilesRemembered` mutates session memory during render
**bug** · severity: MEDIUM · effort: S · `src/runner/ZoneViews.tsx:349-359`, `src/runner/layoutGeometry.ts:591-617`

Under StrictMode/concurrent rendering a discarded render can permanently "remember"
pile identities from a state that never committed (ghost depleted placeholders). Move
the memory write into an effect.

### R6. `CardRectRegistry` is keyed by card id only
**bug** · severity: MEDIUM · effort: M · `src/runner/flip.tsx:133-140`

Two elements showing the same card fight over registration: FLIP flights measure
whichever registered last, and one element unmounting deregisters the card the other
still renders. Registry values as per-element sets, or validate-warn on overlapping
slices of one zone instance.

### R7. `ZoneBlock` remounts its entire body on every content change
**perf** · severity: MEDIUM · effort: S · `src/runner/ZoneViews.tsx:207,217-231,466`

The `.rn-pop` wrapper is keyed by `${count}:${topId}`, so any card entering/leaving
remounts every card in the zone — carousel scroll resets, FLIP refs churn,
ResizeObservers re-attach. Retrigger the pop via CSS animation, not a keyed remount.

### R8. No memoization on the hot path; full log rendered unvirtualized
**perf** · severity: MEDIUM · effort: M · `src/runner/TableScreen.tsx:351-359`, `src/runner/ScreenRenderer.tsx:146`, `src/runner/overlays.tsx:192-197`

`ctx` is rebuilt per state change and none of `ElementView`/`ZoneBlock`/`TableCard`
are memoized — every engine settle re-renders hundreds of `CardView`s on a Dominion
table, plus a full `selectorContext` tree walk per render. Memo `TableCard`/`ZoneBlock`
on (card, width, flags); cap/virtualize the log drawer. (Compounds with E15: fixing
notify batching *and* render memoization is multiplicative.)

### R9. Guest-side online play trusts the host's def blindly
**bug** · severity: MEDIUM · effort: S · `src/runner/net.ts:218-224`, `src/runner/PlayPage.tsx:214-226`

`joinGame` mounts `TableScreen` on the wire def with no `isStructurallySound`, no
`migrateGameDef`, no `validateGameDef` — render-time crashes from malformed layouts
hit the app error boundary instead of a friendly screen.

### R10. Runner hygiene batch
**polish** · severity: LOW · effort: S each

- `GameSession.dispose` never detaches the `net.onMessage`/`onClose` callbacks
  registered in the constructor (`session.ts:158-161`).
- `isRemote` parses seat ids as `Number(playerId.slice(1))` — the spectator id `''`
  maps through `NaN` by luck (`session.ts:261`); resolve via seat index.
- `Curtain` never focuses its confirm button — after the hotseat swap, focus falls to
  `<body>` (`overlays.tsx:11-22`); every other overlay does this correctly.
- Illegal-tap refusal is visual-only (`.rn-refuse` shake, `TableScreen.tsx:236-256`);
  add a `role=status` note for screen readers.
- Stale defensive shim: `moveTagOf` reads `state.moveTags` through an "optional
  shape" cast for a field that has existed since `types.ts:1216` (`flip.tsx:74-80`).

---

## F. Authoring friction — what the games prove (`src/examples/`, `src/forge/`)

The seeded Dominion (25+ expansion modules, ~150 documented rule deviations) is a
ranked engine backlog in disguise. These findings are the engine/schema features whose
absence the game code pays for repeatedly.

### F1. A `SEED_VERSION` bump silently destroys the keeper's edited Dominion; clones can never receive updates
**bug** · severity: CRITICAL · effort: M · `src/forge/seedDominion.ts:6-14,47-62`, `src/forge/ForgeApp.tsx:27,69-73`

`ensureDominionSeed` overwrites with a fresh build whenever the stamp is behind — no
backup, no merge, no notice — and runs at module import, so it fires on first load
after a deploy. The mechanism was "approved" once (CHANGES.md:183) and has since fired
~17 more times (SEED_VERSION is 27). The inverse hole: "Clone & edit" copies get a new
id and are never re-seeded — they fossilize at the cloned wave with no upgrade path.

*Suggested fix:* layer the def (generated base + stored edit overlay), or at minimum
auto-export a timestamped backup of the outgoing copy and surface a notice. For
clones, record the seed version cloned-from and offer a re-base.

### F2. Setup-screen semantics ride on block-shape sniffing; any editor touch silently breaks them
**bug** · severity: CRITICAL · effort: M · `src/forge/dominionGame.ts:828-850,2496-2527,2558-2568,2616-2634`

The kingdom picker pattern-matches five nested node kinds; Potion and Prosperity use a
*trivially-true `if`* (`iff(gte(num(1), num(1)), …)`) as a shape-marker; `pickKingdom`
regenerates the pile-watcher trigger wholesale, discarding manual edits. The visual
editor renders these as ordinary blocks ("if 1 ≥ 1 then move…") and its sentence view
actively invites the "simplification" that would destroy the picker.

*Suggested fix:* a first-class annotation (`Block.marker?: string`, or a declarative
`def.setupOptions` section the engine expands at start). Transforms then read/write
markers; the editor renders them as locked, labeled pills.

### F3. Shared central actions can't be extended by modules — the single largest deviation producer
**gap** · severity: HIGH · effort: M–L · `src/forge/dominion/prosperity2eB.ts:15-22`, `adventuresEvents.ts:21-25`, `adventuresTokens.ts:27-35`, `nocturneBoons.ts:94-96`

Repeated across ≥6 modules: per-card dynamic costs (Peddler, Fisherman, Quarry…) ship
at printed price because COST is a static field read by the central buy action;
per-player discounts (Ferry) are inexpressible; per-event legality can't attach to the
shared buy-event action; "can't buy Actions" (Deluded) is announced, not enforced.

*Suggested fix:* (1) declarative **cost modifiers** (scope: global / per-player /
per-pile / per-card expr) folded in by the buy action; (2) **legality contributions**
— modules register extra AND-ed conditions on an existing action. Same hook as the
CHANGES wishlist's "guard rules (before timing)."

### F4. Per-card bookkeeping state has no home
**gap** · severity: HIGH · effort: M · 97 `scope: 'perPlayer'` declarations across `src/forge/dominion/*.ts`, `src/forge/dominion/kit.ts:179-180`

Nearly all are hidden card-memory flags/counters; strings can't ride the numeric
scratch so each name-remembering card declares its own var; per-turn lifetimes are
manual (`buildCleanupResets` implemented in 18 module files); nested triggers force
dedicated vars against clobbering (`hinterlands2eB.ts:594`).

*Suggested fix:* script-local `let` bindings, ad-hoc per-card marks (set/clear/test
without a VariableDef), and a declared lifetime (`resetAt: 'cleanup' | 'turnEnd'`)
enforced by the engine.

### F5. Known-missing engine primitives, each with a long tail of excluded cards
**gap** · severity: HIGH · effort: per-item · roadmap at `CHANGES.md:136-146`

Extra turns (Possession, Outpost, Mission, Fleet); split/gathering/mixed piles (blocks
all of Empires, Dark Ages Ruins/Knights/Shelters); per-pile token surfaces (Tax);
card morphing (Inheritance); deck-position addressing (Stash); **no reveal event**
(Patron dropped, Star Chart excluded — no shuffle event to hook); **no effect
interception/substitution** (Way of the Chameleon, Snowy Village); no ordered
put-back ("in any order" is always fixed-order); one-primary-type-per-card (the most
repeated deviation of all, ~10 module registers); setup set-aside proxies (Way of the
Mouse, Young Witch's Bane, Prince); mid-game card creation (tokens/Prizes — spawning
happens only at `start()`, `spawn.ts:99-115`).

*Cheap wins to pull forward:* a `cardRevealed` tagged event (the reveal sites already
exist); the order-list choice surface (already on the Tablewright wishlist,
CHANGES.md:38); `typeId → typeIds` multi-type support.

### F6. The flagship def is not authorable — or safely round-trippable — outside code
**gap** · severity: HIGH · effort: L · `src/forge/dominionGame.ts:1572-2460`, `src/forge/dominion/kit.ts:159-165`

`buildDominionDef` is ~900 lines of imperative surgery on a cloned example def;
critical knowledge lives in code-side tables keyed by card *name* (`TYPE_LINE`,
`EXPANSION_OF`, `LANDSCAPE_SPECS`) — rename a card in the editor and it silently
drops out of the picker, then `pickKingdom` throws at setup. Module wiring is by
string-prefix convention (`dom_action_buy_project_<slug>`); ~150 deviations live only
in TS comments; the table skin is keyed to the hardcoded game id (`ForgeApp.tsx:77`)
so clones lose the entire dress, and it reaches into runner internals
(`.rn-sl-shapelabel`).

*Suggested fix:* move per-card metadata (expansion, kind line, landscape kind,
deviation notes) into CardDef fields; couple by id, not name; make the skin a
def-referenced asset.

### F7. ~1,000 lines of hand-computed screen-layout geometry, duplicated per variant
**gap** · severity: MEDIUM · effort: L · `src/forge/dominionGame.ts:906-1095,1159-1516,2404-2456`

Magic-number rects (`x: 83.6`), a compile-time `NIGHT_ACTIVE` constant branching
element existence, the entire mobile variant rebuilt from scratch, and a keyboard
hint hidden via skin CSS reaching into a runner class because the def language can't
see device capabilities. CHANGES.md:15 confirms the desktop supply still hasn't
migrated to the FlowLayout system.

*Suggested fix:* finish the #8/#10 layout migration; add a device/capability display
expression (`hasKeyboard`, pointer type); make parameterized generators (like
`phaseTrackGroup`) storable in the def rather than frozen output.

### F8. Deferred trigger drain produces documented timing deviations with no ordering control
**gap** · severity: MEDIUM · effort: M · `src/forge/dominion/menagerieWays.ts:44-50`, `adventuresTokens.ts:47-53`

Frog's topdeck lands after the cleanup redraw because triggers drain only
post-script; watcher-vs-onPlay relative order "is an engine detail." Add a
priority/ordering key for same-event handlers and/or an immediate sub-drain option —
or at minimum pin the current ordering in engine-semantics.md. (Related: the engine's
inline-refill special case in `draw` exists because triggers can't run mid-script — a
general `drainNow` checkpoint block would prevent the next special case, evidence
`src/examples/dominion.ts:9-11`.)

### F9. Choice sheets can't show a card face, so private information leaks to the public log
**gap** · severity: MEDIUM · effort: M · `src/forge/dominion/guilds1e.ts:42,546`, `base2e.ts:267-269`

Library-class effects announce the looked-at card to the *public* log because the
yes/no sheet can't render a card face. Allow option/yesNo ChoiceRequests to carry a
`cardId` rendered privately to the chooser; add viewer-scoped log lines.

### F10. Test-harness gaps
**testing** · severity: MEDIUM · effort: M · `src/examples/determinism.test.ts:11-21`, `src/examples/testHarness.ts:30-52`

Determinism is pinned for only 2 of 7 examples (War, Clash) and never for
`buildDominionDef()`; `randomChoiceProvider` always picks — optional-decline paths are
never randomly exercised; no mid-game save/load round-trip test; the lockstep
`stateHash` has no two-engine replay test.

### F11. Engine capability requests already evidenced by the examples
**gap** · severity: LOW–MEDIUM · effort: S each

- `triggerAbilities` can't carry extra bindings — Way scripts recover "the played
  card" via `topCard(INPLAY)`, a documented approximation
  (`landscape-engine-design.md:56-57`).
- No end-condition timing control — Dominion reintroduces a hidden `GAME_OVER`
  pending var raised by a turnEnd trigger (`dominionGame.ts:2013-2028`); a `checkAt:
  'settle' | 'turnEnd'` field on `EndConditionDef` deletes the idiom.
- Stack entries expose only `sourceCardId` — YGO drives all trap timing off a global
  `PENDING` string set at every announce (`ygo.ts:7-9`); expose the top entry's
  label/actionId.
- No round number — `dominionGame.ts:1136-1147` computes `floor((turnNumber+1)/2)` by
  hand.
- No "who played this card" for shared zones — War and Hearts both stamp a
  `PLAYED_BY` perCard var on every play (`war.ts:53,90`, `hearts.ts:25,47,95`).
- No flip event; abilities can't hook `varChanged`/`zoneEmptied`/`effectResolved`
  (`events.ts:150`) — YGO models face-down state with an `IS_SET` var instead of
  facing.
- Per-phase action whitelists make every new action a multi-site edit
  (`CHANGES.md:167`; the kit's id-prefix convention is a workaround) — let actions
  declare their own phase availability.
- Two diverging DSL sugar layers (`dsl.ts` vs the forge kit,
  `dominionGame.ts:171-218`), and the examples still hand-roll what schema-v2 solved
  (inline reshuffle, edge-triggered double triggers in `crazyEights.ts:135-149`);
  `anyOf`/`allOf` fold to nested binary nodes and `neg` is `sub(0,x)` — the graph
  editor shows authors deep binary trees for flat concepts. One shared authoring
  library; n-ary and/or and unary minus in the Expr schema; migrate the examples
  (they are the showcase).
- The forge def is hard-wired two-player throughout (~40 modules assume one
  opponent) while the *example* Dominion supports 2–4 — an audit cost to carry
  consciously until >2P online lands (CHANGES.md:157).

---

## Deferred-work ledger (already known, still open)

From `CHANGES.md` (Open sections) and `docs/`, deduplicated against the findings
above: canvas-native section editing (#14) · pen tool (#9, see ED9) · flow-container
drag-reorder + desktop supply migration (#8/#10, see F7) · broader block library
(#13) · deeper scripting↔UI integration (#12: announce-banner control, custom card
UI, button→script bindings) · new piles at launch + per-pile options (#2) · card tray
/ dice / token elements (Deckhand) · guard rules, scenes/overlays, hold-to-inspect,
toggle/slider/order-list elements (Tablewright) · hall matchmaking is still theater;
online rematch handshake; reconnection via move-log replay; >2 players
(CHANGES.md:153-157) · universal mats dock for Island/Native Village/Church
(CHANGES.md:99) · landscape engine: Traits (per-pile attachment) and Prophecies
(sun-token countdown, "likely easy") remain unimplemented
(`landscape-engine-design.md:39-41`). All 59 findings of the 2026-07-12 site review
are recorded fixed and spot-checks agree — except the phase/variable confirm residue
(ED2).

---

## What's already solid

Worth saying plainly, because the fix list above is long: the foundations are good.

- **Engine determinism discipline is excellent** — seeded mulberry32 with forked RNG
  for legality/display, deterministic iteration everywhere it matters, byte-identical
  replay test. Error containment (StopScript/budget unwinding, drain caps, stalemate
  detector) means the engine genuinely never throws out of `runScript`. The verified
  bugs live in the *seams* (stack × phase machine), not the core interpreter.
- **The editor's pure-model layer** (`screenModel`, `graphModel`, `conditionModel`,
  `components`, `gradient`) is DOM-free, immutable, and heavily tested (~2,800 lines
  of tests) with real edge-case care. The block/expression registries are
  compile-time exhaustive over the schema unions, so new engine kinds can't silently
  miss editor metadata. Graph, sentence, and condition views are lossless projections
  of one `Block[]` tree.
- **WYSIWYG claims mostly hold** — geometry is shared with the runner
  (`layoutGeometry`), the live preview mounts the real `ScreenRenderer`, and
  `previewShownMap` matches runner selector precedence.
- **The designer's `designerUtils` referential integrity is genuinely good** —
  template deletion cascades to cards and deck entries, field removal unbinds
  elements and scrubs values, duplication remaps ids. One shared `CardView` gives a
  real WYSIWYG guarantee across designer, grid, and table.
- **Validation depth where it exists is above par** — cross-variant selector
  diagnostics, filter-cycle detection with named chains, emitted-tag typo detection,
  static type comparison warnings.
- **Runner accessibility groundwork is strong** — focus traps and returns on every
  sheet/drawer, an always-mounted live region, the hotseat curtain as render
  replacement so hidden hands never enter the a11y tree, reduced-motion honored
  everywhere.
- **The lockstep online design is careful** — ask-time hash checkpoints,
  first-fault-wins freezing, generation-stamped cancellation.
- **The Dominion corpus itself** — 25+ expansion modules with per-module deviation
  registers and invariant-parity playthrough tests — is an asset most engines never
  get: a built-in, brutally honest conformance suite.
