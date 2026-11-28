import { CanvasSource, Container, type Renderer, RenderTexture, Sprite, Texture } from 'pixi.js';
import type { RoomBounds } from '@/engine/battleTypes';
import type { RoomSpec } from '@/types/game';
import type { FloorDecalStampEvent } from '@/utils/floorDecalRenderer';
import { drawSwfFloorStain } from '@/utils/rendering/isoObstacleRenderer';
import { SVG_EFFECT_CATALOG } from '@/utils/svgEffectRenderer';
import type { PixiTextureCache } from './pixiTextureCache';

const DEFAULT_BASE_SCORCH_RADIUS = 96.0;

function parseCssHexNumber(hex: string): number {
    const clean = hex.startsWith('#') ? hex.slice(1) : hex;
    const parsed = Number.parseInt(clean, 16);
    return Number.isFinite(parsed) ? parsed : 0x991b1b;
}

/**
 * GPU-resident arena floor backed by a PixiJS `RenderTexture`.
 * Blood splatters, gib decals, and explosion scorch marks are stamped directly in VRAM
 * without CPU-to-GPU canvas re-uploads each frame.
 */
export class PixiFloorLayer {
    private renderTexture: RenderTexture | null = null;
    private baseCanvas: HTMLCanvasElement | null = null;
    private baseTexture: Texture | null = null;
    private baseSprite: Sprite | null = null;
    private stampContainer = new Container();
    private spritePool: Sprite[] = [];
    private pendingDecals: FloorDecalStampEvent[] = [];
    private roomKey: string = '';
    private bakedBaseKey: string = '';
    private floorScale: number = 1;
    private worldW: number = 0;
    private worldH: number = 0;
    private needsBaseClear: boolean = false;
    private needsQuickBlitReset: boolean = false;
    private hasStampedDecals: boolean = false;
    private pendingRoomSpec: { room: RoomSpec; worldW: number; worldH: number; bounds: RoomBounds } | null = null;

    getTexture(): Texture | null {
        return this.renderTexture;
    }

    private computeFloorKey(
        room: RoomSpec,
        worldW: number,
        worldH: number,
        targetBakeScale: number,
    ): {
        floorScale: number;
        key: string;
    } {
        const maxDim = Math.max(worldW, worldH, 1);
        const floorScale = Math.min(Math.max(1, targetBakeScale), Math.max(1, Math.floor(4096 / maxDim)));
        const key = `${room.id}_${worldW}x${worldH}_${floorScale}_${room.isLoaded ? 1 : 0}_${room.obstacles.length}`;
        return { floorScale, key };
    }

    hasBaseForRoom(room: RoomSpec, worldW: number, worldH: number, targetBakeScale: number): boolean {
        if (!this.renderTexture || !this.baseTexture) return false;
        const { key } = this.computeFloorKey(room, worldW, worldH, targetBakeScale);
        return this.bakedBaseKey === key;
    }

    initRoom(room: RoomSpec, worldW: number, worldH: number, bounds: RoomBounds, targetBakeScale: number): void {
        const { floorScale: nextScale, key: nextKey } = this.computeFloorKey(room, worldW, worldH, targetBakeScale);

        this.worldW = worldW;
        this.worldH = worldH;
        this.floorScale = nextScale;
        this.roomKey = nextKey;
        this.pendingDecals.length = 0;

        // If the exact room + full-resolution base texture is already resident in VRAM,
        // avoid re-baking the CPU canvas or reallocating the GPU RenderTexture.
        if (this.bakedBaseKey === nextKey && this.renderTexture && this.baseTexture && this.baseSprite) {
            this.pendingRoomSpec = null;
            this.needsBaseClear = false;
            this.needsQuickBlitReset = this.hasStampedDecals;
            return;
        }

        this.pendingRoomSpec = { room, worldW, worldH, bounds };
        this.needsBaseClear = true;
        this.needsQuickBlitReset = false;
    }

    enqueueDecal(event: FloorDecalStampEvent): void {
        this.pendingDecals.push(event);
    }

