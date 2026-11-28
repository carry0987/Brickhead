import { CanvasSource, ImageSource, Texture } from 'pixi.js';
import { BBMODEL_CATALOG } from '@/data/bbmodelCatalog';
import type { RoomSpec, SvgEffectId } from '@/types/game';
import { drawCylinder3D, drawFakeWallOctagon3D, drawRedBoxCrate3D } from '@/utils/rendering/isoEquipmentRenderer';
import { renderSkeletalBBModel } from '@/utils/rendering/isoModelRenderer';
import {
    computeObstacleNeighborFlags,
    drawExtrudedBlock,
    drawExtrudedBlockShadow,
} from '@/utils/rendering/isoObstacleRenderer';
import { getSvgEffectFrameImage, SVG_EFFECT_CATALOG } from '@/utils/svgEffectRenderer';

export interface BakedObstacleEntry {
    obsIdx: number;
    x: number;
    y: number;
    w: number;
    h: number;
    sortY: number;
    drawX: number;
    drawY: number;
    texture: Texture;
}

export interface BakedPerimeterStrip {
    x: number;
    y: number;
    texture: Texture;
}

export interface BakedRoomAssets {
    roomKey: string;
    bakeScale: number;
    shadowTexture: Texture;
    topPerimeterStrips: BakedPerimeterStrip[];
    bottomPerimeterTexture: Texture | null;
    obstacles: BakedObstacleEntry[];
}

export interface BakedSpriteTexture {
    texture: Texture;
    originX: number;
    originY: number;
    width: number;
    height: number;
}

const DEFAULT_EQUIPMENT_ANGLE = -0.14;

function disposeBakedTexture(tex: Texture): void {
    const src = tex.source;
    // Unload GPU VRAM and release backing canvas memory without marking the source destroyed
    // while PixiJS's WebGPU batch bind-group cache still holds a listener on it.
    src.unload();
    const res = src.resource;
    if (typeof HTMLCanvasElement !== 'undefined' && res instanceof HTMLCanvasElement) {
        res.width = 0;
        res.height = 0;
    }
    tex.destroy(false);
}

function releaseTexturesDeferred(textures: Texture[], immediate: boolean): void {
    if (textures.length === 0) return;
    if (immediate || typeof requestAnimationFrame !== 'function') {
        for (const tex of textures) {
            disposeBakedTexture(tex);
        }
        return;
    }
    requestAnimationFrame(() => {
        for (const tex of textures) {
            disposeBakedTexture(tex);
        }
    });
}

function createCanvasTexture(canvas: HTMLCanvasElement, resolution: number, mipmaps: boolean = true): Texture {
    const source = new CanvasSource({
        resource: canvas,
        resolution,
        scaleMode: 'linear',
        autoGenerateMipmaps: mipmaps,
    });
    return new Texture({ source });
}

function createSupersampledCanvas(
    logicalW: number,
    logicalH: number,
    bakeScale: number,
): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null {
    if (typeof document === 'undefined') return null;
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.ceil(logicalW * bakeScale));
    canvas.height = Math.max(1, Math.ceil(logicalH * bakeScale));
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.scale(bakeScale, bakeScale);
    return { canvas, ctx };
}

/**
 * Manages resolution-aware supersampled GPU textures for static room architecture,
 * placed tactical equipment, SVG effect frames, and custom user sprites.
 */
export class PixiTextureCache {
    private bakeScale: number;
    private equipmentCache = new Map<string, BakedSpriteTexture>();
    private svgFrameCache = new Map<string, BakedSpriteTexture>();
    private customImageCache = new WeakMap<HTMLImageElement, Texture>();
    private roomAssets: BakedRoomAssets | null = null;
    private softCircleTexture: Texture | null = null;

    constructor(bakeScale: number = 2) {
        this.bakeScale = bakeScale;
    }

    getBakeScale(): number {
        return this.bakeScale;
    }

    setBakeScale(nextScale: number): void {
        if (nextScale === this.bakeScale) return;
        this.bakeScale = nextScale;
        this.clearBakedTextures(false);
    }

