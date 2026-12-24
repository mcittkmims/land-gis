export type QualityTier = 'fallback' | 'low' | 'medium' | 'high';

export interface QualityProfile {
  tier: QualityTier;
  groundW: number;
  groundH: number;
  anisotropy: number;
  terrainRows: number;
  terrainCols: number;
  shadowSize: number;
  antialias: boolean;
  maxDpr: number;
  maxPixels: number;
  treeDensity: number;
  wheatCols: number;
  wheatRows: number;
  mapMaxDpr: number;
  mapFadeMs: number;
  releaseHiddenScene: boolean;
}

const PROFILES: Record<QualityTier, QualityProfile> = {
  high: {
    tier: 'high',
    groundW: 4096,
    groundH: 3584,
    anisotropy: 8,
    terrainRows: 220,
    terrainCols: 300,
    shadowSize: 2048,
    antialias: true,
    maxDpr: 1.75,
    maxPixels: 3200000,
    treeDensity: 1,
    wheatCols: 66,
    wheatRows: 52,
    mapMaxDpr: 2,
    mapFadeMs: 200,
    releaseHiddenScene: false,
  },
  medium: {
    tier: 'medium',
    groundW: 2048,
    groundH: 1792,
    anisotropy: 4,
    terrainRows: 150,
    terrainCols: 200,
    shadowSize: 1024,
    antialias: true,
    maxDpr: 1.5,
    maxPixels: 1800000,
    treeDensity: 0.78,
    wheatCols: 48,
    wheatRows: 40,
    mapMaxDpr: 1.5,
    mapFadeMs: 120,
    releaseHiddenScene: false,
  },
  low: {
    tier: 'low',
    groundW: 2048,
    groundH: 1792,
    anisotropy: 2,
    terrainRows: 120,
    terrainCols: 160,
    shadowSize: 1024,
    antialias: false,
    maxDpr: 1.25,
    maxPixels: 1250000,
    treeDensity: 0.55,
    wheatCols: 40,
    wheatRows: 34,
    mapMaxDpr: 1.25,
    mapFadeMs: 0,
    releaseHiddenScene: true,
  },
  fallback: {
    tier: 'fallback',
    groundW: 2048,
    groundH: 1792,
    anisotropy: 1,
    terrainRows: 120,
    terrainCols: 160,
    shadowSize: 1024,
    antialias: false,
    maxDpr: 1,
    maxPixels: 900000,
    treeDensity: 0.5,
    wheatCols: 36,
    wheatRows: 30,
    mapMaxDpr: 1.25,
    mapFadeMs: 0,
    releaseHiddenScene: true,
  },
};

type NavWithHints = Navigator & {
  deviceMemory?: number;
  connection?: { saveData?: boolean; effectiveType?: string };
};

export function getQualityProfile(phone = false): QualityProfile {
  if (typeof window === 'undefined') return PROFILES.high;
  const nav = navigator as NavWithHints;
  if (nav.connection?.saveData) return PROFILES.fallback;

  const cores = nav.hardwareConcurrency ?? 8;
  const mem = nav.deviceMemory; // undefined on Safari/Firefox

  if (phone) {
    if (cores <= 4 || (mem != null && mem <= 4)) return PROFILES.low;
    return PROFILES.medium;
  }

  if (cores <= 2 || (mem != null && mem <= 2)) return PROFILES.low;
  if (cores <= 4 && mem != null && mem <= 4) return PROFILES.medium;
  return PROFILES.high;
}

const SOFTWARE_GPU_RE =
  /swiftshader|llvmpipe|softpipe|lavapipe|microsoft basic render|apple software|mesa offscreen|subzero/i;

export function isSoftwareWebGL(gl: WebGL2RenderingContext): boolean {
  try {
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const renderer = ext
      ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) ?? '')
      : String(gl.getParameter(gl.RENDERER) ?? '');
    return SOFTWARE_GPU_RE.test(renderer);
  } catch {
    return false;
  }
}
