import { describe, expect, test, vi } from 'vitest';
import { BBMODEL_CATALOG } from '../src/data/bbmodelCatalog';
import { updateEnemiesAIAndCombat } from '../src/engine/ai/enemySystem';
import type { BattleEngineState, TrackedEnemyEntity } from '../src/engine/battleTypes';
import {
    computeGridPathAngleToGoal,
    FLOW_CELL,
    initRoomFlowField,
    updateFlowField,
} from '../src/engine/pathfinding/flowFieldPathfinding';
import { createPlayerEntity } from '../src/engine/player/createPlayerEntity';
import { FlatSpatialGrid } from '../src/engine/spatial/flatSpatialGrid';
import type { PlacedObject, RoomSpec } from '../src/types/game';
import { drawClaymoreMine3D } from '../src/utils/rendering/isoEquipmentRenderer';

function createTestRoom(): RoomSpec {
    return {
        id: 'room_01',
        worldWidth: 320,
        worldHeight: 320,
        bounds: { x: 0, y: 0, w: 320, h: 320 },
        obstacles: [],
        spawnNodes: [],
        floorColor: '#000',
        patchColor: '#000',
        gridLineColor: '#000',
        wallTopColor: '#fff',
        wallBevelColor: '#ccc',
        wallSideColor: '#888',
        hasPerimeterWalls: false,
    };
}

function createTestState(overrides?: Partial<BattleEngineState>): BattleEngineState {
    return {
        wave: 1,
        spawnQueue: [],
        lastSpawnTime: 0,
        spawnIntervalMs: 1000,
        nextWaveStartAt: null,
        score: 0,
        combo: 0,
        maxComboReached: 0,
        earnedMaxCombo: 0,
        survivalMs: 0,
        lastTickTime: 0,
        newRecordCombo: false,
        newRecordTime: false,
        comboExpiresAt: 0,
        latestMilestoneText: '',
        formatMilestone: () => ({ title: '', summary: '' }),
        sandboxAllUnlocked: false,
        deathmatchWinner: null,
        gameOverPendingAt: null,
        waveBanner: null,
        players: [
            createPlayerEntity({
                id: 'P1',
                characterId: 'bambo',
                isAI: false,
                x: 40,
                y: 160,
                unlockAll: false,
                aiLabel: 'AI',
            }),
        ],
        enemies: [],
        corpses: [],
        bullets: [],
        placedObjects: [],
        redBoxes: [],
        shellCasings: [],
        particles3D: [],
        wallSmokePuffs: [],
        explosions: [],
        beams: [],
        banners: [],
        keys: new Set(),
        justPressedKeys: new Set(),
        shotgunFiringPlayers: new Set(),
        mouse: { x: 0, y: 0, down: false },
        screenShake: 0,
        lastRedBoxTime: 0,
        camShared: { x: 0, y: 0 },
        camP1: { x: 0, y: 0 },
        camP2: { x: 0, y: 0 },
        flowField: new Int16Array(0),
        flowBlocked: new Uint8Array(0),
        devilFlowField: new Int16Array(0),
        devilFlowBlocked: new Uint8Array(0),
        flowCols: 0,
        flowRows: 0,
        lastFlowUpdate: 0,
        ...overrides,
    };
}

function createTestEnemy(id: string, x: number, y: number, hp: number = 65): TrackedEnemyEntity {
    return {
        id,
        kind: 'zombie',
        x,
        y,
        vx: 0,
        vy: 0,
        radius: 14,
        angle: 0,
        hp,
        maxHp: 65,
        speed: 0.32,
        damage: 14,
        scoreValue: 100,
        walkCycle: 0,
        lastAttackTime: 0,
        lastFireballTime: 0,
        hitFlashUntil: 0,
        shirtBloodSeed: 1,
    };
}

function createTestPlacedObject(
    id: string,
    kind: PlacedObject['kind'],
    x: number,
    y: number,
    radius: number,
    hp: number,
): PlacedObject {
    return {
        id,
        kind,
        ownerId: 'P1',
        x,
        y,
        w: radius * 2,
        h: radius * 2,
        radius,
        hp,
        maxHp: hp,
        damage: kind === 'barrel' ? 50 : 0,
        blastRadius: kind === 'barrel' ? 60 : 0,
        cluster: false,
        createdAt: 0,
        armed: true,
    };
}

describe('FlatSpatialGrid', () => {
    test('returns items within radius and resets cleanly across frames', () => {
        const grid = new FlatSpatialGrid(64);
        const items = [
            { x: 30, y: 30 },
            { x: 70, y: 40 },
            { x: 240, y: 240 },
        ];

        grid.reset(320, 320, items.length);
        for (let i = 0; i < items.length; i++) {
            grid.insert(i, items[i].x, items[i].y);
        }

        const out: number[] = [];
        const count = grid.queryRadiusInto(40, 40, 50, out);
        expect(count).toBe(2);
        expect(out.slice().sort((a, b) => a - b)).toEqual([0, 1]);

        grid.reset(320, 320, 1);
        grid.insert(0, 245, 245);
        expect(grid.queryRadiusInto(40, 40, 50, out)).toBe(0);
        expect(out).toEqual([]);
    });

    test('handles uninitialized queries and duplicate/out-of-range inserts safely without hanging', () => {
        const grid = new FlatSpatialGrid(64);
        const out: number[] = [99];
        expect(grid.queryRadiusInto(10, 10, 32, out)).toBe(0);
        expect(out).toEqual([]);

        const visited: number[] = [];
        grid.queryRadius(10, 10, 32, (idx) => visited.push(idx));
        expect(visited).toEqual([]);

        grid.reset(256, 256, 2);
        grid.insert(-1, 10, 10);
        grid.insert(2, 10, 10);
        grid.insert(0, 20, 20);
        // Duplicate insert of the same index must be ignored instead of forming a cycle.
        grid.insert(0, 20, 20);

        expect(grid.queryRadiusInto(20, 20, 32, out)).toBe(1);
        expect(out).toEqual([0]);
    });
});

