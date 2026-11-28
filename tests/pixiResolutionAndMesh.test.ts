import { describe, expect, test } from 'vitest';
import { BBMODEL_CATALOG, type CompiledBBModel } from '../src/data/bbmodelCatalog';
import {
    estimateBattleViewportCssWidth,
    type PersistentBattleRenderer,
    PixiBattleManager,
} from '../src/engine/rendering/pixi/pixiBattleManager';
import { buildRailgunBeamSegmentGeometry } from '../src/engine/rendering/railgunBeamStyle';
import {
    type ComputedRenderResolution,
    computePreviewScale,
    computeRenderResolution,
    cycleResolutionPreset,
    loadSavedResolutionPreset,
    saveResolutionPreset,
    subscribeResolutionPreset,
} from '../src/engine/rendering/renderResolution';
import type { RoomSpec } from '../src/types/game';
import { computeMinimapDimensions } from '../src/utils/minimapRenderer';
import { emitSkeletalBBModelQuads } from '../src/utils/rendering/isoModelRenderer';

describe('renderResolution', () => {
    test('defaults to auto and cycles through auto -> 1080p -> 2k -> 4k -> auto', () => {
        window.localStorage.removeItem('brickhead_render_resolution');
        expect(loadSavedResolutionPreset()).toBe('auto');

        expect(cycleResolutionPreset('auto')).toBe('1080p');
        expect(cycleResolutionPreset('1080p')).toBe('2k');
        expect(cycleResolutionPreset('2k')).toBe('4k');
        expect(cycleResolutionPreset('4k')).toBe('auto');

        saveResolutionPreset('4k');
        expect(loadSavedResolutionPreset()).toBe('4k');
        window.localStorage.removeItem('brickhead_render_resolution');
    });

    test('computes proportional physical dimensions for 1080p, 2k, 4k, and auto clamped to [1x, 4K]', () => {
        const res1080 = computeRenderResolution('1080p', 900, 1);
        expect(res1080.physicalWidth).toBe(1920);
        expect(res1080.bakeScale).toBe(3);

        const res2k = computeRenderResolution('2k', 900, 1);
        expect(res2k.physicalWidth).toBe(2560);
        expect(res2k.bakeScale).toBe(4);

        const res4k = computeRenderResolution('4k', 900, 1);
        expect(res4k.physicalWidth).toBe(3840);
        expect(res4k.physicalHeight).toBe(2418);
        expect(res4k.bakeScale).toBe(4);

        // Auto scales with container CSS width × DPR and clamps at 4K ceiling
        const autoSmall = computeRenderResolution('auto', 600, 1);
        expect(autoSmall.physicalWidth).toBe(1080);

        const autoRetina = computeRenderResolution('auto', 1400, 2);
        expect(autoRetina.physicalWidth).toBe(2800);

        const autoUltra = computeRenderResolution('auto', 3000, 3);
        expect(autoUltra.physicalWidth).toBe(3840);

        // Preview canvases (Home diorama & Lobby character avatars) follow the exact same scale curve
        expect(computePreviewScale('1080p', 640, 640, 1)).toBeCloseTo(1920 / 1080, 3);
        expect(computePreviewScale('2k', 640, 640, 1)).toBeCloseTo(2560 / 1080, 3);
        expect(computePreviewScale('4k', 640, 640, 1)).toBeCloseTo(3840 / 1080, 3);

        const notified: string[] = [];
        const unsub = subscribeResolutionPreset((preset) => notified.push(preset));
        saveResolutionPreset('2k');
        saveResolutionPreset('auto');
        unsub();
        expect(notified).toEqual(['2k', 'auto']);

        // Minimap backing canvas follows the selected resolution preset proportionally
        const mm1080 = computeMinimapDimensions(1600, 1200, '1080p', 164, 1);
        const mm2k = computeMinimapDimensions(1600, 1200, '2k', 164, 1);
        const mm4k = computeMinimapDimensions(1600, 1200, '4k', 164, 1);
        const mmAutoRetina = computeMinimapDimensions(1600, 1200, 'auto', 164, 2);
        expect(mm1080.backingWidth).toBe(Math.round(164 * (1920 / 1080)));
        expect(mm2k.backingWidth).toBe(Math.round(164 * (2560 / 1080)));
        expect(mm4k.backingWidth).toBe(Math.round(164 * (3840 / 1080)));
        expect(mm4k.backingWidth).toBeGreaterThan(mm2k.backingWidth);
        expect(mm2k.backingWidth).toBeGreaterThan(mm1080.backingWidth);
        expect(mmAutoRetina.backingWidth).toBe(328);
        expect(mmAutoRetina.scaleX).toBe(2);
    });
});

