import { expect, it } from "vitest";
import { fieldPositions } from "../game/players/types";
import { simulateMatch, MatchInputError, type MatchOptions, type FielderChangeContext,
  type FieldingAssignment, type PlateAppearanceOutcome } from "../game/match";
import { assertMatchAccounting } from "./helpers/matchAssertions";
import { fielderFixture } from "./helpers/fielderFixture";
import { fixedHalves, matchFixtureWorld } from "./helpers/matchFixture";

const fixture = fielderFixture();
const input = {...fixture, players: fixture.players.map(p => p.kind === "fielder" ? {
  ...p, positionAptitudes: Object.fromEntries(fieldPositions.map(position => [position, 80])) as typeof p.positionAptitudes,
} : p)};
const away = input.away;
const home = input.home;
const bench = (side: "away" | "home") => input[side].availablePlayerIds.filter(id =>
  input.players.find(p => p.id === id)?.kind === "fielder" && !input[side].battingOrder.some(s => s.playerId === id));
const [awayFirst, awaySecond] = bench("away");
const [homeFirst, homeSecond, homeThird] = bench("home");
const at = (c: FielderChangeContext, index: number) => c.plateAppearanceIndex === index;
const assign = (battingOrderSlot: number, playerId: string, position: FieldingAssignment["position"]): FieldingAssignment =>
  ({battingOrderSlot, playerId, position});
function game(options: MatchOptions, scripts: Record<string, readonly PlateAppearanceOutcome[]> = {}) {
  const result = simulateMatch(input, {resolvePlateAppearance: fixedHalves(scripts), ...options});
  assertMatchAccounting(result);
  return result;
}

it.each(["single", "homeRun", "walk"] as const)("代打の %s と次回打順、選手別成績", outcome => {
  const old = away.battingOrder[0].playerId;
  const r = game({
    resolvePinchHitter: c => at(c, 18) ? awayFirst : null,
    resolveFieldingChanges: c => c.lineup.battingOrder[0].position === null
      ? [assign(1, awayFirst, "C")] : [],
    resolvePlateAppearance: c => {
      if (c.eventIndex !== 18) return "strikeout";
      const player = input.players.find(p => p.id === awayFirst)!;
      expect(c.batter.id).toBe(awayFirst);
      expect(c.batter.abilities).toEqual(player.abilities);
      return outcome;
    },
  });
  const entries = r.events.filter(e => e.half === "top" && e.battingOrderSlot === 1);
  expect(entries.length).toBeGreaterThanOrEqual(3);
  expect(entries[0].batterId).toBe(old);
  expect(entries.slice(1).every(e => e.batterId === awayFirst)).toBe(true);
  expect(entries[1].outcome).toBe(outcome);
  expect(r.battingByPlayerId[old]).toMatchObject({games: 1, plateAppearances: 1, hits: 0});
  expect(r.battingByPlayerId[awayFirst]).toMatchObject({
    games: 1, plateAppearances: entries.length - 1, hits: Number(outcome !== "walk"),
    homeRuns: Number(outcome === "homeRun"), walks: Number(outcome === "walk"),
    runsBattedIn: Number(outcome === "homeRun"),
  });
  if (outcome !== "homeRun") expect(entries[1].after.bases[0]).toBe(awayFirst);
  expect(r.finalLineups.away.battingOrder[0]).toEqual({playerId: awayFirst, position: "C"});
  expect(r.battingByPlayerId[awaySecond]).toBeUndefined();
  expect(r.finalLineups.away.availableFielderIds).toContain(awaySecond);
  expect(r.finalLineups.away.removedPlayerIds).toContain(old);
});

it("守備位置未確定の代打は次の守備で明示エラー", () => {
  expect(() => game({resolvePinchHitter: c => at(c, 0) ? awayFirst : null})).toThrow(/守備位置を確定/);
});