    private clearBakedTextures(immediate: boolean): void {
        const toRelease: Texture[] = [];
        for (const item of this.equipmentCache.values()) {
            toRelease.push(item.texture);
        }
        this.equipmentCache.clear();

        for (const item of this.svgFrameCache.values()) {
            toRelease.push(item.texture);
        }
        this.svgFrameCache.clear();

        this.destroyRoomAssets(immediate);
        releaseTexturesDeferred(toRelease, immediate);
    }

    private destroyRoomAssets(immediate: boolean): void {
        if (!this.roomAssets) return;
        const toRelease: Texture[] = [this.roomAssets.shadowTexture];
        for (const strip of this.roomAssets.topPerimeterStrips) {
            toRelease.push(strip.texture);
        }
        if (this.roomAssets.bottomPerimeterTexture) {
            toRelease.push(this.roomAssets.bottomPerimeterTexture);
        }
        for (const obs of this.roomAssets.obstacles) {
            toRelease.push(obs.texture);
        }
        this.roomAssets = null;
        releaseTexturesDeferred(toRelease, immediate);
    }

    getSoftCircleTexture(): Texture {
        if (this.softCircleTexture) return this.softCircleTexture;
        const size = 64;
        const baked = createSupersampledCanvas(size, size, 2);
        if (!baked) return Texture.WHITE;
        const { canvas, ctx } = baked;
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.arc(size / 2, size / 2, size / 2 - 1, 0, Math.PI * 2);
        ctx.fill();
        this.softCircleTexture = createCanvasTexture(canvas, 2, true);
        return this.softCircleTexture;
    }

    getCustomImageTexture(img: HTMLImageElement): Texture {
        let tex = this.customImageCache.get(img);
        if (!tex) {
            const source = new ImageSource({
                resource: img,
                scaleMode: 'linear',
                autoGenerateMipmaps: true,
            });
            tex = new Texture({ source });
            this.customImageCache.set(img, tex);
        }
        return tex;
    }

    private buildRoomKey(room: RoomSpec, worldW: number, worldH: number): string {
        return `${room.id}_${worldW}x${worldH}_${room.isLoaded ? 1 : 0}_${room.obstacles.length}_${room.hasPerimeterWalls ? 1 : 0}`;
    }

    hasRoomAssets(room: RoomSpec, worldW: number, worldH: number, targetBakeScale: number = this.bakeScale): boolean {
        if (!this.roomAssets) return false;
        const roomKey = this.buildRoomKey(room, worldW, worldH);
        return this.roomAssets.roomKey === roomKey && this.roomAssets.bakeScale === targetBakeScale;
    }

    /**
     * Pre-bakes shared lightweight sprites and common placed equipment at the active `bakeScale`
     * so the first battle frame incurs zero synchronous equipment texture stalls.
     */
    warmUpCommonSprites(): void {
        this.getSoftCircleTexture();
        this.getEquipmentTexture('barrel', 'default');
        this.getEquipmentTexture('wall_fallback', 'default');
        this.getEquipmentTexture('red_box', 'default');
        this.getEquipmentTexture('mine_full', 'default');
        this.getEquipmentTexture('mine_body', 'default');
        this.getEquipmentTexture('charge_pack', 'default');
    }