describe('emitSkeletalBBModelQuads', () => {
    test('emits visible shaded 2.5D quads for a cube model with colorOverrides and zero canvas dependency', () => {
        const model: CompiledBBModel = {
            ...BBMODEL_CATALOG.mine,
            scale: 1,
            isLoaded: true,
            cubes: [
                {
                    uuid: 'cube-1',
                    name: 'TestCube',
                    from: [-4, 0, -4],
                    to: [4, 8, 4],
                    origin: [0, 0, 0],
                    rotation: [0, 0, 0],
                    bonePath: ['root'],
                    hexColor: '#112233',
                },
            ],
        };

        const emitted: Array<{ r: number; g: number; b: number; a: number }> = [];
        emitSkeletalBBModelQuads(
            model,
            100,
            100,
            0.35,
            {},
            (_x0, _y0, _x1, _y1, _x2, _y2, _x3, _y3, r, g, b, a) => {
                emitted.push({ r, g, b, a });
            },
            {
                colorOverrides: { TestCube: '#ff0000' },
                alpha: 0.75,
            },
        );

        // A rotated 3D box viewed from 2.5D isometric tilt exposes 2 or 3 visible faces
        expect(emitted.length).toBeGreaterThanOrEqual(2);
        expect(emitted.length).toBeLessThanOrEqual(3);
        for (const q of emitted) {
            expect(q.r).toBeGreaterThan(0.6);
            expect(q.g).toBe(0);
            expect(q.b).toBe(0);
            expect(q.a).toBe(0.75);
        }
    });
});

describe('buildRailgunBeamSegmentGeometry', () => {
    test('builds seamless twin plasma arcs, coil rings, and endpoint flags across depth-split segments', () => {
        const beam = {
            id: 'rail-test',
            x1: 100,
            y1: 200,
            x2: 400,
            y2: 200,
            color: '#ef4444',
            createdAt: 1000,
            durationMs: 250,
        };

        const segA = buildRailgunBeamSegmentGeometry(beam, 0, 0.5, 0.2);
        const segB = buildRailgunBeamSegmentGeometry(beam, 0.5, 1, 0.2);
        expect(segA).not.toBeNull();
        expect(segB).not.toBeNull();
        if (!segA || !segB) return;

        // Endpoints match global beam split and keep muzzle/impact indicators on the outer segments only
        expect(segA.drawMuzzleBurst).toBe(true);
        expect(segA.drawImpactStar).toBe(false);
        expect(segB.drawMuzzleBurst).toBe(false);
        expect(segB.drawImpactStar).toBe(true);

        // Twin arcs meet seamlessly at the depth-split boundary (t = 0.5)
        const aLastX = segA.arcRedPoints[segA.arcRedPoints.length - 2];
        const aLastY = segA.arcRedPoints[segA.arcRedPoints.length - 1];
        expect(aLastX).toBeCloseTo(segB.arcRedPoints[0], 3);
        expect(aLastY).toBeCloseTo(segB.arcRedPoints[1], 3);

        // Multiple acceleration coil rings are distributed across the 300px trajectory
        expect(segA.rings.length + segB.rings.length).toBeGreaterThanOrEqual(4);
    });
});

