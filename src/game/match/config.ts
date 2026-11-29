import type { PitchType } from "../players/types";
import type { PlateAppearanceOutcome } from "./types";
/** 確定ルール。得点環境の調整値とは分離。 */
export const matchRules = {
  regulationInnings: 9,
  maxInnings: 12,
  outsPerHalf: 3,
  batters: 9,
} as const;
/** 公式記録員の裁量を代替する Phase 3C-4 の暫定基準。 */
export const pitchingDecisionJudgment = {
  outsPenaltyPerRun: 3,
  effectiveReliefMinOuts: 3,
} as const;
/** すべてPhase 3Aの暫定係数。疲労・球場・守備・采配は未反映。 */
export const probabilityConfig = {
  center: 50,
  velocityCenter: 145,
  movementCenter: 3,
  trajectoryCenter: 2.5,
  hit: {
    base: 0.23,
    contact: 0.00065,
    pitchPower: -0.00025,
    pitchMovement: -0.002,
    velocity: -0.0005,
    control: -0.0001,
    sameHand: -0.005,
    min: 0.16,
    max: 0.31,
  },
  walk: {
    base: 0.085,
    control: -0.0005,
    pitchControl: -0.0002,
    min: 0.035,
    max: 0.13,
  },
  hbp: { base: 0.008, control: -0.00005, min: 0.004, max: 0.016 },
  strikeout: {
    base: 0.2,
    contact: -0.0009,
    velocity: 0.0008,
    pitchPower: 0.0003,
    pitchMovement: 0.005,
    sameHand: 0.01,
    min: 0.12,
    max: 0.31,
  },
  homeRun: {
    base: 0.028,
    power: 0.0003,
    trajectory: 0.004,
    pitchPower: -0.0001,
    min: 0.008,
    max: 0.06,
  },
  double: { base: 0.041, power: 0.00012, min: 0.025, max: 0.065 },
  triple: { base: 0.004, speed: 0.00004, min: 0.001, max: 0.008 },
  groundShare: { base: 0.54, trajectory: -0.04, min: 0.4, max: 0.65 },
  /** 球種の変化量の寄与。個人の総合能力・選手評価値ではない。 */
  movementByPitch: {
    fastball: 0.2,
    slider: 1,
    curve: 0.9,
    changeup: 1,
    fork: 1.1,
    sinker: 0.9,
    cutter: 0.8,
  } satisfies Record<PitchType, number>,
} as const;
export const estimatedPitchRanges: Readonly<
  Record<PlateAppearanceOutcome, readonly [number, number]>
> = {
  single: [2, 6],
  double: [2, 6],
  triple: [2, 6],
  homeRun: [1, 6],
  walk: [4, 7],
  hitByPitch: [1, 3],
  strikeout: [3, 7],
  groundOut: [1, 6],
  flyOut: [1, 6],
  groundDoublePlay: [1, 6],
  sacrificeFly: [1, 6],
  sacrificeBunt: [1, 6],
  reachedOnError: [1, 6],
};
/** 異常な注入・極端な乱数列では勝敗を捏造せず例外で中断する安全弁。野球の打席上限ではない。 */
export const simulationLimits = { plateAppearancesPerHalf: 200 } as const;
/** 初期起用で「適性あり」とみなす暫定境界。0は拒否、1以上を許容。 */
export const minimumStartingAptitude = 1;

/** Phase 3B-1暫定：対象ゴロ／フライのうち成立する割合。犠打AIは未実装。 */
export const runnerPlayConfig = { doublePlayGivenGroundOut: 0.35, sacrificeFlyGivenFlyOut: 0.65 } as const;

/** Phase 3B-2暫定。配列の重複が担当位置の重み。投手守備・送球先選択は対象外。 */
export const defenseConfig = {
  groundPositions: ["1B", "2B", "2B", "3B", "SS", "SS"],
  flyPositions: ["C", "1B", "2B", "3B", "SS", "LF", "LF", "CF", "CF", "CF", "RF", "RF"],
  singleGroundShare: 0.55,
  hitPrevention: { base: 0.015, catching: 0.0004, aptitude: 0.00035, min: 0, max: 0.09 },
  catchingError: { base: 0.012, catching: -0.00012, aptitude: -0.00010, min: 0.001, max: 0.045 },
  throwingError: { base: 0.009, throwing: -0.00010, aptitude: -0.00008, min: 0.001, max: 0.035 },
  center: 50,
} as const;

