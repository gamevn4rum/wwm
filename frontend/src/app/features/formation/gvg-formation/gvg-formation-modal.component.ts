import {
  Component,
  HostListener,
  OnDestroy,
  OnInit,
  computed,
  inject,
  input,
  output,
  signal,
  ChangeDetectionStrategy,
} from '@angular/core';
import {
  CdkDrag,
  CdkDragDrop,
  CdkDragPlaceholder,
  CdkDropList,
  CdkDropListGroup,
} from '@angular/cdk/drag-drop';
import { FormsModule } from '@angular/forms';
import { firstValueFrom } from 'rxjs';
import { HttpErrorResponse } from '@angular/common/http';
import { captureScale, toBlob } from '../../../core/utils/card-shot';
import { cardFontCss } from '../../../core/utils/card-fonts';
import { MARTIAL_PATHS, martialPathOption } from '../../../core/models/martial-path';
import { PathIconComponent } from '../../../shared/components/path-icon/path-icon.component';
import { GvgChipComponent } from './gvg-chip.component';
import { GvgFormationService } from './gvg-formation.service';
import {
  BUILD_PHASES,
  BoxId,
  DropTarget,
  FORMATION_BOXES,
  FormationLayout,
  FormationPlans,
  FormationPool,
  PoolMember,
  SLOTS_PER_BOX,
  ShareChannel,
  TASK_CHOICES,
  TASK_PHASES,
  TaskId,
  TaskOption,
  emptyLayout,
  presetPlans,
  taskOption,
} from './gvg-formation.models';

/** The open cell dropdown: which seat, which column, and where on screen to draw it. */
interface CellMenu {
  box: BoxId;
  idx: number;
  kind: 'build' | 'task';
  phase: number;
  x: number;
  y: number;
}

type Busy = 'idle' | 'working' | 'done' | 'failed';

const ERROR_TEXT: Record<string, string> = {
  channel_not_allowed: 'Kênh này không nằm trong danh mục cho phép.',
  no_bot_token: 'API chưa cấu hình bot Discord.',
  discord_unavailable: 'Discord từ chối hoặc không phản hồi.',
  image_too_large: 'Ảnh quá lớn.',
};

/**
 * "Form GvG Team": the commander drags the people who said yes (or everyone, when no match is
 * coming) into six boxes of six — Công in the left column, Thủ in the right — gives every seat its
 * build for Trụ / Ngỗng / Cây and its job for Rừng / Boss 25 / Boss 15, saves it for every commander
 * to share, and copies or posts the picture.
 */
@Component({
  selector: 'app-gvg-formation-modal',
  standalone: true,
  imports: [
    PathIconComponent,
    CdkDropListGroup,
    CdkDropList,
    CdkDrag,
    CdkDragPlaceholder,
    FormsModule,
    GvgChipComponent,
  ],
  templateUrl: './gvg-formation-modal.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrls: ['./gvg-formation-modal.component.scss'],
})
export class GvgFormationModalComponent implements OnInit, OnDestroy {
  private readonly service = inject(GvgFormationService);

  /** The match to form for. Empty — the page's own button — leaves the choice to the API, which
   *  takes the next one. The embed route fills it from the RSVP post the link came from. */
  readonly eventId = input<string | null>(null);

  readonly closed = output<void>();

  readonly boxes = FORMATION_BOXES;
  readonly buildPhases = BUILD_PHASES;
  readonly taskPhases = TASK_PHASES;
  readonly phaseIndexes = [0, 1, 2];
  readonly paths = MARTIAL_PATHS;
  readonly slotIndexes = Array.from({ length: SLOTS_PER_BOX }, (_, i) => i);

  readonly loading = signal(true);
  readonly loadError = signal<string | null>(null);
  readonly pool = signal<FormationPool | null>(null);
  readonly layout = signal<FormationLayout>(emptyLayout());
  readonly plans = signal<FormationPlans>(presetPlans());
  readonly filter = signal('');
  readonly unregisteredOpen = signal(false);
  readonly declinedOpen = signal(false);
  readonly otherSlotOpen = signal(false);
  /** A GvG night's time slot this formation is for; null for anything else. */
  readonly slot = signal<string | null>(null);
  readonly switchingSlot = signal(false);
  readonly hover = signal<string | null>(null);
  readonly cellMenu = signal<CellMenu | null>(null);
  readonly note = signal<string | null>(null);

  readonly channels = signal<ShareChannel[]>([]);
  readonly channelId = signal('');

  readonly copyState = signal<Busy>('idle');
  readonly copyText = signal('');
  readonly shareState = signal<Busy>('idle');
  readonly shareText = signal('');
  readonly saveText = signal('');
  readonly saving = signal(false);