it("守備に就く前に代打をさらに交代でき、元の選手と代打の成績を保持する", () => {
  const r = game({
    resolvePinchHitter: c => at(c, 0) ? awayFirst : null,
    resolveFieldingChanges: c => c.lineup.battingOrder[0].position === null ? [assign(1, awaySecond, "C")] : [],
  });
  expect(r.finalLineups.away.battingOrder[0]).toEqual({playerId: awaySecond, position: "C"});
  expect(r.finalLineups.away.removedPlayerIds).toEqual([away.battingOrder[0].playerId, awayFirst]);
  expect(r.battingByPlayerId[awayFirst]).toMatchObject({games: 1, plateAppearances: 1});
  expect(r.battingByPlayerId[awaySecond]).toMatchObject({games: 1});
});

it("DHの代打は守備配置の追加指示を必要としない", () => {
  const r = game({resolvePinchHitter: c => c.teamId === away.teamId && c.battingOrderSlot === 9 &&
    !c.lineup.appearedPlayerIds.includes(awayFirst) ? awayFirst : null});
  expect(r.finalLineups.away.battingOrder[8]).toEqual({playerId: awayFirst, position: "DH"});
  expect(r.fieldingByPlayerId[awayFirst]).toBeUndefined();
});

it("守備位置の入れ替えと選手交代を一括適用し、残留選手の打順を維持", () => {
  const short = home.battingOrder[4].playerId;
  const third = home.battingOrder[3].playerId;
  const r = game({resolveFieldingChanges: c => at(c, 0) ? [
    assign(5, short, "3B"), assign(4, third, "SS"), assign(6, homeFirst, "LF"),
  ] : []});
  expect(r.fielderChanges[0].changes).toHaveLength(3);
  expect(r.finalLineups.home.battingOrder.slice(3, 6)).toEqual([
    {playerId: third, position: "SS"}, {playerId: short, position: "3B"}, {playerId: homeFirst, position: "LF"},
  ]);
  expect(r.finalLineups.home.removedPlayerIds).toEqual([home.battingOrder[5].playerId]);
});

it.each([
  ["他球団", homeFirst],
  ["当日ベンチ外", input.players.find(p => p.teamId === away.teamId && p.kind === "fielder" &&
    p.registration === "senior" && !away.availablePlayerIds.includes(p.id))!.id],
  ["育成", input.players.find(p => p.teamId === away.teamId && p.kind === "fielder" && p.registration === "development")!.id],
  ["既に出場中", away.battingOrder[1].playerId],
  ["投手", away.startingPitcherId],
  ["不明", "missing"],
] as const)("%sの代打を拒否", (_label, id) => {
  expect(() => game({resolvePinchHitter: () => id})).toThrow(/未出場の当日控え野手/);
});

it("退場済み選手の再出場を拒否", () => {
  expect(() => game({
    resolvePinchHitter: c => at(c, 0) ? awayFirst : null,
    resolveFieldingChanges: c => c.lineup.battingOrder[0].position === null
      ? [assign(1, away.battingOrder[0].playerId, "C")] : [],
  })).toThrow(/未出場の当日控え野手/);
});

it.each([
  [assign(1, homeFirst, "C"), assign(1, homeSecond, "C")],
  [assign(1, homeFirst, "C"), assign(2, homeFirst, "1B")],
  [assign(1, homeFirst, "1B")],
  [assign(9, home.battingOrder[8].playerId, "C")],
  [{...assign(1, homeFirst, "C"), position: "P"} as unknown as FieldingAssignment],
  [assign(1, awayFirst, "C")],
  [assign(0, homeFirst, "C")],
])("不正・重複守備配置を拒否 %j", (...assignments) => {
  expect(() => game({resolveFieldingChanges: () => assignments})).toThrow(MatchInputError);
});

it("守備適性0の緊急起用と不正なコールバック結果を明示拒否", () => {
  const zero = {...input, players: input.players.map(p => p.kind === "fielder" && p.id === homeFirst
    ? {...p, positionAptitudes: {...p.positionAptitudes, C: 0}} : p)};
  expect(() => simulateMatch(zero, {resolveFieldingChanges: () => [assign(1, homeFirst, "C")]})).toThrow(/適性/);
  expect(() => game({resolveFieldingChanges: () => null as never})).toThrow(/配列/);
  expect(() => game({resolvePinchHitter: () => undefined as never})).toThrow(/未出場/);
});

