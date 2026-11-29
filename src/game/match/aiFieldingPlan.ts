import { fieldPositions, type FieldPosition } from "../players/types";
import { minimumStartingAptitude } from "./config";
import type { FielderChangeContext, FieldingAssignment, MatchFielder } from "./types";

export const compareFielderIds = (a: MatchFielder, b: MatchFielder) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0;

export function canField(player: MatchFielder, position: FieldPosition) {
  return player.positionAptitudes[position] >= minimumStartingAptitude;
}

export interface AIFieldingPlan {
  readonly assignments: readonly FieldingAssignment[];
  readonly replacements: number;
}

/**
 * DH枠を固定し、打順枠と守備位置の完全割当を探す。
 * 直前の位置を優先し、現出場者だけで成立しない場合に限り、未確定枠へ控えを加える。
 */
export function planAIFielding(
  context: FielderChangeContext, changes: ReadonlyMap<number, MatchFielder> = new Map(),
): AIFieldingPlan | null {
  const chosen = new Set([...changes.values()].map(p => p.id));
  const bench = context.availableFielders.filter(p => !chosen.has(p.id)).sort(compareFielderIds);
  const slots = context.lineup.battingOrder.flatMap((entry, i) => {
    if (entry.position === "DH") return [];
    const player = changes.get(i + 1) ?? context.activeFielders[i];
    const preferred = context.preferredPositions[i];
    const positions = [...fieldPositions].sort((a, b) => Number(b === preferred) - Number(a === preferred));
    return [{entry, slot: i + 1, player, positions, pending: entry.position === null || changes.has(i + 1)}];
  });
  const direct = slots.map(s => s.positions[0]);
  if (new Set(direct).size === slots.length && slots.every((s, i) => canField(s.player, direct[i]))) {
    return {
      assignments: slots.flatMap((s, i) => s.entry.position === direct[i] && s.entry.playerId === s.player.id ? [] :
        [{battingOrderSlot: s.slot, playerId: s.player.id, position: direct[i]}]),
      replacements: 0,
    };
  }
  const rows = slots.map(s => ({
    ...s, choices: s.positions.filter(position => canField(s.player, position))
      .map(position => ({position, player: s.player})),
  })).sort((a, b) => a.choices.length - b.choices.length || a.slot - b.slot);
  const pending = rows.filter(row => row.pending);
  const benchChoices = new Map(pending.map(row => [row.slot, row.positions.flatMap(position =>
    bench.filter(player => canField(player, position)).map(player => ({position, player})))]));
  const coveredPositions = new Set(rows.flatMap(row =>
    [...row.choices, ...(benchChoices.get(row.slot) ?? [])].map(c => c.position)));
  if (coveredPositions.size < slots.length) return null;
  const usedPositions = new Set<FieldPosition>();
  const usedBench = new Set<string>();
  const selected: FieldingAssignment[] = [];

  const failed = new Set<string>();
  function search(i: number, remaining: number): boolean {
    if (i === rows.length) return true;
    const key = JSON.stringify([i, remaining, fieldPositions.filter(p => usedPositions.has(p)), [...usedBench].sort()]);
    if (failed.has(key)) return false;
    const row = rows[i];
    const options = remaining && row.pending
      ? [...row.choices, ...benchChoices.get(row.slot)!] : row.choices;
    for (const {position, player} of options) {
      if (usedPositions.has(position) || usedBench.has(player.id)) continue;
      const benchPlayer = player.id !== row.player.id;
      usedPositions.add(position);
      if (benchPlayer) usedBench.add(player.id);
      selected.push({battingOrderSlot: row.slot, playerId: player.id, position});
      if (search(i + 1, remaining - Number(benchPlayer))) return true;
      selected.pop();
      usedPositions.delete(position);
      if (benchPlayer) usedBench.delete(player.id);
    }
    failed.add(key);
    return false;
  }

  for (let limit = 0; limit <= Math.min(bench.length, pending.length); limit++) {
    if (!search(0, limit)) continue;
    return {
      assignments: selected.filter(({battingOrderSlot, position, playerId}) => {
        const original = context.lineup.battingOrder[battingOrderSlot - 1];
        return original.position !== position || original.playerId !== playerId;
      }).sort((a, b) => a.battingOrderSlot - b.battingOrderSlot),
      replacements: usedBench.size,
    };
  }
  return null;
}
