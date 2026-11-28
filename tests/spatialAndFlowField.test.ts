import { expect, test } from 'vitest';
import type { BattleEngineState } from '../src/engine/battleTypes';
import { FLOW_CELL, initRoomFlowField, updateFlowField } from '../src/engine/pathfinding/flowFieldPathfinding';
import { FlatSpatialGrid } from '../src/engine/spatial/flatSpatialGrid';
import type { RoomSpec } from '../src/types/game';

test('FlatSpatialGrid returns items within radius and resets cleanly across frames', () => {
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

    const foundNearOrigin: number[] = [];
    grid.queryRadius(40, 40, 50, (idx) => foundNearOrigin.push(idx));
    expect(foundNearOrigin.sort((a, b) => a - b)).toEqual([0, 1]);

    // Reset with fewer items and different coordinates to verify old entries are cleared
    grid.reset(320, 320, 1);
    grid.insert(0, 245, 245);
    const foundAfterReset: number[] = [];
    grid.queryRadius(40, 40, 50, (idx) => foundAfterReset.push(idx));
    expect(foundAfterReset).toEqual([]);
});

test('updateFlowField marks barrels impassable for zombies while keeping fake walls costly and passable for devils', () => {
    const room = {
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
    } as unknown as RoomSpec;

    const st = {
        players: [{ id: 'P1', x: 40, y: 160, isDowned: false }],
        placedObjects: [
            {
                id: 'barrel-1',
                kind: 'barrel',
                x: 160,
                y: 160,
                w: 26,
                h: 26,
                radius: 14,
                hp: 25,
                maxHp: 25,
                ownerId: 'P1',
                createdAt: 0,
                blastRadius: 60,
                damage: 50,
                cluster: false,
            },
            {
                id: 'wall-1',
                kind: 'wall',
                x: 160,
                y: 80,
                w: 32,
                h: 32,
                radius: 16,
                hp: 280,
                maxHp: 280,
                ownerId: 'P1',
                createdAt: 0,
                blastRadius: 0,
                damage: 0,
                cluster: false,
            },
        ],
        flowCols: 0,
        flowRows: 0,
        flowBlocked: new Uint8Array(0),
        devilFlowBlocked: new Uint8Array(0),
        flowField: new Int16Array(0),
        devilFlowField: new Int16Array(0),
        lastFlowUpdate: 0,
    } as unknown as BattleEngineState;

    initRoomFlowField(st, room, 320, 320);
    updateFlowField(st, 1000);

    const barrelCol = Math.floor(160 / FLOW_CELL);
    const barrelRow = Math.floor(160 / FLOW_CELL);
    const barrelIdx = barrelRow * st.flowCols + barrelCol;

    const wallCol = Math.floor(160 / FLOW_CELL);
    const wallRow = Math.floor(80 / FLOW_CELL);
    const wallIdx = wallRow * st.flowCols + wallCol;

    // Barrel cell is impassable (-1) for standard zombies, but reachable (>= 0) for devils
    expect(st.flowField[barrelIdx]).toBe(-1);
    expect(st.devilFlowField?.[barrelIdx]).toBeGreaterThanOrEqual(0);

    // Fake wall cell remains passable with elevated cost for zombies
    expect(st.flowField[wallIdx]).toBeGreaterThan(10);
});