it("捕手と外野手の交代を盗塁・追加進塁の能力に反映する", () => {
  const r = game({
    resolveFieldingChanges: c => at(c, 0) ? [
      assign(1, homeFirst, "C"), assign(6, homeSecond, "LF"), assign(7, homeThird, "CF"),
    ] : c.lineup.battingOrder[0].position === null ? [assign(1, awayFirst, "C")] : [],
    resolveDefense: () => "none",
    resolveStealing: c => {
      if (c.plateAppearanceIndex === 1) {
        const catcher = input.players.find(p => p.id === homeFirst)!;
        expect(c.catcher).toMatchObject({id: homeFirst, arm: (catcher.abilities as {arm: number}).arm, aptitude: 80});
        expect(c.candidates[0].id).toBe(awayFirst);
      }
      return {action: "hold"};
    },
    resolveBaserunning: c => {
      const id = c.fielder.position === "LF" ? homeSecond : c.fielder.position === "CF" ? homeThird : home.battingOrder[7].playerId;
      const f = input.players.find(p => p.id === id)!;
      expect(c.fielder).toMatchObject({id, arm: (f.abilities as {arm: number}).arm, aptitude: 80});
      return "safe";
    },
    resolvePinchHitter: c => at(c, 0) ? awayFirst : null,
  }, {"1-top": ["walk", "double"], "9-bottom": ["homeRun", "homeRun"]});
  expect(r.events[1].movements.some(m => m.extraAdvance)).toBe(true);
  expect(r.endReason).toBe("walkOff");
});

it("交代前の守備機会と交代後の失策を個人別に集計", () => {
  const oldPositions = ["LF", "CF", "RF"] as const;
  const ids = [homeFirst, homeSecond, homeThird];
  const r = game({
    resolveFieldingChanges: c => at(c, 1) ? oldPositions.map((p, i) => assign(i + 6, ids[i], p)) : [],
    resolveDefense: c => c.eventIndex === 1 ? "catchingError" : "none",
  }, {"1-top": ["flyOut", "flyOut"]});
  const first = r.events[0].defense!.fielder;
  const second = r.events[1].defense!.fielder;
  expect(ids).not.toContain(first.id);
  expect(ids).toContain(second.id);
  expect(r.fieldingByPlayerId[first.id]).toMatchObject({chances: 1, errors: 0});
  expect(r.fieldingByPlayerId[second.id]).toMatchObject({catchingErrors: 1, errors: 1});
});

it("守備交代→代打→投手交代→盗塁死でも打席を消費せず次回へ引き継ぐ", () => {
  const r = game({
    resolveFieldingChanges: c => at(c, 3) && c.before.inning === 1 && c.before.half === "top" ? [
      assign(1, homeFirst, "C"),
    ] : c.lineup.battingOrder[3].position === null ? [assign(4, awayFirst, "3B")] : [],
    resolvePinchHitter: c => {
      if (!at(c, 3) || c.before.inning !== 1 || c.before.half !== "top") return null;
      expect(c.fieldingLineup.battingOrder[0].playerId).toBe(homeFirst);
      return awayFirst;
    },
    resolvePitchingChange: c => c.eventIndex === 3 && c.before.inning === 1 && c.before.half === "top"
      ? {action: "change", pitcherId: c.availablePitchers[0].id} : {action: "continue"},
    resolveStealing: c => c.plateAppearanceIndex === 3 && c.before.inning === 1 && c.before.half === "top"
      ? {action: "out", runnerId: c.candidates[0].id} : {action: "hold"},
  }, {"1-top": ["walk", "strikeout", "strikeout"]});
  const index = r.timeline.findIndex(t => t.type === "fielderChange");
  expect(r.timeline.slice(index, index + 4).map(t => t.type)).toEqual(["fielderChange", "fielderChange", "pitchingChange", "stealing"]);
  expect(r.events[3].half).toBe("bottom");
  expect(r.events.find(e => e.inning === 2 && e.half === "top")).toMatchObject({batterId: awayFirst, battingOrderSlot: 4});
  expect(r.innings).toHaveLength(12);
});

