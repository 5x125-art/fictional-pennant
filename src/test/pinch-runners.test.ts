import { expect, it } from "vitest";
import { simulateMatch, type MatchOptions, type PinchRunnerAssignment } from "../game/match";
import { FielderLineup } from "../game/match/fielderLineup";
import { fieldPositions } from "../game/players/types";
import { assertMatchAccounting } from "./helpers/matchAssertions";
import { fielderFixture } from "./helpers/fielderFixture";
import { fixedHalves, matchFixtureWorld } from "./helpers/matchFixture";

const fixture = fielderFixture();
const input = {...fixture, players: fixture.players.map(p => p.kind === "fielder" ? {
  ...p, positionAptitudes: Object.fromEntries(fieldPositions.map(position => [position, 80])) as typeof p.positionAptitudes,
} : p)};
const bench = (side: "home" | "away") => new FielderLineup(input[side], new Map(input.players.map(p => [p.id, p])))
  .availableFielders().map(p => p.id);
const [first, second, third, fourth] = bench("away");
const [homeFirst] = bench("home");
const old = input.away.battingOrder[0].playerId;
const assignment = (base: 1 | 2 | 3, runnerId: string, replacementId = first): PinchRunnerAssignment =>
  ({base, runnerId, replacementId});
const pendingDefense: MatchOptions["resolveFieldingChanges"] = c => {
  const team = c.teamId === input.away.teamId ? input.away : input.home;
  return c.lineup.battingOrder.flatMap((slot, i) => slot.position === null
    ? [{battingOrderSlot: i + 1, playerId: slot.playerId, position: team.battingOrder[i].position}] : []);
};
function game(scripts: Parameters<typeof fixedHalves>[0], options: MatchOptions) {
  const r = simulateMatch(input, {resolvePlateAppearance: fixedHalves(scripts), resolveFieldingChanges: pendingDefense, ...options});
  assertMatchAccounting(r);
  return r;
}

it.each([[1, "single"], [2, "double"], [3, "triple"]] as const)(
  "%i塁で選手だけを置換し、打順・出塁トークン・責任投手・自責点を維持する", (base, hit) => {
    const scripts = {"1-top": [hit, "homeRun"]} as const;
    const control = game(scripts, {});
    const r = game(scripts, {
      resolvePinchRunners: c => {
        if (c.plateAppearanceIndex !== 1) return [];
        expect(c.runners).toEqual([{base, battingOrderSlot: 1, responsibility: control.events[0].responsibilities[0]}]);
        expect(Object.isFrozen(c.runners[0].responsibility)).toBe(true);
        expect(Object.isFrozen(c.availableFielders[0].abilities)).toBe(true);
        expect(c.availableFielders[0]).not.toHaveProperty("fitness");
        return [assignment(base, old)];
      },
    });
    const event = r.fielderChanges[0];
    expect(event).toMatchObject({kind: "pinchRun", changes: [{
      battingOrderSlot: 1, previous: {playerId: old, position: "C"}, next: {playerId: first, position: null},
    }], runnerChanges: [{base, before: {playerId: old, token: "0"}, after: {playerId: first, token: "0"}}]});
    expect(r.events[1].scoredRuns[0]).toEqual({...control.events[1].scoredRuns[0], playerId: first});
    expect(r.pitchingByPlayerId).toEqual(control.pitchingByPlayerId);
    expect(r.battingByPlayerId[old]).toMatchObject({hits: 1, runs: 0});
    expect(r.battingByPlayerId[first]).toMatchObject({games: 1, hits: 0, runs: 1, stolenBases: 0});
    expect(r.events.find(e => e.half === "top" && e.battingOrderSlot === 1 && e.index > 1)?.batterId).toBe(first);
    expect(r.finalLineups.away.battingOrder[0]).toEqual({playerId: first, position: "C"});
    expect(r.random).toEqual(control.random);
  });

it.each([2, 3])("%i人を一括交代し複数得点の順序を維持する", count => {
  const r = game({"1-top": [...Array<"walk">(count).fill("walk"), "homeRun"]}, {
    resolvePinchRunners: c => c.plateAppearanceIndex === count
      ? c.runners.map(({base, responsibility}, i) => assignment(base, responsibility.playerId, [first, second, third][i])) : [],
  });
  const run = r.fielderChanges[0];
  expect(run.kind === "pinchRun" && run.runnerChanges).toHaveLength(count);
  expect(r.events[count].scoredRuns.slice(0, count).map(s => s.playerId)).toEqual([first, second, third].slice(0, count).reverse());
  expect(new Set(r.events[count].scoredRuns.map(s => s.token)).size).toBe(count + 1);
});

