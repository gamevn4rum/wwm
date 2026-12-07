import { Injectable, inject } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable, firstValueFrom } from 'rxjs';
import { apiUrl } from '../../../core/api';
import { martialPathOption } from '../../../core/models/martial-path';
import {
  FORMATION_BOXES, FormationLayout, FormationPlans, FormationPool, PHASES, SLOTS_PER_BOX,
  SavedFormation, SavedFormationDto, ShareChannel, TaskId, emptyLayout, taskOption,
} from './gvg-formation.models';

const CHANNEL_KEY = 'gv_gvg_share_channel';

/**
 * Talks to the API for the formation modal. The formation is saved on the server, one per match and
 * shared by every commander; only the last-used share channel stays in localStorage, guarded because
 * storage can be blocked or full.
 */
@Injectable({ providedIn: 'root' })
export class GvgFormationService {
  private readonly http = inject(HttpClient);

  /** `eventId` names the match to form for; without one the API picks the next one itself. `slot`
   *  picks a GvG night's time slot; without one the API takes the first. */
  getPool(eventId?: string | null, slot?: string | null): Observable<FormationPool> {
    const query = toQuery(eventId, slot);
    return this.http.get<FormationPool>(apiUrl(`/commander/gvg/formation-pool${query}`));
  }

  getChannels(): Observable<ShareChannel[]> {
    return this.http.get<ShareChannel[]>(apiUrl('/commander/discord/channels'));
  }

  share(image: Blob, channelId: string, eventTitle: string): Observable<{ messageId: string | null }> {
    const body = new FormData();
    body.append('image', image, 'formation.png');
    body.append('channelId', channelId);
    body.append('eventTitle', eventTitle);
    return this.http.post<{ messageId: string | null }>(apiUrl('/commander/gvg/formation/share'), body);
  }

  /** The shared formation for a match, or null when nobody has saved one. When that match has none
   *  yet the API hands back the most recently saved of any match, flagged `inherited`. Anything the
   *  server sent that is not a valid slot, path or task is dropped rather than trusted. */
  async loadSaved(eventId: string | null, slot: string | null): Promise<SavedFormation | null> {
    const query = toQuery(eventId, slot);
    const res = await firstValueFrom(
      this.http.get<{ formation: SavedFormationDto | null }>(apiUrl(`/commander/gvg/formation${query}`)),
    );
    const parsed = res.formation;
    if (!parsed?.boxes) return null;
    const layout = emptyLayout();
    for (const box of FORMATION_BOXES) {
      const slots = parsed.boxes[box.id];
      if (!Array.isArray(slots)) continue;
      for (let i = 0; i < SLOTS_PER_BOX; i++) {
        const key = slots[i];
        layout[box.id][i] = typeof key === 'string' && key ? key : null;
      }
    }
    return {
      layout,
      plans: readPlans(parsed.plans),
      savedBy: parsed.savedBy,
      savedAtUtc: parsed.savedAtUtc,
      inherited: !!parsed.inherited,
    };
  }

  /** Overwrites the shared formation of this match (`null` = the no-event, whole-roster one) — of
   *  its time slot, for a GvG night. */
  saveFormation(
    eventId: string | null,
    slot: string | null,
    layout: FormationLayout,
    plans: FormationPlans,
  ): Promise<unknown> {
    return firstValueFrom(
      this.http.put(apiUrl('/commander/gvg/formation'), {
        eventId: eventId ?? '',
        slot: slot ?? '',
        boxes: layout,
        plans,
      }),
    );
  }

  loadChannelId(): string | null {
    try { return localStorage.getItem(CHANNEL_KEY); } catch { return null; }
  }

  saveChannelId(id: string): void {
    try { localStorage.setItem(CHANNEL_KEY, id); } catch { /* a convenience only */ }
  }
}

function toQuery(eventId: string | null | undefined, slot: string | null | undefined): string {
  const params = new URLSearchParams();
  if (eventId) params.set('eventId', eventId);
  if (slot) params.set('slot', slot);
  const query = params.toString();
  return query ? `?${query}` : '';
}

/** The seats' plans as saved, or null when the save has none — one from before seats had plans held
 *  member key → badge, which has no box ids in it. */
function readPlans(raw: Record<string, unknown> | undefined): FormationPlans | null {
  if (!raw || !FORMATION_BOXES.some((b) => Array.isArray(raw[b.id]))) return null;
  const phases = (value: unknown, valid: (v: string) => boolean): (string | null)[] =>
    Array.from({ length: PHASES }, (_, i) => {
      const v = Array.isArray(value) ? value[i] : null;
      return typeof v === 'string' && valid(v) ? v : null;
    });
  const plans = {} as FormationPlans;
  for (const box of FORMATION_BOXES) {
    const rows = Array.isArray(raw[box.id]) ? (raw[box.id] as unknown[]) : [];
    plans[box.id] = Array.from({ length: SLOTS_PER_BOX }, (_, i) => {
      const row = (rows[i] ?? {}) as { builds?: unknown; tasks?: unknown };
      return {
        builds: phases(row.builds, (v) => !!martialPathOption(v)),
        tasks: phases(row.tasks, (v) => !!taskOption(v)) as (TaskId | null)[],
      };
    });
  }
  return plans;
}