    private acquireStampSprite(texture: Texture): Sprite {
        const idx = this.stampContainer.children.length;
        let sp = this.spritePool[idx];
        if (!sp) {
            sp = new Sprite(texture);
            this.spritePool.push(sp);
        } else {
            sp.texture = texture;
        }
        sp.anchor.set(0.5, 0.5);
        sp.rotation = 0;
        sp.tint = 0xffffff;
        sp.alpha = 1;
        sp.scale.set(1, 1);
        this.stampContainer.addChild(sp);
        return sp;
    }

    /**
     * Ensures the GPU floor RenderTexture is initialized and stamps all queued blood/scorch decals in one pass.
     */
    flush(renderer: Renderer, textures: PixiTextureCache): Texture | null {
        if (this.needsQuickBlitReset && this.renderTexture && this.baseSprite) {
            this.needsQuickBlitReset = false;
            this.hasStampedDecals = false;
            renderer.render({
                container: this.baseSprite,
                target: this.renderTexture,
                clear: true,
            });
        } else if (this.needsBaseClear && this.pendingRoomSpec) {
            const { room, worldW, worldH, bounds } = this.pendingRoomSpec;
            this.needsBaseClear = false;
            this.needsQuickBlitReset = false;
            this.pendingRoomSpec = null;

            if (this.renderTexture) {
                this.renderTexture.source.unload();
                this.renderTexture.destroy(false);
                this.renderTexture = null;
            }
            this.renderTexture = RenderTexture.create({
                width: worldW,
                height: worldH,
                resolution: this.floorScale,
                antialias: false,
                scaleMode: 'linear',
            });

            // Paint the base floor + authentic SWF organic stains natively at `floorScale` so 2K/4K stays razor-sharp.
            if (typeof document !== 'undefined') {
                const targetW = Math.max(1, Math.ceil(worldW * this.floorScale));
                const targetH = Math.max(1, Math.ceil(worldH * this.floorScale));
                if (!this.baseCanvas) {
                    this.baseCanvas = document.createElement('canvas');
                }
                this.baseCanvas.width = targetW;
                this.baseCanvas.height = targetH;

                const bctx = this.baseCanvas.getContext('2d');
                if (bctx) {
                    const effectiveBounds = room.bounds || bounds;
                    bctx.imageSmoothingEnabled = true;
                    bctx.imageSmoothingQuality = 'high';
                    bctx.scale(this.floorScale, this.floorScale);
                    bctx.fillStyle = room.floorColor || '#ebdcc7';
                    bctx.fillRect(0, 0, worldW, worldH);
                    drawSwfFloorStain(bctx, effectiveBounds, room.patchColor || '#d8cccc', room.stainTransforms);

                    if (this.baseTexture) {
                        this.baseTexture.source.unload();
                        this.baseTexture.destroy(false);
                        this.baseTexture = null;
                    }
                    const baseSource = new CanvasSource({
                        resource: this.baseCanvas,
                        resolution: this.floorScale,
                        scaleMode: 'linear',
                        autoGenerateMipmaps: false,
                    });
                    this.baseTexture = new Texture({ source: baseSource });

                    if (!this.baseSprite) {
                        this.baseSprite = new Sprite(this.baseTexture);
                    } else {
                        this.baseSprite.texture = this.baseTexture;
                    }
                    this.baseSprite.position.set(0, 0);
                    this.baseSprite.width = worldW;
                    this.baseSprite.height = worldH;

                    renderer.render({
                        container: this.baseSprite,
                        target: this.renderTexture,
                        clear: true,
                    });
                    this.bakedBaseKey = this.roomKey;
                    this.hasStampedDecals = false;
                }
            }
        }

        if (!this.renderTexture || this.pendingDecals.length === 0) {
            return this.renderTexture;
        }

        this.stampContainer.removeChildren();
        const circleTex = textures.getSoftCircleTexture();

        for (let i = 0; i < this.pendingDecals.length; i++) {
            const ev = this.pendingDecals[i];
            if (ev.kind === 'blood') {
                const main = this.acquireStampSprite(circleTex);
                main.position.set(ev.x, ev.y);
                main.width = 16 * ev.scale;
                main.height = 11 * ev.scale;
                main.tint = 0x991b1b;
                main.alpha = 0.72;

                const cos = Math.cos(ev.dirAngle);
                const sin = Math.sin(ev.dirAngle);
                for (let d = 0; d < 4; d++) {
                    const distOut = (4 + Math.random() * 18) * ev.scale;
                    const spread = (Math.random() - 0.5) * 14 * ev.scale;
                    const bx = ev.x + cos * distOut - sin * spread;
                    const by = ev.y + sin * distOut + cos * spread;
                    const drop = this.acquireStampSprite(circleTex);
                    drop.position.set(bx, by);
                    drop.width = (4 + Math.random() * 9) * ev.scale;
                    drop.height = (3 + Math.random() * 6) * ev.scale;
                    drop.tint = d % 2 === 0 ? 0xb91c1c : 0x7f1d1d;
                    drop.alpha = 0.72;
                }
            } else if (ev.kind === 'particle') {
                const splat = this.acquireStampSprite(circleTex);
                splat.position.set(ev.x, ev.y);
                splat.width = ev.size * 2;
                splat.height = ev.size * 1.4;
                splat.tint = parseCssHexNumber(ev.color);
                splat.alpha = 0.75;
            } else if (ev.kind === 'scorch') {
                const effectId = ev.isMidAir ? 'scorch_mark_faint' : 'scorch_mark_ground';
                const meta = SVG_EFFECT_CATALOG[effectId];
                const frameCount = meta?.frames?.length ?? 0;
                const frameIdx = frameCount > 1 ? Math.floor(Math.random() * frameCount) : 0;
                const scorchTex = textures.getSvgEffectTexture(effectId, frameIdx);
                const baseRadius = meta?.baseRadius ?? DEFAULT_BASE_SCORCH_RADIUS;
                const rScale = (ev.radius / baseRadius) * 0.96;

                if (scorchTex) {
                    const sp = this.acquireStampSprite(scorchTex.texture);
                    sp.anchor.set(scorchTex.originX / scorchTex.width, scorchTex.originY / scorchTex.height);
                    sp.position.set(ev.x, ev.y);
                    sp.scale.set(rScale, rScale);
                    sp.alpha = ev.isMidAir ? 0.42 : 0.72;
                } else {
                    const fallback = this.acquireStampSprite(circleTex);
                    fallback.position.set(ev.x, ev.y);
                    fallback.width = ev.radius * 1.5;
                    fallback.height = ev.radius * 1.1;
                    fallback.tint = 0x1c1917;
                    fallback.alpha = ev.isMidAir ? 0.2 : 0.35;
                }
            }
        }

        this.pendingDecals.length = 0;

        if (this.stampContainer.children.length > 0) {
            renderer.render({
                container: this.stampContainer,
                target: this.renderTexture,
                clear: false,
            });
            this.stampContainer.removeChildren();
            this.hasStampedDecals = true;
        }

        return this.renderTexture;
    }

    getRoomKey(): string {
        return this.roomKey;
    }

    getWorldSize(): { width: number; height: number } {
        return { width: this.worldW, height: this.worldH };
    }

    destroy(): void {
        this.pendingDecals.length = 0;
        this.pendingRoomSpec = null;
        this.bakedBaseKey = '';
        this.hasStampedDecals = false;
        this.needsBaseClear = false;
        this.needsQuickBlitReset = false;
        this.stampContainer.destroy({ children: false });
        for (const sp of this.spritePool) {
            sp.destroy();
        }
        this.spritePool = [];
        if (this.baseSprite) {
            this.baseSprite.destroy();
            this.baseSprite = null;
        }
        if (this.baseTexture) {
            this.baseTexture.source.unload();
            this.baseTexture.destroy(false);
            this.baseTexture = null;
        }
        if (this.baseCanvas) {
            this.baseCanvas.width = 0;
            this.baseCanvas.height = 0;
            this.baseCanvas = null;
        }
        if (this.renderTexture) {
            this.renderTexture.source.unload();
            this.renderTexture.destroy(false);
            this.renderTexture = null;
        }
    }
}