it("DHを継承し、同じ走者を再交代しても出塁トークンが変わらない", () => {
  const r = game({"3-top": ["strikeout", "strikeout", "walk", "walk", "homeRun"]}, {
    resolvePinchRunners: c => {
      if (c.before.inning !== 3 || c.before.half !== "top") return [];
      const runner = c.runners.find(item => item.battingOrderSlot === 9);
      if (!runner) return [];
      return [assignment(runner.base, runner.responsibility.playerId, runner.responsibility.playerId === first ? second : first)];
    },
  });
  expect(r.fielderChanges.slice(0, 2)).toMatchObject([
    {kind: "pinchRun", changes: [{battingOrderSlot: 9, next: {playerId: first, position: "DH"}}]},
    {kind: "pinchRun", changes: [{battingOrderSlot: 9, next: {playerId: second, position: "DH"}}]},
  ]);
  const changes = r.fielderChanges.flatMap(c => c.kind === "pinchRun" ? c.runnerChanges : []);
  expect(changes[1].before).toEqual(changes[0].after);
  expect(r.battingByPlayerId[first]).toMatchObject({games: 1, atBats: 0, runs: 0});
  expect(r.battingByPlayerId[second].runs).toBe(1);
});

it.each([
  [assignment(2, old)], [assignment(1, "missing")], [assignment(1, old, homeFirst)],
  [assignment(1, old, "missing")], [assignment(1, old, input.away.startingPitcherId)],
  [assignment(1, old, input.away.battingOrder[1].playerId)],
  [assignment(1, old), assignment(1, old, second)], null,
].map(instructions => [instructions] as const))("不正な起用を明示拒否 %j", instructions => {
  expect(() => game({"1-top": ["single"]}, {
    resolvePinchRunners: c => c.plateAppearanceIndex === 1 ? instructions as unknown as readonly PinchRunnerAssignment[] : [],
  })).toThrow(/代走|未出場/);
});

it.each(["senior", "development"] as const)("ベンチ外の %s 選手を拒否", registration => {
  const id = input.players.find(p => p.teamId === input.away.teamId && p.kind === "fielder" &&
    p.registration === registration && !input.away.availablePlayerIds.includes(p.id))!.id;
  expect(() => game({"1-top": ["single"]}, {resolvePinchRunners: c => c.plateAppearanceIndex === 1
    ? [assignment(1, old, id)] : []})).toThrow(/未出場/);
});

it("不正バッチは打順も出場履歴も変更せず、退場済み選手は再起用できない", () => {
  const lineup = new FielderLineup(input.away, new Map(input.players.map(p => [p.id, p])));
  const other = input.away.battingOrder[1].playerId;
  const bases = [old, other, null] as const;
  const snapshot = lineup.snapshot();
  expect(() => lineup.pinchRun(bases, [assignment(1, old), assignment(2, other)])).toThrow(/重複/);
  expect(lineup.snapshot()).toEqual(snapshot);
  expect(bases).toEqual([old, other, null]);
  lineup.pinchRun(bases, [assignment(1, old)]);
  expect(() => lineup.pinchRun([first, other, null], [assignment(1, first, old)])).toThrow(/未出場/);
});

it.each(["safe", "out"] as const)("代走の盗塁 %s と第3アウト時の打順を反映する", action => {
  const r = game({"1-top": ["walk", "strikeout", "strikeout", "homeRun"]}, {
    resolvePinchRunners: c => c.plateAppearanceIndex === 3 && c.before.half === "top" && c.before.inning === 1
      ? [assignment(1, old)] : [],
    resolveStealing: c => {
      if (c.plateAppearanceIndex !== 3 || c.before.half !== "top" || c.before.inning !== 1) return {action: "hold"};
      const p = input.players.find(p => p.id === first)!;
      expect(c.candidates[0]).toMatchObject({id: first, speed: (p.abilities as {speed: number}).speed});
      return {action, runnerId: first};
    },
  });
  const event = r.stealingEvents.find(e => e.attempted)!;
  expect(event.responsibilities.some(p => p.token === "0")).toBe(action === "safe");
  expect(event.endedHalfInning).toBe(action === "out");
  expect(r.battingByPlayerId[first]).toMatchObject({
    stolenBases: Number(action === "safe"), caughtStealing: Number(action === "out"), runs: Number(action === "safe"),
  });
  expect(r.battingByPlayerId[old]).toMatchObject({stolenBases: 0, caughtStealing: 0, runs: 0});
  if (action === "out") expect(r.events.find(e => e.half === "top" && e.inning === 2)?.battingOrderSlot).toBe(4);
});

