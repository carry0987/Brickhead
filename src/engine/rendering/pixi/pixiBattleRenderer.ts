import {
    autoDetectRenderer,
    Container,
    Graphics,
    type Renderer,
    RendererType,
    Sprite,
    Text,
    TextStyle,
    type Texture,
} from 'pixi.js';
import { BBMODEL_CATALOG } from '@/data/bbmodelCatalog';
import { CANVAS_HEIGHT, CANVAS_WIDTH, CHARACTERS } from '@/data/gameCatalog';
import { WEAPON_MAP } from '@/data/weaponCatalog';
import type { BattleEngineState, RoomBounds } from '@/engine/battleTypes';
import { findRevivingAlly } from '@/engine/player/reviveProximity';
import {
    collectRelevantBeamOccluderDepths,
    collectRoomBeamOccluders,
    splitBeamByDepth,
} from '@/engine/rendering/beamDepthSegments';
import { drawRailgunBeamSegmentPixi, RAILGUN_RED_WHITE_PALETTE } from '@/engine/rendering/railgunBeamStyle';
import type { ComputedRenderResolution } from '@/engine/rendering/renderResolution';
import type { WorldVisibleBounds } from '@/engine/rendering/worldRenderQueue';
import { ENEMY_SPECS } from '@/engine/tuning/enemyTuning';
import { PLAYER_REVIVE_TUNING } from '@/engine/tuning/playerTuning';
import type { CharacterId, GameMode, PlacedObject, PlayerEntity, RoomSpec, SvgEffectId, WeaponId } from '@/types/game';
import { clamp } from '@/utils/battleGeometry';
import { type CustomAssetSlot, customAssetStore } from '@/utils/customAssetStore';
import type { FloorDecalStampEvent } from '@/utils/floorDecalRenderer';
import { buildEnemySkeletalRenderPlan, buildHumanSkeletalRenderPlan } from '@/utils/rendering/isoCharacterRenderer';
import { ISO_Z_SCALE, parseHexRgbNormalized } from '@/utils/rendering/isoModelRenderer';
import { getPlayerWeaponMuzzleWorldPos, SVG_EFFECT_CATALOG } from '@/utils/svgEffectRenderer';
import { BBModelMeshBatcher } from './bbModelMeshBatcher';
import { PixiFloorLayer } from './pixiFloorLayer';
import { PixiScreenHudOverlay, PixiWorldDebugOverlay } from './pixiOverlayRenderer';
import { PixiTextureCache } from './pixiTextureCache';

const Y_PERSP = 0.86;
const DEFAULT_BASE_EXPLOSION_RADIUS = 96.0;

const PLAYER_LABEL_STYLE = new TextStyle({
    fontFamily: '"Outfit", "JetBrains Mono", "Noto Sans TC", sans-serif',
    fontSize: 13.5,
    fontWeight: '900',
    fill: 0xffffff,
    stroke: { color: 0x000000, width: 2.6, join: 'round' },
});

interface SortableDrawItem {
    sortY: number;
    draw: () => void;
}

export interface PixiRenderFrameParams {
    st: BattleEngineState;
    room: RoomSpec;
    worldW: number;
    worldH: number;
    activeCameraZoom: number;
    gameMode: GameMode;
    isSplitSwapped: boolean;
    deathmatchFragsGoal: number;
    getCharacterName: (characterId: CharacterId) => string;
    getWeaponName: (weaponId: WeaponId) => string;
    now: number;
}

function parseHexNumber(hex: string, fallback: number = 0xffffff): number {
    const clean = hex.startsWith('#') ? hex.slice(1) : hex;
    const n = Number.parseInt(clean, 16);
    return Number.isFinite(n) ? n : fallback;
}

/**
 * Self-contained viewport rig (supports both full-screen and DEATHMATCH_2P split-screen).
 * Pools all PixiJS Sprites, Graphics, Texts, clip containers, and GPU Mesh slices across frames.
 */
class PixiViewportRig {
    readonly root = new Container();
    private clipMask = new Graphics();
    private worldContainer = new Container();
    private floorSprite = new Sprite();
    private shellCasingGraphics = new Graphics();
    private roomShadowSprite = new Sprite();
    private topPerimeterContainer = new Container();
    private topPerimeterSprites: Sprite[] = [];
    private depthContainer = new Container();
    private debugOverlay = new PixiWorldDebugOverlay();
    private meshBatcher = new BBModelMeshBatcher();

    private spritePool: Sprite[] = [];
    private spriteUsed: number = 0;

    private graphicsPool: Graphics[] = [];
    private graphicsUsed: number = 0;

    private textPool: Text[] = [];
    private textUsed: number = 0;

    private clipBoxPool: Array<{ wrapper: Container; mask: Graphics }> = [];
    private clipBoxUsed: number = 0;

    private renderQueue: SortableDrawItem[] = [];

    constructor() {
        this.worldContainer.addChild(
            this.floorSprite,
            this.debugOverlay.floorLayer,
            this.shellCasingGraphics,
            this.roomShadowSprite,
            this.topPerimeterContainer,
            this.depthContainer,
            this.debugOverlay.topLayer,
        );
        this.root.addChild(this.worldContainer, this.clipMask);
    }

    private acquireSprite(parent: Container, texture: Texture): Sprite {
        this.meshBatcher.breakBatch();
        let sp = this.spritePool[this.spriteUsed];
        if (!sp) {
            sp = new Sprite(texture);
            this.spritePool.push(sp);
        } else {
            sp.texture = texture;
        }
        sp.visible = true;
        sp.alpha = 1;
        sp.tint = 0xffffff;
        sp.rotation = 0;
        sp.anchor.set(0, 0);
        sp.scale.set(1, 1);
        sp.blendMode = 'normal';
        parent.addChild(sp);
        this.spriteUsed++;
        return sp;
    }

    private acquireGraphics(parent: Container): Graphics {
        this.meshBatcher.breakBatch();
        let g = this.graphicsPool[this.graphicsUsed];
        if (!g) {
            g = new Graphics();
            this.graphicsPool.push(g);
        } else {
            g.clear();
        }
        g.visible = true;
        g.alpha = 1;
        g.position.set(0, 0);
        g.rotation = 0;
        g.scale.set(1, 1);
        g.blendMode = 'normal';
        parent.addChild(g);
        this.graphicsUsed++;
        return g;
    }

    private acquireText(parent: Container, text: string, style: TextStyle, resolution: number): Text {
        this.meshBatcher.breakBatch();
        let t = this.textPool[this.textUsed];
        if (!t) {
            t = new Text({ text, style, resolution });
            this.textPool.push(t);
        } else {
            if (t.style !== style) t.style = style;
            if (t.text !== text) t.text = text;
            if (t.resolution !== resolution) t.resolution = resolution;
        }
        t.visible = true;
        t.alpha = 1;
        t.scale.set(1, 1);
        parent.addChild(t);
        this.textUsed++;
        return t;
    }