    /**
     * Bakes all static obstacles, floor shadows, and optional perimeter walls for `room`
     * into GPU textures once per room/resolution change.
     */
    getOrBuildRoomAssets(room: RoomSpec, worldW: number, worldH: number): BakedRoomAssets | null {
        const roomKey = this.buildRoomKey(room, worldW, worldH);
        if (this.roomAssets && this.roomAssets.roomKey === roomKey && this.roomAssets.bakeScale === this.bakeScale) {
            return this.roomAssets;
        }

        this.destroyRoomAssets(false);

        // Cap room-wide shadow layer scale so very large arenas stay comfortably within GPU max texture limits (<= 4096)
        const maxDim = Math.max(worldW, worldH, 1);
        const roomLayerScale = Math.min(this.bakeScale, Math.max(1, Math.floor(4096 / maxDim)));

        // 1. Room-wide obstacle floor shadow pass
        const shadowBuf = createSupersampledCanvas(worldW, worldH, roomLayerScale);
        if (!shadowBuf) return null;
        for (let i = 0; i < room.obstacles.length; i++) {
            const obs = room.obstacles[i];
            drawExtrudedBlockShadow(shadowBuf.ctx, obs.x, obs.y, obs.w, obs.h, obs.style || 'classic_blue');
        }
        const shadowTexture = createCanvasTexture(shadowBuf.canvas, roomLayerScale, false);

        // 2. Optional outer perimeter 3D walls split into tight border strips (top, left, right, bottom)
        //    to keep 100% full `roomLayerScale` pixel density without uploading empty center pixels.
        const topPerimeterStrips: BakedPerimeterStrip[] = [];
        let bottomPerimeterTexture: Texture | null = null;
        if (room.hasPerimeterWalls) {
            const doorGapH = 220;
            const doorGapV = 200;
            const topSideW = (worldW - doorGapH) / 2;
            const leftSideH = (worldH - doorGapV) / 2;
            const topStripH = Math.min(worldH, 40);
            const leftStripW = Math.min(worldW, 40);
            const rightStripW = Math.min(worldW, 48);
            const rightStripX = Math.max(0, worldW - rightStripW);

            const topBuf = createSupersampledCanvas(worldW, topStripH, roomLayerScale);
            if (topBuf) {
                const { ctx } = topBuf;
                drawExtrudedBlock(
                    ctx,
                    0,
                    0,
                    topSideW,
                    24,
                    34,
                    room.wallTopColor,
                    room.wallSideColor,
                    '#000000',
                    true,
                    'classic_blue',
                    room.wallBevelColor,
                );
                drawExtrudedBlock(
                    ctx,
                    worldW - topSideW,
                    0,
                    topSideW,
                    24,
                    34,
                    room.wallTopColor,
                    room.wallSideColor,
                    '#000000',
                    true,
                    'classic_blue',
                    room.wallBevelColor,
                );
                topPerimeterStrips.push({
                    x: 0,
                    y: 0,
                    texture: createCanvasTexture(topBuf.canvas, roomLayerScale, false),
                });
            }

            const leftBuf = createSupersampledCanvas(leftStripW, worldH, roomLayerScale);
            if (leftBuf) {
                const { ctx } = leftBuf;
                drawExtrudedBlock(
                    ctx,
                    0,
                    0,
                    24,
                    leftSideH,
                    34,
                    room.wallTopColor,
                    room.wallSideColor,
                    '#000000',
                    true,
                    'pyramid_pillar',
                    room.wallBevelColor,
                );
                drawExtrudedBlock(
                    ctx,
                    0,
                    worldH - leftSideH,
                    24,
                    leftSideH,
                    34,
                    room.wallTopColor,
                    room.wallSideColor,
                    '#000000',
                    true,
                    'pyramid_pillar',
                    room.wallBevelColor,
                );
                topPerimeterStrips.push({
                    x: 0,
                    y: 0,
                    texture: createCanvasTexture(leftBuf.canvas, roomLayerScale, false),
                });
            }

            const rightBuf = createSupersampledCanvas(rightStripW, worldH, roomLayerScale);
            if (rightBuf) {
                const { ctx } = rightBuf;
                ctx.save();
                ctx.translate(-rightStripX, 0);
                drawExtrudedBlock(
                    ctx,
                    worldW - 24,
                    0,
                    24,
                    leftSideH,
                    34,
                    room.wallTopColor,
                    room.wallSideColor,
                    '#000000',
                    true,
                    'pyramid_pillar',
                    room.wallBevelColor,
                );
                drawExtrudedBlock(
                    ctx,
                    worldW - 24,
                    worldH - leftSideH,
                    24,
                    leftSideH,
                    34,
                    room.wallTopColor,
                    room.wallSideColor,
                    '#000000',
                    true,
                    'pyramid_pillar',
                    room.wallBevelColor,
                );
                ctx.restore();
                topPerimeterStrips.push({
                    x: rightStripX,
                    y: 0,
                    texture: createCanvasTexture(rightBuf.canvas, roomLayerScale, false),
                });
            }

            const bottomBuf = createSupersampledCanvas(worldW, 96, roomLayerScale);
            if (bottomBuf) {
                const { ctx } = bottomBuf;
                ctx.save();
                ctx.translate(0, -(worldH - 96));
                drawExtrudedBlock(
                    ctx,
                    0,
                    worldH - 22,
                    topSideW,
                    22,
                    34,
                    room.wallTopColor,
                    room.wallSideColor,
                    '#000000',
                    true,
                    'classic_blue',
                    room.wallBevelColor,
                );
                drawExtrudedBlock(
                    ctx,
                    worldW - topSideW,
                    worldH - 22,
                    topSideW,
                    22,
                    34,
                    room.wallTopColor,
                    room.wallSideColor,
                    '#000000',
                    true,
                    'classic_blue',
                    room.wallBevelColor,
                );
                ctx.restore();
                bottomPerimeterTexture = createCanvasTexture(bottomBuf.canvas, roomLayerScale, false);
            }
        }

        // 3. Individual Y-sorted room obstacles (baked once at full `bakeScale` for crisp 4K vectors)
        const neighborMap = computeObstacleNeighborFlags(room.obstacles);
        const obstacles: BakedObstacleEntry[] = [];
        const padLeft = 28;
        const padTop = 64;
        const padRight = 16;
        const padBottom = 16;

        for (let obsIdx = 0; obsIdx < room.obstacles.length; obsIdx++) {
            const obs = room.obstacles[obsIdx];
            const logicalW = obs.w + padLeft + padRight;
            const logicalH = obs.h + padTop + padBottom;
            const obsMax = Math.max(logicalW, logicalH, 1);
            const obsScale = Math.min(this.bakeScale, Math.max(1, Math.floor(2048 / obsMax)));
            const buf = createSupersampledCanvas(logicalW, logicalH, obsScale);
            if (!buf) continue;

            buf.ctx.save();
            buf.ctx.translate(padLeft - obs.x, padTop - obs.y);
            drawExtrudedBlock(
                buf.ctx,
                obs.x,
                obs.y,
                obs.w,
                obs.h,
                42,
                room.wallTopColor,
                room.wallSideColor,
                '#000000',
                false,
                obs.style || 'classic_blue',
                room.wallBevelColor,
                neighborMap.get(obsIdx),
            );
            buf.ctx.restore();

            obstacles.push({
                obsIdx,
                x: obs.x,
                y: obs.y,
                w: obs.w,
                h: obs.h,
                sortY: obs.y + obs.h - (obs.style === 'pyramid_pillar' ? 0 : 0.5),
                drawX: obs.x - padLeft,
                drawY: obs.y - padTop,
                texture: createCanvasTexture(buf.canvas, obsScale, true),
            });
        }

        this.roomAssets = {
            roomKey,
            bakeScale: this.bakeScale,
            shadowTexture,
            topPerimeterStrips,
            bottomPerimeterTexture,
            obstacles,
        };
        return this.roomAssets;
    }

