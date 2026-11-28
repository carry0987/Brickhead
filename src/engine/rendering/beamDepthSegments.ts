export interface BeamDepthSegment {
    start: number;
    end: number;
    sortY: number;
}

export interface DepthOccluder {
    sortY: number;
    xRange?: readonly [number, number];
}

const MIN_SEGMENT_T_SPAN = 1e-4;

export function splitBeamByDepth(startY: number, endY: number, depths: readonly number[]): BeamDepthSegment[] {
    const deltaY = endY - startY;
    if (Math.abs(deltaY) < 1e-6) {
        return [{ start: 0, end: 1, sortY: startY }];
    }

    const rawCuts: number[] = [];
    for (const depth of depths) {
        const t = (depth - startY) / deltaY;
        if (t > 0 && t < 1) rawCuts.push(t);
    }
    rawCuts.sort((a, b) => a - b);

    const cuts = [0];
    for (const t of rawCuts) {
        if (t - cuts[cuts.length - 1] >= MIN_SEGMENT_T_SPAN && 1 - t >= MIN_SEGMENT_T_SPAN) {
            cuts.push(t);
        }
    }
    cuts.push(1);

    const segments: BeamDepthSegment[] = [];
    for (let i = 1; i < cuts.length; i++) {
        const start = cuts[i - 1];
        const end = cuts[i];
        segments.push({ start, end, sortY: startY + deltaY * ((start + end) / 2) });
    }
    return segments;
}

export function splitBeamBySceneOccluders(
    startX: number,
    startY: number,
    endX: number,
    endY: number,
    occluders: readonly DepthOccluder[],
    beamHalfWidth = 10,
): BeamDepthSegment[] {
    const deltaY = endY - startY;
    if (Math.abs(deltaY) < 1e-6) {
        return [{ start: 0, end: 1, sortY: startY }];
    }

    const deltaX = endX - startX;
    const relevantDepths: number[] = [];
    for (const occ of occluders) {
        const t = (occ.sortY - startY) / deltaY;
        if (t <= 0 || t >= 1) continue;
        if (occ.xRange) {
            const beamX = startX + deltaX * t;
            if (beamX < occ.xRange[0] - beamHalfWidth || beamX > occ.xRange[1] + beamHalfWidth) {
                continue;
            }
        }
        relevantDepths.push(occ.sortY);
    }

    return splitBeamByDepth(startY, endY, relevantDepths);
}
