import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { expect, it } from "vitest";
import { teams } from "../data/teams";
import { simulateMatch, type MatchOptions } from "../game/match";
import { assertMatchAccounting } from "./helpers/matchAssertions";
import { fielderFixture } from "./helpers/fielderFixture";
import { matchFixtureWorld } from "./helpers/matchFixture";

const versionNineDigest = "6662c64bdf46e42ed40d5a3d1d4b89dcd621112c656195d71e02d109674fe03f";

const options: MatchOptions = {
  resolvePinchHitter: c => c.before.inning === 7 && c.battingOrderSlot === 9 &&
    c.lineup.battingOrder[8].playerId === c.lineup.appearedPlayerIds[8]
    ? c.availableFielders[0]?.id ?? null : null,
  resolveFieldingChanges: c => {
    if (c.before.inning !== 8 || c.before.outs > 0 || c.before.bases.some(Boolean) ||
        c.lineup.battingOrder[5].playerId !== c.lineup.appearedPlayerIds[5]) return [];
    const lineup = c.lineup.battingOrder;
    const newLeft = c.availableFielders.find(p => p.positionAptitudes.LF > 0);
    const left = lineup.findIndex(s => s.position === "LF");
    const center = lineup.findIndex(s => s.position === "CF");
    // 交代と位置の入れ替えを同時検証。控え不足時は合法な変更だけを行う。
    if (newLeft && c.activeFielders[center].positionAptitudes.LF > 0 && newLeft.positionAptitudes.CF > 0) {
      return [
        {battingOrderSlot: left + 1, playerId: newLeft.id, position: "CF"},
        {battingOrderSlot: center + 1, playerId: lineup[center].playerId, position: "LF"},
      ];
    }
    return newLeft ? [{battingOrderSlot: left + 1, playerId: newLeft.id, position: "LF"}] : [];
  },
};