describe('flowFieldPathfinding', () => {
    test('marks barrels impassable for zombies while keeping fake walls costly and passable for devils', () => {
        const room = createTestRoom();
        const st = createTestState({
            placedObjects: [
                createTestPlacedObject('barrel-1', 'barrel', 160, 160, 14, 25),
                createTestPlacedObject('wall-1', 'wall', 160, 80, 16, 280),
            ],
        });

        initRoomFlowField(st, room, 320, 320);
        updateFlowField(st, 1000);

        const barrelCol = Math.floor(160 / FLOW_CELL);
        const barrelRow = Math.floor(160 / FLOW_CELL);
        const barrelIdx = barrelRow * st.flowCols + barrelCol;

        const wallCol = Math.floor(160 / FLOW_CELL);
        const wallRow = Math.floor(80 / FLOW_CELL);
        const wallIdx = wallRow * st.flowCols + wallCol;

        expect(st.flowField[barrelIdx]).toBe(-1);
        expect(st.devilFlowField?.[barrelIdx]).toBeGreaterThanOrEqual(0);
        expect(st.flowField[wallIdx]).toBeGreaterThan(10);

        // AI partner pathfinder also routes cleanly around the dynamic obstacles
        const partnerAngle = computeGridPathAngleToGoal(st, 40, 160, 280, 160);
        expect(partnerAngle).not.toBeNull();
    });
});

describe('updateEnemiesAIAndCombat', () => {
    test('reaps dead enemies before spatial indexing so remaining enemies separate without stale indices', () => {
        const room = createTestRoom();
        const st = createTestState({
            enemies: [
                createTestEnemy('dead-0', 200, 200, 0),
                createTestEnemy('alive-1', 160, 160, 65),
                createTestEnemy('alive-2', 162, 160, 65),
            ],
        });

        initRoomFlowField(st, room, 320, 320);
        updateFlowField(st, 1000);

        updateEnemiesAIAndCombat(st, null, room, room.bounds, room.id, true, 1, 1000);

        expect(st.enemies.map((e) => e.id)).toEqual(['alive-1', 'alive-2']);
        expect(st.corpses).toHaveLength(1);
        const [a, b] = st.enemies;
        // Overlapping surviving zombies must be pushed apart cleanly
        expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThan(2);
    });
});

describe('equipment offscreen baking', () => {
    test('does not mutate BBMODEL_CATALOG cubes or allocate baked canvases for rotating preview angles', () => {
        const mineModel = BBMODEL_CATALOG.mine;
        const originalLoaded = mineModel.isLoaded;
        const originalCubes = mineModel.cubes;

        const testCube = {
            uuid: 'test-led-cube',
            name: 'Mine_Blinking_Red_LED',
            from: [-2, 0, -2] as [number, number, number],
            to: [2, 2, 2] as [number, number, number],
            origin: [0, 0, 0] as [number, number, number],
            rotation: [0, 0, 0] as [number, number, number],
            bonePath: ['root'] as ['root'],
            hexColor: '#123456',
        };
        mineModel.isLoaded = true;
        mineModel.cubes = [testCube];

        const createElementSpy = vi.spyOn(document, 'createElement');
        const mockCtx = {
            save: vi.fn(),
            restore: vi.fn(),
            beginPath: vi.fn(),
            moveTo: vi.fn(),
            lineTo: vi.fn(),
            closePath: vi.fn(),
            fill: vi.fn(),
            stroke: vi.fn(),
            ellipse: vi.fn(),
            drawImage: vi.fn(),
            scale: vi.fn(),
            fillStyle: '',
            strokeStyle: '',
            lineWidth: 1,
            lineJoin: 'round',
            lineCap: 'round',
        } as unknown as CanvasRenderingContext2D;

        try {
            // Rotating angles (like ModelStudioModal) must bypass the offscreen bake cache completely.
            drawClaymoreMine3D(mockCtx, 50, 50, 0.5, 1, false, 0);
            drawClaymoreMine3D(mockCtx, 50, 50, 0.6, 1, false, 0);
            drawClaymoreMine3D(mockCtx, 50, 50, 0.7, 1, false, 0);

            expect(createElementSpy).not.toHaveBeenCalled();
            expect(testCube.hexColor).toBe('#123456');
        } finally {
            createElementSpy.mockRestore();
            mineModel.isLoaded = originalLoaded;
            mineModel.cubes = originalCubes;
        }
    });
});