it("9回裏未実施、サヨナラ、再現と入力・正式セーブ非変更", () => {
  const before = JSON.stringify({input, matchFixtureWorld});
  const options: MatchOptions = {resolvePinchHitter: c => c.before.inning === 9 && c.before.half === "bottom" ? homeFirst : null};
  const skip = game(options, {"1-bottom": ["homeRun"]});
  expect(skip.innings.at(-1)?.home).toBeNull();
  expect(skip.fielderChanges).toHaveLength(0);
  const finish = () => game(options, {"9-bottom": ["homeRun"]});
  const walkOff = finish();
  expect(walkOff.endReason).toBe("walkOff");
  expect(walkOff.fielderChanges).toHaveLength(1);
  expect(walkOff.events.at(-1)?.batterId).toBe(homeFirst);
  expect(finish()).toEqual(walkOff);
  expect(JSON.stringify({input, matchFixtureWorld})).toBe(before);
});

it("交代判断に凍結した公開能力と控え・使用済み一覧を渡す", () => {
  game({resolvePinchHitter: c => {
    if (at(c, 0)) {
      expect(c.availableFielders.map(p => p.id)).toContain(awayFirst);
      expect(c.lineup.appearedPlayerIds).toHaveLength(9);
      expect(c.availableFielders[0]).not.toHaveProperty("fitness");
      expect(Object.isFrozen(c.availableFielders[0].abilities)).toBe(true);
      expect(Object.isFrozen(c.availableFielders[0].positionAptitudes)).toBe(true);
      expect(Object.isFrozen(c.lineup.battingOrder[0])).toBe(true);
      expect(Object.isFrozen(c.pitcher.abilities)).toBe(true);
    }
    return null;
  }});
});

it("通常抽選は先発野手ではなく代打の打撃能力で変化する", () => {
  const player = input.players.find(p => p.id === awayFirst)!;
  if (player.kind !== "fielder") throw Error("代打のテスト選手が野手ではありません。");
  const withAbility = (value: number) => input.players.map(p => p.id === player.id ? {
    ...player, abilities: {...player.abilities, power: value, contactVsRight: value, contactVsLeft: value},
  } : p);
  const low = withAbility(0), high = withAbility(100);
  const options: MatchOptions = {
    autoFielders: false,
    resolvePinchHitter: c => at(c, 0) ? awayFirst : null,
    resolveFieldingChanges: c => c.lineup.battingOrder[0].position === null ? [assign(1, awayFirst, "C")] : [],
  };
  const changed = Array.from({length: 32}, (_, seed) => seed).some(seed =>
    simulateMatch({...input, seed, players: low}, options).events[0].drawnOutcome !==
    simulateMatch({...input, seed, players: high}, options).events[0].drawnOutcome);
  expect(changed).toBe(true);
});

it.each([10, 11, 12])("延長%i回の守備交代と代打サヨナラ", inning => {
  const r = game({
    resolveFieldingChanges: c => c.before.inning === inning && c.before.half === "top" &&
      !c.lineup.appearedPlayerIds.includes(homeFirst) ? [assign(1, homeFirst, "C")] : [],
    resolvePinchHitter: c => c.before.inning === inning && c.before.half === "bottom" ? homeSecond : null,
  }, {[`${inning}-bottom`]: ["homeRun"]});
  expect(r.fielderChanges.map(e => e.kind)).toEqual(["fielding", "pinchHit"]);
  expect(r.endReason).toBe("walkOff");
  expect(r.innings).toHaveLength(inning);
  expect(r.events.at(-1)?.batterId).toBe(homeSecond);
});