    private acquireClipBox(parent: Container, x: number, y: number, w: number, h: number): Container {
        this.meshBatcher.breakBatch();
        let box = this.clipBoxPool[this.clipBoxUsed];
        if (!box) {
            const wrapper = new Container();
            const mask = new Graphics();
            wrapper.addChild(mask);
            wrapper.mask = mask;
            box = { wrapper, mask };
            this.clipBoxPool.push(box);
        } else {
            // Keep child 0 (the mask) and detach previous content
            while (box.wrapper.children.length > 1) {
                box.wrapper.removeChildAt(box.wrapper.children.length - 1);
            }
            box.mask.clear();
        }
        box.mask.rect(x, y, w, h).fill({ color: 0xffffff });
        box.wrapper.visible = true;
        parent.addChild(box.wrapper);
        this.clipBoxUsed++;
        return box.wrapper;
    }

    private tryDrawCustomSpriteGPU(
        textures: PixiTextureCache,
        slot: CustomAssetSlot,
        x: number,
        y: number,
        angle: number,
        baseSize: number,
        isFlashing: boolean,
    ): boolean {
        const img = customAssetStore.getImage(slot);
        const entry = customAssetStore.getEntry(slot);
        if (!img || !entry) return false;

        const scale = entry.scale || 1;
        const drawSize = baseSize * scale;

        this.meshBatcher.pushFlatEllipse(
            this.depthContainer,
            x + 3,
            y + 3,
            drawSize * 0.28,
            drawSize * 0.16,
            0,
            0,
            0,
            0,
            0.3,
        );

        const tex = textures.getCustomImageTexture(img);
        const sp = this.acquireSprite(this.depthContainer, tex);
        sp.anchor.set(0.5, 0.5);
        sp.width = drawSize;
        sp.height = drawSize;
        if (isFlashing) {
            sp.tint = 0xffffff;
            sp.blendMode = 'add';
        }

        if (entry.mode === 'single_rotatable') {
            sp.position.set(x, y - drawSize * 0.35);
            sp.rotation = angle;
        } else {
            sp.position.set(x, y - drawSize * 0.42);
            if (Math.cos(angle) < -0.25) {
                sp.scale.x = -Math.abs(sp.scale.x);
            }
        }
        return true;
    }

    private drawMuzzleFlashGPU(
        textures: PixiTextureCache,
        x: number,
        y: number,
        angle: number,
        weaponId: WeaponId,
        progress: number,
    ): void {
        const p = clamp(progress, 0, 0.9999);
        const fadeOut = clamp(1 - Math.max(0, (p - 0.35) / 0.65), 0, 1);
        if (fadeOut <= 0.01) return;

        const expand = 0.55 + Math.sin(Math.min(1, p * 1.6) * (Math.PI / 2)) * 0.65;
        const cos = Math.cos(angle);
        const sin = Math.sin(angle);
        const perpX = -sin;
        const perpY = cos;

        const isPlaceable =
            weaponId === 'barrel' || weaponId === 'wall' || weaponId === 'mine' || weaponId === 'charge_pack';
        const isThrown = weaponId === 'grenade';

        if (isPlaceable) {
            const g = this.acquireGraphics(this.depthContainer);
            const color = weaponId === 'charge_pack' ? 0x22c55e : weaponId === 'mine' ? 0xef4444 : 0xf8fafc;
            g.ellipse(x, y, 12 + p * 8, 7.5 + p * 5).stroke({
                color,
                width: 2.4 * (1 - p * 0.4),
                alpha: 0.85 * fadeOut,
            });
            return;
        }

        if (isThrown) {
            const handX = x + perpX * 8 + cos * 18;
            const handY = y + (perpY * 8 + sin * 18) * Y_PERSP - 20 * ISO_Z_SCALE;
            const g = this.acquireGraphics(this.depthContainer);
            g.arc(handX, handY, 9 + p * 4, angle - 0.95 + p * 0.45, angle - 0.2 + p * 0.95).stroke({
                color: 0xa3e635,
                width: 2.6 * (1 - p * 0.35),
                alpha: 0.9 * fadeOut,
            });
            return;
        }

        const muzzlePos = getPlayerWeaponMuzzleWorldPos(x, y, angle, weaponId);
        const flashX = muzzlePos.screenX;
        const flashY = muzzlePos.screenY;

        const compositeTex = textures.getSvgEffectTexture('muzzle_pistol', 0);
        const starTex = textures.getSvgEffectTexture('muzzle_pistol', 1);
        const coneTex = textures.getSvgEffectTexture('muzzle_pistol', 2);

        if (weaponId === 'railgun') {
            const g = this.acquireGraphics(this.depthContainer);
            const pal = RAILGUN_RED_WHITE_PALETTE;
            const rOuter = 10 + p * 9;
            g.circle(flashX, flashY, rOuter).fill({ color: pal.outerAuraHex, alpha: 0.28 * fadeOut });
            g.circle(flashX, flashY, rOuter).stroke({
                color: pal.scarletBodyHex,
                width: 2.8 * (1 - p * 0.45),
                alpha: 0.92 * fadeOut,
            });
            g.circle(flashX, flashY, 5.5 + p * 5.5).stroke({
                color: pal.roseSheathHex,
                width: 1.8 * (1 - p * 0.45),
                alpha: 0.9 * fadeOut,
            });
            g.circle(flashX, flashY, 5.2 * (1 - p * 0.45)).fill({ color: pal.coreWhiteHex, alpha: fadeOut });
            return;
        }

        if (compositeTex) {
            const baseScale =
                weaponId === 'shotgun'
                    ? 0.58
                    : weaponId === 'rocket'
                      ? 0.52
                      : weaponId === 'uzi'
                        ? 0.42 * (0.92 + Math.sin(p * Math.PI) * 0.22)
                        : 0.36;
            const s = baseScale * expand;
            const sp = this.acquireSprite(this.depthContainer, compositeTex.texture);
            sp.anchor.set(30.0 / 75.9, 29.85 / 59.95);
            sp.position.set(flashX, flashY);
            sp.rotation = angle;
            sp.scale.set(s, s);
            sp.alpha = fadeOut;

            if ((weaponId === 'uzi' || weaponId === 'shotgun') && starTex) {
                const stSp = this.acquireSprite(this.depthContainer, starTex.texture);
                stSp.anchor.set(0.5, 0.5);
                stSp.position.set(flashX, flashY);
                stSp.rotation = angle + p * 0.45;
                stSp.scale.set(s * 0.85, s * 0.85);
                stSp.alpha = fadeOut;
            }
            if (weaponId === 'shotgun' && coneTex) {
                const cSp = this.acquireSprite(this.depthContainer, coneTex.texture);
                cSp.anchor.set(0.15, 0.5);
                cSp.position.set(flashX + cos * 6, flashY + sin * 6);
                cSp.rotation = angle;
                cSp.scale.set(s * 0.9, s * 0.9);
                cSp.alpha = fadeOut * 0.9;
            }
            return;
        }

        // Vector fallback while muzzle SVGs finish loading
        const g = this.acquireGraphics(this.depthContainer);
        g.circle(flashX, flashY, 10 * expand).fill({ color: 0xfef08a, alpha: 0.85 * fadeOut });
        g.circle(flashX, flashY, 5 * expand).fill({ color: 0xffffff, alpha: fadeOut });
    }

