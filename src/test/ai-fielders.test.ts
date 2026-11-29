import { expect, it } from "vitest";
import {
  assessAIFieldingChanges, assessAIPinchHitter, assessAIPinchRunners, simulateMatch,
  type FielderChangeContext, type MatchFielder, type MatchOptions, type PinchRunnerContext,
} from "../game/match";
import { FielderLineup } from "../game/match/fielderLineup";
import { matchPitcher } from "../game/match/validate";
import { fieldPositions, type Pitcher } from "../game/players/types";
import { fielderFixture } from "./helpers/fielderFixture";
import { fixedHalves, matchFixtureWorld } from "./helpers/matchFixture";
import { assertMatchAccounting } from "./helpers/matchAssertions";

const fixture = fielderFixture();
const starters = new Set([...fixture.away.battingOrder, ...fixture.home.battingOrder].map(p => p.playerId));
const input = {...fixture, players: fixture.players.map(p => {
  if (p.kind !== "fielder") return p;
  const value = starters.has(p.id) ? 5 : 95;
  return {...p, positionAptitudes: Object.fromEntries(fieldPositions.map(position => [position, 80])) as typeof p.positionAptitudes,
    abilities: {...p.abilities, contactVsRight: value, contactVsLeft: value, power: value,
      speed: value, stealing: value, catching: value, throwing: value, arm: value}};
})};
const index = new Map(input.players.map(p => [p.id, p]));
const lineup = new FielderLineup(input.away, index);
const active = lineup.activeFielders(), bench = lineup.availableFielders();
const context: FielderChangeContext = {
  before: {inning: 9, half: "top", outs: 1, bases: [null, active[1].id, null],
    score: {away: 0, home: 1}, nextBatterIndex: {away: 0, home: 0}},
  plateAppearanceIndex: 55, battingOrderSlot: 1, teamId: input.away.teamId, lineup: lineup.snapshot(),
  preferredPositions: lineup.preferredPositions, fieldingLineup: new FielderLineup(input.home, index).snapshot(),
  activeFielders: active, availableFielders: bench, batter: active[0],
  pitcher: {...matchPitcher(index.get(input.home.startingPitcherId) as Pitcher), throws: "R"},
};
const runnerContext: PinchRunnerContext = {
  ...context, runners: [{base: 2, battingOrderSlot: 2,
    responsibility: {playerId: active[1].id, token: "54", responsiblePitcherId: context.pitcher.id}}],
};
const fixed = (scripts: Parameters<typeof fixedHalves>[0], options: MatchOptions = {}) =>
  simulateMatch(input, {...options, resolvePlateAppearance: fixedHalves(scripts)});

it("打撃比較は現在の投手の左右で変わり、同点候補はIDで選ぶ", () => {
  const first = {...bench[0], abilities: {...bench[0].abilities, contactVsRight: 100, contactVsLeft: 0}};
  const second = {...bench[1], abilities: {...bench[1].abilities, contactVsRight: 0, contactVsLeft: 100}};
  const right = assessAIPinchHitter({...context, availableFielders: [second, first]});
  expect(right).toMatchObject({decision: first.id, reason: "platoonUpgrade"});
  expect(right.candidates.find(c => c.playerId === first.id)?.candidateAbilities.contact).toBe(100);
  expect(assessAIPinchHitter({...context, pitcher: {...context.pitcher, throws: "L"}, availableFielders: [first, second]}).decision).toBe(second.id);
  const tied = [first, {...second, abilities: first.abilities}].sort((a, b) => b.id.localeCompare(a.id));
  expect(assessAIPinchHitter({...context, availableFielders: tied}).decision).toBe(tied[1].id);
});

it("序盤、小差、ベンチ枯渇、積極度の境界", () => {
  expect(assessAIPinchHitter({...context, before: {...context.before, inning: 4}}).reason).toBe("earlyInning");
  expect(assessAIPinchHitter({...context, availableFielders: []}).reason).toBe("noCandidates");
  expect(assessAIPinchHitter({...context, availableFielders: [{...bench[0], abilities: active[0].abilities}]}).reason).toBe("smallImprovement");
  const candidate = {...bench[0], abilities: {...active[0].abilities, contactVsRight: 19}};
  const borderline = {...context, availableFielders: [candidate]};
  expect([0, 0.5, 1].map(aggression => assessAIPinchHitter(borderline, {aggression}).decision))
    .toEqual([null, null, candidate.id]);
});