    /**
     * Returns a resolution-aware GPU texture for an SVG effect frame (explosions, smoke, muzzle flashes, scorch marks, fake wall damage).
     */
    getSvgEffectTexture(effectId: SvgEffectId, frameIdx: number): BakedSpriteTexture | null {
        const key = `${effectId}_${frameIdx}`;
        const cached = this.svgFrameCache.get(key);
        if (cached) return cached;

        const entry = SVG_EFFECT_CATALOG[effectId];
        const img = getSvgEffectFrameImage(effectId, frameIdx);
        if (!entry || !img) return null;

        const logicalW = entry.width || img.naturalWidth || 64;
        const logicalH = entry.height || img.naturalHeight || 64;
        const maxDim = Math.max(logicalW, logicalH);
        // Compact effects (e.g. fake walls, muzzle flashes) get full bakeScale up to 4x; huge explosion domes cap at 3x.
        const targetScale = maxDim <= 96 ? this.bakeScale : Math.min(this.bakeScale, 3);

        const buf = createSupersampledCanvas(logicalW, logicalH, targetScale);
        if (!buf) return null;
        buf.ctx.drawImage(img, 0, 0, logicalW, logicalH);

        const spriteTex: BakedSpriteTexture = {
            texture: createCanvasTexture(buf.canvas, targetScale, true),
            originX: entry.originX,
            originY: entry.originY,
            width: logicalW,
            height: logicalH,
        };
        this.svgFrameCache.set(key, spriteTex);
        return spriteTex;
    }