it("守備交代・代打・代走・投手交代を順に確定し、代走能力で本塁追加進塁を判定する", () => {
  const r = game({"1-top": ["walk", "double"]}, {
    resolveFieldingChanges: c => c.plateAppearanceIndex === 1
      ? [{battingOrderSlot: 1, playerId: homeFirst, position: "C"}] : pendingDefense(c),
    resolvePinchHitter: c => c.plateAppearanceIndex === 1 ? fourth : null,
    resolvePinchRunners: c => {
      if (c.plateAppearanceIndex !== 1) return [];
      expect(c.batter.id).toBe(fourth);
      expect(c.fieldingLineup.battingOrder[0].playerId).toBe(homeFirst);
      return [assignment(1, old)];
    },
    resolvePitchingChange: c => {
      if (c.eventIndex !== 1) return {action: "continue"};
      expect(c.before.bases[0]).toBe(first);
      expect(c.responsibilities[0]).toMatchObject({playerId: first, token: "0", responsiblePitcherId: input.home.startingPitcherId});
      return {action: "change", pitcherId: c.availablePitchers[0].id};
    },
    resolveStealing: () => ({action: "hold"}),
    resolveBaserunning: c => {
      if (c.eventIndex === 1) {
        const p = input.players.find(p => p.id === first)!;
        expect(c).toMatchObject({runnerId: first, speed: (p.abilities as {speed: number}).speed, target: "score"});
        return "safe";
      }
      return "hold";
    },
  });
  expect(r.timeline.filter(e => e.event.before.bases[0] === old || e.event.before.bases[0] === first).slice(0, 6)
    .map(e => e.type === "fielderChange" ? e.event.kind : e.type))
    .toEqual(["fielding", "pinchHit", "pinchRun", "pitchingChange", "stealing", "plateAppearance"]);
  expect(r.pitchingDecision.lossPitcherId).toBe(input.home.startingPitcherId);
  expect(r.pitchingByPlayerId[input.home.startingPitcherId]).toMatchObject({runsAllowed: 1, earnedRuns: 1});
  expect(r.battingByPlayerId[first].runs).toBe(1);
});

it.each([9, 10, 11, 12])("%i回裏の代走サヨナラは守備位置未確定を許容する", inning => {
  const options: MatchOptions = {
    resolvePinchRunners: c => c.before.half === "bottom" && c.before.inning === inning && c.runners.length
      ? [assignment(3, c.runners[0].responsibility.playerId, homeFirst)] : [],
  };
  const finish = () => game({[`${inning}-bottom`]: ["triple", "single"]}, options);
  const before = JSON.stringify({input, matchFixtureWorld});
  const r = finish();
  expect(r.endReason).toBe("walkOff");
  expect(r.pitchingDecision.decisiveRun?.runner.playerId).toBe(homeFirst);
  expect(r.finalLineups.home.battingOrder.find(s => s.playerId === homeFirst)?.position).toBeNull();
  expect(finish()).toEqual(r);
  expect(JSON.stringify({input, matchFixtureWorld})).toBe(before);
});

it("9回裏未実施では代走判断を呼ばない", () => {
  const r = game({"1-bottom": ["homeRun"]}, {resolvePinchRunners: c => {
    expect(c.before.inning !== 9 || c.before.half !== "bottom").toBe(true);
    return [];
  }});
  expect(r.innings.at(-1)?.home).toBeNull();
  expect(r.fielderChanges).toHaveLength(0);
});

it("前投手の失策走者に継投後から代走を出しても、元投手の非自責点として残る", () => {
  const r = game({"1-top": ["groundOut", "strikeout", "homeRun"]}, {
    resolveDefense: c => c.eventIndex === 0 ? "catchingError" : "none",
    resolvePitchingChange: c => c.eventIndex === 1
      ? {action: "change", pitcherId: c.availablePitchers[0].id} : {action: "continue"},
    resolvePinchRunners: c => c.plateAppearanceIndex === 2 ? [assignment(1, old)] : [],
  });
  const starter = input.home.startingPitcherId;
  expect(r.events[2].scoredRuns[0]).toMatchObject({playerId: first, token: "0", responsiblePitcherId: starter});
  expect(r.events[2].pitcherId).not.toBe(starter);
  expect(r.pitchingDecision.lossPitcherId).toBe(starter);
  expect(r.pitchingByPlayerId[starter]).toMatchObject({runsAllowed: 1, earnedRuns: 0});
});

it("二塁の代走が三盗すると新しい走者IDと同じ責任トークンを三塁へ移す", () => {
  const r = game({"1-top": ["double"]}, {
    resolvePinchRunners: c => c.plateAppearanceIndex === 1 ? [assignment(2, old)] : [],
    resolveStealing: c => c.plateAppearanceIndex === 1 ? {action: "safe", runnerId: first} : {action: "hold"},
  });
  const steal = r.stealingEvents.find(e => e.attempted)!;
  expect(steal.after.bases[2]).toBe(first);
  expect(steal.responsibilities[0]).toMatchObject({token: "0", playerId: first});
  expect(r.battingByPlayerId[first].stolenBases).toBe(1);
});
