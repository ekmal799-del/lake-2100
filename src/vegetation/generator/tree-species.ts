import { FLAG_THICKET, TREE_LAYER } from '../forest-format.ts';

export type SpeciesId = 'spruce' | 'larch' | 'pine' | 'birch' | 'alder' | 'maple' | 'snag';

/** Individuals generated per species: one sapling, two mature trees, one old or misshapen one. */
export const INDIVIDUALS_PER_SPECIES = 4;

export interface TreeIndividual {
  readonly height: number;
  /** Radius of the crown at its widest point, metres. */
  readonly crownRadius: number;
  /** Bare stem below the crown as a fraction of the height. */
  readonly crownBase: number;
  readonly trunkRadius: number;
  readonly stems: number;
  /** Sideways wander of the stem as a fraction of the height. */
  readonly crook: number;
  /** Chance that a branch is missing or stunted, 0..1. */
  readonly gaps: number;
  readonly seed: number;
}

export interface SpeciesSpec {
  readonly id: SpeciesId;
  readonly habit: 'conifer' | 'broadleaf' | 'snag';
  readonly foliageLayer: number;
  readonly barkLayer: number;
  /** Length of one spray at the crown edge, metres. */
  readonly sprayLength: number;
  readonly sprayAspect: number;
  readonly sprayDroop: number;
  /** Half-width kept at the base, middle and tip rows of a spray card. */
  readonly sprayProfile: readonly number[];
  /** Conifers: branch elevation in degrees at the crown base and at the top. */
  readonly branchAngle: readonly [base: number, top: number];
  /** Share of branchlets that hang below conifer branches. */
  readonly comb: number;
  /** Downward sag of a branch over its length. */
  readonly branchSag: number;
  /** Crown outline over crown height 0..1. */
  readonly outline: (t: number) => number;
  readonly individuals: readonly TreeIndividual[];
}

const individual = (
  height: number,
  crownRadius: number,
  crownBase: number,
  trunkRadius: number,
  seed: number,
  extra: Partial<TreeIndividual> = {},
): TreeIndividual => ({ height, crownRadius, crownBase, trunkRadius, seed, stems: 1, crook: 0.012, gaps: 0.06, ...extra });

const cone = (power: number, shoulder: number) => (t: number): number =>
  Math.min(1, 0.55 + t / Math.max(shoulder, 1e-3)) * Math.pow(Math.max(0, 1 - t), power) + 0.05;

const dome = (widest: number, topFlat: number) => (t: number): number => {
  const d = t < widest ? (widest - t) / widest : (t - widest) / (1 - widest);
  return Math.sqrt(Math.max(0, 1 - Math.pow(d, t < widest ? 2 : 2 + topFlat))) * 0.94 + 0.06;
};

/**
 * Mixed montane forest around 46° N: Norway spruce, European larch, Scots pine, silver birch,
 * grey alder, sycamore maple, plus standing dead spruce.
 */