it("控え1人の7回同点は温存し、終盤の複数代走は別々の控えを使う", () => {
  expect(assessAIPinchRunners({...runnerContext, availableFielders: [bench[0]],
    before: {...runnerContext.before, inning: 7, score: {away: 0, home: 0}}}).reason).toBe("reserveBench");
  const two = {
    ...runnerContext, before: {...runnerContext.before, bases: [active[2].id, active[1].id, null] as const},
    runners: [...runnerContext.runners, {base: 1 as const, battingOrderSlot: 3,
      responsibility: {playerId: active[2].id, token: "53", responsiblePitcherId: context.pitcher.id}}],
  };
  const assessment = assessAIPinchRunners(two);
  expect(new Set(assessment.decision.map(r => r.replacementId)).size).toBe(2);
  expect(assessment.candidates[0].candidateAbilities).toMatchObject({speed: 95, stealing: 95});
});

const aptitude = (p: MatchFielder, position?: (typeof fieldPositions)[number]) => ({
  ...p, positionAptitudes: Object.fromEntries(
    fieldPositions.map(key => [key, key === position ? 80 : 0]),
  ) as MatchFielder["positionAptitudes"],
});
const specialists = active.map((p, i) => aptitude(p, fieldPositions[i]));

it("守備が成立しない代打と代走を見送る", () => {
  const only = {...context, activeFielders: specialists, availableFielders: [aptitude(bench[0])]};
  expect(assessAIPinchHitter(only).reason).toBe("noLegalDefense");
  expect(assessAIPinchRunners({...runnerContext, ...only}).reason).toBe("noLegalDefense");
});

it("未確定枠を位置の交換で埋め、必要な場合だけ控えを追加する", () => {
  const pending = {...context, lineup: {...context.lineup, battingOrder: context.lineup.battingOrder
    .map((slot, i) => i === 0 ? {...slot, position: null} : slot)}};
  const swap = assessAIFieldingChanges({...pending, availableFielders: [], activeFielders: [
    aptitude(active[0], "1B"), aptitude(active[1], "C"), ...specialists.slice(2),
  ]});
  expect(swap).toMatchObject({reason: "completeDefense", decision: [
    {battingOrderSlot: 1, playerId: active[0].id, position: "1B"},
    {battingOrderSlot: 2, playerId: active[1].id, position: "C"},
  ]});
  const replace = assessAIFieldingChanges({...pending, availableFielders: [aptitude(bench[0], "C")],
    activeFielders: [aptitude(active[0]), ...specialists.slice(1)]});
  expect(replace.decision).toEqual([{battingOrderSlot: 1, playerId: bench[0].id, position: "C"}]);
});

it("リード時に守備固めし、適性0と能力改善なしは除外する", () => {
  const lead = {...context, before: {...context.before, bases: [null, null, null] as const, outs: 0}};
  const upgrade = assessAIFieldingChanges(lead);
  expect(upgrade).toMatchObject({reason: "defensiveUpgrade", lead: 1});
  expect(upgrade.decision).toHaveLength(1);
  expect(assessAIFieldingChanges({...lead, availableFielders: [aptitude(bench[0])]}).reason).toBe("noLegalDefense");
  expect(assessAIFieldingChanges({...lead, availableFielders: [{...bench[0], abilities: active[0].abilities}]}).reason).toBe("smallImprovement");
});

it("通常はAI有効、固定打席は明示時だけ有効。3種の明示続行は上書きしない", () => {
  const normal = simulateMatch(input);
  expect(normal.fielderChanges.some(e => e.decisionSource === "ai")).toBe(true);
  expect(simulateMatch(input, {autoFielders: false}).fielderChanges).toHaveLength(0);
  expect(fixed({}).fielderChanges).toHaveLength(0);
  const r = fixed({}, {autoFielders: true, autoPitching: true});
  expect(r.fielderChanges.some(e => e.kind === "pinchHit" && e.decisionSource === "ai")).toBe(true);
  expect(r.fielderChanges.some(e => e.reason === "completeDefense")).toBe(true);
  expect(r.pitchingChanges.length).toBeGreaterThan(0);
  expect(fixed({}, {autoFielders: true, resolvePinchHitter: () => null,
    resolvePinchRunners: () => [], resolveFieldingChanges: () => []}).fielderChanges).toHaveLength(0);
  assertMatchAccounting(r);
  expect(fixed({}, {autoFielders: true, autoPitching: true})).toEqual(r);
});

