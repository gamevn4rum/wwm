/** The six squad boxes of a GvG formation, in the order they are laid out. */
export type BoxId = 'cong1' | 'cong2' | 'cong3' | 'thu1' | 'thu2' | 'thu3';

export interface FormationBox {
  id: BoxId;
  label: string;
  /** Which colour family the box wears. */
  side: 'cong' | 'thu';
}

export const FORMATION_BOXES: readonly FormationBox[] = [
  { id: 'cong1', label: 'Công 1', side: 'cong' },
  { id: 'cong2', label: 'Công 2', side: 'cong' },
  { id: 'cong3', label: 'Công 3', side: 'cong' },
  { id: 'thu1', label: 'Thủ 1', side: 'thu' },
  { id: 'thu2', label: 'Thủ 2', side: 'thu' },
  { id: 'thu3', label: 'Thủ 3', side: 'thu' },
];

/** Slots per box. Slot 0 is the leader. */
export const SLOTS_PER_BOX = 6;

/** A member the commander can drag. `key` is stable across reloads: `m:<member id>` for someone on
 *  the roster, `d:<handle>` for a responder who is not. */
export interface PoolMember {
  key: string;
  name: string;
  /** Combat role (tank | dps | healer) — no longer drawn on the chip, kept for the tooltip. */
  mainRole: string | null;
  /** `MemberPath` ids — the two icons on the chip. */
  mainPath: string | null;
  subPath: string | null;
  team: string | null;
  onRoster: boolean;
}

export interface FormationEvent {
  eventId: string;
  title: string;
  eventType: string;
  startsAtUtc: string | null;
}

/** One of a GvG night's time slots, as the RSVP asks it. */
export interface GvgSlot {
  id: string;
  label: string;
}

/** `event` is null when there is no upcoming GvG/Event: `roster` then holds everyone. With an event,
 *  `unregistered` (roster members who answered neither Có nor Không) and `declined` (Không) are the
 *  reserves a commander can still pull in. A GvG also carries its time `slots` and the one this pool
 *  is for: `going` is who can make it, `otherSlot` who said Có only to the other. */
export interface FormationPool {
  event: FormationEvent | null;
  slots?: GvgSlot[] | null;
  slot?: string | null;
  going: PoolMember[];
  otherSlot?: PoolMember[];
  unregistered?: PoolMember[];
  declined?: PoolMember[];
  roster: PoolMember[];
}

export interface ShareChannel {
  id: string;
  name: string;
  position: number;
}

/** Member keys per box, one entry per slot (null = empty). */
export type FormationLayout = Record<BoxId, (string | null)[]>;

export function emptyLayout(): FormationLayout {
  const layout = {} as FormationLayout;
  for (const box of FORMATION_BOXES) layout[box.id] = Array<string | null>(SLOTS_PER_BOX).fill(null);
  return layout;
}

/** Where a drag started or ended. */
export type DropTarget =
  | { kind: 'pool' }
  | { kind: 'slot'; box: BoxId; idx: number };

// ── Row plans: what each seat does through the match ─────────────────────────────────────────────

/** The three phases a seat changes build for, then the three it is given a job in. */
export const BUILD_PHASES = ['Trụ', 'Ngỗng', 'Cây'] as const;
export const TASK_PHASES = ['Rừng', 'Boss 25', 'Boss 15'] as const;
export const PHASES = 3;

/** A seat's job in one phase. Rừng is "far / near / anywhere"; the bosses are "on the boss / the
 *  ambush / the tree / anywhere". */
export type TaskId = 'far' | 'near' | 'boss' | 'ambu' | 'tree' | 'flex';

export interface TaskOption {
  id: TaskId;
  label: string;
  /** Drawn in the cell instead of the label. */
  face?: string;
}