    render(
        params: PixiRenderFrameParams,
        textures: PixiTextureCache,
        floorTexture: Texture | null,
        camX: number,
        camY: number,
        viewX: number,
        viewY: number,
        viewW: number,
        viewH: number,
        useClipMask: boolean,
        textResolution: number,
    ): void {
        const { st, room, worldW, worldH, activeCameraZoom, gameMode, getWeaponName, now } = params;

        this.root.visible = true;
        if (useClipMask) {
            this.clipMask.clear();
            this.clipMask.rect(viewX, viewY, viewW, viewH).fill({ color: 0xffffff });
            this.root.mask = this.clipMask;
            this.clipMask.visible = true;
        } else {
            this.root.mask = null;
            this.clipMask.visible = false;
        }

        const shakeX = st.screenShake > 0.5 ? (Math.random() - 0.5) * st.screenShake : 0;
        const shakeY = st.screenShake > 0.5 ? (Math.random() - 0.5) * st.screenShake : 0;

        this.worldContainer.position.set(
            viewX + (-camX + shakeX) * activeCameraZoom,
            viewY + (-camY + shakeY) * activeCameraZoom,
        );
        this.worldContainer.scale.set(activeCameraZoom, activeCameraZoom);

        const margin = 120;
        const worldViewW = viewW / activeCameraZoom;
        const worldViewH = viewH / activeCameraZoom;
        const visible: WorldVisibleBounds = {
            left: camX - margin,
            right: camX + worldViewW + margin,
            top: camY - margin,
            bottom: camY + worldViewH + margin,
        };

        // 1. Floor RenderTexture Sprite
        if (floorTexture) {
            this.floorSprite.texture = floorTexture;
            this.floorSprite.visible = true;
        } else {
            this.floorSprite.visible = false;
        }

        // 2. Shell casings on floor (below obstacle shadows)
        const scg = this.shellCasingGraphics;
        scg.clear();
        for (let i = 0; i < st.shellCasings.length; i++) {
            const sc = st.shellCasings[i];
            if (sc.x < visible.left || sc.x > visible.right || sc.y < visible.top || sc.y > visible.bottom) {
                continue;
            }
            const ageMs = now - sc.createdAt;
            const fadeAlpha = ageMs > 4000 ? clamp(1 - (ageMs - 4000) / 1000, 0, 1) : 1;
            const cos = Math.cos(sc.angle);
            const sin = Math.sin(sc.angle);
            const drawRotatedRect = (hw: number, hh: number, color: number) => {
                const x1 = sc.x + (-hw * cos - -hh * sin);
                const y1 = sc.y + (-hw * sin + -hh * cos);
                const x2 = sc.x + (hw * cos - -hh * sin);
                const y2 = sc.y + (hw * sin + -hh * cos);
                const x3 = sc.x + (hw * cos - hh * sin);
                const y3 = sc.y + (hw * sin + hh * cos);
                const x4 = sc.x + (-hw * cos - hh * sin);
                const y4 = sc.y + (-hw * sin + hh * cos);
                scg.poly([x1, y1, x2, y2, x3, y3, x4, y4]).fill({ color, alpha: fadeAlpha });
            };
            drawRotatedRect(2.2, 1.1, 0xd97706);
            drawRotatedRect(1.3, 0.6, 0xfde047);
        }

        // 3. Static Room Shadow Pass & Optional Perimeter Walls
        const roomAssets = textures.getOrBuildRoomAssets(room, worldW, worldH);
        if (roomAssets) {
            this.roomShadowSprite.texture = roomAssets.shadowTexture;
            this.roomShadowSprite.visible = true;
            const strips = roomAssets.topPerimeterStrips;
            for (let i = 0; i < strips.length; i++) {
                let sp = this.topPerimeterSprites[i];
                if (!sp) {
                    sp = new Sprite(strips[i].texture);
                    this.topPerimeterSprites.push(sp);
                    this.topPerimeterContainer.addChild(sp);
                } else {
                    sp.texture = strips[i].texture;
                }
                sp.position.set(strips[i].x, strips[i].y);
                sp.visible = true;
            }
            for (let i = strips.length; i < this.topPerimeterSprites.length; i++) {
                this.topPerimeterSprites[i].visible = false;
            }
            this.topPerimeterContainer.visible = strips.length > 0;
        } else {
            this.roomShadowSprite.visible = false;
            this.topPerimeterContainer.visible = false;
        }

        // Reset depth-sorted display pools
        this.depthContainer.removeChildren();
        this.meshBatcher.beginFrame();
        this.spriteUsed = 0;
        this.graphicsUsed = 0;
        this.textUsed = 0;
        this.clipBoxUsed = 0;
        this.renderQueue.length = 0;

        // --- Enqueue Red Pickup Crates ---
        for (let i = 0; i < st.redBoxes.length; i++) {
            const box = st.redBoxes[i];
            if (box.x < visible.left || box.x > visible.right || box.y < visible.top || box.y > visible.bottom) {
                continue;
            }
            this.renderQueue.push({
                sortY: box.y - 10,
                draw: () => {
                    if (this.tryDrawCustomSpriteGPU(textures, 'red_box', box.x, box.y, 0, 48, false)) return;
                    const baked = textures.getEquipmentTexture('red_box');
                    if (!baked) return;
                    const sp = this.acquireSprite(this.depthContainer, baked.texture);
                    sp.position.set(box.x - baked.originX, box.y - baked.originY);
                },
            });
        }

        // --- Enqueue Room Inner Obstacles ---
        if (roomAssets) {
            for (let i = 0; i < roomAssets.obstacles.length; i++) {
                const obs = roomAssets.obstacles[i];
                if (
                    obs.x + obs.w < visible.left ||
                    obs.x > visible.right ||
                    obs.y + obs.h < visible.top ||
                    obs.y > visible.bottom
                ) {
                    continue;
                }
                this.renderQueue.push({
                    sortY: obs.sortY,
                    draw: () => {
                        const sp = this.acquireSprite(this.depthContainer, obs.texture);
                        sp.position.set(obs.drawX, obs.drawY);
                    },
                });
            }
        }

        // --- Enqueue Placed Objects (Mine, Charge Pack, Fake Wall, Barrel) ---
        for (let i = 0; i < st.placedObjects.length; i++) {
            const obj: PlacedObject = st.placedObjects[i];
            if (obj.x < visible.left || obj.x > visible.right || obj.y < visible.top || obj.y > visible.bottom) {
                continue;
            }
            if (obj.kind === 'mine') {
                this.renderQueue.push({
                    sortY: obj.y - 6,
                    draw: () => {
                        if (this.tryDrawCustomSpriteGPU(textures, 'mine', obj.x, obj.y, 0, 48, false)) return;
                        const isTriggered = Boolean(obj.triggeredAt);
                        const blinkInterval = isTriggered ? 55 : 360;
                        const isBrightRed = Math.floor(now / blinkInterval) % 2 === 0;
                        const ledColor = isBrightRed ? '#ef4444' : '#7f1d1d';
                        const showPulse = isTriggered && isBrightRed;

                        if (!showPulse) {
                            const baked = textures.getEquipmentTexture('mine_full', ledColor);
                            if (baked) {
                                const sp = this.acquireSprite(this.depthContainer, baked.texture);
                                sp.position.set(obj.x - baked.originX, obj.y - baked.originY);
                                return;
                            }
                        } else {
                            this.meshBatcher.pushFlatEllipse(
                                this.depthContainer,
                                obj.x - 2.5,
                                obj.y + 3.5,
                                14.5,
                                9.5,
                                -0.14,
                                20 / 255,
                                20 / 255,
                                20 / 255,
                                0.34,
                            );
                            const g = this.acquireGraphics(this.depthContainer);
                            g.ellipse(obj.x, obj.y, 19, 12.5).stroke({ color: 0xef4444, width: 2.4, alpha: 0.9 });

                            const bakedBody = textures.getEquipmentTexture('mine_body', ledColor);
                            if (bakedBody) {
                                const sp = this.acquireSprite(this.depthContainer, bakedBody.texture);
                                sp.position.set(obj.x - bakedBody.originX, obj.y - bakedBody.originY);
                                return;
                            }
                        }

                        // Fallback to direct GPU mesh if texture not ready
                        const model = BBMODEL_CATALOG.mine;
                        if (model.isLoaded && model.cubes.length > 0) {
                            this.meshBatcher.pushSkeletalBBModel(
                                this.depthContainer,
                                model,
                                obj.x,
                                obj.y,
                                -0.14,
                                {},
                                { scaleMultiplier: 1.12, colorOverrides: { Mine_Blinking_Red_LED: ledColor } },
                            );
                        }
                    },
                });
            } else if (obj.kind === 'charge_pack') {
                this.renderQueue.push({
                    sortY: obj.y - 6,
                    draw: () => {
                        if (this.tryDrawCustomSpriteGPU(textures, 'charge_pack', obj.x, obj.y, 0, 48, false)) return;
                        const isBrightGreen = Math.floor(now / 280) % 2 === 0;
                        const ledColor = isBrightGreen ? '#22c55e' : '#14532d';
                        const baked = textures.getEquipmentTexture('charge_pack', ledColor);
                        if (baked) {
                            const sp = this.acquireSprite(this.depthContainer, baked.texture);
                            sp.position.set(obj.x - baked.originX, obj.y - baked.originY);
                        }
                    },
                });
            } else if (obj.kind === 'wall') {
                this.renderQueue.push({
                    sortY: obj.y + obj.h / 2,
                    draw: () => {
                        if (this.tryDrawCustomSpriteGPU(textures, 'wall', obj.x, obj.y, 0, 48, false)) return;
                        const hpRatio = clamp(obj.hp / Math.max(1, obj.maxHp), 0, 1);
                        const meta = SVG_EFFECT_CATALOG.fake_wall_damage;
                        const frameCount = meta?.frames?.length ?? 0;
                        const frameIdx =
                            frameCount > 0
                                ? hpRatio >= 0.995
                                    ? 0
                                    : Math.min(frameCount - 1, 1 + Math.floor((1 - hpRatio) * (frameCount - 1)))
                                : 0;
                        const svgTex =
                            textures.getSvgEffectTexture('fake_wall_damage', frameIdx) ||
                            textures.getSvgEffectTexture('fake_wall_damage', 0);

                        if (svgTex) {
                            const sp = this.acquireSprite(this.depthContainer, svgTex.texture);
                            const sx = 1.078;
                            const sy = 1.085;
                            sp.anchor.set(svgTex.originX / svgTex.width, svgTex.originY / svgTex.height);
                            sp.position.set(obj.x, obj.y + 2.4);
                            sp.scale.set(sx, sy);
                            return;
                        }

                        const fallback = textures.getEquipmentTexture('wall_fallback');
                        if (fallback) {
                            const sp = this.acquireSprite(this.depthContainer, fallback.texture);
                            sp.position.set(obj.x - fallback.originX, obj.y - fallback.originY);
                        }
                    },
                });
            } else if (obj.kind === 'barrel') {
                this.renderQueue.push({
                    sortY: obj.y + 6,
                    draw: () => {
                        if (this.tryDrawCustomSpriteGPU(textures, 'barrel', obj.x, obj.y, 0, 48, false)) return;
                        const baked = textures.getEquipmentTexture('barrel');
                        if (baked) {
                            const sp = this.acquireSprite(this.depthContainer, baked.texture);
                            sp.position.set(obj.x - baked.originX, obj.y - baked.originY);
                        }
                    },
                });
            }
        }

        // --- Enqueue Co-op Revive Effects ---
        if (gameMode === 'COOP_2P' || gameMode === 'COOP_AI') {
            for (let i = 0; i < st.players.length; i++) {
                const player = st.players[i];
                if (
                    !player.isDowned ||
                    player.x < visible.left ||
                    player.x > visible.right ||
                    player.y < visible.top ||
                    player.y > visible.bottom
                ) {
                    continue;
                }
                const reviving = Boolean(findRevivingAlly(player, st.players));
                this.renderQueue.push({
                    sortY: player.y - 0.1,
                    draw: () => {
                        const g = this.acquireGraphics(this.depthContainer);
                        g.circle(player.x, player.y, PLAYER_REVIVE_TUNING.coopDistance)
                            .fill({ color: reviving ? 0x4ade80 : 0xfb923c, alpha: 0.18 })
                            .stroke({
                                color: reviving ? 0x4ade80 : 0xfb923c,
                                width: 2,
                                alpha: reviving ? 0.75 : 0.65,
                            });
                    },
                });
                if (reviving) {
                    this.renderQueue.push({
                        sortY: player.y + 0.1,
                        draw: () => {
                            const g = this.acquireGraphics(this.depthContainer);
                            for (let k = 0; k < 3; k++) {
                                const progress = ((now + k * 400) % 1200) / 1200;
                                const px = player.x + (k - 1) * 13;
                                const py = player.y - 15 - progress * 35;
                                const a = Math.sin(progress * Math.PI) * 0.9;
                                g.moveTo(px - 3, py)
                                    .lineTo(px + 3, py)
                                    .moveTo(px, py - 3)
                                    .lineTo(px, py + 3)
                                    .stroke({ color: 0x86efac, width: 2.5, alpha: a, cap: 'round' });
                            }
                        },
                    });
                }
            }
        }

        // --- Enqueue Dying Corpses (GPU Dynamic Mesh) ---
        for (let i = 0; i < st.corpses.length; i++) {
            const c = st.corpses[i];
            if (c.x < visible.left || c.x > visible.right || c.y < visible.top || c.y > visible.bottom) {
                continue;
            }
            const age = now - c.diedAt;
            const fallProgress = clamp(age / 360, 0, 1);
            const fadeAlpha = age > c.durationMs - 250 ? clamp((c.durationMs - age) / 250, 0, 1) : 1;
            this.renderQueue.push({
                sortY: c.y - 4,
                draw: () => {
                    const plan = buildEnemySkeletalRenderPlan(
                        c.x,
                        c.y,
                        c.angle,
                        0,
                        c.kind,
                        false,
                        fallProgress,
                        0,
                        fadeAlpha,
                    );
                    this.meshBatcher.pushFlatEllipse(
                        this.depthContainer,
                        plan.shadow.x,
                        plan.shadow.y,
                        plan.shadow.rx,
                        plan.shadow.ry,
                        plan.shadow.rotation,
                        45 / 255,
                        32 / 255,
                        18 / 255,
                        plan.shadow.alpha,
                    );
                    this.meshBatcher.pushSkeletalBBModel(
                        this.depthContainer,
                        plan.model,
                        c.x,
                        c.y,
                        c.angle,
                        plan.pose,
                        {
                            alpha: plan.alpha,
                        },
                    );
                },
            });
        }

        // --- Enqueue Zombies & Red Devils (GPU Dynamic Mesh) ---
        const isCelebrating = st.gameOverPendingAt !== null && st.players.every((p) => p.isDowned);
        for (let i = 0; i < st.enemies.length; i++) {
            const en = st.enemies[i];
            if (en.x < visible.left || en.x > visible.right || en.y < visible.top || en.y > visible.bottom) {
                continue;
            }
            const hurtProgress =
                en.hurtUntil && now < en.hurtUntil ? Math.sin(clamp((en.hurtUntil - now) / 220, 0, 1) * Math.PI) : 0;
            const isDevil = en.kind === 'devil';
            const enemySpec = ENEMY_SPECS[en.kind];
            const atkTimestamp = isDevil
                ? Math.max(en.lastFireballTime || 0, en.lastAttackTime || 0)
                : en.lastAttackTime || 0;
            const atkDuration = enemySpec.render.attackDurationMs;
            const attackProgress =
                atkTimestamp > 0 && now - atkTimestamp < atkDuration
                    ? clamp((now - atkTimestamp) / atkDuration, 0, 1)
                    : 0;
            const isFlashing = now < en.hitFlashUntil;

            this.renderQueue.push({
                sortY: en.y,
                draw: () => {
                    if (
                        !this.tryDrawCustomSpriteGPU(
                            textures,
                            en.kind,
                            en.x,
                            en.y,
                            en.angle,
                            isDevil ? 78 : 54,
                            isFlashing,
                        )
                    ) {
                        const plan = buildEnemySkeletalRenderPlan(
                            en.x,
                            en.y,
                            en.angle,
                            en.walkCycle,
                            en.kind,
                            isFlashing,
                            0,
                            hurtProgress,
                            1,
                            attackProgress,
                            isCelebrating,
                        );
                        this.meshBatcher.pushFlatEllipse(
                            this.depthContainer,
                            plan.shadow.x,
                            plan.shadow.y,
                            plan.shadow.rx,
                            plan.shadow.ry,
                            plan.shadow.rotation,
                            45 / 255,
                            32 / 255,
                            18 / 255,
                            plan.shadow.alpha,
                        );
                        this.meshBatcher.pushSkeletalBBModel(
                            this.depthContainer,
                            plan.model,
                            en.x,
                            en.y,
                            en.angle,
                            plan.pose,
                            { isFlashing: plan.isFlashing },
                        );
                    }

                    if (en.kind === 'devil' || en.hp < en.maxHp) {
                        const bw = enemySpec.render.hpBarWidth;
                        const topY = en.y - enemySpec.render.hpBarTopOffset;
                        this.meshBatcher.pushFlatRect(
                            this.depthContainer,
                            en.x - bw / 2,
                            topY,
                            bw,
                            4.5,
                            24 / 255,
                            24 / 255,
                            27 / 255,
                            1,
                        );
                        const fillW = (bw - 2) * clamp(en.hp / en.maxHp, 0, 1);
                        if (fillW > 0) {
                            this.meshBatcher.pushFlatRect(
                                this.depthContainer,
                                en.x - bw / 2 + 1,
                                topY + 1,
                                fillW,
                                2.5,
                                220 / 255,
                                38 / 255,
                                38 / 255,
                                1,
                            );
                        }
                    }
                },
            });
        }

        // --- Enqueue Players (GPU Dynamic Mesh + Crisp World HUD Label) ---
        for (let i = 0; i < st.players.length; i++) {
            const p: PlayerEntity = st.players[i];
            const charSpec = CHARACTERS.find((c) => c.id === p.characterId) || CHARACTERS[0];
            const isMoving = Math.hypot(p.vx, p.vy) > 0.35;
            const downedProgress = p.isDowned ? (p.downedAt ? clamp((now - p.downedAt) / 360, 0, 1) : 1) : 0;
            const hurtProgress =
                !p.isDowned && p.hurtUntil && now < p.hurtUntil
                    ? Math.sin(clamp((p.hurtUntil - now) / 240, 0, 1) * Math.PI)
                    : 0;
            const hasMuzzleFlash = now < p.muzzleFlashUntil;
            const totalMuzzleSpan = Math.max(1, p.muzzleFlashUntil - p.lastShotTime);
            const muzzleFlashProgress = hasMuzzleFlash ? clamp((now - p.lastShotTime) / totalMuzzleSpan, 0, 1) : 0;
            const reloadCycleMs =
                p.currentWeapon === 'rocket'
                    ? 760
                    : p.currentWeapon === 'railgun'
                      ? 620
                      : p.currentWeapon === 'shotgun'
                        ? 520
                        : p.currentWeapon === 'uzi'
                          ? 120
                          : 240;
            const weaponReloadProgress = p.lastShotTime > 0 ? clamp((now - p.lastShotTime) / reloadCycleMs, 0, 1) : 1;

            this.renderQueue.push({
                sortY: p.y,
                draw: () => {
                    if (
                        !p.isDowned &&
                        this.tryDrawCustomSpriteGPU(textures, charSpec.id, p.x, p.y, p.angle, 56, false)
                    ) {
                        return;
                    }
                    const plan = buildHumanSkeletalRenderPlan(
                        p.x,
                        p.y,
                        p.angle,
                        p.walkCycle,
                        isMoving,
                        p.isDowned,
                        hasMuzzleFlash,
                        p.currentWeapon,
                        charSpec.id,
                        downedProgress,
                        hurtProgress,
                        muzzleFlashProgress,
                        weaponReloadProgress,
                    );

                    this.meshBatcher.pushFlatEllipse(
                        this.depthContainer,
                        plan.shadow.x,
                        plan.shadow.y,
                        plan.shadow.rx,
                        plan.shadow.ry,
                        plan.shadow.rotation,
                        45 / 255,
                        32 / 255,
                        18 / 255,
                        plan.shadow.alpha,
                    );

                    if (!p.isDowned && hasMuzzleFlash && plan.isFacingNorth) {
                        this.drawMuzzleFlashGPU(textures, p.x, p.y, p.angle, p.currentWeapon, muzzleFlashProgress);
                    }

                    this.meshBatcher.pushSkeletalBBModel(
                        this.depthContainer,
                        plan.model,
                        p.x,
                        p.y,
                        p.angle,
                        plan.pose,
                        {
                            attachedWeaponModel: plan.attachedWeaponModel,
                        },
                    );

                    if (!p.isDowned && hasMuzzleFlash && !plan.isFacingNorth) {
                        this.drawMuzzleFlashGPU(textures, p.x, p.y, p.angle, p.currentWeapon, muzzleFlashProgress);
                    }
                },
            });

            // Floating player weapon label & HP bar above all walls/beams
            this.renderQueue.push({
                sortY: p.y + 2000,
                draw: () => {
                    const wSpec = WEAPON_MAP[p.currentWeapon];
                    const ammoStr =
                        wSpec.baseMaxAmmo === -1 || st.sandboxAllUnlocked ? '' : ` (${p.ammo[p.currentWeapon]})`;
                    const weaponName = getWeaponName(p.currentWeapon);
                    const titleText =
                        st.players.length > 1 ? `${p.label}: ${weaponName}${ammoStr}` : `${weaponName}${ammoStr}`;

                    const labelY = p.y - 50;
                    const txt = this.acquireText(this.depthContainer, titleText, PLAYER_LABEL_STYLE, textResolution);
                    txt.anchor.set(0.5, 1);
                    txt.position.set(p.x, labelY + 2);

                    const barW = 40;
                    const barH = 7;
                    const barX = Math.round(p.x - barW / 2);
                    const barY = Math.round(labelY + 4.5);
                    const g = this.acquireGraphics(this.depthContainer);
                    g.rect(barX, barY, barW, barH).fill({ color: 0x18181b }).stroke({ color: 0x000000, width: 1.1 });
                    const fillW = Math.max(0, (barW - 2) * clamp(p.hp / p.maxHp, 0, 1));
                    if (fillW > 0) {
                        g.rect(barX + 1, barY + 1, fillW, barH - 2).fill({
                            color: p.hp > 35 ? 0x16ef16 : 0xef4444,
                        });
                    }
                },
            });
        }

        // --- Enqueue Bottom Perimeter Walls ---
        if (roomAssets?.bottomPerimeterTexture) {
            const bottomTex = roomAssets.bottomPerimeterTexture;
            this.renderQueue.push({
                sortY: worldH - 0.5,
                draw: () => {
                    const sp = this.acquireSprite(this.depthContainer, bottomTex);
                    sp.position.set(0, worldH - 96);
                },
            });
        }

        // --- Enqueue Depth-Split Beams & Bullet Trails ---
        // Split railgun beams only at nearby tall structures so unobstructed vertical/diagonal shots
        // stay seamless while still occluding accurately behind adjacent walls.
        const beamOccluders = st.beams.length > 0 ? collectRoomBeamOccluders(room, st.placedObjects) : [];
        for (let i = 0; i < st.beams.length; i++) {
            const bm = st.beams[i];
            const segments =
                bm.depthStartY !== undefined && bm.depthEndY !== undefined
                    ? splitBeamByDepth(
                          bm.depthStartY,
                          bm.depthEndY,
                          collectRelevantBeamOccluderDepths(bm.x1, bm.x2, bm.depthStartY, bm.depthEndY, beamOccluders),
                      )
                    : [{ start: 0, end: 1, sortY: bm.sortY ?? Math.max(bm.y1, bm.y2) }];
            for (let sIdx = 0; sIdx < segments.length; sIdx++) {
                const segment = segments[sIdx];
                const x1 = bm.x1 + (bm.x2 - bm.x1) * segment.start;
                const y1 = bm.y1 + (bm.y2 - bm.y1) * segment.start;
                const x2 = bm.x1 + (bm.x2 - bm.x1) * segment.end;
                const y2 = bm.y1 + (bm.y2 - bm.y1) * segment.end;
                this.renderQueue.push({
                    sortY: segment.sortY,
                    draw: () => {
                        const p = (now - bm.createdAt) / bm.durationMs;
                        const alpha = clamp(1 - p, 0, 1);
                        if (alpha <= 0.01) return;
                        const g = this.acquireGraphics(this.depthContainer);
                        if (bm.isBulletTrail) {
                            g.moveTo(x1, y1)
                                .lineTo(x2, y2)
                                .stroke({ color: 0xffffff, width: bm.width ?? 1.8, alpha: 0.95 * alpha });
                        } else {
                            drawRailgunBeamSegmentPixi(g, bm, segment.start, segment.end, p);
                        }
                    },
                });
            }
        }

        // --- Enqueue Smoke Puffs ---
        for (let i = 0; i < st.wallSmokePuffs.length; i++) {
            const spf = st.wallSmokePuffs[i];
            const smokeSortY = spf.sortY ?? spf.y + 0.5;
            this.renderQueue.push({
                sortY: smokeSortY,
                draw: () => {
                    const p = clamp((now - spf.createdAt) / spf.durationMs, 0, 1);
                    const curR = spf.startRadius + (spf.endRadius - spf.startRadius) * p;
                    const drawY = spf.y - spf.z * ISO_Z_SCALE;

                    const effectId: SvgEffectId =
                        spf.effectId === 'fake_wall_smoke' ? 'fake_wall_smoke' : 'rocket_smoke';
                    const meta = SVG_EFFECT_CATALOG[effectId];
                    const frameCount = meta?.frames?.length ?? 0;
                    const frameIdx =
                        frameCount > 0 ? Math.min(frameCount - 1, Math.floor(clamp(p, 0, 0.9999) * frameCount)) : 0;
                    const svgTex = textures.getSvgEffectTexture(effectId, frameIdx);

                    if (svgTex) {
                        const spr = this.acquireSprite(this.depthContainer, svgTex.texture);
                        spr.anchor.set(svgTex.originX / svgTex.width, svgTex.originY / svgTex.height);
                        spr.position.set(spf.x, drawY);
                        if (effectId === 'fake_wall_smoke') {
                            spr.scale.set(0.8, 0.8);
                        } else {
                            const s = (curR * 1.45) / Math.max(1, svgTex.width * 0.5);
                            spr.scale.set(s, s);
                        }
                        return;
                    }

                    const g = this.acquireGraphics(this.depthContainer);
                    g.circle(spf.x, drawY, curR)
                        .fill({ color: parseHexNumber(spf.shade, 0xa8a29e), alpha: (1 - p) * 0.72 })
                        .stroke({ color: 0x57534e, width: 1, alpha: (1 - p) * 0.45 });
                },
            });
        }

        // --- Enqueue Airborne 3D Particles (batched in GPU Mesh) ---
        for (let i = 0; i < st.particles3D.length; i++) {
            const pt = st.particles3D[i];
            this.renderQueue.push({
                sortY: pt.y,
                draw: () => {
                    this.meshBatcher.pushFlatRect(this.depthContainer, pt.x - 1, pt.y - 1, 2.5, 2.5, 0, 0, 0, 0.22);
                    const [r, g, b] = parseHexRgbNormalized(pt.color);
                    this.meshBatcher.pushFlatRect(
                        this.depthContainer,
                        pt.x - pt.size / 2,
                        pt.y - pt.z * ISO_Z_SCALE - pt.size / 2,
                        pt.size,
                        pt.size,
                        r,
                        g,
                        b,
                        1,
                    );
                },
            });
        }

        // --- Enqueue Projectiles (Rockets, Grenades, Devil Fireballs) ---
        for (let i = 0; i < st.bullets.length; i++) {
            const b = st.bullets[i];
            this.renderQueue.push({
                sortY: b.sortY ?? b.y,
                draw: () => {
                    this.meshBatcher.pushFlatEllipse(
                        this.depthContainer,
                        b.x,
                        b.y,
                        b.radius * 0.9,
                        b.radius * 0.5,
                        0,
                        0,
                        0,
                        0,
                        0.24,
                    );
                    const airY = b.y - b.z * ISO_Z_SCALE;

                    if (b.ownerId === 'DEVIL') {
                        const g = this.acquireGraphics(this.depthContainer);
                        g.circle(b.x, airY, b.radius * 1.65).fill({ color: 0xf59e0b, alpha: 0.45 });
                        g.circle(b.x, airY, b.radius * 1.15)
                            .fill({ color: 0xfde047 })
                            .stroke({ color: 0xea580c, width: 2.2 });
                    } else if (b.weaponId === 'grenade') {
                        const model = BBMODEL_CATALOG.grenade;
                        if (model.isLoaded && model.cubes.length > 0) {
                            this.meshBatcher.pushSkeletalBBModel(
                                this.depthContainer,
                                model,
                                b.x,
                                airY,
                                now * 0.008,
                                {},
                                { scaleMultiplier: 0.85 },
                            );
                        } else {
                            this.meshBatcher.pushFlatEllipse(
                                this.depthContainer,
                                b.x,
                                airY,
                                b.radius,
                                b.radius,
                                0,
                                0.3,
                                0.45,
                                0.25,
                                1,
                            );
                        }
                    } else if (b.weaponId === 'rocket') {
                        const flyAng = Math.atan2(b.vy, b.vx);
                        const smokeTex = textures.getSvgEffectTexture('rocket_smoke', 0);
                        if (smokeTex) {
                            const cos = Math.cos(flyAng);
                            const sin = Math.sin(flyAng);
                            const spr = this.acquireSprite(this.depthContainer, smokeTex.texture);
                            spr.anchor.set(smokeTex.originX / smokeTex.width, smokeTex.originY / smokeTex.height);
                            spr.position.set(b.x - cos * 16, airY - sin * 16);
                            const s = 14 / Math.max(1, smokeTex.width * 0.5);
                            spr.scale.set(s, s);
                            spr.alpha = 0.9;
                        }
                        const g = this.acquireGraphics(this.depthContainer);
                        g.position.set(b.x, airY);
                        g.rotation = flyAng;
                        g.poly([-4, -3.5, -13, 0, -4, 3.5]).fill({ color: 0xf97316 });
                        g.circle(-5, 0, 2.6).fill({ color: 0xfef08a });
                        g.rect(-5, -2.6, 7, 5.2).fill({ color: 0x3f3f46 }).stroke({ color: 0x09090b, width: 1.6 });
                        g.poly([2, -3.2, 8.5, 0, 2, 3.2])
                            .fill({ color: 0xdc2626 })
                            .stroke({ color: 0x09090b, width: 1.6 });
                    } else {
                        this.meshBatcher.pushFlatEllipse(
                            this.depthContainer,
                            b.x,
                            airY,
                            b.radius,
                            b.radius,
                            0,
                            24 / 255,
                            24 / 255,
                            27 / 255,
                            1,
                        );
                    }
                },
            });
        }

        // --- Enqueue Explosions (with optional `occludeBelowY` scissor clip) ---
        for (let i = 0; i < st.explosions.length; i++) {
            const ex = st.explosions[i];
            const p = (now - ex.createdAt) / ex.durationMs;
            if (p < 0 || p >= 1) continue;

            this.renderQueue.push({
                sortY: ex.sortY ?? ex.y + 0.5,
                draw: () => {
                    const effectId: SvgEffectId = ex.isMidAir ? 'explosion_midair' : 'explosion';
                    const meta = SVG_EFFECT_CATALOG[effectId] || SVG_EFFECT_CATALOG.explosion;
                    const frames = meta.frames;
                    const clampedP = clamp(p, 0, 0.9999);
                    const frameIdx =
                        frames.length > 0 ? Math.min(frames.length - 1, Math.floor(clampedP * frames.length)) : 0;
                    const spec = frames[frameIdx];
                    const stopOpacity = spec?.stopOpacity ?? Math.max(0, 1 - clampedP);
                    if (stopOpacity <= 0.001) return;

                    const baseRadius = meta.baseRadius ?? DEFAULT_BASE_EXPLOSION_RADIUS;
                    const radiusScale = ex.maxRadius / baseRadius;
                    const screenY = ex.y - (ex.z ?? 0) * ISO_Z_SCALE;

                    const parent: Container =
                        ex.occludeBelowY !== undefined
                            ? this.acquireClipBox(
                                  this.depthContainer,
                                  visible.left - 300,
                                  visible.top - 300,
                                  visible.right - visible.left + 600,
                                  Math.max(0, ex.occludeBelowY - (visible.top - 300)),
                              )
                            : this.depthContainer;

                    const svgTex = textures.getSvgEffectTexture(effectId, frameIdx);
                    if (svgTex) {
                        const sp = this.acquireSprite(parent, svgTex.texture);
                        sp.anchor.set(svgTex.originX / svgTex.width, svgTex.originY / svgTex.height);
                        sp.position.set(ex.x, screenY);
                        sp.scale.set(radiusScale, radiusScale);
                    } else {
                        const g = this.acquireGraphics(parent);
                        const r = ex.maxRadius * (0.26 + clampedP * 0.86);
                        g.circle(ex.x, screenY, r).fill({ color: 0xfef08a, alpha: stopOpacity * 0.85 });
                        g.circle(ex.x, screenY, r * 0.72).fill({ color: 0xffffff, alpha: stopOpacity });
                    }
                },
            });
        }

        // Sort back-to-front by sortY and execute
        this.renderQueue.sort((a, b) => a.sortY - b.sortY);
        for (let i = 0; i < this.renderQueue.length; i++) {
            this.renderQueue[i].draw();
        }
        this.meshBatcher.endFrame();

        // Hide unused pooled nodes
        for (let i = this.spriteUsed; i < this.spritePool.length; i++) {
            this.spritePool[i].visible = false;
        }
        for (let i = this.graphicsUsed; i < this.graphicsPool.length; i++) {
            this.graphicsPool[i].visible = false;
        }
        for (let i = this.textUsed; i < this.textPool.length; i++) {
            this.textPool[i].visible = false;
        }
        for (let i = this.clipBoxUsed; i < this.clipBoxPool.length; i++) {
            this.clipBoxPool[i].wrapper.visible = false;
        }

        // 4. Optional Debug Pathfinding Overlay
        this.debugOverlay.render(st, visible, textResolution);
    }

