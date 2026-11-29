import type { MatchTeamInput } from "../../game/match";
import { aiPitchingFixture } from "./aiPitchingFixture";

export function fielderFixture(seed = 3741, away?: string, home?: string) {
  const input = aiPitchingFixture(seed, away, home);
  const addBench = (team: MatchTeamInput): MatchTeamInput => {
    const eligible = new Set(input.roster.byTeam[team.teamId].firstTeamIds);
    const bench = input.players.filter(p => eligible.has(p.id) && p.kind === "fielder" &&
      !p.isForeign && !team.availablePlayerIds.includes(p.id)).slice(0, 6);
    return {...team, availablePlayerIds: [...team.availablePlayerIds, ...bench.map(p => p.id)]};
  };
  return {...input, away: addBench(input.away), home: addBench(input.home)};
}