  private noteTimer: ReturnType<typeof setTimeout> | null = null;
  /** The board as last loaded or saved, to tell whether switching slot would lose anything. */
  private snapshot = '';

  /** Every member that can be placed, by key. */
  private readonly byKey = computed(() => {
    const map = new Map<string, PoolMember>();
    const p = this.pool();
    if (p)
      for (const m of [
        ...p.going,
        ...(p.otherSlot ?? []),
        ...(p.unregistered ?? []),
        ...(p.declined ?? []),
        ...p.roster,
      ])
        map.set(m.key, m);
    return map;
  });

  private readonly placed = computed(() => {
    const keys = new Set<string>();
    for (const slots of Object.values(this.layout())) for (const k of slots) if (k) keys.add(k);
    return keys;
  });

  readonly hasEvent = computed(() => !!this.pool()?.event);
  readonly going = computed(() => this.unplaced(this.pool()?.going ?? []));
  readonly unregistered = computed(() => this.unplaced(this.pool()?.unregistered ?? []));
  readonly declined = computed(() => this.unplaced(this.pool()?.declined ?? []));
  readonly otherSlot = computed(() => this.unplaced(this.pool()?.otherSlot ?? []));
  readonly slots = computed(() => this.pool()?.slots ?? []);
  readonly slotLabel = computed(
    () => this.slots().find((s) => s.id === this.slot())?.label ?? null,
  );
  readonly everyone = computed(() => {
    const q = this.filter().trim().toLowerCase();
    return this.unplaced(this.pool()?.roster ?? []).filter(
      (m) => !q || m.name.toLowerCase().includes(q),
    );
  });

  /** The event's title as the form shows it: an RSVP post is named "Điểm danh … | <the match>",
   *  and the roll-call half before the bar is the post's business, not the formation's. Nothing
   *  after the bar means nothing to show: the slot and the date already say which match it is. */
  readonly matchTitle = computed(() => {
    const title = this.pool()?.event?.title?.trim() ?? '';
    const bar = title.indexOf('|');
    return bar >= 0 ? title.slice(bar + 1).trim() : title;
  });

  readonly headline = computed(() => {
    const ev = this.pool()?.event;
    if (!ev) return 'Tất cả thành viên';
    const slot = this.slotLabel();
    return ['RSVP Có', slot, this.matchTitle()].filter(Boolean).join(' · ');
  });

  /** "Thứ Bảy, 26/10 20:00" in Vietnam time, whatever the commander's own zone is. A GvG night says
   *  the day and the chosen slot instead of the post's start time, which is neither slot's. */
  readonly startText = computed(() => {
    const iso = this.pool()?.event?.startsAtUtc;
    if (!iso) return '';
    const utc = /[zZ]|[+-]\d\d:\d\d$/.test(iso) ? iso : `${iso}Z`;
    const slot = this.slotLabel();
    const text = new Intl.DateTimeFormat('vi-VN', {
      timeZone: 'Asia/Ho_Chi_Minh',
      weekday: 'long',
      day: '2-digit',
      month: '2-digit',
      ...(slot ? {} : { hour: '2-digit', minute: '2-digit', hour12: false }),
    }).format(new Date(utc));
    return slot ? `${text} · ${slot}` : text;
  });

  readonly shotTitle = computed(() => {
    const ev = this.pool()?.event;
    const slot = this.slotLabel();
    if (!ev) return 'Đội hình GvG';
    const head = slot ? `Đội hình GvG ${slot}` : 'Đội hình GvG';
    return [head, this.matchTitle()].filter(Boolean).join(' · ');
  });

  async ngOnInit(): Promise<void> {
    document.body.style.overflow = 'hidden';
    this.channelId.set(this.service.loadChannelId() ?? '');

    // The channel list is independent of the pool: a failure there only disables Share.
    firstValueFrom(this.service.getChannels())
      .then((list) => {
        this.channels.set(list);
        if (!list.some((c) => c.id === this.channelId())) this.channelId.set('');
      })
      .catch(() => this.channels.set([]));

    try {
      await this.loadSlot(null);
    } catch (err) {
      this.loadError.set(
        err instanceof HttpErrorResponse && err.status === 403
          ? 'Bạn không có quyền (cần Commander trở lên).'
          : 'Không tải được danh sách thành viên.',
      );
    } finally {
      this.loading.set(false);
    }
  }

