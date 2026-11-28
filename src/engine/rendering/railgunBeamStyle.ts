import type { Graphics } from 'pixi.js';
import type { RailBeam } from '@/types/game';
import { clamp } from '@/utils/battleGeometry';

export interface RailgunBeamColorPalette {
    outerAuraHex: number;
    crimsonRimHex: number;
    scarletBodyHex: number;
    roseSheathHex: number;
    coreWhiteHex: number;
}

export const RAILGUN_RED_WHITE_PALETTE: RailgunBeamColorPalette = {
    outerAuraHex: 0xdc2626,
    crimsonRimHex: 0x991b1b,
    scarletBodyHex: 0xef4444,
    roseSheathHex: 0xfecdd3,
    coreWhiteHex: 0xffffff,
};

export interface RailgunBeamSegmentGeometry {
    x1: number;
    y1: number;
    x2: number;
    y2: number;
    ux: number;
    uy: number;
    nx: number;
    ny: number;
    totalLen: number;
    fade: number;
    widthDecay: number;
    arcRedPoints: number[];
    arcWhitePoints: number[];
    rings: Array<{ cx: number; cy: number; rx: number; ry: number }>;
    drawMuzzleBurst: boolean;
    drawImpactStar: boolean;
}

const RING_SEGMENTS = 14;
const RING_COS: number[] = [];
const RING_SIN: number[] = [];
for (let i = 0; i < RING_SEGMENTS; i++) {
    const a = (i / RING_SEGMENTS) * Math.PI * 2;
    RING_COS.push(Math.cos(a));
    RING_SIN.push(Math.sin(a));
}

export function buildRailgunBeamSegmentGeometry(
    bm: RailBeam,
    segStart: number,
    segEnd: number,
    progress: number,
): RailgunBeamSegmentGeometry | null {
    const p = clamp(progress, 0, 1);
    const fade = clamp(1 - p * p, 0, 1);
    if (fade <= 0.01) return null;

    const dx = bm.x2 - bm.x1;
    const dy = bm.y2 - bm.y1;
    const totalLen = Math.hypot(dx, dy);
    if (totalLen < 1) return null;

    const ux = dx / totalLen;
    const uy = dy / totalLen;
    const nx = -uy;
    const ny = ux;

    const x1 = bm.x1 + dx * segStart;
    const y1 = bm.y1 + dy * segStart;
    const x2 = bm.x1 + dx * segEnd;
    const y2 = bm.y1 + dy * segEnd;

    const segStartDist = totalLen * segStart;
    const segEndDist = totalLen * segEnd;
    const segLen = segEndDist - segStartDist;

    const widthDecay = 1 - p * 0.48;
    const seed = (bm.createdAt % 997) * 0.031;
    const waveFreq = 0.135;
    const waveSpeed = p * 16;
    const ampBase = (4.8 + p * 5.2) * (1 - p * 0.28);

    // Sample twin counter-phased plasma helices using global distance so depth-split segments stay seamless
    const stepCount = Math.max(2, Math.ceil(segLen / 9));
    const arcRedPoints: number[] = [];
    const arcWhitePoints: number[] = [];

    if (segLen > 0.1) {
        for (let i = 0; i <= stepCount; i++) {
            const d = segStartDist + (segLen * i) / stepCount;
            const endTaper = Math.min(1, d / 18) * Math.min(1, (totalLen - d) / 18);
            const bx = bm.x1 + ux * d;
            const by = bm.y1 + uy * d;

            const phase = d * waveFreq - waveSpeed + seed;
            const offRed = Math.sin(phase) * ampBase * endTaper;
            const offWhite = Math.sin(phase + Math.PI) * ampBase * 0.8 * endTaper;

            arcRedPoints.push(bx + nx * offRed, by + ny * offRed);
            arcWhitePoints.push(bx + nx * offWhite, by + ny * offWhite);
        }
    }

    // Electromagnetic acceleration rings advancing smoothly along the beam axis
    const rings: Array<{ cx: number; cy: number; rx: number; ry: number }> = [];
    const ringSpacing = 54;
    const ringShift = 24 + p * 16;
    const maxRingDist = totalLen - 12;
    const firstK = Math.max(0, Math.ceil((segStartDist - ringShift) / ringSpacing));

    for (let k = firstK; ; k++) {
        const d = ringShift + k * ringSpacing;
        if (d > segEndDist || d > maxRingDist) break;
        if (d < segStartDist) continue;
        const ringFade = Math.min(1, d / 26) * Math.min(1, (totalLen - d) / 22);
        const rx = (2.6 + p * 1.4) * (0.75 + 0.25 * ringFade);
        const ry = (7.2 + p * 7.8) * (0.75 + 0.25 * ringFade);
        rings.push({
            cx: bm.x1 + ux * d,
            cy: bm.y1 + uy * d,
            rx,
            ry,
        });
    }

    return {
        x1,
        y1,
        x2,
        y2,
        ux,
        uy,
        nx,
        ny,
        totalLen,
        fade,
        widthDecay,
        arcRedPoints,
        arcWhitePoints,
        rings,
        drawMuzzleBurst: segStart <= 0.001,
        drawImpactStar: segEnd >= 0.999,
    };
}