    hide(): void {
        this.root.visible = false;
    }

    destroy(): void {
        this.meshBatcher.destroy();
        this.debugOverlay.destroy();
        for (const sp of this.spritePool) sp.destroy();
        for (const g of this.graphicsPool) g.destroy();
        for (const t of this.textPool) t.destroy();
        for (const box of this.clipBoxPool) {
            box.mask.destroy();
            box.wrapper.destroy({ children: false });
        }
        this.spritePool = [];
        this.graphicsPool = [];
        this.textPool = [];
        this.clipBoxPool = [];
        this.floorSprite.destroy();
        this.shellCasingGraphics.destroy();
        this.roomShadowSprite.destroy();
        for (const sp of this.topPerimeterSprites) {
            sp.destroy();
        }
        this.topPerimeterSprites = [];
        this.topPerimeterContainer.destroy({ children: false });
        this.clipMask.destroy();
        this.depthContainer.destroy({ children: false });
        this.worldContainer.destroy({ children: false });
        this.root.destroy({ children: false });
    }
}

/**
 * High-resolution PixiJS v8 (WebGPU preferred, WebGL2 automatic fallback) battle renderer.
 * Maintains the classic 1080×680 logical FOV while rendering natively at up to 4K resolution.
 */
export class PixiBattleRenderer {
    readonly canvas: HTMLCanvasElement;
    readonly backendName: 'WebGPU' | 'WebGL2';
    private renderer: Renderer<HTMLCanvasElement>;
    private stage = new Container();
    private primaryViewport = new PixiViewportRig();
    private secondaryViewport = new PixiViewportRig();
    private screenHud = new PixiScreenHudOverlay();
    private textures: PixiTextureCache;
    private floorLayer = new PixiFloorLayer();
    private activeResolution: number;
    private destroyed: boolean = false;