  /** Loads the pool and the saved board of one time slot (null = whichever the API starts with). */
  private async loadSlot(slot: string | null): Promise<void> {
    const pool = await firstValueFrom(this.service.getPool(this.eventId(), slot));
    this.pool.set(pool);
    this.slot.set(pool.slot ?? null);
    this.layout.set(emptyLayout());
    this.plans.set(presetPlans());
    this.note.set(null);
    await this.restoreSaved();
    this.snapshot = this.boardText();
  }

  /** Each slot is its own match with its own formation: switching loads that one. Unsaved changes
   *  to the board on screen are asked about first. */
  async selectSlot(id: string): Promise<void> {
    if (id === this.slot() || this.switchingSlot()) return;
    if (this.boardText() !== this.snapshot && !confirm('Đội hình khung giờ này chưa lưu. Vẫn chuyển?'))
      return;
    this.closeMenu();
    this.switchingSlot.set(true);
    try {
      await this.loadSlot(id);
    } catch {
      this.note.set('Không tải được khung giờ này.');
    } finally {
      this.switchingSlot.set(false);
    }
  }

  private boardText(): string {
    return JSON.stringify([this.layout(), this.plans()]);
  }

  ngOnDestroy(): void {
    document.body.style.overflow = '';
    if (this.noteTimer) clearTimeout(this.noteTimer);
  }

  @HostListener('document:keydown.escape')
  onEscape(): void {
    if (this.cellMenu()) {
      this.closeMenu();
      return;
    }
    this.closed.emit();
  }

  /** A press anywhere else puts the dropdown away; the badge itself stops the event. */
  @HostListener('document:pointerdown')
  onPointerDown(): void {
    this.closeMenu();
  }

  /** The menu is pinned to the viewport, so anything that moves the badge under it — the boxes
   *  scrolling (the template calls this too), the window resizing — has to put it away. */
  @HostListener('window:resize')
  onViewportMoved(): void {
    this.closeMenu();
  }

  memberAt(box: BoxId, idx: number): PoolMember | null {
    const key = this.layout()[box][idx];
    return key ? (this.byKey().get(key) ?? null) : null;
  }

  // ── Drag and drop ────────────────────────────────────────────────────────────────────────────

  slotTarget(box: BoxId, idx: number): DropTarget {
    return { kind: 'slot', box, idx };
  }
  readonly poolTarget: DropTarget = { kind: 'pool' };

  hoverId(box: BoxId, idx: number): string {
    return `${box}:${idx}`;
  }

  /**
   * The state is the source of truth, so CDK's own array transfer is not used. Dropping a pool chip
   * on a filled slot puts the occupant back in the pool (it is simply no longer placed); dropping a
   * boxed chip on another slot swaps; dropping it on the pool empties its slot.
   */
  drop(ev: CdkDragDrop<DropTarget>): void {
    this.hover.set(null);
    const key = ev.item.data as string;
    const from = ev.previousContainer.data;
    const to = ev.container.data;
    if (!key || !from || !to) return;
    if (from.kind === 'pool' && to.kind === 'pool') return;
    if (from.kind === 'slot' && to.kind === 'slot' && from.box === to.box && from.idx === to.idx)
      return;

    const next = this.cloneLayout();
    if (to.kind === 'slot') {
      const displaced = next[to.box][to.idx];
      next[to.box][to.idx] = key;
      this.fillBuilds(to.box, to.idx, key);
      if (from.kind === 'slot') {
        next[from.box][from.idx] = displaced;
        if (displaced) this.fillBuilds(from.box, from.idx, displaced);
      }
    } else if (from.kind === 'slot') {
      next[from.box][from.idx] = null;
    }
    this.layout.set(next);
  }

  clear(): void {
    this.layout.set(emptyLayout());
    this.plans.set(presetPlans());
    this.closeMenu();
    this.saveText.set('');
  }

  // ── Seat plans ───────────────────────────────────────────────────────────────────────────────

  buildAt(box: BoxId, idx: number, phase: number): string | null {
    return this.plans()[box][idx].builds[phase];
  }

  taskAt(box: BoxId, idx: number, phase: number): TaskOption | null {
    return taskOption(this.plans()[box][idx].tasks[phase]);
  }

  pathLabel(slug: string | null): string {
    return slug ? (martialPathOption(slug)?.label ?? slug) : 'Chưa chọn';
  }

  /** What the open dropdown offers: every path for a build, the column's own jobs for a task. */
  menuTasks(menu: CellMenu): readonly TaskOption[] {
    return TASK_CHOICES[menu.phase];
  }

  menuValue(menu: CellMenu): string | null {
    const plan = this.plans()[menu.box][menu.idx];
    return menu.kind === 'build' ? plan.builds[menu.phase] : plan.tasks[menu.phase];
  }

