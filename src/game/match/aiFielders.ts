import { fieldPositions, type FieldPosition } from "../players/types";
import { aiFielderConfig as c } from "./config";
import { canField, compareFielderIds, planAIFielding, type AIFieldingPlan } from "./aiFieldingPlan";
import {
  MatchInputError, type AIFielderAssessment, type AIFielderCandidate, type AIFielderReason, type AIFielderStrategy,
  type FielderChangeContext, type FieldingAssignment, type MatchBatter, type MatchFielder,
  type PinchRunnerAssignment, type PinchRunnerContext,
} from "./types";

const defaultStrategy: AIFielderStrategy = {aggression: c.defaultAggression};

export function validateAIFielderStrategy(strategy: AIFielderStrategy) {
  if (!strategy || typeof strategy !== "object" || Array.isArray(strategy) ||
      Object.keys(strategy).some(key => key !== "aggression") || !Number.isFinite(strategy.aggression) ||
      strategy.aggression < 0 || strategy.aggression > 1)
    throw new MatchInputError("野手交代積極度は0〜1の有限値で指定してください。");
}

function assessment<T>(context: FielderChangeContext, strategy: AIFielderStrategy, defensive: boolean, continuation: T) {
  validateAIFielderStrategy(strategy);
  const {before, availableFielders} = context;
  const attackLead = before.score[before.half === "top" ? "away" : "home"] -
    before.score[before.half === "top" ? "home" : "away"];
  const lead = defensive ? -attackLead : attackLead;
  const benchRemaining = availableFielders.length;
  const late = before.inning >= c.criticalInning;
  const reserve = late ? 0 : lead === 0 ? c.reserve.tieBeforeNinth : c.reserve.early;
  const candidates: AIFielderCandidate[] = [];
  const metadata = {aggression: strategy.aggression, benchRemaining, lead, candidates};
  return {
    lead, late, reserve, candidates,
    threshold: (settings: {minimumGain: number; aggressionDiscount: number; lateDiscount: number}, discount = 0) =>
      settings.minimumGain - strategy.aggression * settings.aggressionDiscount -
      (late ? settings.lateDiscount : 0) + (benchRemaining <= 2 ? c.reserve.lowBenchPenalty : 0) - discount,
    finish: (reason: AIFielderReason, decision: T = continuation, plan: AIFieldingPlan | null = null): AIFielderAssessment<T> =>
      ({decision, reason, ...metadata, defensePlan: plan?.assignments ?? null}),
  };
}

function battingInputs(player: MatchBatter, throws: FielderChangeContext["pitcher"]["throws"]) {
  const {contactVsLeft, contactVsRight, power, trajectory} = player.abilities;
  return {contact: throws === "L" ? contactVsLeft : contactVsRight, power, trajectory};
}
function battingValue(player: MatchBatter, throws: FielderChangeContext["pitcher"]["throws"]) {
  const a = battingInputs(player, throws);
  const {contact, power, trajectory} = c.pinchHit;
  return a.contact * contact + a.power * power + a.trajectory * trajectory;
}

function noSelection(candidates: readonly AIFielderCandidate[], reserve: number, benchCount: number): AIFielderReason {
  if (!candidates.length) return "noCandidates";
  const feasible = candidates.filter(candidate => candidate.defenseFeasible);
  if (!feasible.length) return "noLegalDefense";
  if (feasible.every(candidate => benchCount - 1 - candidate.additionalFielders! < reserve)) return "reserveBench";
  return "smallImprovement";
}

function scarceCoverageCost(player: MatchFielder, remaining: readonly MatchFielder[], late: boolean) {
  return !late && fieldPositions.some(position => canField(player, position) &&
    !remaining.some(candidate => candidate.id !== player.id && canField(candidate, position)))
    ? c.reserve.scarceCoveragePenalty : 0;
}