function buildFourPointStarCoords(cx: number, cy: number, outerR: number, innerR: number, rotation: number): number[] {
    const coords: number[] = [];
    for (let i = 0; i < 8; i++) {
        const r = i % 2 === 0 ? outerR : innerR;
        const a = rotation + (i * Math.PI) / 4;
        coords.push(cx + Math.cos(a) * r, cy + Math.sin(a) * r);
    }
    return coords;
}

function drawPixiBeamCoreLayer(
    g: Graphics,
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    width: number,
    color: number,
    alpha: number,
    roundStart: boolean,
    roundEnd: boolean,
): void {
    if (roundStart && roundEnd) {
        g.moveTo(x1, y1).lineTo(x2, y2).stroke({ color, width, alpha, cap: 'round' });
        return;
    }

    const dx = x2 - x1;
    const dy = y2 - y1;
    const len = Math.hypot(dx, dy);
    if (len < 1e-4) return;

    const r = width * 0.5;
    const ang = Math.atan2(dy, dx);
    const nx = (-dy / len) * r;
    const ny = (dx / len) * r;

    g.moveTo(x1 + nx, y1 + ny).lineTo(x2 + nx, y2 + ny);
    if (roundEnd) {
        g.arc(x2, y2, r, ang + Math.PI / 2, ang - Math.PI / 2, true);
    } else {
        g.lineTo(x2 - nx, y2 - ny);
    }
    g.lineTo(x1 - nx, y1 - ny);
    if (roundStart) {
        g.arc(x1, y1, r, ang - Math.PI / 2, ang + Math.PI / 2, true);
    }
    g.closePath().fill({ color, alpha });
}