function createMockPersistentRenderer(canvas: HTMLCanvasElement, initialRes: ComputedRenderResolution) {
    let destroyed = false;
    let activeRes = initialRes;
    const warmCalls: Array<{ roomId: string; bakeScale: number }> = [];

    const mock: PersistentBattleRenderer & {
        getActiveRes: () => ComputedRenderResolution;
        warmCalls: typeof warmCalls;
    } = {
        canvas,
        warmCalls,
        getActiveRes: () => activeRes,
        isDestroyed: () => destroyed,
        setResolution: (next) => {
            activeRes = next;
        },
        hasWarmRoom: (_room, _w, _h, targetBakeScale) => !destroyed && activeRes.bakeScale === targetBakeScale,
        warmUpRoom: (room, _w, _h, _bounds, res) => {
            activeRes = res;
            warmCalls.push({ roomId: room.id, bakeScale: res.bakeScale });
        },
        destroy: () => {
            destroyed = true;
        },
    };
    return mock;
}

const MOCK_LOADED_ROOM: RoomSpec = {
    id: 'room_01',
    floorColor: '#ebdcc7',
    patchColor: '#d8cccc',
    gridLineColor: '#d4c5b2',
    wallTopColor: '#ffffff',
    wallSideColor: '#888888',
    wallBevelColor: '#b2b2b2',
    worldWidth: 721,
    worldHeight: 801,
    bounds: { x: 16, y: 103.3, w: 704, h: 544 },
    obstacles: [],
    spawnNodes: [],
    isLoaded: true,
};

describe('PixiBattleManager', () => {
    test('deduplicates concurrent acquire calls, persists renderer, and recovers after webglcontextlost', async () => {
        let createCount = 0;
        let resolveBoot!: () => void;
        const bootGate = new Promise<void>((resolve) => {
            resolveBoot = resolve;
        });

        const manager = new PixiBattleManager(async (canvas, initialRes) => {
            createCount += 1;
            if (createCount === 1) {
                await bootGate;
            }
            return createMockPersistentRenderer(canvas, initialRes);
        });

        const res2k = computeRenderResolution('2k', 900, 1);
        const res4k = computeRenderResolution('4k', 900, 1);

        const p1 = manager.acquire(res2k);
        const p2 = manager.acquire(res4k);
        resolveBoot();

        const [r1, r2] = await Promise.all([p1, p2]);
        expect(createCount).toBe(1);
        expect(r1).toBe(r2);
        expect(manager.getReadyRenderer()).toBe(r1);
        expect(r1.getActiveRes().preset).toBe('4k');

        // Simulate WebGL context loss: persistent instance is invalidated and next acquire boots a fresh one
        r1.canvas.dispatchEvent(new Event('webglcontextlost'));
        expect(r1.isDestroyed()).toBe(true);
        expect(manager.getReadyRenderer()).toBeNull();

        const r3 = await manager.acquire(res4k);
        expect(createCount).toBe(2);
        expect(r3).not.toBe(r1);
        expect(r3.isDestroyed()).toBe(false);

        manager.dispose();
        expect(r3.isDestroyed()).toBe(true);
    });

    test('cancels stale lobby pre-warm when a battle takes priority', async () => {
        let releaseBoot!: () => void;
        const bootGate = new Promise<void>((resolve) => {
            releaseBoot = resolve;
        });

        const manager = new PixiBattleManager(async (canvas, initialRes) => {
            await bootGate;
            return createMockPersistentRenderer(canvas, initialRes);
        });

        const prewarmPromise = manager.prewarmForRoom(MOCK_LOADED_ROOM, '4k');
        // User clicks Play before background pre-warm finishes booting
        manager.cancelPendingPrewarm();
        releaseBoot();
        await prewarmPromise;

        const ready = manager.getReadyRenderer();
        expect(ready).not.toBeNull();
        expect(ready?.warmCalls).toEqual([]);

        // Running pre-warm without cancellation warms the room at full 4K bakeScale (4)
        await manager.prewarmForRoom(MOCK_LOADED_ROOM, '4k');
        expect(ready?.warmCalls).toEqual([{ roomId: 'room_01', bakeScale: 4 }]);
        expect(estimateBattleViewportCssWidth(1440)).toBeGreaterThanOrEqual(640);

        manager.dispose();
    });
});
