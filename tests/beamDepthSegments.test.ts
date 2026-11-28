import { expect, test } from 'vitest';
import { splitBeamByDepth, splitBeamBySceneOccluders } from '../src/engine/rendering/beamDepthSegments';

test('sorts each part of a beam on the correct side of a wall', () => {
    const segments = splitBeamByDepth(120, 20, [70]);
    expect(segments).toEqual([
        { start: 0, end: 0.5, sortY: 95 },
        { start: 0.5, end: 1, sortY: 45 },
    ]);
});

test('handles forward depth, repeated depths, and depths outside the beam', () => {
    const segments = splitBeamByDepth(20, 120, [70, 70, 200, 20, 120, -10]);
    expect(segments).toEqual([
        { start: 0, end: 0.5, sortY: 45 },
        { start: 0.5, end: 1, sortY: 95 },
    ]);
});

test('keeps horizontal and zero-length beams in one segment', () => {
    expect(splitBeamByDepth(50, 50, [40, 50, 60])).toEqual([{ start: 0, end: 1, sortY: 50 }]);
});

test('coalesces near-duplicate depths without leaving gaps between segments', () => {
    const segments = splitBeamByDepth(0, 1000, [500, 500.0001]);
    expect(segments).toHaveLength(2);
    expect(segments[0].end).toBe(segments[1].start);
    expect(segments[0].start).toBe(0);
    expect(segments[1].end).toBe(1);
});

test('splitBeamBySceneOccluders ignores distant occluders and splits only on overlapping ones', () => {
    const segments = splitBeamBySceneOccluders(100, 0, 200, 100, [
        { sortY: 50, xRange: [400, 450] },
        { sortY: 50, xRange: [140, 170] },
    ]);
    expect(segments).toEqual([
        { start: 0, end: 0.5, sortY: 25 },
        { start: 0.5, end: 1, sortY: 75 },
    ]);

    const unoccluded = splitBeamBySceneOccluders(100, 0, 200, 100, [{ sortY: 50, xRange: [400, 450] }]);
    expect(unoccluded).toEqual([{ start: 0, end: 1, sortY: 50 }]);
});