export function drawRailgunBeamSegmentPixi(
    g: Graphics,
    bm: RailBeam,
    segStart: number,
    segEnd: number,
    progress: number,
): void {
    const geom = buildRailgunBeamSegmentGeometry(bm, segStart, segEnd, progress);
    if (!geom) return;

    const pal = RAILGUN_RED_WHITE_PALETTE;
    const p = clamp(progress, 0, 1);
    const { x1, y1, x2, y2, ux, uy, nx, ny, fade, widthDecay, arcRedPoints, arcWhitePoints, rings } = geom;
    const roundStart = geom.drawMuzzleBurst;
    const roundEnd = geom.drawImpactStar;

    // 1. Multi-layered crimson-to-white railgun core:
    // rounded outer tips at muzzle/impact and flush flat cuts at internal wall splits.
    drawPixiBeamCoreLayer(g, x1, y1, x2, y2, 20 * widthDecay, pal.outerAuraHex, 0.22 * fade, roundStart, roundEnd);
    drawPixiBeamCoreLayer(g, x1, y1, x2, y2, 12.2 * widthDecay, pal.crimsonRimHex, 0.56 * fade, roundStart, roundEnd);
    drawPixiBeamCoreLayer(g, x1, y1, x2, y2, 8.0 * widthDecay, pal.scarletBodyHex, 0.94 * fade, roundStart, roundEnd);
    drawPixiBeamCoreLayer(g, x1, y1, x2, y2, 4.5 * widthDecay, pal.roseSheathHex, 0.95 * fade, roundStart, roundEnd);
    drawPixiBeamCoreLayer(g, x1, y1, x2, y2, 2.3 * widthDecay, pal.coreWhiteHex, fade, roundStart, roundEnd);

    // 2. Twin counter-phased red & white electromagnetic plasma arcs
    const arcCap = roundStart && roundEnd ? 'round' : 'butt';
    if (arcRedPoints.length >= 4) {
        g.moveTo(arcRedPoints[0], arcRedPoints[1]);
        for (let i = 2; i < arcRedPoints.length; i += 2) {
            g.lineTo(arcRedPoints[i], arcRedPoints[i + 1]);
        }
        g.stroke({
            color: pal.outerAuraHex,
            width: 2.2 * (1 - p * 0.35),
            alpha: 0.88 * fade,
            cap: arcCap,
            join: 'round',
        });

        g.moveTo(arcWhitePoints[0], arcWhitePoints[1]);
        for (let i = 2; i < arcWhitePoints.length; i += 2) {
            g.lineTo(arcWhitePoints[i], arcWhitePoints[i + 1]);
        }
        g.stroke({
            color: pal.coreWhiteHex,
            width: 1.35 * (1 - p * 0.35),
            alpha: 0.84 * fade,
            cap: arcCap,
            join: 'round',
        });
    }

    // 3. Foreshortened electromagnetic coil shock rings
    for (let rIdx = 0; rIdx < rings.length; rIdx++) {
        const ring = rings[rIdx];
        for (let i = 0; i < RING_SEGMENTS; i++) {
            const px = ring.cx + ux * (RING_COS[i] * ring.rx) + nx * (RING_SIN[i] * ring.ry);
            const py = ring.cy + uy * (RING_COS[i] * ring.rx) + ny * (RING_SIN[i] * ring.ry);
            if (i === 0) g.moveTo(px, py);
            else g.lineTo(px, py);
        }
        g.closePath().stroke({ color: pal.scarletBodyHex, width: 2.2 * (1 - p * 0.42), alpha: 0.86 * fade });

        const irx = ring.rx * 0.72;
        const iry = ring.ry * 0.72;
        for (let i = 0; i < RING_SEGMENTS; i++) {
            const px = ring.cx + ux * (RING_COS[i] * irx) + nx * (RING_SIN[i] * iry);
            const py = ring.cy + uy * (RING_COS[i] * irx) + ny * (RING_SIN[i] * iry);
            if (i === 0) g.moveTo(px, py);
            else g.lineTo(px, py);
        }
        g.closePath().stroke({ color: pal.coreWhiteHex, width: 1.05 * (1 - p * 0.42), alpha: 0.76 * fade });
    }

    // 4. Muzzle discharge flare
    if (geom.drawMuzzleBurst) {
        const rOuter = (11 + p * 8) * (1 - p * 0.25);
        g.circle(x1, y1, rOuter).fill({ color: pal.outerAuraHex, alpha: 0.32 * fade });
        g.circle(x1, y1, rOuter * 0.72).stroke({
            color: pal.scarletBodyHex,
            width: 2.2 * (1 - p * 0.4),
            alpha: 0.9 * fade,
        });
        g.circle(x1, y1, 4.8 * (1 - p * 0.4)).fill({ color: pal.coreWhiteHex, alpha: fade });
    }

    // 5. Terminal red-white impact starburst
    if (geom.drawImpactStar) {
        const ringR = 7.5 + p * 11;
        g.circle(x2, y2, ringR).stroke({
            color: pal.outerAuraHex,
            width: 2.4 * (1 - p * 0.45),
            alpha: 0.85 * fade,
        });

        const starRot = Math.atan2(uy, ux) + Math.PI / 4;
        const redStar = buildFourPointStarCoords(x2, y2, 14 * (1 - p * 0.35), 3.4 * (1 - p * 0.35), starRot);
        g.poly(redStar, true).fill({ color: pal.scarletBodyHex, alpha: 0.9 * fade });

        const whiteStar = buildFourPointStarCoords(x2, y2, 8.5 * (1 - p * 0.4), 2.0 * (1 - p * 0.4), starRot);
        g.poly(whiteStar, true).fill({ color: pal.coreWhiteHex, alpha: fade });
    }
}