    private constructor(
        canvas: HTMLCanvasElement,
        renderer: Renderer<HTMLCanvasElement>,
        initialRes: ComputedRenderResolution,
    ) {
        this.canvas = canvas;
        this.renderer = renderer;
        this.backendName = renderer.type === RendererType.WEBGPU ? 'WebGPU' : 'WebGL2';
        this.activeResolution = initialRes.resolution;
        this.textures = new PixiTextureCache(initialRes.bakeScale);

        this.secondaryViewport.hide();
        this.stage.addChild(this.primaryViewport.root, this.secondaryViewport.root, this.screenHud.container);
    }

    static async create(canvas: HTMLCanvasElement, initialRes: ComputedRenderResolution): Promise<PixiBattleRenderer> {
        const renderer = await autoDetectRenderer({
            canvas,
            width: CANVAS_WIDTH,
            height: CANVAS_HEIGHT,
            resolution: initialRes.resolution,
            autoDensity: false,
            antialias: true,
            preference: ['webgpu', 'webgl'],
            powerPreference: 'high-performance',
            backgroundColor: 0x09090b,
            clearBeforeRender: true,
        });

        return new PixiBattleRenderer(canvas, renderer, initialRes);
    }

    setResolution(nextRes: ComputedRenderResolution): void {
        if (this.destroyed) return;
        if (
            Math.abs(this.activeResolution - nextRes.resolution) < 0.01 &&
            this.textures.getBakeScale() === nextRes.bakeScale
        ) {
            return;
        }
        this.activeResolution = nextRes.resolution;
        this.renderer.resize(CANVAS_WIDTH, CANVAS_HEIGHT, nextRes.resolution);
        this.textures.setBakeScale(nextRes.bakeScale);
    }

