import { loadModel, type LoadedModel } from './modelUtil';

export const MODEL_URLS = {
  crane_single: '/models/crane_single.glb',
  crane_dual: '/models/crane_dual.glb',
  agv_c10: '/models/agv_c10.glb',
  agv_e10tc: '/models/agv_e10tc.glb',
  agv_e10th: '/models/agv_e10th.glb',
  robot_arm: '/models/robot_arm.glb',
  pallet_tissue: '/models/pallet_tissue.glb',
  pallet_kraft: '/models/pallet_kraft.glb',
  pallet_roll: '/models/pallet_roll.glb',
} as const;

export type ModelKey = keyof typeof MODEL_URLS;
export type ModelMap = Partial<Record<ModelKey, LoadedModel | null>>;

export async function loadAllModels(): Promise<ModelMap> {
  const entries = await Promise.all(
    (Object.entries(MODEL_URLS) as [ModelKey, string][]).map(async ([key, url]) => [key, await loadModel(key, url)] as const),
  );
  const out: ModelMap = {};
  for (const [k, v] of entries) out[k] = v;
  return out;
}