  isMenuFor(box: BoxId, idx: number, kind: CellMenu['kind'], phase: number): boolean {
    const m = this.cellMenu();
    return !!m && m.box === box && m.idx === idx && m.kind === kind && m.phase === phase;
  }

  /**
   * Opens the dropdown under the cell. Fixed to the viewport rather than positioned inside the
   * row, because the box clips its own overflow and the boxes scroll — a menu drawn in the row
   * would be cut off at the first box edge it reached.
   */
  openMenu(ev: MouseEvent, box: BoxId, idx: number, kind: CellMenu['kind'], phase: number): void {
    ev.stopPropagation();
    if (this.isMenuFor(box, idx, kind, phase)) {
      this.closeMenu();
      return;
    }
    const rect = (ev.currentTarget as HTMLElement).getBoundingClientRect();
    // A build menu is a 5-wide grid of the 15 paths plus a clear row; a task menu is a short list.
    const width = kind === 'build' ? 196 : 112;
    const height = kind === 'build' ? 4 * 36 + 40 : (TASK_CHOICES[phase].length + 1) * 30 + 8;
    this.cellMenu.set({
      box,
      idx,
      kind,
      phase,
      x: Math.max(8, Math.min(rect.left, window.innerWidth - width - 8)),
      y:
        rect.bottom + height > window.innerHeight
          ? Math.max(8, rect.top - height)
          : rect.bottom + 4,
    });
  }

  closeMenu(): void {
    this.cellMenu.set(null);
  }

  /** Sets the open cell to `value` (null clears it). A cleared cell stays clear — nothing refills
   *  it until somebody new is dropped into the seat. */
  setCell(value: string | null): void {
    const menu = this.cellMenu();
    if (!menu) return;
    this.updatePlan(menu.box, menu.idx, (plan) => {
      if (menu.kind === 'build') plan.builds[menu.phase] = value;
      else plan.tasks[menu.phase] = value as TaskId | null;
    });
    this.closeMenu();
  }

  /** Fills the seat's empty builds with the member's main path; a build already there is kept. */
  private fillBuilds(box: BoxId, idx: number, key: string): void {
    const path = this.byKey().get(key)?.mainPath;
    if (!path || !this.plans()[box][idx].builds.includes(null)) return;
    this.updatePlan(box, idx, (plan) => {
      plan.builds = plan.builds.map((b) => b ?? path);
    });
  }

  private updatePlan(box: BoxId, idx: number, change: (plan: FormationPlans[BoxId][number]) => void): void {
    const all = this.plans();
    const row = all[box][idx];
    const plan = { builds: [...row.builds], tasks: [...row.tasks] };
    change(plan);
    const rows = [...all[box]];
    rows[idx] = plan;
    this.plans.set({ ...all, [box]: rows });
  }

  // ── Save ─────────────────────────────────────────────────────────────────────────────────────

  /** Saves to the server, where it replaces the match's shared formation for every commander. */
  async save(): Promise<void> {
    if (this.saving()) return;
    this.saving.set(true);
    this.saveText.set('Đang lưu…');
    try {
      await this.service.saveFormation(
        this.pool()?.event?.eventId ?? null,
        this.slot(),
        this.layout(),
        this.plans(),
      );
      this.snapshot = this.boardText();
      this.saveText.set('Đã lưu cho cả đội');
    } catch {
      this.saveText.set('Không lưu được');
    } finally {
      this.saving.set(false);
    }
    setTimeout(() => this.saveText.set(''), 3000);
  }

