import { CANVAS_HEIGHT, CANVAS_WIDTH } from '@/data/gameCatalog';

export type ResolutionPreset = 'auto' | '1080p' | '2k' | '4k';

export const RESOLUTION_PRESETS: readonly ResolutionPreset[] = ['auto', '1080p', '2k', '4k'] as const;

const RESOLUTION_STORAGE_KEY = 'brickhead_render_resolution';

const TARGET_WIDTH_BY_PRESET: Readonly<Record<Exclude<ResolutionPreset, 'auto'>, number>> = {
    '1080p': 1920,
    '2k': 2560,
    '4k': 3840,
};

const MAX_AUTO_WIDTH = TARGET_WIDTH_BY_PRESET['4k'];
const MIN_RENDER_SCALE = 1;
const MAX_RENDER_SCALE = MAX_AUTO_WIDTH / CANVAS_WIDTH;

type ResolutionListener = (preset: ResolutionPreset) => void;
const resolutionListeners = new Set<ResolutionListener>();
let activeResolutionPreset: ResolutionPreset | null = null;

export interface ComputedRenderResolution {
    preset: ResolutionPreset;
    resolution: number;
    physicalWidth: number;
    physicalHeight: number;
    /** Supersampling multiplier recommended for offscreen-baked sprites/decals at this resolution. */
    bakeScale: number;
}

export function isResolutionPreset(value: unknown): value is ResolutionPreset {
    return value === 'auto' || value === '1080p' || value === '2k' || value === '4k';
}

export function loadSavedResolutionPreset(): ResolutionPreset {
    if (typeof window === 'undefined') return 'auto';
    try {
        const raw = window.localStorage.getItem(RESOLUTION_STORAGE_KEY);
        return isResolutionPreset(raw) ? raw : 'auto';
    } catch {
        return 'auto';
    }
}

export function getActiveResolutionPreset(): ResolutionPreset {
    if (activeResolutionPreset === null) {
        activeResolutionPreset = loadSavedResolutionPreset();
    }
    return activeResolutionPreset;
}

export function saveResolutionPreset(preset: ResolutionPreset): void {
    activeResolutionPreset = preset;
    if (typeof window !== 'undefined') {
        try {
            window.localStorage.setItem(RESOLUTION_STORAGE_KEY, preset);
        } catch {
            // Ignore storage errors in restricted environments.
        }
    }
    for (const listener of resolutionListeners) {
        listener(preset);
    }
}

export function subscribeResolutionPreset(listener: ResolutionListener): () => void {
    resolutionListeners.add(listener);
    return () => {
        resolutionListeners.delete(listener);
    };
}

export function cycleResolutionPreset(current: ResolutionPreset): ResolutionPreset {
    const idx = RESOLUTION_PRESETS.indexOf(current);
    return RESOLUTION_PRESETS[(idx + 1) % RESOLUTION_PRESETS.length];
}

export function computePreviewScale(
    preset: ResolutionPreset,
    cssWidth: number,
    logicalWidth: number,
    devicePixelRatio: number = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1,
): number {
    const safeDpr = Number.isFinite(devicePixelRatio) && devicePixelRatio > 0 ? devicePixelRatio : 1;
    let rawScale: number;

    if (preset === 'auto') {
        const safeLogical = logicalWidth > 0 ? logicalWidth : 1;
        const effectiveCss = Number.isFinite(cssWidth) && cssWidth > 0 ? cssWidth : safeLogical;
        rawScale = (effectiveCss * safeDpr) / safeLogical;
    } else {
        rawScale = TARGET_WIDTH_BY_PRESET[preset] / CANVAS_WIDTH;
    }

    return Math.max(MIN_RENDER_SCALE, Math.min(MAX_RENDER_SCALE, rawScale));
}

export function computeRenderResolution(
    preset: ResolutionPreset,
    containerCssWidth: number,
    devicePixelRatio: number = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1,
): ComputedRenderResolution {
    const resolution = computePreviewScale(preset, containerCssWidth, CANVAS_WIDTH, devicePixelRatio);
    const physicalWidth = Math.max(CANVAS_WIDTH, Math.round(CANVAS_WIDTH * resolution));
    const physicalHeight = Math.max(CANVAS_HEIGHT, Math.round(CANVAS_HEIGHT * resolution));
    const bakeScale = resolution >= 2.2 ? 4 : resolution >= 1.5 ? 3 : 2;

    return {
        preset,
        resolution,
        physicalWidth,
        physicalHeight,
        bakeScale,
    };
}