    isDestroyed(): boolean {
        return this.destroyed;
    }

    hasWarmRoom(room: RoomSpec, worldW: number, worldH: number, targetBakeScale: number): boolean {
        if (this.destroyed) return false;
        return (
            this.textures.hasRoomAssets(room, worldW, worldH, targetBakeScale) &&
            this.floorLayer.hasBaseForRoom(room, worldW, worldH, targetBakeScale)
        );
    }

    /**
     * Pre-bakes and uploads the room's full-resolution floor RenderTexture, obstacle shadows,
     * perimeter strips, individual obstacles, and shared tactical sprites into GPU VRAM.
     */
    warmUpRoom(
        room: RoomSpec,
        worldW: number,
        worldH: number,
        bounds: RoomBounds,
        resolution: ComputedRenderResolution,
    ): void {
        if (this.destroyed) return;
        this.setResolution(resolution);
        this.floorLayer.initRoom(room, worldW, worldH, bounds, this.textures.getBakeScale());
        this.floorLayer.flush(this.renderer, this.textures);
        this.textures.getOrBuildRoomAssets(room, worldW, worldH);
        this.textures.warmUpCommonSprites();
    }

    initRoomFloor(room: RoomSpec, worldW: number, worldH: number, bounds: RoomBounds): void {
        if (this.destroyed) return;
        this.floorLayer.initRoom(room, worldW, worldH, bounds, this.textures.getBakeScale());
    }