it("各256試合で野手交代と版9互換性を検証", () => {
  const hash = createHash("sha256");
  const world = JSON.stringify(matchFixtureWorld);
  const sample = (substitute: boolean) => {
    const baseline = createHash("sha256");
    const totals = {pinchHits: 0, defensiveReplacements: 0, positionChanges: 0, newPlayers: 0,
      pinchPA: 0, pinchAB: 0, pinchH: 0, pinchBB: 0, pinchHBP: 0, pinchSF: 0, pinchRBI: 0,
      defenseBefore: {chances: 0, errors: 0}, defenseAfter: {chances: 0, errors: 0},
      runs: 0, plateAppearances: 0, hits: 0, awayWins: 0, homeWins: 0, ties: 0, extraInnings: 0,
      legalFinalLineups: 0};
    for (let seed = 0; seed < 256; seed++) {
      const input = fielderFixture(seed, teams[seed % 12].id, teams[(seed % 12 + 1 + Math.floor(seed / 12) % 11) % 12].id);
      const r = simulateMatch(input, {...(substitute ? options : {}), autoFielders: false});
      baseline.update(JSON.stringify(r, function (key, value) {
        return key === "engineVersion" || (key === "decisionSource" && this.changes) ? undefined : value;
      }) + "\n");
      assertMatchAccounting(r);
      if (!substitute) hash.update(JSON.stringify(r, (key, value) =>
        ["engineVersion", "fielderChanges", "finalLineups"].includes(key) ? undefined : value) + "\n");
      for (const lineup of Object.values(r.finalLineups)) {
        expect(new Set(lineup.battingOrder.map(s => s.playerId)).size).toBe(9);
        expect(new Set(lineup.battingOrder.map(s => s.position)).size).toBe(9);
        expect(lineup.battingOrder.filter(s => s.position === "DH")).toHaveLength(1);
        expect(lineup.battingOrder.some(s => s.position === null)).toBe(false);
        expect(lineup.battingOrder.every(s => !lineup.removedPlayerIds.includes(s.playerId))).toBe(true);
        totals.legalFinalLineups++;
      }
      const pinchEvents = new Set(r.fielderChanges.filter(e => e.kind === "pinchHit")
        .map(e => e.changes[0].next.playerId));
      totals.pinchHits += pinchEvents.size;
      const previousDefense = new Set<string>();
      const defenseChanged = new Set<string>();
      const pendingPinchHits = new Set<string>();
      for (const item of r.timeline) {
        if (item.type === "fielderChange") {
          const e = item.event;
          for (const {previous, next} of e.changes) {
            totals.newPlayers += Number(previous.playerId !== next.playerId);
            if (e.kind === "pinchHit") pendingPinchHits.add(next.playerId);
            else {
              totals.defensiveReplacements += Number(previous.playerId !== next.playerId);
              totals.positionChanges += Number(previous.playerId === next.playerId && previous.position !== next.position);
              defenseChanged.add(next.playerId);
              previousDefense.add(previous.playerId);
            }
          }
        } else if (item.type === "plateAppearance") {
          const e = item.event;
          if (pendingPinchHits.delete(e.batterId)) {
            totals.pinchPA++;
            totals.pinchAB += Number(!["walk", "hitByPitch", "sacrificeFly", "sacrificeBunt"].includes(e.outcome));
            totals.pinchH += Number(["single", "double", "triple", "homeRun"].includes(e.outcome));
            totals.pinchBB += Number(e.outcome === "walk");
            totals.pinchHBP += Number(e.outcome === "hitByPitch");
            totals.pinchSF += Number(e.outcome === "sacrificeFly");
            totals.pinchRBI += e.runsBattedIn;
          }
          if (e.defense && defenseChanged.has(e.defense.fielder.id)) {
            totals.defenseAfter.chances++;
            totals.defenseAfter.errors += Number(e.defense.error);
          }
        }
      }
      for (const e of r.events) if (e.defense && previousDefense.has(e.defense.fielder.id) &&
        !r.fielderChanges.some(c => c.kind === "fielding" && c.plateAppearanceIndex <= e.index &&
          c.changes.some(s => s.previous.playerId === e.defense!.fielder.id))) {
        totals.defenseBefore.chances++;
        totals.defenseBefore.errors += Number(e.defense.error);
      }
      totals.runs += r.score.home + r.score.away;
      totals.plateAppearances += r.events.length;
      totals.hits += Object.values(r.battingByPlayerId).reduce((sum, p) => sum + p.hits, 0);
      totals.awayWins += Number(r.winnerTeamId === r.awayTeamId);
      totals.homeWins += Number(r.winnerTeamId === r.homeTeamId);
      totals.ties += Number(r.winnerTeamId === null);
      totals.extraInnings += Number(r.innings.length > 9);
    }
    const obpDenominator = totals.pinchAB + totals.pinchBB + totals.pinchHBP + totals.pinchSF;
    expect(baseline.digest("hex")).toBe(substitute
      ? "c393b42bc25c94f0ba5518e952c67ec776cc3e14982f58dcc804011acf11635b"
      : "56de52256dc3985224ed5e8a33cd3234476b698dee2dbfb0052a1c9df1ff28bb");
    return {...totals, games: 256, runsPerTeamGame: totals.runs / 512,
      pinchAverage: totals.pinchAB ? totals.pinchH / totals.pinchAB : null,
      pinchOBP: obpDenominator ? (totals.pinchH + totals.pinchBB + totals.pinchHBP) / obpDenominator : null};
  };
  const control = sample(false), changes = sample(true);
  const actualDigest = hash.digest("hex");
  expect(actualDigest).toBe(versionNineDigest);
  expect(changes.pinchHits).toBeGreaterThan(0);
  expect(changes.defensiveReplacements).toBeGreaterThan(0);
  expect(JSON.stringify(matchFixtureWorld)).toBe(world);
  if (process.env.FIELDER_REPORT) writeFileSync(process.env.FIELDER_REPORT, JSON.stringify({
    baseCommit: "c7e9f246bfa09bd81bbbfafb00c3f49d545c05c0", engineVersion: 10, worldSeed: matchFixtureWorld.seed,
    seeds: "0..255", versionNineDigest, actualDigest, control, changes,
  }, null, 2) + "\n");
}, 90000);
