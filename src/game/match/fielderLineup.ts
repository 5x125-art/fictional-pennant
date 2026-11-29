import { fieldPositions, type Fielder, type FieldPosition, type Player } from "../players/types";
import { minimumStartingAptitude } from "./config";
import { defenseFielder } from "./defense";
import { matchBatter } from "./validate";
import {
  MatchInputError, type DefenseFielder, type FielderChangeEvent, type FieldingAssignment,
  type MatchBatter, type MatchFielder, type MatchLineup, type MatchLineupSlot, type MatchTeamInput,
  type Bases, type PinchRunnerAssignment, type StealCatcher, type ThrowingFielder,
} from "./types";

export class FielderLineup {
  private slots: readonly MatchLineupSlot[];
  private readonly used: Set<string>;
  private readonly removed = new Set<string>();
  private readonly players = new Map<string, Fielder>();
  private readonly batters = new Map<string, MatchBatter>();
  private readonly publicPlayers = new Map<string, MatchFielder>();
  private lastPositions: readonly FieldingAssignment["position"][];
  private readonly dhIndex: number;
  readonly defense = new Map<FieldPosition, DefenseFielder>();
  readonly throwers = new Map<ThrowingFielder["position"], ThrowingFielder>();
  catcher!: StealCatcher;

  constructor(team: MatchTeamInput, index: ReadonlyMap<string, Player>) {
    this.slots = team.battingOrder.map(({playerId, position}) => Object.freeze({playerId, position}));
    this.lastPositions = Object.freeze(team.battingOrder.map(e => e.position));
    this.used = new Set(this.slots.map(slot => slot.playerId));
    this.dhIndex = this.slots.findIndex(slot => slot.position === "DH");
    for (const id of team.availablePlayerIds) {
      const player = index.get(id)!;
      if (player.kind !== "fielder") continue;
      this.players.set(id, player);
      const batter = matchBatter(player);
      this.batters.set(id, batter);
      this.publicPlayers.set(id, Object.freeze({
        ...batter, positionAptitudes: Object.freeze(Object.fromEntries(
          fieldPositions.map(position => [position, player.positionAptitudes[position]]),
        ) as Fielder["positionAptitudes"]),
      }));
    }
    this.refreshDefense();
  }

  batter(index: number) {
    return this.batters.get(this.slots[index].playerId)!;
  }

  activeFielders() {
    return Object.freeze(this.slots.map(slot => this.publicPlayers.get(slot.playerId)!));
  }

  availableFielders() {
    return Object.freeze([...this.publicPlayers.values()].filter(p => !this.used.has(p.id)));
  }

  snapshot(): MatchLineup {
    return Object.freeze({
      battingOrder: Object.freeze([...this.slots]),
      appearedPlayerIds: Object.freeze([...this.used]),
      removedPlayerIds: Object.freeze([...this.removed]),
      availableFielderIds: Object.freeze(this.availableFielders().map(p => p.id)),
    });
  }

  pinchHit(index: number, id: string | null) {
    if (id === null) return [];
    this.requireBench(id);
    const next = [...this.slots];
    next[index] = Object.freeze({playerId: id, position: index === this.dhIndex ? "DH" : null});
    return this.apply(next);
  }

  get preferredPositions() {
    return this.lastPositions;
  }

  get hasBench() {
    return this.players.size > this.used.size;
  }

  get needsDefense() {
    return this.slots.some(slot => slot.position === null);
  }

  battingOrderSlot(id: string) {
    return this.slots.findIndex(slot => slot.playerId === id) + 1;
  }

