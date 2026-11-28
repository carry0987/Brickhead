import type { PlacedObject, RoomSpec } from '@/types/game';
import { clamp } from '@/utils/battleGeometry';

export interface BeamDepthSegment {
    start: number;
    end: number;
    sortY: number;
}

export interface BeamDepthOccluder {
    minX: number;
    maxX: number;
    sortY: number;
}

export function collectRoomBeamOccluders(room: RoomSpec, placedObjects: readonly PlacedObject[]): BeamDepthOccluder[] {
    const occluders: BeamDepthOccluder[] = [];

    for (let i = 0; i < room.obstacles.length; i++) {
        const obs = room.obstacles[i];
        occluders.push({
            minX: obs.x,
            maxX: obs.x + obs.w,
            sortY: obs.y + obs.h - (obs.style === 'pyramid_pillar' ? 0 : 0.5),
        });
    }

    for (let i = 0; i < placedObjects.length; i++) {
        const obj = placedObjects[i];
        if (obj.hp <= 0) continue;
        if (obj.kind === 'wall') {
            occluders.push({
                minX: obj.x - obj.w / 2,
                maxX: obj.x + obj.w / 2,
                sortY: obj.y + obj.h / 2,
            });
        } else if (obj.kind === 'barrel') {
            occluders.push({
                minX: obj.x - obj.radius,
                maxX: obj.x + obj.radius,
                sortY: obj.y + 6,
            });
        }
    }

    return occluders;
}

/**
 * Filters occluder depths down to tall structures whose horizontal span actually overlaps the beam
 * near their 2.5D extruded silhouette, preventing distant or unrelated objects from slicing vertical
 * and diagonal beams into visible segments.
 */
export function collectRelevantBeamOccluderDepths(
    x1: number,
    x2: number,
    depthStartY: number,
    depthEndY: number,
    occluders: readonly BeamDepthOccluder[],
    beamHalfWidth = 14,
    wallVisualHeight = 48,
): number[] {
    const deltaY = depthEndY - depthStartY;
    if (Math.abs(deltaY) < 1e-6) return [];

    const depths: number[] = [];
    const dx = x2 - x1;

    for (let i = 0; i < occluders.length; i++) {
        const occ = occluders[i];
        const tCut = (occ.sortY - depthStartY) / deltaY;
        if (tCut <= 0 || tCut >= 1) continue;

        const tTop = clamp((occ.sortY - wallVisualHeight - depthStartY) / deltaY, 0, 1);
        const tBot = clamp((occ.sortY + 12 - depthStartY) / deltaY, 0, 1);
        const xa = x1 + dx * tTop;
        const xb = x1 + dx * tBot;
        const segMinX = Math.min(xa, xb) - beamHalfWidth;
        const segMaxX = Math.max(xa, xb) + beamHalfWidth;

        if (segMaxX >= occ.minX && segMinX <= occ.maxX) {
            depths.push(occ.sortY);
        }
    }

    return depths;
}

export function splitBeamByDepth(startY: number, endY: number, depths: readonly number[]): BeamDepthSegment[] {
    const deltaY = endY - startY;
    if (Math.abs(deltaY) < 1e-6) {
        return [{ start: 0, end: 1, sortY: startY }];
    }

    const cuts = [0, 1];
    for (const depth of depths) {
        const t = (depth - startY) / deltaY;
        if (t > 0 && t < 1) cuts.push(t);
    }
    cuts.sort((a, b) => a - b);

    const segments: BeamDepthSegment[] = [];
    for (let i = 1; i < cuts.length; i++) {
        const start = cuts[i - 1];
        const end = cuts[i];
        if (end - start < 1e-9) continue;
        segments.push({ start, end, sortY: startY + deltaY * ((start + end) / 2) });
    }
    return segments;
}
