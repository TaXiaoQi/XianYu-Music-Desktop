export const HZ_KEYS = [
    "hz31", "hz62", "hz125", "hz250", "hz500", "hz1000", "hz2000", "hz4000", "hz8000", "hz16000",
] as const;

type EqBandValues = Record<(typeof HZ_KEYS)[number], number>;

const EQ_PRESET_ROWS: ReadonlyArray<readonly [string, readonly number[]]> = [
    ["流行", [6, 5, -3, -2, 5, 4, -4, -3, 6, 4]],
    ["舞曲", [4, 3, -4, -6, 0, 0, 3, 4, 4, 5]],
    ["摇滚", [7, 6, 2, 1, -3, -4, 2, 1, 4, 5]],
    ["古典", [6, 7, 1, 2, -1, 1, -4, -6, -7, -8]],
    ["人声", [-5, -6, -4, -3, 3, 4, 5, 4, -3, -3]],
    ["慢歌", [5, 4, 2, 0, -2, 0, 3, 6, 7, 8]],
    ["电子乐", [6, 5, 0, -5, -4, 0, 6, 8, 8, 7]],
    ["重低音", [8, 7, 5, 4, 0, 0, 0, 0, 0, 0]],
    ["柔和", [-5, -5, -4, -4, 3, 2, 4, 4, 0, 0]],
];

export const freqsPreset = EQ_PRESET_ROWS.map(([name, values]) => ({
    name,
    ...Object.fromEntries(HZ_KEYS.map((key, i) => [key, values[i]])),
}) as { name: string } & EqBandValues);

export { advancedEqPresets } from "./advancedEffectPresets";

const CONVOLUTION_ROWS: ReadonlyArray<readonly [string, string, number, number, string]> = [
    ["教堂", "church", 55, 65, "s3_r1_bd.wav"],
    ["大厅", "hall", 62, 60, "bright-hall.wav"],
    ["电影院", "cinema", 68, 52, "cinema-diningroom.wav"],
    ["餐厅", "restaurant", 74, 44, "dining-living-true-stereo.wav"],
    ["弹簧混响", "feedbackSuppressor", 78, 38, "feedback-spring.wav"],
    ["起居室", "bathroom", 82, 32, "living-bedroom-leveled.wav"],
    ["房间", "room", 86, 25, "medium-room1.wav"],
    ["电话", "phone", 20, 60, "filter-telephone.wav"],
];

export const convolutions = CONVOLUTION_ROWS.map(([name, label, dry, wet, source]) => ({
    name,
    label,
    dry,
    wet,
    source,
}));

export { algorithmicReverbs } from "./advancedEffectPresets";
