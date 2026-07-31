/**
 * ScreenCanvas — the screen builder's stage: ONE zoomable/pannable surface
 * that IS the player's whole game screen (no seat strip). Gestures (ported
 * from the proven v3 canvas):
 *   - drag an element to move (1% snap + smart alignment guides), the
 *     bottom-right handle resizes; dragging a multi-selection moves it as one
 *   - plain left-drag on empty felt = MARQUEE select (intersecting top-level
 *     elements of the scope; shift adds to the selection); space-drag,
 *     middle-drag, wheel and one-finger touch drag pan; pinch & ctrl-wheel
 *     zoom (25-200%), toolbar − / % / + / Fit / ⛶ and the ASPECT preset;
 *     the viewport refits itself on window resize/rotation until the author
 *     pans or zooms by hand
 *   - drop targets resolve to the DEEPEST group under the pointer (hover
 *     highlight); dropping joins, dragging out leaves — groups nest
 *   - shift-click toggles multi-select; clicking empty felt clears it; the ⌨
 *     toolbar button opens the shortcuts/gestures cheat sheet
 *   - double-click/double-tap an element = FOCUS MODE: the element becomes
 *     the whole surface (its chrome as the backdrop) and its CHILDREN are
 *     edited with 1%-of-its-box snapping — super fine detail. A breadcrumb
 *     above the canvas walks back out (Screen › … ; Esc pops one level).
 *     Focus ISOLATES rather than zooms: the live preview renders the focused
 *     element alone (hoisted to its absolute rect), so nothing that merely
 *     overlaps its box bleeds in, and its own visible/showForSelector gates
 *     are ignored so hidden or unselected-tab elements are still editable.
 *
 * Elements preview representatively: zone slot grids honor the REAL layout
 * kind + cardScale/padding/gap/rows/columns (same geometry helpers as the
 * runner via screenModel → layoutGeometry), text/varText/button render with
 * sample values, shapes/lines draw their real chrome (circle/diamond/pill,
 * orient/thickness/dash/arrows), and ƒx-conditional elements dim to 40% with
 * a chip — never invisible in the editor. Elements with reactive STATES show
 * their base appearance plus a ⚡ chip; `statePreview` (editor-only, set from
 * the Properties panel) renders one state's merged style+rect instead.
 *
 * LIVE PREVIEW (toolbar toggle, default ON, remembered for the session in
 * memory only): a headless sample game (sampleState.ts — 2 seats, seed 7)
 * lets the canvas resolve each element EXACTLY like the runner, viewer =
 * sample seat p0: `visible` expressions hide elements (a selected-but-hidden
 * element paints as a dashed ghost outline so Layers picks stay editable),
 * states pick the live rect/style, zone counts/piles read the real sample
 * cards, and varText/text parts interpolate real values. Collapsibles render
 * as their collapsed dock tab with an expand-for-editing toggle while
 * selected (canvas-local). Preview OFF — or a sample the setup fails to
 * build (toggle disabled + notice chip) — is exactly the classic
 * show-everything behavior. `showForSelector` is NOT resolved here yet: the
 * wave-3 selector work composes its gating into the same visibility path.
 */
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import type { FlowLayout, GameDef, GameState, Id, LayoutStyle, ScreenElement, ScreenLayout, ZonePartKey } from '../../../shared/types';
import { exprToText } from '../../blocks/exprToText';
import {
  formatVarValue, readSelection, renderTextParts, selectionVersion, subscribeSelection,
  varTextValue, writeSelection,
} from '../../../runner/layout';
import { elementCollapsed } from '../../../runner/keyboard';
import {
  activeScreenVariant, resolveElementAppearance, type ActiveScreen,
} from '../../../runner/layoutGeometry';
import {
  DEFAULT_PREVIEW_CONTEXT, SAMPLE_VIEWER_ID, buildSampleState, deriveContextState,
  sampleSignature, type PreviewContext,
} from './sampleState';
import { PreviewStage } from './PreviewStage';
import { ZONE_PARTS, getPartStyle, type ZonePartSel } from './zoneParts';
import {
  ASPECT_VALUES, GROUP_MIN, MIN_H, MIN_W, PHONE_ASPECT, absToGroupRel, applyElementState,
  aspectPresetOf, boundingRect, deepestGroupAt, fanMarginPx, fitCount, groupRelToAbs,
  indexElements, layoutStyleCss, pathToEl, pctToPx, previewShownMap, pruneNested,
  resolveDropParent, selectorButtonOptions, selectorHiddenIds, variantElements, withDescendants,
  zonePreview, zoneSampleCount,
  type AspectPreset, type PlainRect, type VariantKey, type ZonePreview,
} from './screenModel';
import {
  flowChildCss, flowLayoutCss, shapeBorderRadius, shapeClipPath, slotRect,
} from '../../../runner/layoutGeometry';

/** Logical stage width in px at zoom 1. Rects are % of the screen. */
export const SCREEN_W = 1000;
const ROOT_RECT: PlainRect = { x: 0, y: 0, w: 100, h: 100 };
const NO_ELEMENTS: ScreenElement[] = [];

/** Double-tap window for entering focus mode (ms between taps on one element). */
const DOUBLE_TAP_MS = 400;

/** Session memory for the "👁 Hidden" ghost toggle (survives tab switches). */
let showHiddenMemory = false;

const MIN_ZOOM = 0.25;
const MAX_ZOOM = 2;
const ZOOM_STEP = 1.25;
const clampZoom = (z: number) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z));

/**
 * The def's sample snapshot for the live preview: undefined while (briefly)
 * building, null when the setup failed (preview unavailable). Memoized per
 * def identity inside buildSampleState, so redraws are free.
 */
function useSampleState(def: GameDef): GameState | null | undefined {
  const [snap, setSnap] = useState<{ sig: string; state: GameState | null } | null>(null);
  const sig = useMemo(() => sampleSignature(def), [def]);
  useEffect(() => {
    let alive = true;
    void buildSampleState(def).then((state) => {
      if (alive) setSnap({ sig, state });
    });
    return () => {
      alive = false;
    };
  }, [def, sig]);
  // Keep the LAST resolved sample visible while a rebuild is pending — never
  // blank to the grey tt-* fallback mid-drop. `undefined` only before the very
  // first sample resolves; a screen-layout-only edit keeps the same signature,
  // so the cached sample resolves to the same object and nothing flickers.
  return snap === null ? undefined : snap.state;
}

/** Alignment-guide snap distance, % of the screen. */
const ALIGN_EPS = 0.7;

interface ViewState { x: number; y: number; z: number }
interface Guide { axis: 'v' | 'h'; pos: number }

interface DragState {
  mode: 'move' | 'resize';
  /** Pruned set being dragged (move) or the single resized id. */
  ids: Id[];
  primary: Id;
  startX: number;
  startY: number;
  /** px per screen-% at drag start. */
  scaleX: number;
  scaleY: number;
  /** Screen surface client origin at drag start (pointer -> screen %). */
  originX: number;
  originY: number;
  origs: { id: Id; abs: PlainRect }[];
  bbox: PlainRect;
  /** ids + their descendants (excluded from snap targets / drop targets). */
  exclude: Set<Id>;
  /** Single move drags may change parents on drop. */
  reparentable: boolean;
  origParentId: Id | null;
  /** The DEEPEST element under the pointer (the drilled selection may be an
   *  ancestor of it) — double-click descends one level toward this leaf. */
  leafId: Id;
  /** Tap on an already-multi-selected element collapses to it on release. */
  tapCollapse: boolean;
  /** Double-tap disambiguation: touch zooms-to-fit, mouse enters focus mode. */
  pointerType: string;
  moved: boolean;
}

interface LiveState {
  mode: 'move' | 'resize';
  ids: Id[];
  rects: Record<Id, PlainRect>;
  hoverGroupId: Id | null;
  guides: Guide[];
}

export interface DragCommit {
  rects: { id: Id; abs: PlainRect }[];
  /** Resolved drop parent for a single moved element (null = the screen); undefined = keep parent. */
  targetGroupId?: Id | null;
}

export interface ScreenCanvasProps {
  def: GameDef;
  layout: ScreenLayout;
  /** Which layout variant the stage shows/edits. */
  variant: VariantKey;
  /** Whether layout.mobile exists (the toolbar toggle offers "+ Mobile"). */
  mobileExists: boolean;
  onVariant: (v: VariantKey) => void;
  sel: Id[];
  onSelect: (ids: Id[]) => void;
  onToggleSelect: (id: Id) => void;
  onCommitDrag: (commit: DragCommit) => void;
  /** Patch one element in place (rotation handle, direct-manipulation edits). */
  onPatchEl: (id: Id, fn: (el: ScreenElement) => ScreenElement) => void;
  onAspect: (preset: AspectPreset) => void;
  fullscreen: boolean;
  onToggleFullscreen: () => void;
  /** Editor-only: render this element with one state's merged style+rect. */
  statePreview?: { id: Id; stateId: Id } | null;
  /** FOCUS MODE: id chain root → focused element ([] = whole screen). */
  focusPath: Id[];
  /** Breadcrumb jumps / double-click descend / ✕ Exit focus. */
  onFocusPath: (path: Id[]) => void;
  /** Focused zone: the anatomy panel's selected card-chrome part. */
  partSel?: ZonePartSel | null;
  /** Click a part in the anatomy panel (null = clear). */
  onPartSel?: (p: ZonePartSel | null) => void;
  /** Anatomy footer — the card face itself is designed in the Cards panel. */
  onEditCardTemplate?: (zoneElId: Id) => void;
  onUndo: () => void;
  onRedo: () => void;
  canUndo: boolean;
  canRedo: boolean;
}

