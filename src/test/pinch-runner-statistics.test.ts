import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { expect, it } from "vitest";
import { teams } from "../data/teams";
import { simulateMatch, type MatchOptions, type Side } from "../game/match";
import { assertMatchAccounting } from "./helpers/matchAssertions";
import { fielderFixture } from "./helpers/fielderFixture";
import { matchFixtureWorld } from "./helpers/matchFixture";

it("各256試合で代走の利用と個人成績・投手記録の整合を比較", () => {
  const sample = (substitute: boolean) => {
    const digest = createHash("sha256");
    const totals = {games: 256, appearances: 0, players: 0, bases: {1: 0, 2: 0, 3: 0},
      pinchRuns: 0, steals: 0, caughtStealing: 0, extraAdvances: 0, extraAdvanceOuts: 0,
      decisiveRuns: 0, responsibilitiesPreserved: 0, runs: 0, pitcherRunsAllowed: 0, earnedRuns: 0,
      wins: 0, losses: 0, saves: 0, holds: 0, awayWins: 0, homeWins: 0, ties: 0, extraInnings: 0};
    for (let seed = 0; seed < 256; seed++) {
      const input = fielderFixture(seed, teams[seed % 12].id, teams[(seed % 12 + 1 + Math.floor(seed / 12) % 11) % 12].id);
      const side = (teamId: string): Side => teamId === input.home.teamId ? "home" : "away";
      const options: MatchOptions = {
        resolvePinchRunners: c => {
          if (c.before.inning < 7 || c.lineup.removedPlayerIds.length) return [];
          for (const runner of [...c.runners].reverse()) {
            const slot = c.lineup.battingOrder[runner.battingOrderSlot - 1];
            const position = slot.position;
            const player = c.availableFielders.find(p => position === "DH" ||
              (position !== null && p.positionAptitudes[position] > 0));
            if (player) return [{base: runner.base, runnerId: runner.responsibility.playerId, replacementId: player.id}];
          }
          return [];
        },
        resolveFieldingChanges: c => c.lineup.battingOrder.flatMap((slot, i) => slot.position === null
          ? [{battingOrderSlot: i + 1, playerId: slot.playerId, position: input[side(c.teamId)].battingOrder[i].position}] : []),
      };
      const r = simulateMatch(input, {...(substitute ? options : {}), autoFielders: false});
      digest.update(JSON.stringify(r, function (key, value) { return key === "engineVersion" || (key === "decisionSource" && this.changes) ? undefined : value; }) + "\n");
      assertMatchAccounting(r);
      const used = new Set<string>();
      const active = new Set<string>();
      const scoredTokens = new Set<string>();
      for (const entry of r.timeline) {
        if (entry.event.before.outs === 0 && !entry.event.before.bases.some(Boolean)) active.clear();
        if (entry.type === "fielderChange" && entry.event.kind === "pinchRun") {
          for (const change of entry.event.runnerChanges) {
            totals.appearances++;
            totals.bases[change.base]++;
            used.add(change.after.playerId);
            active.delete(change.before.playerId);
            active.add(change.after.playerId);
            if (change.before.token === change.after.token &&
                change.before.responsiblePitcherId === change.after.responsiblePitcherId) totals.responsibilitiesPreserved++;
          }
        } else if (entry.type === "stealing") {
          const e = entry.event;
          if (e.candidate && active.has(e.candidate.id)) {
            totals.steals += Number(e.action === "safe");
            totals.caughtStealing += Number(e.action === "out");
          }
        } else if (entry.type === "plateAppearance") {
          for (const run of entry.event.scoredRuns) if (active.has(run.playerId)) scoredTokens.add(run.token);
          for (const move of entry.event.movements) if (active.has(move.playerId)) {
            totals.extraAdvances += Number(move.extraAdvance?.action === "safe");
            totals.extraAdvanceOuts += Number(move.extraAdvance?.action === "out");
          }
        }
        for (const id of active) if (!entry.event.after.bases.includes(id)) active.delete(id);
      }
      totals.players += used.size;
      totals.pinchRuns += scoredTokens.size;
      const decisive = r.pitchingDecision.decisiveRun;
      totals.decisiveRuns += Number(!!decisive && scoredTokens.has(decisive.runner.token));
      totals.runs += r.score.away + r.score.home;
      for (const p of Object.values(r.pitchingByPlayerId)) {
        totals.pitcherRunsAllowed += p.runsAllowed;
        totals.earnedRuns += p.earnedRuns;
        totals.wins += p.wins;
        totals.losses += p.losses;
        totals.saves += p.saves;
        totals.holds += p.holds;
      }
      totals.awayWins += Number(r.winnerTeamId === input.away.teamId);
      totals.homeWins += Number(r.winnerTeamId === input.home.teamId);
      totals.ties += Number(r.winnerTeamId === null);
      totals.extraInnings += Number(r.innings.length > 9);
    }
    expect(totals.appearances).toBe(totals.responsibilitiesPreserved);
    expect(totals.runs).toBe(totals.pitcherRunsAllowed);
    expect(totals.earnedRuns).toBeLessThanOrEqual(totals.runs);
    expect(totals.wins).toBe(totals.awayWins + totals.homeWins);
    expect(totals.losses).toBe(totals.wins);
    expect(digest.digest("hex")).toBe(substitute
      ? "24c72702ed17e16e90dbe63f4d571a45465081a7bdd46faeb642fad729129d9e"
      : "56de52256dc3985224ed5e8a33cd3234476b698dee2dbfb0052a1c9df1ff28bb");
    return {...totals, runsPerTeamGame: totals.runs / 512};
  };
  const control = sample(false), changes = sample(true);
  expect(changes.appearances).toBeGreaterThan(0);
  if (process.env.PINCH_RUNNER_REPORT) writeFileSync(process.env.PINCH_RUNNER_REPORT, JSON.stringify({
    baseCommit: "01158fa5eb65d3b3d2e474d0f9df0a11cba2717d", engineVersion: 11,
    worldSeed: matchFixtureWorld.seed, matchSeeds: "0..255", control, changes,
  }, null, 2) + "\n");
}, 90000);