export function assessAIPinchHitter(context: FielderChangeContext, strategy = defaultStrategy) {
  const a = assessment<string | null>(context, strategy, false, null);
  const {before, availableFielders, batter, pitcher, battingOrderSlot: slot} = context;
  if (before.inning < c.lateInning) return a.finish("earlyInning");
  const scoringPosition = before.bases[1] !== null || before.bases[2] !== null;
  if (a.lead < -c.pinchHit.maxDeficit || a.lead > c.pinchHit.maxLead ||
      (a.lead === 1 && !scoringPosition) || (a.lead === -3 && !scoringPosition))
    return a.finish("lowLeverage");

  const threshold = a.threshold(c.pinchHit, (scoringPosition ? c.pinchHit.scoringPositionDiscount : 0) + (scoringPosition && before.outs === 2 ? 1 : 0));
  const currentValue = battingValue(batter, pitcher.throws);
  let best: {id: string; gain: number; plan: AIFieldingPlan} | undefined;
  for (const player of [...availableFielders].sort(compareFielderIds)) {
    const candidateValue = battingValue(player, pitcher.throws);
    const plan = planAIFielding(context, new Map([[slot, player]]));
    const gain = candidateValue - currentValue - (plan?.replacements ?? 0) * c.reserve.extraPlayerPenalty -
      scarceCoverageCost(player, availableFielders, a.late);
    a.candidates.push({playerId: player.id, replacingPlayerId: batter.id, battingOrderSlot: slot,
      currentAbilities: battingInputs(batter, pitcher.throws), candidateAbilities: battingInputs(player, pitcher.throws),
      currentValue, candidateValue, gain, threshold, defenseFeasible: !!plan, additionalFielders: plan?.replacements ?? null});
    if (plan && availableFielders.length - 1 - plan.replacements >= a.reserve && gain >= threshold &&
        (!best || gain > best.gain)) best = {id: player.id, gain, plan};
  }
  return best ? a.finish("platoonUpgrade", best.id, best.plan) :
    a.finish(noSelection(a.candidates, a.reserve, availableFielders.length));
}

export function assessAIPinchRunners(context: PinchRunnerContext, strategy = defaultStrategy) {
  const a = assessment<readonly PinchRunnerAssignment[]>(context, strategy, false, []);
  const {before, availableFielders} = context;
  if (before.inning < c.lateInning) return a.finish("earlyInning");
  const runners = context.runners.filter(runner => context.runners.filter(r => r.base >= runner.base).length + a.lead >= 0);
  if (a.lead > 0 || a.lead < -c.pinchRun.maxDeficit || !runners.length) return a.finish("lowLeverage");

  const decisions: PinchRunnerAssignment[] = [];
  const changes = new Map<number, MatchFielder>();
  let finalPlan: AIFieldingPlan | null = null;
  for (const {base, battingOrderSlot: slot, responsibility} of [...runners].sort((x, y) => y.base - x.base)) {
    const canSteal = base !== 3 && before.bases[base] === null;
    const stealWeight = canSteal ? c.pinchRun.stealWeight : c.pinchRun.blockedStealWeight;
    const inputs = (p: MatchFielder) => ({speed: p.abilities.speed, stealing: p.abilities.stealing});
    const value = (p: MatchFielder) => p.abilities.speed * (1 - stealWeight) + p.abilities.stealing * stealWeight;
    const currentValue = value(context.activeFielders[slot - 1]);
    const threshold = a.threshold(c.pinchRun, before.outs === 2 && base !== 3 ? 2 : 0);
    let best: {player: MatchFielder; gain: number; plan: AIFieldingPlan} | undefined;
    for (const player of [...availableFielders].sort(compareFielderIds)) {
      if ([...changes.values()].some(p => p.id === player.id)) continue;
      const candidateValue = value(player);
      const plan = planAIFielding(context, new Map(changes).set(slot, player));
      const gain = candidateValue - currentValue - (plan?.replacements ?? 0) * c.reserve.extraPlayerPenalty -
        scarceCoverageCost(player, availableFielders.filter(p => ![...changes.values()].some(q => q.id === p.id)), a.late);
      a.candidates.push({playerId: player.id, replacingPlayerId: responsibility.playerId, battingOrderSlot: slot, base,
        currentAbilities: inputs(context.activeFielders[slot - 1]), candidateAbilities: inputs(player),
        currentValue, candidateValue, gain, threshold, defenseFeasible: !!plan, additionalFielders: plan?.replacements ?? null});
      if (plan && availableFielders.length - changes.size - 1 - plan.replacements >= a.reserve && gain >= threshold &&
          (!best || gain > best.gain)) best = {player, gain, plan};
    }
    if (!best) continue;
    changes.set(slot, best.player);
    finalPlan = best.plan;
    decisions.push({base, runnerId: responsibility.playerId, replacementId: best.player.id});
  }
  return decisions.length ? a.finish("runnerUpgrade", decisions, finalPlan) :
    a.finish(noSelection(a.candidates, a.reserve, availableFielders.length));
}