export function ScreenCanvas({
  def, layout, variant, mobileExists, onVariant, sel, onSelect, onToggleSelect, onCommitDrag,
  onPatchEl, onAspect, fullscreen, onToggleFullscreen, statePreview = null, focusPath, onFocusPath,
  partSel = null, onPartSel, onEditCardTemplate, onUndo, onRedo, canUndo, canRedo,
}: ScreenCanvasProps) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const screenRef = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<ViewState>({ x: 12, y: 12, z: 0.5 });

  // ONE top bar (mockup-style): the canvas tools portal into the editor
  // topbar's slot. Fullscreen covers the topbar, so tools render inline then.
  const [toolsSlot, setToolsSlot] = useState<HTMLElement | null>(null);
  useEffect(() => {
    setToolsSlot(document.getElementById('ed-tools-slot'));
  }, []);
  const toolsInTopbar = toolsSlot !== null && !fullscreen;

  // ⌨ shortcuts/gestures cheat sheet (docked over the canvas, top-right).
  const [showKeys, setShowKeys] = useState(false);

  // ----- live preview (headless sample game) ---------------------------------
  // The canvas ALWAYS renders the real game (one WYSIWYG view = the game screen);
  // the schematic tt-* bodies are only a fallback when the sample can't build.
  const sample = useSampleState(def);
  // Collapsibles temporarily expanded FOR EDITING despite preview (canvas-local).
  const [pvExpanded, setPvExpanded] = useState<ReadonlySet<Id>>(new Set());
  // Which board STATE the canvas previews (whose turn, which phase) — a design-
  // time context so authors can see/design each state (see deriveContextState).
  const [previewCtx, setPreviewCtx] = useState<PreviewContext>(DEFAULT_PREVIEW_CONTEXT);
  const pvState = useMemo(() => deriveContextState(sample, previewCtx), [sample, previewCtx]);
  // "👁 Hidden": ghost every element the previewed board state hides (empty
  // occupied-only strips, off-state chrome) so it stays findable/selectable
  // without hunting through Layers. Session-remembered, default off.
  const [showHidden, setShowHidden] = useState(() => showHiddenMemory);
  const toggleShowHidden = () => setShowHidden((v) => {
    showHiddenMemory = !v;
    return !v;
  });
  // The context bar's tab buttons switch the shared selector store; re-render so
  // the overlay's shown-set tracks the same active tab as the real render.
  const selVersion = useSyncExternalStore(subscribeSelection, selectionVersion, selectionVersion);

  const isMobile = variant === 'mobile';
  const preset = aspectPresetOf(layout);
  const aspect = ASPECT_VALUES[preset] ?? 16 / 9;
  /** Phone viewport height at SCREEN_W (the 9:19.5 frame). */
  const frameH = Math.round(SCREEN_W / PHONE_ASPECT);
  // Mobile: the page is the variant's aspect (scroll pages run taller than
  // the frame); no aspect = exactly one phone screen.
  const pageH = isMobile
    ? Math.round(SCREEN_W / (layout.mobile?.aspect ?? PHONE_ASPECT))
    : Math.round(SCREEN_W / aspect);
  const background = isMobile ? layout.mobile?.background : layout.background;

  const fullElements = variantElements(layout, variant);
  // Selector groups (Treasury/Victory/Kingdom …) surfaced in the context bar so
  // authors can flip the previewed tab without hunting for it on the canvas.
  const selectorGroups = useMemo(() => {
    const byGroup = new Map<string, { id: Id; label: string }[]>();
    for (const o of selectorButtonOptions(fullElements)) {
      const list = byGroup.get(o.group) ?? [];
      list.push({ id: o.id, label: o.label });
      byGroup.set(o.group, list);
    }
    return [...byGroup.entries()].map(([group, buttons]) => ({ group, buttons }));
  }, [fullElements]);

  // ----- focus mode: resolve the path; the surface becomes the focused element ---
  const focusTrail: ScreenElement[] = [];
  {
    let level = fullElements;
    for (const id of focusPath) {
      const hit = level.find((e) => e.id === id);
      if (!hit) break;
      focusTrail.push(hit);
      level = hit.children ?? [];
    }
  }
  const focusEl = focusTrail.length > 0 && focusTrail.length === focusPath.length
    ? focusTrail[focusTrail.length - 1]
    : null;

  // The editing tree: the focused element's children, or the whole variant.
  const elements = focusEl ? focusEl.children ?? NO_ELEMENTS : fullElements;

  // ----- real-render preview layer (the runner's ScreenRenderer) -------------
  // With the live preview ON and NOT in focus mode, the runner's own
  // ScreenRenderer paints behind the editor overlay (PreviewStage). The
  // overlay's element bodies then render EMPTY so the true render shows
  // through; only selection outlines, handles, ghosts and guides remain.
  // Focus mode keeps the representative tt-* bodies (the ScreenRenderer draws
  // the whole screen, not one element's magnified interior).
  const previewMode = pvState !== null;
  // The active variant tree for the ScreenRenderer, matching what the canvas
  // edits (desktop vs mobile) — never ScreenRenderer's own media query.
  const activeScreen = useMemo(
    () => activeScreenVariant(layout, variant === 'mobile'),
    [layout, variant],
  );

  // Surface dims. Focused: the stage takes the element's real on-screen
  // aspect, and `unitW` rescales %-of-screen-width units (fontSize, card
  // scale, padding) so previews keep their true relative size, magnified.
  let screenH = pageH;
  let unitW = SCREEN_W;
  let focusAbs: PlainRect | null = null;
  if (focusEl) {
    focusAbs = indexElements(fullElements).get(focusEl.id)?.abs ?? null;
    if (focusAbs) {
      const pxW = Math.max(1, (focusAbs.w / 100) * SCREEN_W);
      const pxH = Math.max(1, (focusAbs.h / 100) * pageH);
      screenH = Math.round(SCREEN_W * (pxH / pxW));
      unitW = SCREEN_W * (100 / Math.max(0.01, focusAbs.w));
    }
  }
  // Focus mode + live preview: the real ScreenRenderer paints a screen sized so
  // the focused element's sub-rect exactly fills the focus frame (the
  // .tt-screen is the element). unitW is the full screen's width in this space;
  // fullH its height; the negative offsets slide the element's corner to the
  // frame origin. The child overlay boxes (% of the frame) then land on the
  // real children, so the detailed view shows the exact in-game components.
  const focusPvFull = focusEl && focusAbs
    ? {
        w: unitW,
        h: (screenH * 100) / Math.max(0.01, focusAbs.h),
        left: -(focusAbs.x / 100) * unitW,
        top: -(focusAbs.y / 100) * ((screenH * 100) / Math.max(0.01, focusAbs.h)),
      }
    : null;
  // ...and that screen holds the focused element ALONE, hoisted to its absolute
  // rect (its children stay relative to it, so the magnified interior is
  // untouched). Focus is an editor for ONE element, not a zoom: neighbours and
  // ancestor chrome that merely overlap its box no longer bleed into the frame.
  // Its own gates are stripped too — a conditionally-hidden element, or one
  // behind an unselected selector, still renders while you are editing it,
  // which is what made focus look broken on those elements before.
  const fx = focusAbs?.x ?? 0, fy = focusAbs?.y ?? 0;
  const fw = focusAbs?.w ?? 0, fh = focusAbs?.h ?? 0;
  const focusScreen = useMemo<ActiveScreen | null>(() => {
    if (!focusEl) return null;
    const solo: ScreenElement = {
      ...focusEl,
      rect: { x: fx, y: fy, w: fw, h: fh },
      visible: null,
      showForSelector: undefined,
      collapsible: null,
    };
    return { ...activeScreen, elements: [solo] };
  }, [activeScreen, focusEl, fx, fy, fw, fh]);
  const scrollPage = !focusEl && isMobile && layout.mobile?.scroll === true && screenH > frameH + 1;

  const index = useMemo(() => indexElements(elements), [elements]);
  const selSet = useMemo(() => new Set(sel), [sel]);

  // ----- drill-in selection (#3, Figma-style) --------------------------------
  // Single click selects the TOP-LEVEL element under the pointer; double-click
  // steps one level INTO the clicked container (the "entered" context), after
  // which single clicks pick siblings at that depth. Clicking outside the
  // entered subtree pops back to top-level. Ctrl/Cmd-click deep-selects the
  // leaf directly.
  const enteredRef = useRef<Id | null>(null);

  /** Ancestor chain of `id` in the current editing tree: [topLevel, …, id]. */
  const ancestorChain = (id: Id): Id[] => {
    const chain: Id[] = [];
    let cur: Id | null = id;
    while (cur !== null) {
      chain.unshift(cur);
      cur = index.get(cur)?.parentId ?? null;
    }
    return chain;
  };

  /** The element a plain click on `leafId` should select (see above). */
  const drillTarget = (leafId: Id, deep: boolean): Id => {
    if (deep) return leafId;
    const chain = ancestorChain(leafId);
    // Clicking inside something already selected keeps it (drag moves it).
    for (let i = chain.length - 1; i >= 0; i--) {
      if (selSet.has(chain[i])) return chain[i];
    }
    const entered = enteredRef.current;
    if (entered !== null) {
      const k = chain.indexOf(entered);
      if (k >= 0 && k < chain.length - 1) return chain[k + 1];
      enteredRef.current = null; // clicked outside the entered subtree
    }
    return chain[0];
  };

  // Context sanity: drop the entered context when the selection leaves its
  // subtree (Layers picks, deletes, focus hops) or the group itself vanishes.
  useEffect(() => {
    const entered = enteredRef.current;
    if (entered === null) return;
    if (!index.has(entered)) {
      enteredRef.current = null;
      return;
    }
    const inside = sel.some((id) => {
      for (let cur: Id | null = id; cur !== null; cur = index.get(cur)?.parentId ?? null) {
        if (cur === entered) return true;
      }
      return false;
    });
    if (!inside) enteredRef.current = null;
  }, [sel, index]);
  // Elements hidden by a closed selector gate: never drop targets and never
  // snap targets. Keeps a drag inside the selector panel the user can actually
  // see, instead of silently re-nesting into a stacked, hidden sibling panel.
  const selectorHidden = useMemo(
    () => selectorHiddenIds(def, fullElements, sel),
    // selVersion: the hidden set reads the selector store, so recompute when a
    // context-bar tab switches it (else drag drop/snap targets go stale).
    [def, fullElements, sel, selVersion],
  );

  // Runner-parity visibility per element (null = preview off): dangling
  // refs / unresolvable seats / falsy `visible` / closed showForSelector
  // gates, viewer = sample seat p0. Selector gates resolve against the FULL
  // variant tree; the editor selection (`sel`) overrides the persisted
  // selection store, so clicking a selector button on the canvas switches
  // its group's panels live (previewShownMap documents the precedence).
  const pvVisibleMap = useMemo(() => {
    if (pvState === null) return null;
    return previewShownMap(def, pvState, index, fullElements, SAMPLE_VIEWER_ID, sel);
    // selVersion: recompute when a context-bar tab switches the selector store.
  }, [pvState, index, def, fullElements, sel, selVersion]);

  /**
   * The preview actually paints this element: it and every ancestor pass
   * visibility, and no ancestor sits collapsed as a dock tab. Selected
   * elements failing this get the dashed ghost outline instead.
   */
  const pvReachable = (id: Id): boolean => {
    if (pvVisibleMap === null) return true;
    let cur: Id | null = id;
    while (cur !== null) {
      if (pvVisibleMap.get(cur) === false) return false;
      const info = index.get(cur);
      if (!info) return false;
      if (cur !== id && info.el.collapsible != null && !pvExpanded.has(cur)) return false;
      cur = info.parentId;
    }
    return true;
  };

  /** Double-click/tap descend: focus the element (full path from the root). */
  const focusElement = (id: Id) => {
    const sub = pathToEl(elements, id);
    if (sub) onFocusPath([...(focusEl ? focusPath : []), ...sub]);
  };

  // ----- fit / zoom ---------------------------------------------------------

  // True once the user pans/zooms by hand; Fit resets it. Viewport resizes
  // (window snap, device rotation) auto-refit only while the view is still
  // the fitted one, so a deliberate zoom/pan survives a resize.
  const userViewRef = useRef(false);

  const fit = () => {
    const rect = viewportRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0) return;
    // Tall scroll pages fit to the phone FRAME — pan/scroll reaches the rest.
    const fitH = isMobile && !focusEl ? Math.min(screenH, frameH) : screenH;
    const z = clampZoom(Math.min((rect.width - 24) / SCREEN_W, (rect.height - 48) / fitH));
    userViewRef.current = false;
    setView({
      z,
      x: Math.max(12, (rect.width - SCREEN_W * z) / 2),
      y: Math.max(30, (rect.height - fitH * z) / 2),
    });
  };
  const fitRef = useRef(fit);
  fitRef.current = fit;

  useEffect(() => { fitRef.current(); }, []);
  const focusKey = focusPath.join('>');
  useEffect(() => {
    const raf = requestAnimationFrame(() => fitRef.current());
    return () => cancelAnimationFrame(raf);
  }, [fullscreen, preset, variant, focusKey]);

  // Refit on viewport resize (window snap, rail collapse, device rotation) —
  // debounced, and only while the user hasn't panned/zoomed since the last
  // fit, so the stage never strands mostly off-screen after a rotation.
  useEffect(() => {
    const node = viewportRef.current;
    if (!node || typeof ResizeObserver === 'undefined') return;
    let t: number | undefined;
    let last = { w: node.clientWidth, h: node.clientHeight };
    const ro = new ResizeObserver(() => {
      const w = node.clientWidth;
      const h = node.clientHeight;
      if (Math.abs(w - last.w) < 1 && Math.abs(h - last.h) < 1) return;
      last = { w, h };
      window.clearTimeout(t);
      t = window.setTimeout(() => {
        if (!userViewRef.current) fitRef.current();
      }, 150);
    });
    ro.observe(node);
    return () => {
      window.clearTimeout(t);
      ro.disconnect();
    };
  }, []);

  /** Center + zoom the view onto one element (touch double-tap). */
  const zoomToFitEl = (id: Id) => {
    const info = index.get(id);
    const rect = viewportRef.current?.getBoundingClientRect();
    if (!info || !rect || rect.width === 0) return;
    const pxW = Math.max(1, (info.abs.w / 100) * SCREEN_W);
    const pxH = Math.max(1, (info.abs.h / 100) * screenH);
    const z = clampZoom(Math.min((rect.width - 48) / pxW, (rect.height - 64) / pxH));
    const cx = ((info.abs.x + info.abs.w / 2) / 100) * SCREEN_W;
    const cy = ((info.abs.y + info.abs.h / 2) / 100) * screenH;
    userViewRef.current = true;
    setView({ z, x: rect.width / 2 - cx * z, y: rect.height / 2 - cy * z });
  };

  const zoomBy = (factor: number) => {
    const rect = viewportRef.current?.getBoundingClientRect();
    const cx = rect ? rect.width / 2 : 0;
    const cy = rect ? rect.height / 2 : 0;
    userViewRef.current = true;
    setView((v) => {
      const z = clampZoom(v.z * factor);
      const k = z / v.z;
      return { z, x: cx - (cx - v.x) * k, y: cy - (cy - v.y) * k };
    });
  };

  // ----- space-held pan modifier --------------------------------------------

  const spaceRef = useRef(false);
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.key !== ' ') return;
      const t = e.target as HTMLElement | null;
      if (t && t.closest?.('input, select, textarea, button, [contenteditable]')) return;
      spaceRef.current = true;
    };
    const up = (e: KeyboardEvent) => { if (e.key === ' ') spaceRef.current = false; };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
    };
  }, []);

  // ----- element drag (move / resize) ----------------------------------------

  const dragRef = useRef<DragState | null>(null);
  // Mirrored in a ref so pointerup reads the freshest value (state batches).
  const liveRef = useRef<LiveState | null>(null);
  const [live, setLiveState] = useState<LiveState | null>(null);
  const setLive = (v: LiveState | null) => {
    liveRef.current = v;
    setLiveState(v);
  };
  // Live rotation while the knob is dragged (committed to the def on release).
  const [liveRotate, setLiveRotate] = useState<{ id: Id; deg: number } | null>(null);
  // Inline text edit: double-clicking a text/button element edits its content
  // on the canvas. `draft` is the working value; committed on Enter/blur.
  const [editing, setEditing] = useState<{ id: Id; draft: string } | null>(null);
  const commitEdit = () => {
    setEditing((cur) => {
      // Only patch an element that still exists (deleted/reparented-away mid-edit
      // otherwise silently no-ops); the effect below also drops a stale target.
      if (cur && index.get(cur.id) !== undefined) {
        onPatchEl(cur.id, (el) =>
          el.kind === 'text' ? { ...el, text: cur.draft }
            : el.kind === 'button' ? { ...el, label: cur.draft }
              : el);
      }
      return null;
    });
  };
  // Drop the inline editor when its element leaves the current tree — a delete,
  // an undo, or exiting focus mode (all change `index`) — so it never lingers
  // over the wrong element or commits to a vanished id.
  useEffect(() => {
    setEditing((cur) => (cur && index.get(cur.id) !== undefined ? cur : null));
  }, [index]);

  /**
   * Drag the rotation knob: spin the element about its centre. The centre in
   * client space is rotation-invariant, so we read it once; each move sets the
   * angle from centre→pointer (knob at the element's top = 0°). Shift snaps 15°.
   */
  const startRotate = (e: React.PointerEvent, id: Id, abs: PlainRect) => {
    if (spaceRef.current || dragRef.current) return;
    e.preventDefault();
    e.stopPropagation();
    const r = screenRef.current?.getBoundingClientRect();
    if (!r || r.width === 0) return;
    const cx = r.left + ((abs.x + abs.w / 2) / 100) * r.width;
    const cy = r.top + ((abs.y + abs.h / 2) / 100) * r.height;
    const pointerId = e.pointerId;
    const at = (px: number, py: number, shift: boolean) => {
      let deg = (Math.atan2(py - cy, px - cx) * 180) / Math.PI + 90;
      deg = ((Math.round(deg) % 360) + 360) % 360;
      if (shift) deg = Math.round(deg / 15) * 15;
      setLiveRotate({ id, deg });
    };
    at(e.clientX, e.clientY, e.shiftKey);
    const onMove = (ev: PointerEvent) => { if (ev.pointerId === pointerId) at(ev.clientX, ev.clientY, ev.shiftKey); };
    const onUp = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      setLiveRotate((cur) => {
        const deg = cur?.id === id ? cur.deg : null;
        if (deg !== null) onPatchEl(id, (c) => ({ ...c, rotation: deg === 0 ? undefined : deg }));
        return null;
      });
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  /**
   * Element drags listen on WINDOW for the pointer stream: the dragged element
   * may be re-rendered/re-parented mid-drag (group member -> screen-level
   * ghost), so element-local listeners would lose the drag.
   */
  const detachRef = useRef<(() => void) | null>(null);
  useEffect(() => () => detachRef.current?.(), []);

  const startDrag = (e: React.PointerEvent, hitId: Id, mode: 'move' | 'resize') => {
    if (spaceRef.current || dragRef.current) return; // space = pan instead
    e.preventDefault();
    e.stopPropagation();
    // Drill-in: the pointer lands on the DEEPEST element (DOM stacking), but a
    // plain click selects/drags at the drilled level. Resize handles only exist
    // on the selected element, so they bypass the resolution.
    const id = mode === 'resize' ? hitId : drillTarget(hitId, e.ctrlKey || e.metaKey);
    if (e.shiftKey && mode === 'move') {
      onToggleSelect(id);
      return;
    }
    const info = index.get(id);
    const r = screenRef.current?.getBoundingClientRect();
    if (!info || !r || r.width === 0 || r.height === 0) return;

    let ids: Id[];
    let tapCollapse = false;
    if (mode === 'move' && sel.length > 1 && selSet.has(id)) {
      ids = pruneNested(index, sel);
      tapCollapse = true;
    } else {
      ids = [id];
      if (!(selSet.has(id) && sel.length === 1)) onSelect([id]);
    }
    const origs = ids
      .map((x) => ({ id: x, abs: index.get(x)?.abs }))
      .filter((o): o is { id: Id; abs: PlainRect } => o.abs !== undefined);
    if (origs.length === 0) return;

    dragRef.current = {
      mode,
      ids: origs.map((o) => o.id),
      primary: id,
      leafId: hitId,
      startX: e.clientX,
      startY: e.clientY,
      scaleX: r.width / 100,
      scaleY: r.height / 100,
      originX: r.left,
      originY: r.top,
      origs,
      bbox: boundingRect(origs.map((o) => o.abs)),
      exclude: new Set([
        ...withDescendants(index, origs.map((o) => o.id)),
        ...selectorHidden,
      ]),
      reparentable: mode === 'move' && origs.length === 1,
      origParentId: info.parentId,
      tapCollapse,
      pointerType: e.pointerType,
      moved: false,
    };
    const pointerId = e.pointerId;
    const onMove = (ev: PointerEvent) => {
      if (ev.pointerId === pointerId) moveDragAt(ev.clientX, ev.clientY);
    };
    const onUp = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      detachRef.current?.();
      endDrag();
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    detachRef.current = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      detachRef.current = null;
    };
  };

  /**
   * Other elements' edges/centers + the surface center: snap targets. While
   * FOCUSED the surface is the element itself, so its edges (0/100) join in
   * — guides against the element's edges/center and sibling children.
   */
  const alignTargets = (exclude: ReadonlySet<Id>): { xs: number[]; ys: number[] } => {
    const xs: number[] = focusEl ? [0, 50, 100] : [50];
    const ys: number[] = focusEl ? [0, 50, 100] : [50];
    for (const [id, info] of index) {
      if (exclude.has(id)) continue;
      xs.push(info.abs.x, info.abs.x + info.abs.w / 2, info.abs.x + info.abs.w);
      ys.push(info.abs.y, info.abs.y + info.abs.h / 2, info.abs.y + info.abs.h);
    }
    return { xs, ys };
  };

  /** Align a moved span: snap edge/center to the nearest target within eps. */
  const alignMove = (raw: number, span: number, targets: number[]): { v: number; guide: number | null } => {
    let best: { dist: number; v: number; guide: number } | null = null;
    for (const t of targets) {
      for (const off of [0, span / 2, span]) {
        const dist = Math.abs(raw + off - t);
        if (dist <= ALIGN_EPS && (best === null || dist < best.dist)) {
          best = { dist, v: t - off, guide: t };
        }
      }
    }
    if (best) {
      return { v: Math.min(Math.max(best.v, 0), Math.max(0, 100 - span)), guide: best.guide };
    }
    return { v: Math.round(raw), guide: null };
  };

  /** Align a resized edge (right/bottom) to the nearest target within eps. */
  const alignEdge = (rawEdge: number, base: number, minSpan: number, targets: number[]): { v: number; guide: number | null } => {
    let best: { dist: number; edge: number } | null = null;
    for (const t of targets) {
      const dist = Math.abs(rawEdge - t);
      if (dist <= ALIGN_EPS && (best === null || dist < best.dist)) best = { dist, edge: t };
    }
    const edge = best ? best.edge : Math.round(rawEdge);
    const span = Math.max(minSpan, Math.min(100 - base, edge - base));
    return { v: span, guide: best && span === best.edge - base ? best.edge : null };
  };

  const moveDragAt = (clientX: number, clientY: number) => {
    const d = dragRef.current;
    if (!d) return;
    const dx = (clientX - d.startX) / d.scaleX;
    const dy = (clientY - d.startY) / d.scaleY;
    if (!d.moved && Math.hypot(clientX - d.startX, clientY - d.startY) < 3) return;
    d.moved = true;

    const { xs, ys } = alignTargets(d.exclude);
    const guides: Guide[] = [];
    const rects: Record<Id, PlainRect> = {};

    if (d.mode === 'move') {
      const rawX = Math.min(Math.max(d.bbox.x + dx, 0), Math.max(0, 100 - d.bbox.w));
      const rawY = Math.min(Math.max(d.bbox.y + dy, 0), Math.max(0, 100 - d.bbox.h));
      const ax = alignMove(rawX, d.bbox.w, xs);
      const ay = alignMove(rawY, d.bbox.h, ys);
      if (ax.guide !== null) guides.push({ axis: 'v', pos: ax.guide });
      if (ay.guide !== null) guides.push({ axis: 'h', pos: ay.guide });
      const offX = ax.v - d.bbox.x;
      const offY = ay.v - d.bbox.y;
      for (const o of d.origs) {
        rects[o.id] = { x: o.abs.x + offX, y: o.abs.y + offY, w: o.abs.w, h: o.abs.h };
      }
    } else {
      const orig = d.origs[0].abs;
      const isGroup = index.get(d.primary)?.el.kind === 'group';
      const minW = isGroup ? GROUP_MIN : MIN_W;
      const minH = isGroup ? GROUP_MIN : MIN_H;
      const aw = alignEdge(orig.x + orig.w + dx, orig.x, minW, xs);
      const ah = alignEdge(orig.y + orig.h + dy, orig.y, minH, ys);
      if (aw.guide !== null) guides.push({ axis: 'v', pos: aw.guide });
      if (ah.guide !== null) guides.push({ axis: 'h', pos: ah.guide });
      rects[d.primary] = { x: orig.x, y: orig.y, w: aw.v, h: ah.v };
    }

    // Drop-to-join: the deepest group under the POINTER (single move only).
    let hoverGroupId: Id | null = null;
    if (d.reparentable) {
      const px = (clientX - d.originX) / d.scaleX;
      const py = (clientY - d.originY) / d.scaleY;
      hoverGroupId = deepestGroupAt(index, px, py, d.exclude);
    }

    setLive({ mode: d.mode, ids: d.ids, rects, hoverGroupId, guides });
  };

  // Two quick non-drag taps on one element: mouse double-click = FOCUS it,
  // touch double-tap = ZOOM-TO-FIT it (spec §4 mobile light fixes). Touch
  // never synthesizes dblclick here because pointerdown is prevented.
  const lastTapRef = useRef<{ id: Id; t: number } | null>(null);
  // Empty-canvas touch double-tap = Fit.
  const lastBgTapRef = useRef<number | null>(null);

  const endDrag = () => {
    const d = dragRef.current;
    dragRef.current = null;
    const l = liveRef.current;
    if (d && d.moved && l) {
      // Reparent only when the drop lands in a DIFFERENT visible group; dropping
      // onto its own parent (or a null hover still over the parent's box) is a
      // plain move, never a re-append that reorders siblings or a jump to root.
      const targetGroupId = resolveDropParent({
        reparentable: d.reparentable,
        hoverGroupId: l.hoverGroupId,
        origParentId: d.origParentId,
        primaryRect: l.rects[d.primary],
        origParentAbs: d.origParentId !== null ? index.get(d.origParentId)?.abs : undefined,
      });
      onCommitDrag({
        rects: d.ids
          .filter((id) => l.rects[id] !== undefined)
          .map((id) => ({ id, abs: l.rects[id] })),
        targetGroupId,
      });
      lastTapRef.current = null;
    } else if (d && !d.moved) {
      if (d.tapCollapse) onSelect([d.primary]);
      const now = Date.now();
      const last = lastTapRef.current;
      if (d.mode === 'move' && last && last.id === d.primary && now - last.t < DOUBLE_TAP_MS) {
        lastTapRef.current = null;
        const primEl = index.get(d.primary)?.el;
        // Drill-in (#3): descend one level toward the tapped leaf. Repeated
        // double-clicks keep drilling until the leaf itself is selected.
        const chain = ancestorChain(d.leafId);
        const k = chain.indexOf(d.primary);
        const deeper = k >= 0 && k < chain.length - 1 ? chain[k + 1] : null;
        // Plain text / button leaves inline-edit their content; ones WITH child
        // overlays keep double-click = focus (so you can edit those children).
        const inlineEditable = primEl !== undefined
          && (primEl.children?.length ?? 0) === 0
          && ((primEl.kind === 'text' && primEl.parts === undefined) || primEl.kind === 'button');
        if (d.pointerType === 'touch') {
          zoomToFitEl(d.primary);
        } else if (deeper !== null) {
          enteredRef.current = d.primary;
          onSelect([deeper]);
          // Seed the tap tracker so a triple-click keeps descending.
          lastTapRef.current = { id: deeper, t: now };
        } else if (inlineEditable) {
          // Double-click a leaf text/button (mouse): edit its content in place.
          setEditing({ id: d.primary, draft: primEl.kind === 'text' ? primEl.text : (primEl as { label: string }).label });
        } else {
          focusElement(d.primary);
        }
      } else {
        lastTapRef.current = { id: d.primary, t: now };
      }
    }
    setLive(null);
  };

  // ----- canvas marquee select, pan & pinch -----------------------------------

  const gestureRef = useRef<{
    pointers: Map<number, { x: number; y: number; sx: number; sy: number }>;
    moved: boolean;
    lastPinch: { x: number; y: number; dist: number } | null;
  }>({ pointers: new Map(), moved: false, lastPinch: null });

  // Marquee (rubber-band select): plain LEFT-mouse drag on empty felt. Pan
  // stays on space-drag, middle-drag, wheel and the touch gestures, so the
  // marquee is mouse-only and phones keep their one-finger pan.
  const marqueeRef = useRef<{
    pointerId: number;
    additive: boolean;
    /** Screen-% anchor. */
    x1: number;
    y1: number;
    /** Client-px start (drag threshold). */
    sx: number;
    sy: number;
  } | null>(null);
  const marqueeBoxRef = useRef<PlainRect | null>(null);
  const [marqueeBox, setMarqueeBoxState] = useState<PlainRect | null>(null);
  const setMarqueeBox = (r: PlainRect | null) => {
    marqueeBoxRef.current = r;
    setMarqueeBoxState(r);
  };

  /** Pointer position in screen-% (may run past 0-100 on the outer felt). */
  const toScreenPct = (clientX: number, clientY: number): { x: number; y: number } | null => {
    const r = screenRef.current?.getBoundingClientRect();
    if (!r || r.width === 0 || r.height === 0) return null;
    return { x: ((clientX - r.left) / r.width) * 100, y: ((clientY - r.top) / r.height) * 100 };
  };

  const isBackground = (target: EventTarget | null) =>
    spaceRef.current
    || !(target instanceof Element && target.closest('.tt-el, .tt-handle, .tt-toolbar, .tt-anatomy'));

  const onCanvasDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (dragRef.current) return;
    if (!isBackground(e.target)) return;
    if (e.pointerType === 'mouse' && e.button !== 0 && e.button !== 1) return;
    // Middle button = pan; kill the browser's autoscroll widget.
    if (e.pointerType === 'mouse' && e.button === 1) e.preventDefault();
    if (e.pointerType === 'mouse' && e.button === 0 && !spaceRef.current) {
      const at = toScreenPct(e.clientX, e.clientY);
      if (at) {
        viewportRef.current?.setPointerCapture(e.pointerId);
        marqueeRef.current = {
          pointerId: e.pointerId, additive: e.shiftKey,
          x1: at.x, y1: at.y, sx: e.clientX, sy: e.clientY,
        };
        return;
      }
    }
    const g = gestureRef.current;
    viewportRef.current?.setPointerCapture(e.pointerId);
    g.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY });
    if (g.pointers.size === 1) g.moved = false;
    g.lastPinch = null;
  };

  const onCanvasMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const mq = marqueeRef.current;
    if (mq && e.pointerId === mq.pointerId) {
      if (marqueeBoxRef.current === null
        && Math.hypot(e.clientX - mq.sx, e.clientY - mq.sy) < 4) return;
      const at = toScreenPct(e.clientX, e.clientY);
      if (!at) return;
      setMarqueeBox({
        x: Math.min(mq.x1, at.x),
        y: Math.min(mq.y1, at.y),
        w: Math.abs(at.x - mq.x1),
        h: Math.abs(at.y - mq.y1),
      });
      return;
    }
    const g = gestureRef.current;
    const p = g.pointers.get(e.pointerId);
    if (!p) return;
    if (g.pointers.size === 1) {
      const dx = e.clientX - p.x;
      const dy = e.clientY - p.y;
      if (Math.hypot(e.clientX - p.sx, e.clientY - p.sy) > 5) g.moved = true;
      if (dx !== 0 || dy !== 0) {
        userViewRef.current = true;
        setView((v) => ({ ...v, x: v.x + dx, y: v.y + dy }));
      }
      g.pointers.set(e.pointerId, { ...p, x: e.clientX, y: e.clientY });
    } else if (g.pointers.size === 2) {
      g.pointers.set(e.pointerId, { ...p, x: e.clientX, y: e.clientY });
      g.moved = true;
      const rect = viewportRef.current?.getBoundingClientRect();
      if (!rect) return;
      const [p1, p2] = [...g.pointers.values()];
      const mid = { x: (p1.x + p2.x) / 2 - rect.left, y: (p1.y + p2.y) / 2 - rect.top };
      const dist = Math.hypot(p1.x - p2.x, p1.y - p2.y);
      const last = g.lastPinch;
      if (last) {
        const factor = dist / Math.max(1, last.dist);
        userViewRef.current = true;
        setView((v) => {
          const z = clampZoom(v.z * factor);
          const k = z / v.z;
          return { z, x: mid.x - (last.x - v.x) * k, y: mid.y - (last.y - v.y) * k };
        });
      }
      g.lastPinch = { ...mid, dist };
    }
  };

  /** Release the marquee: select intersecting top-level scope elements. */
  const endMarquee = (cancelled: boolean) => {
    const mq = marqueeRef.current;
    marqueeRef.current = null;
    const box = marqueeBoxRef.current;
    setMarqueeBox(null);
    if (!mq) return;
    if (cancelled) return;
    if (box === null) {
      // A plain left click on empty felt: clear the selection (as before).
      if (!mq.additive) onSelect([]);
      return;
    }
    const hits = elements
      .filter((el) => {
        // Preview-hidden elements aren't painted — never marquee-catch them.
        if (pvVisibleMap !== null && pvVisibleMap.get(el.id) === false) return false;
        const abs = index.get(el.id)?.abs ?? el.rect;
        return abs.x < box.x + box.w && abs.x + abs.w > box.x
          && abs.y < box.y + box.h && abs.y + abs.h > box.y;
      })
      .map((el) => el.id);
    if (mq.additive) onSelect([...new Set([...sel, ...hits])]);
    else onSelect(hits);
  };

  const onCanvasUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (marqueeRef.current?.pointerId === e.pointerId) {
      endMarquee(e.type === 'pointercancel');
      return;
    }
    const g = gestureRef.current;
    if (!g.pointers.has(e.pointerId)) return;
    g.pointers.delete(e.pointerId);
    g.lastPinch = null;
    if (g.pointers.size === 0 && !g.moved) {
      onSelect([]);
      // Touch double-tap on empty felt = Fit (mobile light fixes).
      if (e.pointerType === 'touch') {
        const now = Date.now();
        if (lastBgTapRef.current !== null && now - lastBgTapRef.current < DOUBLE_TAP_MS) {
          lastBgTapRef.current = null;
          fit();
        } else {
          lastBgTapRef.current = now;
        }
      }
    }
  };

  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      userViewRef.current = true;
      if (e.ctrlKey || e.metaKey) {
        const rect = el.getBoundingClientRect();
        const px = e.clientX - rect.left;
        const py = e.clientY - rect.top;
        const factor = Math.exp(-e.deltaY * 0.0015);
        setView((v) => {
          const z = clampZoom(v.z * factor);
          const k = z / v.z;
          return { z, x: px - (px - v.x) * k, y: py - (py - v.y) * k };
        });
      } else {
        setView((v) => ({ ...v, x: v.x - e.deltaX, y: v.y - e.deltaY }));
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  // ----- rendering --------------------------------------------------------------

  const liveMoveSet = live?.mode === 'move' ? new Set(live.ids) : null;

  /**
   * One element (recursive for groups). `parentAbs` in screen %; `ghost`
   * renders the live-dragged copy at screen level in absolute coords.
   */
  const renderElement = (el: ScreenElement, parentAbs: PlainRect, ghost: boolean, flow?: FlowLayout): JSX.Element | null => {
    if (!ghost && liveMoveSet?.has(el.id)) return null; // ghost renders at screen level
    // Live preview: hidden elements are NOT painted (a selected one gets a
    // ghost outline from the previewGhosts pass instead), like the runner.
    if (pvVisibleMap !== null && pvVisibleMap.get(el.id) === false) return null;
    // Appearance: the Properties panel's explicit state preview wins, else
    // the live preview resolves states against the sample (runner parity),
    // else the base look.
    const previewed = statePreview && statePreview.id === el.id
      ? applyElementState(el, statePreview.stateId)
      : pvState !== null
        ? resolveElementAppearance(def, pvState, el, SAMPLE_VIEWER_ID)
        : null;
    const rect = previewed ? previewed.rect : el.rect;
    const style = previewed ? previewed.style : el.style;
    let abs = groupRelToAbs(rect, parentAbs);
    let pos: PlainRect = rect;
    if (ghost) {
      abs = live?.rects[el.id] ?? abs;
      pos = abs;
    } else if (live?.mode === 'resize' && live.rects[el.id]) {
      abs = live.rects[el.id];
      pos = absToGroupRel(abs, parentAbs);
    }
    const isSel = selSet.has(el.id);
    // Live preview: a collapsible renders as its collapsed DOCK TAB (like the
    // runner) until expanded-for-editing while selected (canvas-local state).
    // Only draw the tab when the panel is ACTUALLY collapsed in the real render
    // (same resolution the runner uses) — a default-expanded panel is drawn by
    // the mounted ScreenRenderer as a full panel, so the editor must keep its
    // full-rect hit box there (not a mispositioned edge tab over empty felt).
    if (pvState !== null && !ghost && el.collapsible != null && !pvExpanded.has(el.id)
      && elementCollapsed(def.meta.id, el)) {
      const spec = el.collapsible;
      const vertical = spec.side === 'left' || spec.side === 'right';
      const center = vertical ? pos.y + pos.h / 2 : pos.x + pos.w / 2;
      return (
        <div
          key={el.id}
          className={`tt-el tt-ctab tt-ctab-${spec.side}${isSel ? ' tt-el-selected' : ''}`}
          style={vertical ? { top: `${center}%` } : { left: `${center}%` }}
          onPointerDown={(e) => {
            e.preventDefault();
            e.stopPropagation();
            if (e.shiftKey) onToggleSelect(el.id);
            else onSelect([el.id]);
          }}
          role="button"
          aria-label={`${el.name} — collapsed panel (preview); select for the expand toggle`}
        >
          <span className="tt-ctab-label">{spec.label || el.name}</span>
          {isSel && (
            <button
              type="button"
              className="tt-ctab-toggle"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={() => setPvExpanded((s) => new Set(s).add(el.id))}
            >
              ⤢ Expand for editing
            </button>
          )}
        </div>
      );
    }
    const hover = live?.hoverGroupId === el.id;
    const conditional = el.visible != null;
    // Shapes/lines paint their chrome themselves (circle radius, line color).
    const ownChrome = el.kind === 'shape' || el.kind === 'line';
    const padPx = el.kind === 'zone' ? pctToPx(unitW, el.padding) : undefined;
    // Flow: a container that flows its own children (Grid/Row/Column) vs one
    // that routes children through typed slots (panelSwitcher). Mirrors the
    // runner so the hit boxes land exactly on the flowed elements.
    const hasSlots = el.slots !== undefined && el.slots.length > 0;
    const containerFlow = el.kind !== 'zone' && el.layout != null && !hasSlots;
    // A flowed child drops absolute positioning (flex/grid places it); ghosts
    // still render absolutely at screen level.
    const posStyle: React.CSSProperties = flow && !ghost
      ? flowChildCss(flow, pos)
      : { left: `${pos.x}%`, top: `${pos.y}%`, width: `${pos.w}%`, height: `${pos.h}%` };
    // Real-render preview: this .tt-el is a transparent HIT BOX only — its body
    // and chrome (background/border/padding from the kind class + inline style)
    // are suppressed so the ScreenRenderer painting behind shows through. The
    // ghost being dragged still shows its body so the drag reads clearly.
    const asHitbox = previewMode && !ghost;
    const cls = [
      'tt-el',
      `tt-el-${el.kind}`,
      asHitbox ? 'tt-el-pv' : '',
      isSel ? 'tt-el-selected' : '',
      hover ? 'tt-el-hover' : '',
      // Preview resolves ƒx visibility for real — no need to dim survivors.
      conditional && pvState === null ? 'tt-fx-dim' : '',
      ghost ? 'tt-el-drag' : '',
    ].filter(Boolean).join(' ');
    const rotDeg = liveRotate?.id === el.id ? liveRotate.deg : el.rotation;
    return (
      <div
        key={el.id}
        className={cls}
        style={{
          ...posStyle,
          ...(rotDeg ? { transform: `rotate(${rotDeg}deg)` } : {}),
          // Flow container: display:flex|grid + gap so its hit boxes flow like
          // the real render (kept even in hit-box mode for alignment).
          ...(containerFlow ? flowLayoutCss(el.layout, unitW) : {}),
          // Hit-box mode: no inline chrome/padding — the real render is behind.
          ...(asHitbox || ownChrome ? {} : layoutStyleCss(style)),
          ...(!asHitbox && padPx !== undefined ? { padding: padPx } : {}),
          ...(ghost ? { zIndex: 1000 } : {}),
        }}
        onPointerDown={(e) => startDrag(e, el.id, 'move')}
        role="button"
        aria-label={`${el.name} — drag to move`}
      >
        {!asHitbox && (
          <ElementBody def={def} el={el} abs={abs} screenH={screenH} screenW={unitW} style={style} sample={pvState} />
        )}
        {hasSlots
          ? (el.slots ?? []).map((s) => {
              const region = slotRect(el, s.id);
              return (
                <div
                  key={s.id}
                  className={`tt-slot${isSel && !ghost ? ' tt-slot-active' : ''}`}
                  style={{
                    position: 'absolute',
                    left: `${region.x}%`, top: `${region.y}%`,
                    width: `${region.w}%`, height: `${region.h}%`,
                    ...flowLayoutCss(s.layout, unitW),
                  }}
                >
                  {(el.children ?? [])
                    .filter((c) => c.slotId === s.id)
                    .map((c) => renderElement(c, abs, false, s.layout))}
                  {isSel && !ghost && (
                    <span className="tt-slot-label" aria-hidden="true">{s.name}</span>
                  )}
                </div>
              );
            })
          : el.children?.map((c) => renderElement(c, abs, false, containerFlow ? el.layout : undefined))}
        {pvState !== null && el.collapsible != null && isSel && !ghost && (
          <button
            type="button"
            className="tt-ctab-toggle tt-ctab-back"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => setPvExpanded((s) => {
              const next = new Set(s);
              next.delete(el.id);
              return next;
            })}
          >
            ⇥ Collapse
          </button>
        )}
        {isSel && sel.length === 1 && !flow && (
          <div
            className="tt-handle"
            onPointerDown={(e) => startDrag(e, el.id, 'resize')}
            aria-label={`Resize ${el.name}`}
          />
        )}
        {isSel && sel.length === 1 && !ghost && !flow && (
          <div
            className="tt-rotate-handle"
            onPointerDown={(e) => startRotate(e, el.id, abs)}
            title="Drag to rotate (Shift = 15°)"
            aria-label={`Rotate ${el.name}`}
          />
        )}
        {editing?.id === el.id && !ghost && (
          <textarea
            className="tt-inline-edit"
            autoFocus
            value={editing.draft}
            aria-label={`Edit ${el.name} text`}
            style={rotDeg ? { transform: `rotate(${-rotDeg}deg)` } : undefined}
            onChange={(e) => setEditing({ id: el.id, draft: e.target.value })}
            onBlur={commitEdit}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); commitEdit(); }
              else if (e.key === 'Escape') { e.preventDefault(); setEditing(null); }
            }}
            onPointerDown={(e) => e.stopPropagation()}
          />
        )}
      </div>
    );
  };

  const ghosts = live?.mode === 'move'
    ? live.ids.map((id) => {
        const el = index.get(id)?.el;
        return el ? renderElement(el, ROOT_RECT, true) : null;
      })
    : null;

  const tag = focusEl
    ? `Focus — ${focusEl.name} (children snap to 1% of its box)`
    : isMobile
      ? scrollPage
        ? 'Mobile screen — scrolling page (phone 9:19.5)'
        : 'Mobile screen — phone 9:19.5'
      : preset === 'landscape'
        ? 'Game screen — landscape 16:9'
        : preset === 'portrait'
          ? 'Game screen — portrait 9:16'
          : 'Game screen — fills the player’s screen (16:9 preview)';

  // Focused element backdrop: its own chrome at full surface size, inert
  // (pointer-events: none) so empty-felt pan/click-clear keep working. With the
  // live preview on, the zoomed real ScreenRenderer draws it instead — this is
  // only the fallback when the preview is off / the sample failed.
  const backdrop = focusEl && !previewMode ? (() => {
    const previewed = statePreview && statePreview.id === focusEl.id
      ? applyElementState(focusEl, statePreview.stateId)
      : pvState !== null
        ? resolveElementAppearance(def, pvState, focusEl, SAMPLE_VIEWER_ID)
        : null;
    const bStyle = previewed ? previewed.style : focusEl.style;
    const ownChrome = focusEl.kind === 'shape' || focusEl.kind === 'line';
    const bPad = focusEl.kind === 'zone' ? pctToPx(unitW, focusEl.padding) : undefined;
    return (
      <div
        className={`tt-el tt-el-${focusEl.kind} tt-focus-backdrop`}
        style={{
          left: 0, top: 0, width: '100%', height: '100%',
          ...(ownChrome ? {} : layoutStyleCss(bStyle)),
          ...(bPad !== undefined ? { padding: bPad } : {}),
        }}
        aria-hidden="true"
      >
        <ElementBody def={def} el={focusEl} abs={ROOT_RECT} screenH={screenH} screenW={unitW} style={bStyle} sample={pvState} />
      </div>
    );
  })() : null;

  // Selected-but-hidden elements (Layers picks): dashed ghost outlines at
  // their absolute rects, still draggable/resizable so hidden things stay
  // editable while the preview is live. With "👁 Hidden" on, the TOPMOST
  // hidden element of every hidden subtree ghosts too (soft style) — the
  // occupied-only strips and off-state chrome become findable on canvas.
  const softGhostIds = pvState !== null && showHidden
    ? [...index.keys()].filter((id) => {
        if (selSet.has(id) || pvReachable(id)) return false;
        // IN FOCUS: you drilled into this element on purpose — ghost EVERY
        // hidden child (the seal's off-state phase buttons/names/hints
        // included) so each one can be clicked and edited.
        if (focusEl) {
          const parent = index.get(id)?.parentId ?? null;
          return parent === null || pvReachable(parent);
        }
        // SCREEN LEVEL: only ƒx-conditional elements (an OWN `visible`
        // expression — the occupied-only strips and chips). Anything inside
        // a STATEFUL group (the seal's six render-states) stays out:
        // ghosting every state at once would bury the canvas — drill into
        // the group (or use the state preview) to design those.
        if (index.get(id)?.el.visible == null) return false;
        for (let cur = index.get(id)?.parentId ?? null; cur !== null; cur = index.get(cur)?.parentId ?? null) {
          if ((index.get(cur)?.el.states?.length ?? 0) > 0) return false;
        }
        const parent = index.get(id)?.parentId ?? null;
        return parent === null || pvReachable(parent);
      })
    : [];
  const ghostFor = (id: Id, soft: boolean) => {
    const info = index.get(id)!;
    const abs = live?.rects[id] ?? info.abs;
    return (
      <div
        key={`pv-${id}`}
        className={soft ? 'tt-el tt-pv-ghost tt-pv-ghost-soft' : 'tt-el tt-pv-ghost tt-el-selected'}
        style={{
          left: `${abs.x}%`, top: `${abs.y}%`, width: `${abs.w}%`, height: `${abs.h}%`,
          zIndex: soft ? 940 : 950,
        }}
        onPointerDown={(e) => startDrag(e, id, 'move')}
        role="button"
        aria-label={`${info.el.name} — hidden in preview; drag to move`}
      >
        <span className="tt-pv-ghost-tag">{info.el.name} · hidden</span>
        {!soft && sel.length === 1 && (
          <div
            className="tt-handle"
            onPointerDown={(e) => startDrag(e, id, 'resize')}
            aria-label={`Resize ${info.el.name}`}
          />
        )}
      </div>
    );
  };
  const previewGhosts = pvState !== null
    ? [
        ...sel.filter((id) => index.has(id) && !pvReachable(id)).map((id) => ghostFor(id, false)),
        ...softGhostIds.map((id) => ghostFor(id, true)),
      ]
    : null;

  return (
    <div className="tt-canvas-wrap">
      {focusEl && (
        <nav className="tt-crumbs" aria-label="Focus path">
          <button type="button" className="tt-crumb" onClick={() => onFocusPath([])}>
            Screen
          </button>
          {focusTrail.map((t, i) => (
            <span key={t.id} className="tt-crumb-seg">
              <span className="tt-crumb-sep" aria-hidden="true">›</span>
              {i === focusTrail.length - 1 ? (
                <span className="tt-crumb tt-crumb-current" aria-current="true">{t.name}</span>
              ) : (
                <button
                  type="button"
                  className="tt-crumb"
                  onClick={() => onFocusPath(focusPath.slice(0, i + 1))}
                >
                  {t.name}
                </button>
              )}
            </span>
          ))}
          <span className="tt-crumb-hint">double-click a child to refine it · Esc backs out</span>
        </nav>
      )}
      <div
        ref={viewportRef}
        className="tt-canvas"
        role="application"
        aria-label="Game screen canvas"
        onPointerDown={onCanvasDown}
        onPointerMove={onCanvasMove}
        onPointerUp={onCanvasUp}
        onPointerCancel={onCanvasUp}
      >
        <div
          className="tt-stage"
          style={{
            width: SCREEN_W,
            height: screenH,
            transform: `translate(${view.x}px, ${view.y}px) scale(${view.z})`,
            // Inverse zoom: canvas controls (grips, chips, tabs) counter-scale
            // so their on-SCREEN hit areas stay ≥ 44px at any zoom.
            '--tt-hit': String(1 / view.z),
          } as React.CSSProperties}
        >
          <span className="tt-surface-tag" style={{ top: -26 }}>{tag}</span>
          <div
            ref={screenRef}
            className={isMobile && !focusEl ? 'tt-screen tt-screen-mobile' : 'tt-screen'}
            style={{
              width: SCREEN_W, height: screenH,
              ...(background && !focusEl ? { background } : {}),
            }}
          >
            {previewMode && pvState !== null && (
              focusPvFull && focusScreen ? (
                // Focus mode: the focused element ALONE, sized + offset so it
                // fills the frame, clipped to it.
                <div className="tt-preview-focusclip" aria-hidden="true">
                  <div
                    className="tt-preview-focuswrap"
                    style={{
                      width: focusPvFull.w, height: focusPvFull.h,
                      left: focusPvFull.left, top: focusPvFull.top,
                    }}
                  >
                    <PreviewStage def={def} sample={pvState} screen={focusScreen} />
                  </div>
                </div>
              ) : (
                <PreviewStage def={def} sample={pvState} screen={activeScreen} />
              )
            )}
            {backdrop}
            {(() => {
              // Focused INTO a slotted container (panelSwitcher): render slot
              // regions so the hit boxes flow per-slot exactly like the real
              // render behind them.
              if (focusEl && focusEl.slots !== undefined && focusEl.slots.length > 0) {
                return focusEl.slots.map((s) => {
                  const region = slotRect(focusEl, s.id);
                  return (
                    <div
                      key={s.id}
                      className="tt-slot tt-slot-active"
                      style={{
                        position: 'absolute',
                        left: `${region.x}%`, top: `${region.y}%`,
                        width: `${region.w}%`, height: `${region.h}%`,
                        ...flowLayoutCss(s.layout, unitW),
                      }}
                    >
                      {elements.filter((c) => c.slotId === s.id).map((c) => renderElement(c, ROOT_RECT, false, s.layout))}
                      <span className="tt-slot-label" aria-hidden="true">{s.name}</span>
                    </div>
                  );
                });
              }
              // Focused into a flow group (Grid/Row/Column): flow its children.
              if (focusEl && focusEl.layout != null) {
                return (
                  <div
                    className="tt-focus-flow"
                    style={{ position: 'absolute', inset: 0, ...flowLayoutCss(focusEl.layout, unitW) }}
                  >
                    {elements.map((el) => renderElement(el, ROOT_RECT, false, focusEl.layout))}
                  </div>
                );
              }
              return elements.map((el) => renderElement(el, ROOT_RECT, false));
            })()}
            {ghosts}
            {previewGhosts}
            {scrollPage && (
              <div className="tt-fold" style={{ top: frameH }} aria-hidden="true">
                <span>phone screen ends — players scroll past this line</span>
              </div>
            )}
            {live?.guides.map((g, i) => (
              <div
                key={i}
                className={g.axis === 'v' ? 'tt-guide tt-guide-v' : 'tt-guide tt-guide-h'}
                style={g.axis === 'v' ? { left: `${g.pos}%` } : { top: `${g.pos}%` }}
                aria-hidden="true"
              />
            ))}
            {marqueeBox && (
              <div
                className="tt-marquee"
                style={{
                  left: `${marqueeBox.x}%`, top: `${marqueeBox.y}%`,
                  width: `${marqueeBox.w}%`, height: `${marqueeBox.h}%`,
                }}
                aria-hidden="true"
              />
            )}
          </div>
        </div>
        {focusEl !== null && focusEl.kind === 'zone' && (
          <ZoneAnatomy
            el={focusEl}
            zoneName={def.zones.find((z) => z.id === focusEl.zoneId)?.name ?? focusEl.name}
            partSel={partSel}
            onPartSel={onPartSel}
            onEditCardTemplate={onEditCardTemplate}
            onPatchEl={onPatchEl}
            gridKnobs={focusEl.display === 'piles'
              || def.zones.find((z) => z.id === focusEl.zoneId)?.layout === 'grid'}
          />
        )}
      </div>

      {showKeys && <ShortcutsPopover onClose={() => setShowKeys(false)} />}

      {(() => {
        const bar = (
      <div className={toolsInTopbar ? 'tt-toolbar tt-toolbar-top' : 'tt-toolbar'}>
        <div className="tt-seg tt-seg-small tt-variant-seg" role="group" aria-label="Layout variant">
          <button
            type="button"
            className={isMobile ? '' : 'tt-active'}
            onClick={() => onVariant('desktop')}
          >
            Desktop
          </button>
          <button
            type="button"
            className={isMobile ? 'tt-active' : ''}
            title={mobileExists ? 'Edit the mobile layout' : 'Create a mobile layout'}
            onClick={() => onVariant('mobile')}
          >
            {mobileExists ? 'Mobile' : '＋ Mobile'}
          </button>
        </div>
        {!isMobile && (
          <select
            className="select tt-aspect"
            aria-label="Screen aspect"
            value={preset}
            onChange={(e) => onAspect(e.target.value as AspectPreset)}
          >
            <option value="landscape">Landscape 16:9</option>
            <option value="portrait">Portrait 9:16</option>
            <option value="fill">Fill screen</option>
          </select>
        )}
        {focusEl && (
          <button
            type="button"
            className="btn btn-small"
            aria-label="Exit focus mode"
            title="Exit focus — back to the whole screen"
            onClick={() => onFocusPath([])}
          >
            ✕ Exit focus
          </button>
        )}
        {sample === null && (
          <span className="tt-pv-chip" role="status">setup fails to run — showing the design outline</span>
        )}
        <button
          type="button"
          className="btn btn-small"
          aria-label="Undo"
          title="Undo (Ctrl+Z)"
          disabled={!canUndo}
          onClick={onUndo}
        >
          ↶
        </button>
        <button
          type="button"
          className="btn btn-small"
          aria-label="Redo"
          title="Redo (Ctrl+Y)"
          disabled={!canRedo}
          onClick={onRedo}
        >
          ↷
        </button>
        <button
          type="button"
          className="btn btn-small"
          aria-label="Zoom out"
          title="Zoom out"
          disabled={view.z <= MIN_ZOOM}
          onClick={() => zoomBy(1 / ZOOM_STEP)}
        >
          −
        </button>
        <span className="tt-zoom">{Math.round(view.z * 100)}%</span>
        <button
          type="button"
          className="btn btn-small"
          aria-label="Zoom in"
          title="Zoom in"
          disabled={view.z >= MAX_ZOOM}
          onClick={() => zoomBy(ZOOM_STEP)}
        >
          ＋
        </button>
        <button type="button" className="btn btn-small" aria-label="Fit to view" title="Fit to view" onClick={fit}>
          Fit
        </button>
        <button
          type="button"
          className={showKeys ? 'btn btn-small tt-pv-live' : 'btn btn-small'}
          aria-label="Shortcuts and gestures"
          aria-expanded={showKeys}
          title="Keyboard shortcuts & mouse gestures"
          onClick={() => setShowKeys((s) => !s)}
        >
          ⌨
        </button>
        <button
          type="button"
          className={fullscreen ? 'btn btn-small tt-fs-btn tt-fs-on' : 'btn btn-small tt-fs-btn'}
          aria-label={fullscreen ? 'Exit full screen' : 'Edit full screen'}
          title={fullscreen ? 'Exit full screen (Esc)' : 'Fill the window with the editor'}
          onClick={onToggleFullscreen}
        >
          {fullscreen ? '✕ Exit full screen' : '⛶ Full screen'}
        </button>
      </div>
        );
        return toolsInTopbar ? createPortal(bar, toolsSlot) : bar;
      })()}

      {pvState !== null && (
        <div className="tt-context-bar" role="group" aria-label="Board state — design each state of the screen">
          <span className="tt-ctx-label">Board state</span>
          <div className="tt-seg tt-seg-small" role="group" aria-label="Hidden elements">
            <button
              type="button"
              className={showHidden ? 'tt-active' : ''}
              onClick={toggleShowHidden}
              title="Ghost the elements this board state hides (empty strips, off-phase chrome) so they stay visible and selectable"
              aria-pressed={showHidden}
            >
              👁 Hidden
            </button>
          </div>
          <div className="tt-seg tt-seg-small" role="group" aria-label="Whose turn">
            {(['you', 'foe', 'over'] as const).map((a) => (
              <button
                key={a}
                type="button"
                className={previewCtx.active === a ? 'tt-active' : ''}
                onClick={() => setPreviewCtx((c) => ({ ...c, active: a }))}
              >
                {a === 'you' ? 'Your turn' : a === 'foe' ? "Opponent's turn" : 'Game over'}
              </button>
            ))}
          </div>
          {def.phases.length > 1 && (
            <label className="tt-ctx-field">
              <span>Phase</span>
              <select
                className="select"
                value={previewCtx.phaseIdx ?? ''}
                onChange={(e) => setPreviewCtx((c) => ({
                  ...c, phaseIdx: e.target.value === '' ? null : Number(e.target.value),
                }))}
              >
                <option value="">Current</option>
                {def.phases.map((p, i) => <option key={p.id} value={i}>{p.name}</option>)}
              </select>
            </label>
          )}
          {selectorGroups.map(({ group, buttons }) => {
            // Match previewShownMap's precedence: an editor-selected button of
            // this group wins, else the persisted store, else the first tab.
            const selForGroup = buttons.find((b) => sel.includes(b.id))?.id;
            const active = selForGroup ?? readSelection(def.meta.id, group) ?? buttons[0]?.id;
            return (
              <div key={group} className="tt-seg tt-seg-small" role="group" aria-label={`${group} tab`}>
                {buttons.map((b) => (
                  <button
                    key={b.id}
                    type="button"
                    className={active === b.id ? 'tt-active' : ''}
                    onClick={() => writeSelection(def.meta.id, group, b.id)}
                  >
                    {b.label}
                  </button>
                ))}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// ⌨ Shortcuts & gestures cheat sheet (static popover, canvas top-right)
// ---------------------------------------------------------------------------

function ShortcutsPopover({ onClose }: { onClose: () => void }) {
  const row = (keys: string, what: string) => (
    <div className="tt-keys-row" key={keys}>
      <span className="tt-keys-k">{keys}</span>
      <span className="tt-keys-w">{what}</span>
    </div>
  );
  return (
    <div className="tt-keys" role="dialog" aria-label="Shortcuts and gestures">
      <div className="tt-keys-head">
        <span className="tt-keys-title">Shortcuts &amp; gestures</span>
        <button
          type="button"
          className="btn btn-small"
          aria-label="Close shortcuts"
          onClick={onClose}
        >
          ✕
        </button>
      </div>
      <div className="tt-keys-cols">
        <div>
          <span className="tt-mini-label">Mouse &amp; touch</span>
          {row('Click · Shift-click', 'Select · add/remove from selection')}
          {row('Drag empty felt', 'Marquee select (Shift adds)')}
          {row('Space-drag · middle-drag', 'Pan (touch: one-finger drag)')}
          {row('Scroll · Ctrl+scroll · pinch', 'Pan · zoom')}
          {row('Double-click a group', 'Step inside — clicks pick siblings')}
          {row('Double-click text/button', 'Edit its text in place')}
          {row('Double-click deeper', 'Focus mode — fine-edit its children')}
          {row('Ctrl+click', 'Deep-select the exact element')}
          {row('Drag onto a group', 'Join it; drag out to leave')}
          {row('Rotate handle + Shift', 'Snap to 15°')}
          {row('Layers: double-click name', 'Rename the element')}
        </div>
        <div>
          <span className="tt-mini-label">Keyboard</span>
          {row('Arrows · Shift+arrows', 'Nudge 1% · 5%')}
          {row('Delete', 'Remove selection (screen only)')}
          {row('Ctrl+Z · Ctrl+Y', 'Undo · redo')}
          {row('Ctrl+C / X / V', 'Copy / cut / paste — works across variants')}
          {row('Ctrl+D', 'Duplicate in place')}
          {row('Ctrl+G · Ctrl+Shift+G', 'Group · ungroup')}
          {row('Enter', 'Focus the selected element (any kind)')}
          {row('Esc', 'Clear selection, then back out of focus')}
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Element bodies — representative previews with sample values
// ---------------------------------------------------------------------------

type ZoneEl = Extract<ScreenElement, { kind: 'zone' }>;
type TextEl = Extract<ScreenElement, { kind: 'text' }>;
type VarTextEl = Extract<ScreenElement, { kind: 'varText' }>;
type CounterEl = Extract<ScreenElement, { kind: 'counter' }>;
type ButtonEl = Extract<ScreenElement, { kind: 'button' }>;
type ShapeEl = Extract<ScreenElement, { kind: 'shape' }>;
type LineEl = Extract<ScreenElement, { kind: 'line' }>;
type LogEl = Extract<ScreenElement, { kind: 'log' }>;

function ElementBody({ def, el, abs, screenH, screenW, style, sample }: {
  def: GameDef;
  el: ScreenElement;
  abs: PlainRect;
  screenH: number;
  /**
   * Px that 100% of the SCREEN's width maps to. SCREEN_W normally; larger in
   * focus mode, so %-of-screen units (fontSize, cardScale, padding, gap)
   * preview at their true relative size, magnified with the focused element.
   */
  screenW: number;
  /** Effective style (base, or the previewed state's merge). */
  style: LayoutStyle | undefined;
  /** Live-preview sample state (null = design view: placeholder values). */
  sample: GameState | null;
}) {
  switch (el.kind) {
    case 'zone': return <ZoneBody def={def} el={el} abs={abs} screenH={screenH} screenW={screenW} sample={sample} />;
    case 'text': return <TextBody def={def} el={el} screenW={screenW} sample={sample} />;
    case 'varText': return <VarTextBody def={def} el={el} screenW={screenW} sample={sample} />;
    case 'counter': return <CounterBody def={def} el={el} screenW={screenW} sample={sample} />;
    case 'button': return <ButtonBody el={el} screenW={screenW} />;
    case 'shape': return <ShapeBody el={el} style={style} screenW={screenW} />;
    case 'line': return <LineBody el={el} abs={abs} screenH={screenH} style={style} />;
    case 'log': return <LogBody el={el} screenW={screenW} />;
    // Flow groups render nothing here (their children flow); plain groups show
    // a faint name label.
    case 'group': return el.layout ? null : <span className="tt-group-name">{el.name}</span>;
    case 'panelSwitcher': return null;
    case 'image': return <ImageBody el={el} />;
  }
}

function ImageBody({ el }: { el: Extract<ScreenElement, { kind: 'image' }> }) {
  if (!el.src) {
    return <div className="tt-img-empty" aria-label={el.alt ?? el.name} />;
  }
  return (
    <img
      className="tt-img"
      src={el.src}
      alt={el.alt ?? el.name}
      style={{ width: '100%', height: '100%', objectFit: el.fit ?? 'contain', display: 'block' }}
      draggable={false}
    />
  );
}

const SEAT_TAGS: Record<string, string | null> = {
  shared: null, viewer: 'you', opp1: 'opp 1', opp2: 'opp 2', opp3: 'opp 3',
};

/**
 * Inline CSS for one card-chrome part override (zone partStyles): box chrome
 * from `style`, plus color/bold and fontSize in % of SCREEN width — the
 * text-element convention (see textStyle below).
 */
function zonePartCss(el: ZoneEl, part: ZonePartKey, screenW: number): React.CSSProperties | undefined {
  const ps = getPartStyle(el, part);
  if (ps === undefined) return undefined;
  const css: React.CSSProperties = ps.style !== undefined
    ? { ...(layoutStyleCss(ps.style) as React.CSSProperties) }
    : {};
  if (ps.color !== undefined) css.color = ps.color;
  if (ps.fontSize !== undefined) css.fontSize = (screenW * ps.fontSize) / 100;
  if (ps.bold !== undefined) css.fontWeight = ps.bold ? 700 : 500;
  return css;
}

/** hidden:true parts disappear from the canvas mocks entirely. */
const zonePartHidden = (el: ZoneEl, part: ZonePartKey): boolean =>
  getPartStyle(el, part)?.hidden === true;

function ZoneBody({ def, el, abs, screenH, screenW, sample }: {
  def: GameDef;
  el: ZoneEl;
  abs: PlainRect;
  screenH: number;
  screenW: number;
  sample: GameState | null;
}) {
  const zone = def.zones.find((z) => z.id === el.zoneId);
  if (!zone) {
    return <span className="tt-el-body tt-zone-missing">⚠ zone missing</span>;
  }
  // Live preview: the REAL cards this element shows in the sample game
  // (viewer-relative seat, cardFilter slice, pile grouping — runner parity).
  const real = sample !== null ? zonePreview(def, sample, el, SAMPLE_VIEWER_ID) : null;
  const seatTag = SEAT_TAGS[el.seat] ?? null;
  return (
    <span className="tt-el-body tt-zone-body">
      {!zonePartHidden(el, 'caption') && (
        <span className="tt-item-label" style={zonePartCss(el, 'caption', screenW)}>
          {el.showName !== false && zone.name}
          {seatTag && <span className="tt-seat-tag">{seatTag}</span>}
          {el.cardFilter != null && <span className="tt-seat-tag">filtered</span>}
          {el.showCount && (
            <span className="tt-count-tag">×{real !== null ? real.count : zoneSampleCount(def, zone.id)}</span>
          )}
        </span>
      )}
      <SlotPreview zone={zone} el={el} abs={abs} screenH={screenH} screenW={screenW} real={real} />
    </span>
  );
}

/**
 * Simulated card slots from the zone's REAL layout settings (runner math).
 * With a live-preview `real`, slot counts, pile ×N badges and pile names come
 * from the sample game instead of placeholders.
 */
function SlotPreview({ zone, el, abs, screenH, screenW, real }: {
  zone: { layout: 'stack' | 'fan' | 'row' | 'grid' };
  el: ZoneEl;
  abs: PlainRect;
  screenH: number;
  screenW: number;
  /** Live-preview contents (null = design view: representative placeholders). */
  real: ZonePreview | null;
}) {
  const padPx = pctToPx(screenW, el.padding) ?? 0;
  const innerW = (abs.w / 100) * SCREEN_W - 2 * padPx;
  const innerH = (abs.h / 100) * screenH - 2 * padPx - 18; // label row
  const cardW = Math.max(8, (screenW * (el.cardScale ?? 8)) / 100);
  const cardH = Math.round(cardW / 0.714);
  const gapPx = pctToPx(screenW, el.gap) ?? 6;
  // Hand-style collapsing: every slot previews as a layered ×N mini-stack.
  const stacked = el.collapseDuplicates === true;
  // Live preview: how many slots the sample really shows (piles when the
  // element groups by identity), capped by what the rect fits.
  const realSlots = real === null ? null : real.piles !== null ? real.piles.length : real.count;
  const cap = (n: number) => (realSlots === null ? n : Math.min(n, realSlots));
  const realBadge = (i: number): string | undefined => {
    const p = real?.piles?.[i];
    return p !== undefined && p.count > 1 ? `×${p.count}` : undefined;
  };

  // Per-element card chrome (zone cardStyle) + authored badge options —
  // mirrored from the runner so the canvas previews what players see.
  // partStyles (the focus editor's card-chrome parts) merge over each mock.
  const cardCss = el.cardStyle !== undefined
    ? (layoutStyleCss(el.cardStyle) as React.CSSProperties)
    : undefined;
  const countCls = `tt-slot-count${el.countBadge === 'bottom' ? ' tt-slot-count-bc' : ''}`;
  const countCss = zonePartCss(el, 'count', screenW);
  const countHidden = zonePartHidden(el, 'count');
  const showCountBadge = el.countBadge !== 'none' && !countHidden;
  const badgeCls = `tt-slot-badge${el.badgeShape === 'round' ? ' tt-slot-badge-round' : ''}`;
  const badgeCss = zonePartCss(el, 'pileBadge', screenW);
  const nameCss = zonePartCss(el, 'tileName', screenW);
  const emptyNote = el.emptyText !== undefined && !zonePartHidden(el, 'empty')
    ? <span className="tt-empty-note" style={zonePartCss(el, 'empty', screenW)}>{el.emptyText}</span>
    : null;

  const slot = (i: number, style?: React.CSSProperties, badge?: string) => (
    <span
      className={stacked ? 'tt-slot tt-slot-x' : 'tt-slot'}
      key={i}
      style={{ width: cardW, height: cardH, ...cardCss, ...style }}
    >
      {badge !== undefined && !countHidden && <span className={countCls} style={countCss}>{badge}</span>}
    </span>
  );

  let body: JSX.Element;
  if (el.display === 'piles' || (el.display === 'carousel' && real !== null)) {
    // Piles: one slot per card identity, layered, × N + (optional) corner
    // badge. Live preview: the sample's real piles, names and badge values.
    const cols = el.columns ?? fitCount(innerW, cardW, gapPx, 12);
    const rows = el.rows
      ?? Math.max(1, Math.min(2, Math.floor((innerH + gapPx) / (cardH + gapPx))));
    const piles = real !== null ? real.piles ?? [] : null;
    const n = piles !== null ? piles.length : Math.max(1, cols * rows);
    body = n === 0 && emptyNote !== null ? emptyNote : (
      <span
        className="tt-slots"
        style={{ display: 'grid', gridTemplateColumns: `repeat(${cols}, max-content)`, gap: gapPx, justifyContent: 'center' }}
      >
        {Array.from({ length: n }, (_, i) => {
          const p = piles !== null ? piles[i] : null;
          return (
            <span className="tt-slot tt-slot-pile" key={i} style={{ width: cardW, height: cardH, ...cardCss }}>
              {showCountBadge && (
                <span className={countCls} style={countCss}>× {p !== null ? p.count : 10 - (i % 3)}</span>
              )}
              {(p !== null ? p.badge !== '' : el.pileBadgeField != null) && !zonePartHidden(el, 'pileBadge') && (
                <span className={badgeCls} style={badgeCss}>{p !== null ? p.badge : 3 + (i % 5)}</span>
              )}
              {p !== null && p.name !== '' && !zonePartHidden(el, 'tileName') && (
                <span className="tt-slot-name" style={nameCss}>{p.name}</span>
              )}
            </span>
          );
        })}
      </span>
    );
  } else if (zone.layout === 'stack') {
    body = realSlots === 0 ? (
      emptyNote ?? (
        <span className="tt-slots tt-slots-stack">
          <span className="tt-slot tt-slot-void" style={{ width: cardW, height: cardH }} />
        </span>
      )
    ) : (
      <span className="tt-slots tt-slots-stack">
        <span className="tt-slot tt-slot-under" style={{ width: cardW, height: cardH }} />
        {slot(0, { marginLeft: -cardW + 4, marginTop: -4 }, real !== null ? realBadge(0) : stacked ? '×2' : undefined)}
      </span>
    );
  } else if (zone.layout === 'grid') {
    const cols = el.columns ?? fitCount(innerW, cardW, gapPx, 12);
    const rows = el.rows
      ?? Math.max(1, Math.min(2, Math.floor((innerH + gapPx) / (cardH + gapPx))));
    const n = cap(Math.max(1, cols * rows));
    body = n === 0 && emptyNote !== null ? emptyNote : (
      <span
        className="tt-slots"
        style={{ display: 'grid', gridTemplateColumns: `repeat(${cols}, max-content)`, gap: gapPx, justifyContent: 'center' }}
      >
        {Array.from({ length: n }, (_, i) =>
          slot(i, undefined, real !== null ? realBadge(i) : stacked && i === 0 ? '×2' : undefined))}
      </span>
    );
  } else if (zone.layout === 'fan') {
    const ml = fanMarginPx(cardW, pctToPx(screenW, el.gap)) ?? -Math.round(cardW * 0.3);
    const step = Math.max(1, cardW + ml);
    const n = cap(Math.max(1, Math.min(8, Math.floor((innerW - cardW) / step) + 1)));
    // Fan quality: per-card rotation + parabolic dip from the center index.
    const angle = el.fanAngle ?? 4;
    const mid = (n - 1) / 2;
    body = n === 0 && emptyNote !== null ? emptyNote : (
      <span className="tt-slots tt-slots-fan" style={{ display: 'flex' }}>
        {Array.from({ length: n }, (_, i) => {
          const off = i - mid;
          return slot(i, {
            ...(i > 0 ? { marginLeft: ml } : {}),
            transform: `rotate(${(off * angle).toFixed(1)}deg) translateY(${(off * off * angle * 0.6).toFixed(1)}px)`,
          }, real !== null ? realBadge(i) : stacked && i === Math.floor(mid) ? '×2' : undefined);
        })}
      </span>
    );
  } else {
    const n = cap(fitCount(innerW, cardW, gapPx, 8));
    body = n === 0 && emptyNote !== null ? emptyNote : (
      <span className="tt-slots" style={{ display: 'flex', gap: gapPx }}>
        {Array.from({ length: n }, (_, i) =>
          slot(i, undefined, real !== null ? realBadge(i) : stacked && i === 0 ? '×2' : undefined))}
      </span>
    );
  }
  return <span className="tt-preview" aria-hidden="true">{body}</span>;
}

/**
 * Focus-mode anatomy panel ("Card chrome"): docked bottom-right in the canvas
 * viewport while a ZONE is focused. One representative pile/card mock —
 * SlotPreview's tt-slot markup at a fixed editor scale — where EVERY chrome
 * part (cost lozenge, × count, tile name, caption row, empty note) is a
 * button.tt-part click target selecting that part for the inspector. Unlike
 * the stage mocks, hidden parts stay visible here (ghosted) so they can be
 * re-selected and un-hidden. The card FACE itself is designed in the Cards
 * panel — the footer button jumps there.
 */
function ZoneAnatomy({ el, zoneName, partSel, onPartSel, onEditCardTemplate, onPatchEl, gridKnobs }: {
  el: ZoneEl;
  zoneName: string;
  partSel: ZonePartSel | null;
  onPartSel?: (p: ZonePartSel | null) => void;
  onEditCardTemplate?: (zoneElId: Id) => void;
  onPatchEl: (id: Id, fn: (el: ScreenElement) => ScreenElement) => void;
  /** Columns/Rows only render where the runner honors them (piles / grid). */
  gridKnobs: boolean;
}) {
  // Fixed mock size (docked editor chrome, not stage content); part fontSize
  // overrides preview at their zoom-1 stage size (% of SCREEN_W — textStyle).
  const cardW = 64;
  const cardH = Math.round(cardW / 0.714);
  const tile = (el.display === 'piles' || el.display === 'carousel') && el.pileFace === 'tile';
  const cardCss = el.cardStyle !== undefined
    ? (layoutStyleCss(el.cardStyle) as React.CSSProperties)
    : undefined;
  const countCls = `tt-slot-count${el.countBadge === 'bottom' ? ' tt-slot-count-bc' : ''}`;
  const badgeCls = `tt-slot-badge${el.badgeShape === 'round' ? ' tt-slot-badge-round' : ''}`;

  /** −/＋ stepper writing one numeric zone knob (card size, columns, gap).
   *  Clamps like the inspector's steppers and skips no-op writes so boundary
   *  clicks never dirty the def or pollute undo history. */
  const knob = (
    label: string, value: number, min: number, max: number, step: number,
    write: (el: ZoneEl, v: number) => ScreenElement, display?: string,
  ) => {
    const set = (v: number) => {
      const next = Math.round(Math.min(max, Math.max(min, v)) * 10) / 10;
      if (next === value) return;
      onPatchEl(el.id, (p) => (p.kind === 'zone' ? write(p, next) : p));
    };
    return (
      <div className="tt-anat-knob" key={label}>
        <span className="tt-anat-knob-label">{label}</span>
        <button type="button" className="btn btn-small" aria-label={`${label} smaller`} disabled={value <= min} onClick={() => set(value - step)}>−</button>
        <span className="tt-anat-knob-val">{display ?? value}</span>
        <button type="button" className="btn btn-small" aria-label={`${label} larger`} disabled={value >= max} onClick={() => set(value + step)}>＋</button>
      </div>
    );
  };

  /** button.tt-part — the mock chrome classes paint the button itself. */
  const partBtn = (part: ZonePartKey, cls: string, body: React.ReactNode) => {
    const info = ZONE_PARTS.find((p) => p.key === part)!;
    const on = partSel !== null && partSel.elId === el.id && partSel.part === part;
    const hidden = zonePartHidden(el, part);
    return (
      <button
        type="button"
        className={`tt-part${on ? ' tt-part-on' : ''}${hidden ? ' tt-part-hidden' : ''}${cls === '' ? '' : ` ${cls}`}`}
        data-part={part}
        title={info.hint}
        aria-label={info.label}
        aria-pressed={on}
        style={zonePartCss(el, part, SCREEN_W)}
        onClick={(e) => {
          e.stopPropagation();
          onPartSel?.({ elId: el.id, part });
        }}
      >
        {body}
      </button>
    );
  };

  return (
    <div className="tt-anatomy" role="group" aria-label="Card chrome">
      <div className="tt-anatomy-head">
        <span className="tt-anatomy-title">Card chrome</span>
        <span className="tt-anatomy-hint">Click a part to edit it</span>
      </div>
      <div className="tt-anatomy-mock">
        <span
          className={tile ? 'tt-slot tt-slot-pile tt-anat-tile' : 'tt-slot tt-slot-pile'}
          style={{ width: cardW, height: cardH, ...(tile ? undefined : cardCss) }}
        >
          {el.pileBadgeField != null && partBtn('pileBadge', badgeCls, '3')}
          {el.countBadge !== 'none' && partBtn('count', countCls, '× 8')}
          {tile && partBtn('tileName', 'tt-slot-name', 'Card name')}
        </span>
      </div>
      <div className="tt-anatomy-rows">
        {partBtn('caption', 'tt-item-label', (
          <>
            {zoneName}
            <span className="tt-count-tag">×12</span>
          </>
        ))}
        {partBtn('empty', 'tt-empty-note', el.emptyText ?? 'Empty')}
      </div>
      <div className="tt-anat-knobs">
        {knob('Card size', el.cardScale ?? 8, 3, 40, 0.5, (z, v) => ({ ...z, cardScale: v }))}
        {/* Unset gap mirrors the inspector's base (0); ranges match its steppers. */}
        {knob('Gap', el.gap ?? 0, 0, 10, 0.1, (z, v) => ({ ...z, gap: v }))}
        {gridKnobs && knob(
          'Columns', el.columns ?? 0, 0, 12, 1,
          (z, v) => ({ ...z, columns: v === 0 ? null : Math.round(v) }),
          el.columns == null ? 'auto' : String(el.columns),
        )}
        {gridKnobs && knob(
          'Rows', el.rows ?? 0, 0, 12, 1,
          (z, v) => ({ ...z, rows: v === 0 ? null : Math.round(v) }),
          el.rows == null ? 'auto' : String(el.rows),
        )}
        {/* The box stays on the screen: x + w ≤ 100 like every other rect editor. */}
        {knob('Box width', Math.round(el.rect.w * 10) / 10, 4, Math.max(4, Math.round((100 - el.rect.x) * 10) / 10), 1, (z, v) => ({ ...z, rect: { ...z.rect, w: v } }))}
        {knob('Box height', Math.round(el.rect.h * 10) / 10, 4, Math.max(4, Math.round((100 - el.rect.y) * 10) / 10), 1, (z, v) => ({ ...z, rect: { ...z.rect, h: v } }))}
        <span className="tt-anat-note">
          Cards never overflow the element's box — for bigger cards, grow the
          box{gridKnobs ? ' or use fewer columns/rows' : ''}.
        </span>
      </div>
      <button
        type="button"
        className="btn btn-small tt-anatomy-edit"
        title="The card face itself is designed in the Cards panel"
        onClick={(e) => {
          e.stopPropagation();
          onEditCardTemplate?.(el.id);
        }}
      >
        Edit card design
      </button>
    </div>
  );
}

const JUSTIFY: Record<'left' | 'center' | 'right', string> = {
  left: 'flex-start', center: 'center', right: 'flex-end',
};

function textStyle(el: { fontSize: number; color?: string; bold?: boolean; align: 'left' | 'center' | 'right' }, screenW: number): React.CSSProperties {
  return {
    fontSize: (screenW * el.fontSize) / 100,
    fontWeight: el.bold ? 700 : 500,
    color: el.color ?? 'var(--text)',
    textAlign: el.align,
  };
}

function TextBody({ def, el, screenW, sample }: {
  def: GameDef;
  el: TextEl;
  screenW: number;
  sample: GameState | null;
}) {
  // Dynamic text previews its segments: with the live preview they resolve
  // against the sample game exactly like the runner (ids → names); in design
  // view strings render verbatim and expressions as readable ⟨value⟩ chips.
  const content = el.parts
    ? sample !== null
      ? renderTextParts(def, sample, el.parts, SAMPLE_VIEWER_ID)
      : el.parts.map((p, i) =>
          typeof p === 'string'
            ? <span key={i}>{p}</span>
            : <span key={i} className="tt-part-expr">⟨{exprToText(def, p)}⟩</span>)
    : (el.text || 'Text');
  return (
    <span className="tt-el-body tt-text-body" style={{ justifyContent: JUSTIFY[el.align] }}>
      <span style={textStyle(el, screenW)}>{content}</span>
    </span>
  );
}

/** The chronicle: three sample entries (+ a turn separator) at scale. */
function LogBody({ el, screenW }: { el: LogEl; screenW: number }) {
  return (
    <span
      className="tt-el-body tt-log-body"
      style={{ fontSize: (screenW * (el.fontSize ?? 1.3)) / 100 }}
    >
      <span className="tt-log-entry">Robin plays Village</span>
      <span className="tt-log-entry">Robin draws a card</span>
      {el.turnSeparators !== false && <span className="tt-log-sep">— turn 4 —</span>}
      <span className="tt-log-entry">Morgan gains Silver</span>
    </span>
  );
}

function VarTextBody({ def, el, screenW, sample }: {
  def: GameDef;
  el: VarTextEl;
  screenW: number;
  sample: GameState | null;
}) {
  const v = def.variables.find((x) => x.id === el.varId);
  // Live preview: the variable's REAL sample value (viewer-relative seat,
  // the runner's own resolver); design view shows the authored initial.
  const value = sample !== null
    ? formatVarValue(varTextValue(def, sample, el, SAMPLE_VIEWER_ID))
    : v ? String(v.initial) : '⚠';
  return (
    <span className="tt-el-body tt-text-body" style={{ justifyContent: JUSTIFY[el.align] }}>
      <span style={textStyle(el, screenW)}>{`${el.label ?? ''}${value}`}</span>
    </span>
  );
}

/** Counter preview: label, sample value, and −/＋ steppers (dim = unbound). */
function CounterBody({ def, el, screenW, sample }: {
  def: GameDef;
  el: CounterEl;
  screenW: number;
  sample: GameState | null;
}) {
  const v = def.variables.find((x) => x.id === el.varId);
  const value = sample !== null
    ? formatVarValue(varTextValue(def, sample, el, SAMPLE_VIEWER_ID))
    : v ? String(v.initial) : '⚠';
  const label = el.label ?? v?.name ?? '';
  return (
    <span className="tt-el-body tt-counter-body">
      {label !== '' && <span className="tt-ct-label">{label}</span>}
      <span className="tt-ct-row">
        <span className={el.decActionId === null ? 'tt-ct-btn tt-ct-unbound' : 'tt-ct-btn'}>−</span>
        <span
          className="tt-ct-val"
          style={{
            fontSize: (screenW * (el.fontSize ?? 2.2)) / 100,
            fontWeight: el.fontWeight ?? (el.bold ? 800 : 700),
            color: el.color,
          }}
        >
          {value}
        </span>
        <span className={el.incActionId === null ? 'tt-ct-btn tt-ct-unbound' : 'tt-ct-btn'}>＋</span>
      </span>
    </span>
  );
}

function ButtonBody({ el, screenW }: { el: ButtonEl; screenW: number }) {
  return (
    <span className="tt-el-body tt-button-body">
      <span
        className={el.actionId === null ? 'tt-btn-sample tt-btn-unbound' : 'tt-btn-sample'}
        style={{ fontSize: (screenW * (el.fontSize ?? 1.8)) / 100 }}
      >
        {el.label || 'Button'}
      </span>
    </span>
  );
}

/** Any shape kind with the authored style and a centered label. */
function ShapeBody({ el, style, screenW }: { el: ShapeEl; style: LayoutStyle | undefined; screenW: number }) {
  const css = layoutStyleCss(style);
  const radius = shapeBorderRadius(el.shape, style) ?? css.borderRadius;
  const clip = shapeClipPath(el.shape);
  return (
    <span className="tt-el-body tt-shape-body">
      <span
        className="tt-shape"
        style={{
          ...css,
          ...(radius !== undefined ? { borderRadius: radius } : {}),
          ...(clip !== null ? { clipPath: clip } : {}),
        }}
      >
        {el.label && (
          <span className="tt-shape-label" style={{ fontSize: (screenW * (el.fontSize ?? 1.2)) / 100 }}>
            {el.label}
          </span>
        )}
      </span>
    </span>
  );
}

const LINE_FALLBACK = 'rgba(255,255,255,0.35)';

/** Connector line: orient h/v/down/up, thickness, dash, arrow heads (SVG). */
function LineBody({ el, abs, screenH, style }: {
  el: LineEl;
  abs: PlainRect;
  screenH: number;
  style: LayoutStyle | undefined;
}) {
  const w = Math.max(1, (abs.w / 100) * SCREEN_W);
  const h = Math.max(1, (abs.h / 100) * screenH);
  const color = style?.borderColor ?? LINE_FALLBACK;
  const t = Math.max(1, el.thickness);
  const ends = {
    h: { x1: 0, y1: h / 2, x2: w, y2: h / 2 },
    v: { x1: w / 2, y1: 0, x2: w / 2, y2: h },
    down: { x1: 0, y1: 0, x2: w, y2: h },
    up: { x1: 0, y1: h, x2: w, y2: 0 },
  }[el.orient];
  const arrow = el.arrow ?? 'none';
  const markerId = `tt-arrow-${el.id}`;
  const arrowSize = t * 2.5 + 5;
  return (
    <span className="tt-el-body tt-line-body" aria-hidden="true">
      <svg className="tt-line-svg" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none">
        {arrow !== 'none' && (
          <defs>
            <marker
              id={markerId}
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth={arrowSize}
              markerHeight={arrowSize}
              markerUnits="userSpaceOnUse"
              orient="auto-start-reverse"
            >
              <path d="M 0 0 L 10 5 L 0 10 z" fill={color} />
            </marker>
          </defs>
        )}
        <line
          x1={ends.x1} y1={ends.y1} x2={ends.x2} y2={ends.y2}
          stroke={color}
          strokeWidth={t}
          strokeDasharray={el.dashed ? `${t * 3} ${t * 2}` : undefined}
          markerEnd={arrow !== 'none' ? `url(#${markerId})` : undefined}
          markerStart={arrow === 'both' ? `url(#${markerId})` : undefined}
        />
      </svg>
    </span>
  );
}