export const TREE_SPECIES: readonly SpeciesSpec[] = [
  {
    id: 'spruce',
    habit: 'conifer',
    foliageLayer: TREE_LAYER.spruce,
    barkLayer: TREE_LAYER.barkSpruce,
    sprayLength: 0.98,
    sprayAspect: 0.86,
    sprayDroop: 0.26,
    sprayProfile: [0.86, 0.98, 0.4],
    branchAngle: [-22, 38],
    comb: 1.0,
    branchSag: 0.1,
    outline: cone(0.86, 0.1),
    individuals: [
      individual(7.2, 1.75, 0.02, 0.075, 1101, { gaps: 0.03 }),
      individual(18.5, 3.3, 0.05, 0.19, 1102),
      individual(24.5, 3.9, 0.1, 0.27, 1103, { gaps: 0.09 }),
      individual(29.0, 4.2, 0.2, 0.35, 1104, { gaps: 0.2, crook: 0.018 }),
    ],
  },
  {
    id: 'larch',
    habit: 'conifer',
    foliageLayer: TREE_LAYER.larch,
    barkLayer: TREE_LAYER.barkPine,
    sprayLength: 0.98,
    sprayAspect: 0.8,
    sprayDroop: 0.34,
    sprayProfile: [0.8, 1.0, 0.62],
    branchAngle: [-6, 40],
    comb: 0.55,
    branchSag: -0.05,
    outline: cone(0.72, 0.16),
    individuals: [
      individual(8.0, 1.95, 0.06, 0.08, 1201, { gaps: 0.1 }),
      individual(17.0, 3.2, 0.16, 0.21, 1202, { gaps: 0.16 }),
      individual(23.0, 3.8, 0.24, 0.29, 1203, { gaps: 0.22, crook: 0.02 }),
      individual(25.5, 4.4, 0.3, 0.37, 1204, { gaps: 0.32, crook: 0.03 }),
    ],
  },
  {
    id: 'pine',
    habit: 'broadleaf',
    foliageLayer: TREE_LAYER.pine,
    barkLayer: TREE_LAYER.barkPine,
    sprayLength: 0.92,
    sprayAspect: 0.94,
    sprayDroop: 0.02,
    sprayProfile: [0.5, 0.98, 0.9],
    branchAngle: [8, 52],
    comb: 0,
    branchSag: -0.12,
    outline: dome(0.42, 0.6),
    individuals: [
      individual(6.4, 1.75, 0.12, 0.085, 1301, { gaps: 0.04 }),
      individual(15.0, 2.9, 0.48, 0.2, 1302, { crook: 0.03 }),
      individual(19.5, 3.4, 0.56, 0.27, 1303, { crook: 0.035 }),
      individual(17.0, 4.3, 0.45, 0.33, 1304, { gaps: 0.2, crook: 0.06 }),
    ],
  },
  {
    id: 'birch',
    habit: 'broadleaf',
    foliageLayer: TREE_LAYER.birch,
    barkLayer: TREE_LAYER.barkBirch,
    sprayLength: 0.92,
    sprayAspect: 0.92,
    sprayDroop: 0.42,
    sprayProfile: [0.55, 1.0, 0.92],
    branchAngle: [34, 66],
    comb: 0,
    branchSag: 0.3,
    outline: dome(0.36, 0.0),
    individuals: [
      individual(6.8, 1.35, 0.12, 0.05, 1401),
      individual(13.5, 2.35, 0.24, 0.115, 1402, { crook: 0.03 }),
      individual(16.5, 2.9, 0.28, 0.15, 1403, { stems: 2, crook: 0.045 }),
      individual(18.0, 3.2, 0.34, 0.19, 1404, { gaps: 0.14, crook: 0.05 }),
    ],
  },
  {
    id: 'alder',
    habit: 'broadleaf',
    foliageLayer: TREE_LAYER.alder,
    barkLayer: TREE_LAYER.barkGrey,
    sprayLength: 0.86,
    sprayAspect: 0.96,
    sprayDroop: 0.12,
    sprayProfile: [0.55, 1.0, 0.94],
    branchAngle: [26, 60],
    comb: 0,
    branchSag: 0.04,
    outline: dome(0.44, 0.6),
    individuals: [
      individual(4.6, 1.7, 0.04, 0.045, 1501, { stems: 4, crook: 0.05 }),
      individual(8.8, 2.4, 0.1, 0.085, 1502, { stems: 3, crook: 0.06 }),
      individual(12.0, 2.8, 0.2, 0.135, 1503, { stems: 2, crook: 0.045 }),
      individual(13.5, 3.2, 0.22, 0.17, 1504, { gaps: 0.12, crook: 0.05 }),
    ],
  },
  {
    id: 'maple',
    habit: 'broadleaf',
    foliageLayer: TREE_LAYER.maple,
    barkLayer: TREE_LAYER.barkGrey,
    sprayLength: 1.0,
    sprayAspect: 0.98,
    sprayDroop: 0.14,
    sprayProfile: [0.55, 1.0, 0.94],
    branchAngle: [22, 64],
    comb: 0,
    branchSag: 0.04,
    outline: dome(0.42, 0.9),
    individuals: [
      individual(6.0, 1.9, 0.14, 0.055, 1601),
      individual(12.5, 3.8, 0.2, 0.19, 1602, { crook: 0.025 }),
      individual(16.5, 4.8, 0.22, 0.29, 1603, { crook: 0.03 }),
      individual(18.0, 5.5, 0.18, 0.4, 1604, { gaps: 0.12, crook: 0.035 }),
    ],
  },
  {
    id: 'snag',
    habit: 'snag',
    foliageLayer: TREE_LAYER.spruce,
    barkLayer: TREE_LAYER.deadwood,
    sprayLength: 0.8,
    sprayAspect: 0.86,
    sprayDroop: 0.3,
    sprayProfile: [0.86, 0.98, 0.4],
    branchAngle: [-26, 6],
    comb: 0,
    branchSag: 0.14,
    outline: cone(0.8, 0.12),
    individuals: [
      individual(9.5, 1.7, 0.22, 0.16, 1701, { gaps: 0.45 }),
      individual(16.0, 2.5, 0.18, 0.24, 1702, { gaps: 0.35 }),
      individual(13.0, 2.2, 0.3, 0.28, 1703, { gaps: 0.55, crook: 0.03 }),
      individual(19.5, 2.8, 0.2, 0.31, 1704, { gaps: 0.4 }),
    ],
  },
];

export const LIVING_SPECIES_COUNT = TREE_SPECIES.length - 1;
export const TREE_VARIANT_COUNT = TREE_SPECIES.length * INDIVIDUALS_PER_SPECIES;

/** Flat variant index used by the layout file, the impostor atlas layers and the shaders. */
export function variantIndex(species: SpeciesId, individualIndex: number): number {
  const s = TREE_SPECIES.findIndex((v) => v.id === species);
  return s * INDIVIDUALS_PER_SPECIES + individualIndex;
}

/** Radius that stops the walker: the trunk, or the dense lower branches of a thicket spruce. */
export function colliderRadius(tree: { readonly variant: number; readonly scale: number; readonly flags: number }): number {
  if (tree.flags & FLAG_THICKET) return 0.75;
  const ind = TREE_SPECIES[Math.floor(tree.variant / INDIVIDUALS_PER_SPECIES)]?.individuals[tree.variant % INDIVIDUALS_PER_SPECIES];
  if (!ind) return 0;
  return Math.max(0.12, ind.trunkRadius * tree.scale * (ind.stems > 1 ? 2.4 : 1.15));
}