/** Phase 3B-3A暫定。安打阻止・失策とは別の走塁判断／外野送球係数。 */
export const baserunningConfig = {
  center: 50,
  outfieldPositions: ["LF", "CF", "CF", "RF"],
  singleGroundShare: 0.55,
  attempt: { singleToThird: 0.30, singleToHome: 0.52, doubleToHome: 0.48,
    speed: 0.004, arm: -0.001, twoOuts: 0.12, ground: 0.04, min: 0.03, max: 0.92 },
  out: { base: 0.12, speed: -0.0015, arm: 0.002, throwing: 0.0006,
    aptitude: 0.0004, home: 0.035, twoOuts: -0.02, ground: -0.02, min: 0.015, max: 0.45 },
} as const;

/** Phase 3B-3B暫定。将来のチーム盗塁方針はattemptMultiplierへ接続できる。 */
export const stealingConfig = {
  center: 50,
  attemptMultiplier: 1,
  attempt: { second: 0.055, third: 0.018, speed: 0.0004, stealing: 0.0006,
    arm: -0.00012, twoOuts: -0.006, min: 0.002, max: 0.22 },
  success: { base: 0.72, speed: 0.0018, stealing: 0.0022, arm: -0.0015,
    throwing: -0.001, aptitude: -0.0008, third: -0.08, min: 0.20, max: 0.98 },
  interruptedPlateAppearancePitches: 1,
} as const;

/** Phase 3C-1暫定。保存fitnessとは独立した登板中の疲労。 */
export const pitcherFatigueConfig = {
  onsetBasePitches: 45,
  onsetPerStamina: 0.65,
  pitchesToFullFatigue: 60,
  maxFatigue: 100,
  stages: 4,
  maxReduction: {velocityKmh: 4, control: 10, pitchPower: 8, pitchControl: 10},
  minimumVelocityKmh: 1,
} as const;

/** Phase 3C-3暫定。すべて試合内の判断係数で、保存OVR・チーム設定ではない。 */
export const aiPitchingConfig = {
  defaultAggression: 0.5,
  closeMargin: 2, bulkMargin: 5, lateInning: 7, closerInning: 9, earlyInning: 4, reserveExtraInning:8, fatigueReasonThreshold:50,
  budget: {starterBase: 60, starterStamina: 0.55, reliefStamina: 0.12, suitability: 0.06,
    relief: {starter:45, closer:23, setup:23, middle:27, long:55}},
  pressure: {workload:0.70, fatigue:0.70, abilityLoss:0.15, traffic:0.035, trafficPerOut:0.6, runs:0.025, maxTrouble:0.4, lateRole:0.15},
  threshold: {base:1.15, closeLate:-0.18, closeRunners:-0.07, bulk:0.20, lastCandidate:0.18,
    reserveExtra:0.10, scarce:0.12, aggression:0.50, reserveInningsPerPitcher:3},
  earlyExit: {minimumPitches:25, runs:4, traffic:6},
  shortStint: {outs:3, pitches:18, lateMinimumPitches:12},
  emergency: {fatigue:90, budgetRatio:1.65},
  ability: {control:0.18, velocity:0.22, velocityCenter:130, power:0.16, pitchControl:0.12, movement:1.2, reliefSuitability:0.12},
  handedness:1.5, bulkStamina:0.07, otherStamina:0.01,
  roleFit: {
    bulk:{starter:-18, closer:-22, setup:-12, middle:8, long:18},
    middle:{starter:-25, closer:-18, setup:-8, middle:12, long:7},
    late:{starter:-20, closer:10, setup:18, middle:6, long:0},
    closing:{starter:-20, closer:22, setup:10, middle:6, long:0},
    extra:{starter:-10, closer:14, setup:12, middle:10, long:8},
  },
} as const;

/** 野手交代の場面別比較用。保存する選手能力には適用しない。 */
export const aiFielderConfig = {
  defaultAggression: 0.5,
  lateInning: 7,
  criticalInning: 9,
  pinchHit: {minimumGain: 18, aggressionDiscount: 10, lateDiscount: 3, scoringPositionDiscount: 3,
    contact: 0.65, power: 0.30, trajectory: 1.25, maxLead: 1, maxDeficit: 3},
  pinchRun: {minimumGain: 23, aggressionDiscount: 12, lateDiscount: 4, stealWeight: 0.35,
    blockedStealWeight: 0.10, maxDeficit: 2},
  defense: {minimumGain: 19, aggressionDiscount: 13, lateDiscount: 3, maxLead: 3,
    battingPenalty: 0.22, catching: 0.40, throwing: 0.20, aptitude: 0.25, arm: 0.15},
  reserve: {early: 1, tieBeforeNinth: 2, lowBenchPenalty: 3, extraPlayerPenalty: 6, scarceCoveragePenalty: 3},
} as const;
