export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

/** 0 = Overworld, 1 = Nether, 2 = The End */
export type DimensionId = 0 | 1 | 2 | number;

export interface PlayerState {
  uniqueId: string;
  name: string;
  position: Vec3;
  yRot: number;
  dimension: DimensionId;
  isUnderwater: boolean;
  updatedAt: number;
}

export interface MixerConfig {
  minDistance: number;
  maxDistance: number;
  underwaterCutoffHz: number;
  underwaterQ: number;
  underwaterGainDb: number;
  underwaterHysteresisMs: number;
  gainSmoothMs: number;
  filterSmoothMs: number;
}

export const DEFAULT_MIXER_CONFIG: MixerConfig = {
  minDistance: 3,
  maxDistance: 24,
  underwaterCutoffHz: 900,
  underwaterQ: 0.707,
  underwaterGainDb: 2,
  underwaterHysteresisMs: 150,
  gainSmoothMs: 50,
  filterSmoothMs: 80,
};

export function dimensionName(dimension: DimensionId): string {
  switch (dimension) {
    case 0:
      return "overworld";
    case 1:
      return "nether";
    case 2:
      return "the_end";
    default:
      return `dim(${dimension})`;
  }
}