  pinchRun(bases: Bases, assignments: readonly PinchRunnerAssignment[]) {
    if (!Array.isArray(assignments)) throw new MatchInputError("代走指示は配列で指定してください。");
    if (!assignments.length) return [];
    const next = [...this.slots];
    const usedBases = new Set<number>();
    const replacements = new Set<string>();
    for (const assignment of assignments) {
      if (!assignment || ![1, 2, 3].includes(assignment.base) ||
          typeof assignment.runnerId !== "string" || bases[assignment.base - 1] !== assignment.runnerId ||
          usedBases.has(assignment.base)) throw new MatchInputError("代走の元走者または塁が不正・重複しています。");
      const slot = this.battingOrderSlot(assignment.runnerId);
      if (!slot) throw new MatchInputError("元走者が現在の打順にいません。");
      const id = assignment.replacementId;
      this.requireBench(id);
      if (replacements.has(id)) throw new MatchInputError("代走選手が重複しています。");
      usedBases.add(assignment.base);
      replacements.add(id);
      next[slot - 1] = Object.freeze({playerId: id, position: slot - 1 === this.dhIndex ? "DH" : null});
    }
    return this.apply(next);
  }

  field(assignments: readonly FieldingAssignment[]) {
    if (!Array.isArray(assignments)) throw new MatchInputError("守備交代は配列で指定してください。");
    if (!assignments.length && !this.needsDefense) return [];
    const next = [...this.slots];
    const changed = new Set<number>();
    for (const assignment of assignments) {
      const slot = assignment?.battingOrderSlot;
      if (!Number.isInteger(slot) || slot < 1 || slot > next.length || changed.has(slot))
        throw new MatchInputError("守備交代の打順が不正または重複しています。");
      const index = slot - 1;
      const {playerId, position} = assignment;
      if (playerId !== this.slots[index].playerId) this.requireBench(playerId);
      if (position !== "DH" && !fieldPositions.includes(position))
        throw new MatchInputError("守備位置が不正です。");
      if ((index === this.dhIndex) !== (position === "DH"))
        throw new MatchInputError("DH解除やDH打順の変更には対応していません。");
      changed.add(slot);
      next[index] = Object.freeze({playerId, position});
    }
    if (new Set(next.map(slot => slot.playerId)).size !== next.length ||
        new Set(next.map(slot => slot.position)).size !== next.length)
      throw new MatchInputError("守備配置の野手または守備位置が重複しています。");
    for (const {playerId, position} of next) {
      if (position === null) throw new MatchInputError("代打・代走出場後の守備位置を確定してください。");
      if (position !== "DH" && this.players.get(playerId)!.positionAptitudes[position] < minimumStartingAptitude)
        throw new MatchInputError("適性のない守備位置への起用には対応していません。");
    }
    const changes = this.apply(next);
    this.lastPositions = Object.freeze(next.map(slot => slot.position!));
    this.refreshDefense();
    return changes;
  }

  private requireBench(id: string) {
    if (typeof id !== "string" || !this.players.has(id) || this.used.has(id))
      throw new MatchInputError("未出場の当日控え野手を指定してください。");
  }

  private apply(next: readonly MatchLineupSlot[]): FielderChangeEvent["changes"] {
    const changes = next.flatMap((slot, i) => {
      const previous = this.slots[i];
      if (previous.playerId === slot.playerId && previous.position === slot.position) return [];
      if (previous.playerId !== slot.playerId) {
        this.used.add(slot.playerId);
        this.removed.add(previous.playerId);
      }
      return [Object.freeze({battingOrderSlot: i + 1, previous, next: slot})];
    });
    this.slots = next;
    return Object.freeze(changes);
  }

  private refreshDefense() {
    this.defense.clear();
    this.throwers.clear();
    for (const {playerId, position} of this.slots) {
      if (!position || position === "DH") continue;
      const player = this.players.get(playerId)!;
      this.defense.set(position, defenseFielder(player, position));
      const {arm, throwing} = player.abilities;
      const aptitude = player.positionAptitudes[position];
      if (position === "C") this.catcher = Object.freeze({id: playerId, position, arm, throwing, aptitude});
      if (position === "LF" || position === "CF" || position === "RF")
        this.throwers.set(position, Object.freeze({id: playerId, position, arm, throwing, aptitude}));
    }
  }
}