    /**
     * Returns a resolution-aware GPU texture for placed tactical equipment (`mine`, `charge_pack`, `barrel`, `red_box`, `wall` fallback).
     */
    getEquipmentTexture(
        kind: 'mine_full' | 'mine_body' | 'charge_pack' | 'barrel' | 'red_box' | 'wall_fallback',
        variantKey: string = 'default',
    ): BakedSpriteTexture | null {
        const key = `${kind}_${variantKey}`;
        const cached = this.equipmentCache.get(key);
        if (cached) return cached;

        const size = 96;
        const cx = 48;
        const cy = 56;
        const buf = createSupersampledCanvas(size, size, this.bakeScale);
        if (!buf) return null;

        const { canvas, ctx } = buf;

        if (kind === 'mine_full' || kind === 'mine_body') {
            const model = BBMODEL_CATALOG.mine;
            if (!model.isLoaded || model.cubes.length === 0) return null;
            if (kind === 'mine_full') {
                ctx.fillStyle = 'rgba(20, 20, 20, 0.34)';
                ctx.beginPath();
                ctx.ellipse(cx - 2.5, cy + 3.5, 14.5, 9.5, DEFAULT_EQUIPMENT_ANGLE, 0, Math.PI * 2);
                ctx.fill();
            }
            renderSkeletalBBModel(
                ctx,
                model,
                cx,
                cy,
                DEFAULT_EQUIPMENT_ANGLE,
                {},
                {
                    scaleMultiplier: 1.12,
                    colorOverrides: { Mine_Blinking_Red_LED: variantKey },
                },
            );
        } else if (kind === 'charge_pack') {
            const model = BBMODEL_CATALOG.charge_pack;
            if (!model.isLoaded || model.cubes.length === 0) return null;
            ctx.fillStyle = 'rgba(20, 20, 20, 0.36)';
            ctx.beginPath();
            ctx.ellipse(cx - 2.5, cy + 3.5, 15, 10, DEFAULT_EQUIPMENT_ANGLE, 0, Math.PI * 2);
            ctx.fill();
            renderSkeletalBBModel(
                ctx,
                model,
                cx,
                cy,
                DEFAULT_EQUIPMENT_ANGLE,
                {},
                {
                    scaleMultiplier: 1.12,
                    colorOverrides: {
                        Dynamite_Green_Blinking_LED: variantKey,
                        Dynamite_Tube_Row_1: '#dc2626',
                        Dynamite_Tube_Row_2: '#ef4444',
                        Dynamite_Tube_Row_3: '#dc2626',
                        Dynamite_Tube_Row_4: '#ef4444',
                    },
                },
            );
        } else if (kind === 'barrel') {
            drawCylinder3D(ctx, cx, cy, 12.5, 26, '#9ca3af', '#6b7280', '#dc2626');
        } else if (kind === 'red_box') {
            drawRedBoxCrate3D(ctx, cx, cy, 0, 1.0);
        } else if (kind === 'wall_fallback') {
            drawFakeWallOctagon3D(ctx, cx, cy, 1.0, 1.0);
        }

        const spriteTex: BakedSpriteTexture = {
            texture: createCanvasTexture(canvas, this.bakeScale, true),
            originX: cx,
            originY: cy,
            width: size,
            height: size,
        };
        this.equipmentCache.set(key, spriteTex);
        return spriteTex;
    }

    destroy(): void {
        this.clearBakedTextures(true);
        if (this.softCircleTexture) {
            this.softCircleTexture.destroy(true);
            this.softCircleTexture = null;
        }
    }
}
