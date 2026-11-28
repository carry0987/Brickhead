import { expect, test } from 'vitest';
import { collectRelevantBeamOccluderDepths, splitBeamByDepth } from '../src/engine/rendering/beamDepthSegments';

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

test('ignores distant occluders so open vertical and diagonal beams remain a single unbroken segment', () => {
    const occluders = [
        { minX: 400, maxX: 520, sortY: 160 },
        { minX: 50, maxX: 90, sortY: 220 },
    ];
    // Vertical shot at x = 250 from y = 100 to y = 300 passes nowhere near either wall
    const verticalDepths = collectRelevantBeamOccluderDepths(250, 250, 100, 300, occluders);
    expect(verticalDepths).toEqual([]);
    expect(splitBeamByDepth(100, 300, verticalDepths)).toEqual([{ start: 0, end: 1, sortY: 200 }]);

    // Diagonal shot passing right beside the wall at x = [400, 520], sortY = 160 splits only there
    const diagonalDepths = collectRelevantBeamOccluderDepths(350, 480, 100, 260, occluders);
    expect(diagonalDepths).toEqual([160]);
    expect(splitBeamByDepth(100, 260, diagonalDepths)).toHaveLength(2);
});