function defenseInputs(player: MatchFielder, position: FieldPosition) {
  const {catching, throwing, arm} = player.abilities;
  return {catching, throwing, arm, aptitude: player.positionAptitudes[position]};
}
function defenseValue(player: MatchFielder, position: FieldPosition) {
  const {catching, throwing, arm, aptitude} = defenseInputs(player, position);
  const armMatters = position === "C" || position === "LF" || position === "CF" || position === "RF";
  return catching * c.defense.catching + throwing * (c.defense.throwing + (armMatters ? 0 : c.defense.arm)) +
    (armMatters ? arm * c.defense.arm : 0) + aptitude * c.defense.aptitude;
}

export function assessAIFieldingChanges(context: FielderChangeContext, strategy = defaultStrategy) {
  const a = assessment<readonly FieldingAssignment[]>(context, strategy, true, []);
  if (context.lineup.battingOrder.some(slot => slot.position === null)) {
    const plan = planAIFielding(context);
    if (!plan) return a.finish("noLegalDefense");
    for (const {battingOrderSlot, playerId, position} of plan.assignments) {
      if (position === "DH") continue;
      const current = context.activeFielders[battingOrderSlot - 1];
      const player = context.availableFielders.find(p => p.id === playerId) ?? current;
      const currentValue = defenseValue(current, position), candidateValue = defenseValue(player, position);
      a.candidates.push({playerId, replacingPlayerId: current.id, battingOrderSlot, position,
        currentAbilities: defenseInputs(current, position), candidateAbilities: defenseInputs(player, position),
        currentValue, candidateValue, gain: candidateValue - currentValue, threshold: 0,
        defenseFeasible: true, additionalFielders: plan.replacements});
    }
    return a.finish("completeDefense", plan.assignments, plan);
  }
  if (context.before.inning < c.lateInning) return a.finish("earlyInning");
  if (a.lead <= 0 || a.lead > c.defense.maxLead || context.before.outs || context.before.bases.some(Boolean))
    return a.finish("lowLeverage");
  const threshold = a.threshold(c.defense);
  let best: {assignment: FieldingAssignment; gain: number} | undefined;
  for (const [i, {position}] of context.lineup.battingOrder.entries()) {
    if (position === "DH" || position === null) continue;
    const current = context.activeFielders[i];
    const currentValue = defenseValue(current, position);
    const batting = (p: MatchFielder) => (battingValue(p, "L") + battingValue(p, "R")) / 2;
    for (const player of [...context.availableFielders].sort(compareFielderIds)) {
      const candidateValue = defenseValue(player, position);
      const defenseFeasible = canField(player, position);
      const gain = candidateValue - currentValue - Math.max(0, batting(current) - batting(player)) * c.defense.battingPenalty -
        scarceCoverageCost(player, context.availableFielders, a.late);
      a.candidates.push({playerId: player.id, replacingPlayerId: current.id, battingOrderSlot: i + 1, position,
        currentAbilities: defenseInputs(current, position), candidateAbilities: defenseInputs(player, position),
        currentValue, candidateValue, gain, threshold, defenseFeasible, additionalFielders: defenseFeasible ? 0 : null});
      if (defenseFeasible && context.availableFielders.length > a.reserve && gain >= threshold &&
          (!best || gain > best.gain)) best = {assignment: {battingOrderSlot: i + 1, playerId: player.id, position}, gain};
    }
  }
  return best ? a.finish("defensiveUpgrade", [best.assignment], {assignments: [best.assignment], replacements: 0}) :
    a.finish(noSelection(a.candidates, a.reserve, context.availableFielders.length));
}

export const chooseAIPinchHitter: (...args: Parameters<typeof assessAIPinchHitter>) => string | null =
  (...args) => assessAIPinchHitter(...args).decision;
export const chooseAIPinchRunners: (...args: Parameters<typeof assessAIPinchRunners>) => readonly PinchRunnerAssignment[] =
  (...args) => assessAIPinchRunners(...args).decision;
export const chooseAIFieldingChanges: (...args: Parameters<typeof assessAIFieldingChanges>) => readonly FieldingAssignment[] =
  (...args) => assessAIFieldingChanges(...args).decision;