const TASK: Record<TaskId, TaskOption> = {
  far: { id: 'far', label: 'Xa' },
  near: { id: 'near', label: 'Gần' },
  boss: { id: 'boss', label: 'Boss' },
  // A medic's red cross: the glyph is plain text so the stylesheet can paint it red (an emoji
  // would bring its own colours, and no emoji is just a red cross).
  ambu: { id: 'ambu', label: 'Ambu', face: '✚' },
  tree: { id: 'tree', label: 'Cây' },
  flex: { id: 'flex', label: 'flex' },
};

/** What each task column offers — only the values the commanders' sheet uses there. */
export const TASK_CHOICES: readonly (readonly TaskOption[])[] = [
  [TASK.far, TASK.near, TASK.flex],
  [TASK.boss, TASK.ambu, TASK.tree, TASK.flex],
  [TASK.boss, TASK.ambu, TASK.tree, TASK.flex],
];

export function taskOption(id: string | null | undefined): TaskOption | null {
  return id && id in TASK ? TASK[id as TaskId] : null;
}

/** One seat: a martial path per build phase, a job per task phase (null = not set). The plan
 *  belongs to the seat, not to whoever sits in it — moving a name leaves the plan where it was. */
export interface RowPlan {
  builds: (string | null)[];
  tasks: (TaskId | null)[];
}

export type FormationPlans = Record<BoxId, RowPlan[]>;

type Preset = [TaskId, TaskId, TaskId];

/**
 * The standing jobs, from the commanders' sheet (rows A–E): the leader takes row A, seats 1–4 take
 * B–E, and seat 5 — which the sheet does not have — repeats E.
 */
const SHEET_TASKS: Record<BoxId, Preset[]> = {
  cong1: [['far', 'ambu', 'ambu'], ['far', 'boss', 'flex'], ['far', 'boss', 'flex'], ['near', 'boss', 'flex'], ['near', 'boss', 'flex']],
  cong2: [['flex', 'boss', 'flex'], ['flex', 'boss', 'flex'], ['flex', 'boss', 'flex'], ['flex', 'ambu', 'ambu'], ['flex', 'ambu', 'ambu']],
  cong3: [['far', 'boss', 'flex'], ['far', 'boss', 'flex'], ['far', 'boss', 'flex'], ['near', 'ambu', 'ambu'], ['near', 'boss', 'flex']],
  thu1: [['far', 'boss', 'boss'], ['far', 'boss', 'boss'], ['far', 'boss', 'boss'], ['near', 'boss', 'boss'], ['near', 'boss', 'boss']],
  thu2: [['flex', 'flex', 'tree'], ['flex', 'flex', 'tree'], ['flex', 'flex', 'tree'], ['flex', 'flex', 'tree'], ['flex', 'flex', 'tree']],
  thu3: [['far', 'boss', 'flex'], ['far', 'boss', 'flex'], ['far', 'boss', 'flex'], ['near', 'boss', 'flex'], ['near', 'boss', 'flex']],
};

export function presetPlan(box: BoxId, idx: number): RowPlan {
  const rows = SHEET_TASKS[box];
  return { builds: [null, null, null], tasks: [...rows[Math.min(idx, rows.length - 1)]] };
}

export function presetPlans(): FormationPlans {
  const plans = {} as FormationPlans;
  for (const box of FORMATION_BOXES)
    plans[box.id] = Array.from({ length: SLOTS_PER_BOX }, (_, i) => presetPlan(box.id, i));
  return plans;
}

/** The shared save: who is where, what each seat does, and who saved it when. `inherited` means it
 *  was saved for an earlier match and is only the starting point for this one. `plans` is null for a
 *  save from before seats had plans. */
export interface SavedFormation {
  layout: FormationLayout;
  plans: FormationPlans | null;
  savedBy: string;
  savedAtUtc: string;
  inherited: boolean;
}

/** `SavedFormation` as the API sends it, before it is checked. */
export interface SavedFormationDto {
  boxes?: Record<string, unknown>;
  plans?: Record<string, unknown>;
  savedBy: string;
  savedAtUtc: string;
  inherited?: boolean;
}