it("明示守備だけを使い、AI代打後の未確定枠を確定できる", () => {
  const r = fixed({}, {autoFielders: true, resolveFieldingChanges: c => c.lineup.battingOrder.flatMap((slot, i) =>
    slot.position === null ? [{battingOrderSlot: i + 1, playerId: slot.playerId, position: c.preferredPositions[i]}] : [])});
  expect(r.fielderChanges.some(e => e.kind === "pinchHit" && e.decisionSource === "ai")).toBe(true);
  expect(r.fielderChanges.some(e => e.kind === "fielding" && e.decisionSource === "explicit")).toBe(true);
  assertMatchAccounting(r);
});

it.each(["safe", "out"] as const)("AI代走の盗塁%sと責任走者、未完了打順を維持", action => {
  const r = fixed({"9-top": ["walk", "strikeout", "strikeout", "homeRun"]}, {
    autoFielders: true, resolvePinchHitter: () => null,
    resolveStealing: c => c.before.inning === 9 && c.before.half === "top" && c.before.outs === 2 && c.candidates.length
      ? {action, runnerId: c.candidates[0].id} : {action: "hold"},
  });
  const change = r.fielderChanges.find(e => e.kind === "pinchRun");
  if (change?.kind !== "pinchRun") throw new Error("代走が起用されませんでした。");
  expect(change).toMatchObject({decisionSource: "ai", reason: "runnerUpgrade"});
  const runner = change.runnerChanges[0];
  expect(runner.after).toEqual({...runner.before, playerId: runner.after.playerId});
  expect(r.battingByPlayerId[runner.after.playerId]).toMatchObject({
    runs: Number(action === "safe"), stolenBases: Number(action === "safe"), caughtStealing: Number(action === "out"),
  });
  if (action === "out") {
    const aborted = r.stealingEvents.find(e => e.endedHalfInning)!;
    expect(aborted.after.nextBatterIndex).toEqual(aborted.before.nextBatterIndex);
    expect(r.fielderChanges.some(e => e.reason === "completeDefense")).toBe(true);
  }
  assertMatchAccounting(r);
});

it.each([10, 11, 12])("延長%i回のAI代走サヨナラと保存・fitness非変更", inning => {
  const before = JSON.stringify({input, matchFixtureWorld});
  const r = fixed({[`${inning}-bottom`]: ["triple", "single"]}, {autoFielders: true, resolvePinchHitter: () => null});
  expect(r.endReason).toBe("walkOff");
  expect(r.innings).toHaveLength(inning);
  expect(r.pitchingDecision.decisiveRun?.runner.playerId).toBe(r.fielderChanges.find(e => e.kind === "pinchRun")?.changes[0].next.playerId);
  expect(JSON.stringify({input, matchFixtureWorld})).toBe(before);
  assertMatchAccounting(r);
});

it("9回裏未実施でも正常終了し、控え0人・1人の試合が完了する", () => {
  for (const count of [0, 1]) {
    const team = (side: "home" | "away") => {
      const t = input[side];
      const current = new Set(t.battingOrder.map(s => s.playerId));
      const reserves = t.availablePlayerIds.filter(id => !current.has(id) && index.get(id)?.kind === "fielder").slice(0, count);
      return {...t, availablePlayerIds: t.availablePlayerIds.filter(id => current.has(id) || index.get(id)?.kind === "pitcher" || reserves.includes(id))};
    };
    const r = simulateMatch({...input, home: team("home"), away: team("away")}, {
      autoFielders: true, resolvePlateAppearance: fixedHalves({"1-bottom": ["homeRun"]}),
    });
    expect(r.innings.at(-1)?.home).toBeNull();
    expect(r.fielderChanges.length).toBeGreaterThanOrEqual(count);
    expect(r.fielderChanges.length).toBeLessThanOrEqual(2 * count);
    assertMatchAccounting(r);
  }
});

it.each([NaN, Infinity, -1, 1.01, "0.5"])("不正な積極度 %s を拒否する", aggression => {
  expect(() => simulateMatch(input, {fielderStrategy: {aggression} as never})).toThrow(/積極度/);
});
