import { writeFileSync } from "node:fs";
import { expect, it } from "vitest";
import { teams } from "../data/teams";
import { assessAIFieldingChanges, simulateMatch, type MatchOptions } from "../game/match";
import { assertMatchAccounting } from "./helpers/matchAssertions";
import { fielderFixture } from "./helpers/fielderFixture";
import { matchFixtureWorld } from "./helpers/matchFixture";

type Mode = "all" | "none" | "pinchHit" | "pinchRun" | "fielding";

it("同一編成の各256試合で野手AIと控え残数を比較する", () => {
  const sample = (mode: Mode, aggression: number, benchLimit = 6) => {
    const totals = {
      games: 256, pinchHit: 0, pinchRun: 0, fielding: 0, defensiveReplacements: 0, positionChanges: 0,
      defenseCompletions: 0, replacedPlayers: 0, pinchAB: 0, pinchHits: 0, pinchBB: 0, pinchHBP: 0, pinchSF: 0,
      pinchRunnerRuns: 0, steals: 0, caughtStealing: 0, defenseChances: 0, defenseErrors: 0,
      runs: 0, awayWins: 0, homeWins: 0, draws: 0, extraInnings: 0,
      invalidDefense: 0, reentries: 0, unadjudicated: 0, provisional: 0,
      inning: {} as Record<string, number>, lead: {} as Record<string, number>,
      benchRemaining: {} as Record<string, number>, reasons: {} as Record<string, number>,
    };
    const count = (map: Record<string, number>, key: string) => { map[key] = (map[key] ?? 0) + 1; };
    for (let seed = 0; seed < 256; seed++) {
      const full = fielderFixture(seed, teams[seed % 12].id, teams[(seed % 12 + 1 + Math.floor(seed / 12) % 11) % 12].id);
      const players = new Map(full.players.map(p => [p.id, p]));
      const team = (side: "away" | "home") => {
        const t = full[side], active = new Set(t.battingOrder.map(e => e.playerId));
        const bench = t.availablePlayerIds.filter(id => players.get(id)!.kind === "fielder" && !active.has(id)).slice(0, benchLimit);
        return {...t, availablePlayerIds: t.availablePlayerIds.filter(id =>
          players.get(id)!.kind === "pitcher" || active.has(id) || bench.includes(id))};
      };
      const input = {...full, home: team("home"), away: team("away")};
      const options: MatchOptions = {autoFielders: mode !== "none", fielderStrategy: {aggression}};
      if (mode === "pinchHit" || mode === "fielding") Object.assign(options, {resolvePinchRunners: () => []});
      if (mode === "pinchRun" || mode === "fielding") Object.assign(options, {resolvePinchHitter: () => null});
      if (mode === "pinchRun" || mode === "pinchHit") Object.assign(options, {
        resolveFieldingChanges: (c: Parameters<NonNullable<MatchOptions["resolveFieldingChanges"]>>[0]) =>
          c.lineup.battingOrder.some(s => s.position === null) ? assessAIFieldingChanges(c, {aggression}).decision : [],
      });
      const r = simulateMatch(input, options);
      assertMatchAccounting(r);
      const appeared = new Set([...input.home.battingOrder, ...input.away.battingOrder].map(e => e.playerId));
      const pendingHit = new Set<string>();
      const runners = new Set<string>();
      const changedDefenders = new Set<string>();
      for (const item of r.timeline) {
        if (item.type === "fielderChange") {
          const e = item.event;
          totals[e.kind]++;
          totals.defenseCompletions += Number(e.reason === "completeDefense" || e.kind === "fielding" && e.decisionSource === "explicit");
          count(totals.inning, String(e.before.inning));
          const side = e.teamId === input.away.teamId ? "away" : "home";
          count(totals.lead, String(e.before.score[side] - e.before.score[side === "home" ? "away" : "home"]));
          count(totals.reasons, e.reason);
          if (e.kind === "pinchRun") for (const change of e.runnerChanges) runners.add(change.after.playerId);
          for (const {previous, next} of e.changes) {
            if (previous.playerId !== next.playerId) {
              totals.reentries += Number(appeared.has(next.playerId));
              appeared.add(next.playerId);
              totals.replacedPlayers++;
              if (e.kind === "pinchHit") pendingHit.add(next.playerId);
              if (e.kind === "fielding") totals.defensiveReplacements++;
            }
            if (e.kind === "fielding") {
              totals.positionChanges += Number(previous.playerId === next.playerId && previous.position !== next.position);
              changedDefenders.add(next.playerId);
              const p = players.get(next.playerId)!;
              totals.invalidDefense += Number(p.kind !== "fielder" || next.position === null ||
                (next.position !== "DH" && p.positionAptitudes[next.position] === 0));
            }
          }
        } else if (item.type === "plateAppearance") {
          const e = item.event;
          if (pendingHit.delete(e.batterId)) {
            totals.pinchAB += Number(!["walk", "hitByPitch", "sacrificeFly", "sacrificeBunt"].includes(e.outcome));
            totals.pinchHits += Number(["single", "double", "triple", "homeRun"].includes(e.outcome));
            totals.pinchBB += Number(e.outcome === "walk");
            totals.pinchHBP += Number(e.outcome === "hitByPitch");
            totals.pinchSF += Number(e.outcome === "sacrificeFly");
          }
          totals.pinchRunnerRuns += e.scoredRuns.filter(run => runners.has(run.playerId)).length;
          if (e.defense && changedDefenders.has(e.defense.fielder.id)) {
            totals.defenseChances++;
            totals.defenseErrors += Number(e.defense.error);
          }
        } else if (item.type === "stealing" && item.event.candidate && runners.has(item.event.candidate.id)) {
          totals.steals += Number(item.event.action === "safe");
          totals.caughtStealing += Number(item.event.action === "out");
        }
        for (const id of runners) if (!item.event.after.bases.includes(id)) runners.delete(id);
      }
      for (const lineup of Object.values(r.finalLineups)) {
        count(totals.benchRemaining, String(lineup.availableFielderIds.length));
        totals.reentries += lineup.battingOrder.filter(s => lineup.removedPlayerIds.includes(s.playerId)).length;
        const positions = lineup.battingOrder.map(s => s.position).filter(position => position !== null);
        totals.invalidDefense += Number(!positions.includes("DH") || new Set(positions).size !== positions.length);
      }
      totals.runs += r.score.away + r.score.home;
      totals.awayWins += Number(r.winnerTeamId === input.away.teamId);
      totals.homeWins += Number(r.winnerTeamId === input.home.teamId);
      totals.draws += Number(!r.winnerTeamId);
      totals.extraInnings += Number(r.innings.length > 9);
      totals.unadjudicated += Number(r.pitchingDecision.status === "unadjudicated");
      totals.provisional += Number(r.pitchingDecision.status === "provisional");
    }
    expect(totals.invalidDefense + totals.reentries + totals.unadjudicated).toBe(0);
    const obpDenominator = totals.pinchAB + totals.pinchBB + totals.pinchHBP + totals.pinchSF;
    return {...totals, mode, aggression, benchLimit, runsPerTeamGame: totals.runs / 512,
      pinchAverage: totals.pinchAB ? totals.pinchHits / totals.pinchAB : null,
      pinchOBP: obpDenominator ? (totals.pinchHits + totals.pinchBB + totals.pinchHBP) / obpDenominator : null};
  };
  const world = JSON.stringify(matchFixtureWorld);
  const none = sample("none", 0.5), standard = sample("all", 0.5), cautious = sample("all", 0), aggressive = sample("all", 1);
  const shortBench = sample("all", 0.5, 1);
  const pinchHitOnly = sample("pinchHit", 0.5), pinchRunOnly = sample("pinchRun", 0.5), defenseOnly = sample("fielding", 0.5);
  expect(none.replacedPlayers).toBe(0);
  expect(standard.pinchHit).toBeGreaterThan(0);
  expect(standard.pinchRun).toBeGreaterThan(0);
  expect(standard.defensiveReplacements).toBeGreaterThan(0);
  expect(aggressive.replacedPlayers).toBeGreaterThan(cautious.replacedPlayers);
  expect(shortBench.replacedPlayers).toBeLessThan(standard.replacedPlayers);
  expect(JSON.stringify(matchFixtureWorld)).toBe(world);
  if (process.env.AI_FIELDER_REPORT) writeFileSync(process.env.AI_FIELDER_REPORT, JSON.stringify({
    engineVersion: 12, baseCommit: "874441b5900c6a8a964c9efe524aac2b089e62ca", worldSeed: matchFixtureWorld.seed,
    matchSeeds: "0..255", none, standard, cautious, aggressive, shortBench, pinchHitOnly, pinchRunOnly, defenseOnly,
  }, null, 2) + "\n");
}, 240000);