  /**
   * Puts the shared formation back, dropping anyone who is not in this match's pool — their slot is
   * left empty. For a match nobody has saved yet this is the most recent formation of any match. A
   * failed read leaves an empty board: the commander can still build one and save it.
   */
  private async restoreSaved(): Promise<void> {
    let saved;
    try {
      saved = await this.service.loadSaved(this.pool()?.event?.eventId ?? null, this.slot());
    } catch {
      this.note.set('Không tải được đội hình đã lưu.');
      return;
    }
    if (!saved) return;
    const known = this.byKey();
    let dropped = 0;
    const layout = emptyLayout();
    const seen = new Set<string>();
    for (const box of FORMATION_BOXES) {
      for (let i = 0; i < SLOTS_PER_BOX; i++) {
        const key = saved.layout[box.id][i];
        if (!key) continue;
        if (!known.has(key) || seen.has(key)) {
          dropped++;
          continue;
        }
        seen.add(key);
        layout[box.id][i] = key;
      }
    }
    this.layout.set(layout);
    // A save from before seats had plans starts from the sheet's jobs, and the people in it get
    // their main path in every build, as if they had just been dropped in.
    this.plans.set(saved.plans ?? presetPlans());
    if (!saved.plans)
      for (const box of FORMATION_BOXES)
        layout[box.id].forEach((key, i) => key && this.fillBuilds(box.id, i, key));

    const when = new Intl.DateTimeFormat('vi-VN', {
      timeZone: 'Asia/Ho_Chi_Minh',
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(
      new Date(
        /[zZ]|[+-]\d\d:\d\d$/.test(saved.savedAtUtc) ? saved.savedAtUtc : `${saved.savedAtUtc}Z`,
      ),
    );
    const parts = [
      saved.inherited
        ? `Lấy đội hình gần nhất làm mẫu (${saved.savedBy}, ${when}); bấm Lưu để chốt cho trận này.`
        : `Đội hình đã lưu bởi ${saved.savedBy} lúc ${when}.`,
    ];
    if (dropped > 0) parts.push(`${dropped} người không đăng ký trận này đã được bỏ ra.`);
    this.note.set(parts.join(' '));
  }

  // ── Picture: copy and share ──────────────────────────────────────────────────────────────────

  /**
   * Photographs the boxes without their empty rows. The live block is captured, with a class on it
   * for the duration that hides the empty rows, so the picture is laid out and measured at its
   * trimmed height. (An earlier version cloned the block off-screen and removed the rows there;
   * that came out cropped to a sliver, where capturing the real element has always been fine.)
   * The rows keep their numbers, so a box with only slots 1 and 4 filled still reads as 1 and 4.
   */
  private async capture(): Promise<Blob | null> {
    const el = document.getElementById('gvg-formation-shot');
    if (!el) return null;
    this.closeMenu();

    // Fetched before the rows are hidden, so they are gone only while the picture is rendered.
    const fontEmbedCSS = await cardFontCss();

    el.classList.add('capturing');
    try {
      // Reading the size forces the layout with the rows gone.
      const width = Math.ceil(el.offsetWidth);
      const height = Math.ceil(el.offsetHeight);
      return await toBlob(el, {
        pixelRatio: captureScale(width, height),
        width,
        height,
        backgroundColor: '#f4f6f9',
        fontEmbedCSS,
        // The block's own margin would shift its content down inside the fixed-size picture.
        style: { margin: '0' },
      });
    } finally {
      el.classList.remove('capturing');
    }
  }

  async copy(): Promise<void> {
    if (this.copyState() === 'working') return;
    this.copyState.set('working');
    this.copyText.set('Đang chụp…');
    try {
      const blob = await this.capture();
      if (!blob) throw new Error('empty');
      try {
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
        this.copyText.set('Đã chép vào clipboard');
      } catch {
        this.download(blob);
        this.copyText.set('Clipboard bị chặn — đã tải ảnh về máy');
      }
      this.copyState.set('done');
    } catch {
      this.copyState.set('failed');
      this.copyText.set('Không chụp được ảnh');
    }
    setTimeout(() => {
      this.copyState.set('idle');
      this.copyText.set('');
    }, 3500);
  }

  async share(): Promise<void> {
    const channelId = this.channelId();
    if (!channelId || this.shareState() === 'working') return;
    this.shareState.set('working');
    this.shareText.set('Đang gửi…');
    try {
      const blob = await this.capture();
      if (!blob) throw new Error('empty');
      const title = [this.matchTitle(), this.slotLabel()].filter(Boolean).join(' · ');
      await firstValueFrom(this.service.share(blob, channelId, title));
      const name = this.channels().find((c) => c.id === channelId)?.name;
      this.shareState.set('done');
      this.shareText.set(name ? `Đã gửi vào #${name}` : 'Đã gửi');
    } catch (err) {
      this.shareState.set('failed');
      const code =
        err instanceof HttpErrorResponse ? (err.error?.error as string | undefined) : undefined;
      this.shareText.set((code && ERROR_TEXT[code]) || 'Gửi không thành công');
    }
    setTimeout(() => {
      this.shareState.set('idle');
      this.shareText.set('');
    }, 4500);
  }

  onChannelChange(id: string): void {
    this.channelId.set(id);
    if (id) this.service.saveChannelId(id);
  }

  private download(blob: Blob): void {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'doi-hinh-gvg.png';
    a.click();
    URL.revokeObjectURL(url);
  }

  private unplaced(list: PoolMember[]): PoolMember[] {
    const placed = this.placed();
    return list.filter((m) => !placed.has(m.key));
  }

  private cloneLayout(): FormationLayout {
    const copy = {} as FormationLayout;
    for (const [box, slots] of Object.entries(this.layout())) copy[box as BoxId] = [...slots];
    return copy;
  }
}