    enqueueFloorDecal(event: FloorDecalStampEvent): void {
        if (this.destroyed) return;
        this.floorLayer.enqueueDecal(event);
    }

    renderFrame(params: PixiRenderFrameParams): void {
        if (this.destroyed) return;

        const { st, gameMode, isSplitSwapped, deathmatchFragsGoal, getCharacterName, now } = params;
        const floorTex = this.floorLayer.flush(this.renderer, this.textures);
        const textResolution = Math.max(2, Math.min(4, Math.ceil(this.activeResolution)));

        if (gameMode === 'DEATHMATCH_2P') {
            const splitW = Math.floor(CANVAS_WIDTH / 2);
            const leftCam = isSplitSwapped ? st.camP2 : st.camP1;
            const rightCam = isSplitSwapped ? st.camP1 : st.camP2;

            this.primaryViewport.render(
                params,
                this.textures,
                floorTex,
                leftCam.x,
                leftCam.y,
                0,
                0,
                splitW,
                CANVAS_HEIGHT,
                true,
                textResolution,
            );
            this.secondaryViewport.render(
                params,
                this.textures,
                floorTex,
                rightCam.x,
                rightCam.y,
                splitW,
                0,
                CANVAS_WIDTH - splitW,
                CANVAS_HEIGHT,
                true,
                textResolution,
            );
        } else {
            this.primaryViewport.render(
                params,
                this.textures,
                floorTex,
                st.camShared.x,
                st.camShared.y,
                0,
                0,
                CANVAS_WIDTH,
                CANVAS_HEIGHT,
                false,
                textResolution,
            );
            this.secondaryViewport.hide();
        }

        this.screenHud.render({
            st,
            gameMode,
            isSplitSwapped,
            deathmatchFragsGoal,
            getCharacterName,
            now,
            textResolution,
        });

        this.renderer.render(this.stage);
    }

    destroy(): void {
        if (this.destroyed) return;
        this.destroyed = true;
        this.primaryViewport.destroy();
        this.secondaryViewport.destroy();
        this.screenHud.destroy();
        this.floorLayer.destroy();
        this.textures.destroy();
        this.stage.destroy({ children: false });
        this.renderer.destroy(false);
    }
}
