import { Container, Graphics, Text, TextStyle } from 'pixi.js';
import { CANVAS_HEIGHT, CANVAS_WIDTH } from '@/data/gameCatalog';
import type { BattleEngineState } from '@/engine/battleTypes';
import type { WorldVisibleBounds } from '@/engine/rendering/worldRenderQueue';
import type { CharacterId, GameMode, PlayerEntity } from '@/types/game';
import { clamp } from '@/utils/battleGeometry';

const SPLIT_HEADER_STYLE = new TextStyle({
    fontFamily: '"JetBrains Mono", "Noto Sans TC", monospace',
    fontSize: 13,
    fontWeight: '700',
    fill: 0xffffff,
});

const COMBO_SHADOW_STYLE = new TextStyle({
    fontFamily: '"Outfit", monospace',
    fontSize: 28,
    fontWeight: '900',
    fill: 0x18181b,
});

const COMBO_MAIN_STYLE = new TextStyle({
    fontFamily: '"Outfit", monospace',
    fontSize: 28,
    fontWeight: '900',
    fill: 0xdc2626,
});

const WAVE_OUTER_STYLE = new TextStyle({
    fontFamily: '"Outfit", "JetBrains Mono", sans-serif',
    fontSize: 64,
    fontWeight: '900',
    fill: 0xdc2626,
    stroke: { color: 0x09090b, width: 8, join: 'round' },
});

const WAVE_INNER_STYLE = new TextStyle({
    fontFamily: '"Outfit", "JetBrains Mono", sans-serif',
    fontSize: 64,
    fontWeight: '900',
    fill: 0xdc2626,
    stroke: { color: 0xffffff, width: 2, join: 'round' },
});

const DEBUG_AI_STYLE = new TextStyle({
    fontFamily: '"JetBrains Mono", monospace',
    fontSize: 9.5,
    fontWeight: '700',
    fill: 0xe879f9,
});

const bannerStyleCache = new Map<number, TextStyle>();
function getBannerStyle(color: number): TextStyle {
    let style = bannerStyleCache.get(color);
    if (!style) {
        style = new TextStyle({
            fontFamily: '"JetBrains Mono", "Noto Sans TC", sans-serif',
            fontSize: 13,
            fontWeight: '700',
            fill: color,
        });
        bannerStyleCache.set(color, style);
    }
    return style;
}

const debugTagStyleCache = new Map<number, TextStyle>();
function getDebugTagStyle(color: number): TextStyle {
    let style = debugTagStyleCache.get(color);
    if (!style) {
        style = new TextStyle({
            fontFamily: '"JetBrains Mono", monospace',
            fontSize: 8,
            fontWeight: '700',
            fill: color,
        });
        debugTagStyleCache.set(color, style);
    }
    return style;
}

function parseHexColor(hex: string, fallback: number = 0xffffff): number {
    if (!hex) return fallback;
    const clean = hex.startsWith('#') ? hex.slice(1) : hex;
    const n = Number.parseInt(clean, 16);
    return Number.isFinite(n) ? n : fallback;
}

class PooledTextManager {
    private pool: Text[] = [];
    private used: number = 0;

    beginFrame(): void {
        this.used = 0;
    }

    acquire(parent: Container, text: string, style: TextStyle, resolution: number): Text {
        let node = this.pool[this.used];
        if (!node) {
            node = new Text({ text, style, resolution });
            this.pool.push(node);
        } else {
            if (node.style !== style) {
                node.style = style;
            }
            if (node.text !== text) {
                node.text = text;
            }
            if (node.resolution !== resolution) {
                node.resolution = resolution;
            }
        }
        node.visible = true;
        node.alpha = 1;
        node.scale.set(1, 1);
        parent.addChild(node);
        this.used++;
        return node;
    }

    hideUnused(): void {
        for (let i = this.used; i < this.pool.length; i++) {
            this.pool[i].visible = false;
        }
    }

    destroy(): void {
        for (const node of this.pool) {
            node.destroy();
        }
        this.pool = [];
        this.used = 0;
    }
}

export interface ScreenHudParams {
    st: BattleEngineState;
    gameMode: GameMode;
    isSplitSwapped: boolean;
    deathmatchFragsGoal: number;
    getCharacterName: (characterId: CharacterId) => string;
    now: number;
    textResolution: number;
}

/**
 * Renders screen-space battle HUD overlays (Combo, Wave announcement, stacked notifications,
 * split-screen divider & headers) in PixiJS at native 2K/4K resolution.
 */
export class PixiScreenHudOverlay {
    readonly container = new Container();
    private graphics = new Graphics();
    private textLayer = new Container();
    private texts = new PooledTextManager();

    constructor() {
        this.container.addChild(this.graphics, this.textLayer);
    }

    render(params: ScreenHudParams): void {
        const { st, gameMode, isSplitSwapped, deathmatchFragsGoal, getCharacterName, now, textResolution } = params;
        const g = this.graphics;
        g.clear();
        this.textLayer.removeChildren();
        this.texts.beginFrame();

        // 1. Split-screen divider bar and frag headers (DEATHMATCH_2P)
        if (gameMode === 'DEATHMATCH_2P') {
            const splitW = Math.floor(CANVAS_WIDTH / 2);
            const leftPlayer = isSplitSwapped ? st.players[1] : st.players[0];
            const rightPlayer = isSplitSwapped ? st.players[0] : st.players[1];

            g.rect(splitW - 3, 0, 6, CANVAS_HEIGHT).fill({ color: 0x09090b });
            g.moveTo(splitW, 0).lineTo(splitW, CANVAS_HEIGHT).stroke({ color: 0xdc2626, width: 1.5 });

            const drawSplitHeader = (pl: PlayerEntity | undefined, centerX: number, accentHex: number) => {
                if (!pl) return;
                const charName = getCharacterName(pl.characterId).toUpperCase();
                g.rect(centerX - 135, 12, 270, 30)
                    .fill({ color: 0x0c0a09, alpha: 0.84 })
                    .stroke({ color: accentHex, width: 1.6 });

                const label = this.texts.acquire(
                    this.textLayer,
                    `${pl.id} (${charName}) · FRAGS: ${pl.frags} / ${deathmatchFragsGoal}`,
                    SPLIT_HEADER_STYLE,
                    textResolution,
                );
                label.anchor.set(0.5, 0.5);
                label.position.set(centerX, 27);
            };

            drawSplitHeader(leftPlayer, splitW * 0.5, leftPlayer?.id === 'P1' ? 0xef4444 : 0x38bdf8);
            drawSplitHeader(rightPlayer, splitW * 1.5, rightPlayer?.id === 'P1' ? 0xef4444 : 0x38bdf8);
        }

        // 2. Top-center Boxhead Red Combo Multiplier
        if (st.combo > 0) {
            const comboRatio = clamp((st.comboExpiresAt - now) / 3800, 0, 1);
            const cx = CANVAS_WIDTH / 2;
            const cy = 42;

            const shadowTxt = this.texts.acquire(this.textLayer, `${st.combo}x`, COMBO_SHADOW_STYLE, textResolution);
            shadowTxt.anchor.set(0.5, 1);
            shadowTxt.position.set(cx + 2, cy + 4);

            const mainTxt = this.texts.acquire(this.textLayer, `${st.combo}x`, COMBO_MAIN_STYLE, textResolution);
            mainTxt.anchor.set(0.5, 1);
            mainTxt.position.set(cx, cy + 2);

            g.rect(cx - 75, cy + 8, 150, 7).fill({ color: 0x18181b, alpha: 0.75 });
            if (comboRatio > 0) {
                g.rect(cx - 73, cy + 9.5, 146 * comboRatio, 4).fill({ color: 0xdc2626 });
            }
        }

        // 3. Center-screen Wave Announcement ("WAVE 1", "WAVE 2", ...)
        if (st.waveBanner && now - st.waveBanner.createdAt < st.waveBanner.durationMs) {
            const elapsed = now - st.waveBanner.createdAt;
            const progress = elapsed / st.waveBanner.durationMs;
            const alpha = clamp(progress < 0.15 ? progress / 0.15 : progress > 0.72 ? (1 - progress) / 0.28 : 1, 0, 1);
            const scale = progress < 0.15 ? 0.85 + (progress / 0.15) * 0.15 : 1;

            const outerWave = this.texts.acquire(this.textLayer, st.waveBanner.text, WAVE_OUTER_STYLE, textResolution);
            outerWave.anchor.set(0.5, 0.5);
            outerWave.position.set(CANVAS_WIDTH / 2, CANVAS_HEIGHT / 2);
            outerWave.scale.set(scale, scale);
            outerWave.alpha = alpha;

            const innerWave = this.texts.acquire(this.textLayer, st.waveBanner.text, WAVE_INNER_STYLE, textResolution);
            innerWave.anchor.set(0.5, 0.5);
            innerWave.position.set(CANVAS_WIDTH / 2, CANVAS_HEIGHT / 2);
            innerWave.scale.set(scale, scale);
            innerWave.alpha = alpha;
        }

        // 4. Bottom Stacked Notification Feed (up to 3 entries)
        if (st.banners.length > 0) {
            const fadeWindowMs = 380;
            const rowHeight = 28;
            const baseBottomY = CANVAS_HEIGHT - 22;
            const bottomToTop = [...st.banners].reverse();

            for (let slotIdx = 0; slotIdx < bottomToTop.length; slotIdx++) {
                const bn = bottomToTop[slotIdx];
                const elapsed = now - bn.createdAt;
                const remaining = bn.durationMs - elapsed;
                const isFadingOut = remaining < fadeWindowMs || slotIdx >= 3;
                const fadeProgress = isFadingOut ? clamp(1 - remaining / fadeWindowMs, 0, 1) : 0;
                const alpha = clamp(1 - fadeProgress, 0, 1);
                if (alpha <= 0.01) continue;

                const entrySlideY = elapsed < 120 ? (1 - elapsed / 120) * 10 : 0;
                const upwardFadeDriftY = fadeProgress * 18;
                const drawY = baseBottomY - Math.min(slotIdx, 3) * rowHeight + entrySlideY - upwardFadeDriftY;

                const textColor = parseHexColor(bn.color, 0xffffff);
                const txt = this.texts.acquire(this.textLayer, bn.text, getBannerStyle(textColor), textResolution);
                txt.anchor.set(0.5, 0.5);
                txt.position.set(CANVAS_WIDTH / 2, drawY + 0.5);
                txt.alpha = alpha;

                const boxW = Math.max(200, txt.width + 28);
                const boxH = 24;
                const strokeColor = bn.color === '#ffffff' ? 0xdc2626 : parseHexColor(bn.color, 0xdc2626);
                g.rect(CANVAS_WIDTH / 2 - boxW / 2, drawY - boxH / 2, boxW, boxH)
                    .fill({ color: 0x0c0a09, alpha: 0.86 * alpha })
                    .stroke({ color: strokeColor, width: 1.5, alpha });
            }
        }

        this.texts.hideUnused();
    }

    destroy(): void {
        this.texts.destroy();
        this.graphics.destroy();
        this.textLayer.destroy({ children: false });
        this.container.destroy({ children: false });
    }
}

/**
 * Renders optional pathfinding & AI telemetry debug overlays inside a world viewport.
 */
export class PixiWorldDebugOverlay {
    readonly floorLayer = new Container();
    readonly topLayer = new Container();
    private floorGraphics = new Graphics();
    private topGraphics = new Graphics();
    private topTextLayer = new Container();
    private texts = new PooledTextManager();

    constructor() {
        this.floorLayer.addChild(this.floorGraphics);
        this.topLayer.addChild(this.topGraphics, this.topTextLayer);
    }

    render(st: BattleEngineState, bounds: WorldVisibleBounds, textResolution: number): void {
        this.floorGraphics.clear();
        this.topGraphics.clear();
        this.topTextLayer.removeChildren();
        this.texts.beginFrame();

        if (!st.debugPathfinding) {
            this.texts.hideUnused();
            return;
        }

        // 1. Floor flow-field cell heatmap
        if (st.flowCols > 0 && st.flowRows > 0) {
            const cell = 16;
            const cStart = clamp(Math.floor(bounds.left / cell), 0, st.flowCols - 1);
            const cEnd = clamp(Math.ceil(bounds.right / cell), 0, st.flowCols - 1);
            const rStart = clamp(Math.floor(bounds.top / cell), 0, st.flowRows - 1);
            const rEnd = clamp(Math.ceil(bounds.bottom / cell), 0, st.flowRows - 1);

            for (let r = rStart; r <= rEnd; r++) {
                for (let c = cStart; c <= cEnd; c++) {
                    const idx = r * st.flowCols + c;
                    const bVal = st.flowBlocked[idx];
                    const dVal = st.flowField[idx];
                    const gx = c * cell;
                    const gy = r * cell;

                    if (bVal === 1) {
                        this.floorGraphics.rect(gx, gy, cell, cell).fill({ color: 0xef4444, alpha: 0.14 });
                    } else if (dVal === -1) {
                        this.floorGraphics.rect(gx, gy, cell, cell).fill({ color: 0xf43f5e, alpha: 0.36 });
                    } else {
                        if (bVal === 2) {
                            this.floorGraphics.rect(gx, gy, cell, cell).fill({ color: 0xf59e0b, alpha: 0.13 });
                        }
                        this.floorGraphics
                            .rect(gx, gy, cell, cell)
                            .stroke({ color: 0x38bdf8, width: 0.5, alpha: 0.14 });
                    }
                }
            }
        }

        // 2. AI Partner telemetry
        const g = this.topGraphics;
        const aiPlayer = st.players.find((pl) => pl.isAI && !pl.isDowned);
        const aiDebug = st.aiDebugTelemetry;
        if (aiPlayer && aiDebug) {
            g.circle(aiPlayer.x, aiPlayer.y, aiDebug.senseRadius).stroke({ color: 0xa855f7, width: 1.2, alpha: 0.35 });

            if (aiDebug.pathPoints.length >= 2) {
                g.moveTo(aiDebug.pathPoints[0].x, aiDebug.pathPoints[0].y);
                for (let k = 1; k < aiDebug.pathPoints.length; k++) {
                    g.lineTo(aiDebug.pathPoints[k].x, aiDebug.pathPoints[k].y);
                }
                g.stroke({ color: 0xc084fc, width: 2.2 });

                for (let k = 1; k < aiDebug.pathPoints.length - 1; k++) {
                    g.circle(aiDebug.pathPoints[k].x, aiDebug.pathPoints[k].y, 2.2).fill({ color: 0xe879f9 });
                }
            }

            g.circle(aiDebug.goalX, aiDebug.goalY, 7).stroke({ color: 0xe879f9, width: 1.8 });
            g.moveTo(aiDebug.goalX - 10, aiDebug.goalY)
                .lineTo(aiDebug.goalX + 10, aiDebug.goalY)
                .moveTo(aiDebug.goalX, aiDebug.goalY - 10)
                .lineTo(aiDebug.goalX, aiDebug.goalY + 10)
                .stroke({ color: 0xe879f9, width: 1.8 });

            const badge = this.texts.acquire(
                this.topTextLayer,
                `AI: ${aiDebug.goalLabel}`,
                DEBUG_AI_STYLE,
                textResolution,
            );
            badge.anchor.set(0.5, 0.5);
            badge.position.set(aiPlayer.x, aiPlayer.y + 22.5);

            const badgeW = badge.width + 8;
            g.rect(aiPlayer.x - badgeW / 2, aiPlayer.y + 16, badgeW, 13).fill({ color: 0x0f172a, alpha: 0.85 });
        }

        // 3. Enemy navigation paths & status badges
        for (let i = 0; i < st.enemies.length; i++) {
            const en = st.enemies[i];
            if (en.x < bounds.left || en.x > bounds.right || en.y < bounds.top || en.y > bounds.bottom) continue;

            const navMode = en.debugNavMode || 'DIRECT_LOS';
            const isDevil = en.kind === 'devil';
            const color =
                navMode === 'FALLBACK_NO_PATH'
                    ? 0xef4444
                    : navMode === 'DIRECT_LOS'
                      ? 0x22c55e
                      : isDevil
                        ? 0xf59e0b
                        : 0x38bdf8;

            const pts = en.debugPathPoints;
            if (pts && pts.length >= 2) {
                g.moveTo(pts[0].x, pts[0].y);
                for (let k = 1; k < pts.length; k++) {
                    g.lineTo(pts[k].x, pts[k].y);
                }
                g.stroke({
                    color,
                    width: isDevil ? 2.2 : 1.5,
                    alpha: navMode === 'DIRECT_LOS' ? 0.55 : 0.85,
                });

                if (navMode === 'FLOW_FIELD') {
                    for (let k = 1; k < pts.length - 1; k++) {
                        g.circle(pts[k].x, pts[k].y, 1.8).fill({ color });
                    }
                }
            }

            if (en.debugTargetX !== undefined && en.debugTargetY !== undefined) {
                g.circle(en.debugTargetX, en.debugTargetY, 5).stroke({ color, width: 1.2, alpha: 0.7 });
            }

            if (en.debugWallHit) {
                g.circle(en.x, en.y, en.radius + 3).stroke({ color: 0xfacc15, width: 2 });
            }

            const steerAng = en.debugDesiredAngle ?? en.angle;
            const arrowLen = en.radius + 12;
            const ax = en.x + Math.cos(steerAng) * arrowLen;
            const ay = en.y + Math.sin(steerAng) * arrowLen;
            g.moveTo(en.x, en.y).lineTo(ax, ay).stroke({ color: 0xfde047, width: 1.6 });
            g.poly([
                ax,
                ay,
                ax - Math.cos(steerAng - 0.45) * 5,
                ay - Math.sin(steerAng - 0.45) * 5,
                ax - Math.cos(steerAng + 0.45) * 5,
                ay - Math.sin(steerAng + 0.45) * 5,
            ]).fill({ color: 0xfde047 });

            const tagText =
                navMode === 'FALLBACK_NO_PATH'
                    ? 'NO PATH!'
                    : navMode === 'DIRECT_LOS'
                      ? 'LOS'
                      : `FLOW:${en.debugFlowDist ?? '?'}`;
            const tag = this.texts.acquire(this.topTextLayer, tagText, getDebugTagStyle(color), textResolution);
            tag.anchor.set(0.5, 0.5);
            tag.position.set(en.x, en.y + en.radius + 7.2);

            const tw = tag.width + 6;
            g.rect(en.x - tw / 2, en.y + en.radius + 2, tw, 10.5).fill({ color: 0x09090b, alpha: 0.82 });
        }

        this.texts.hideUnused();
    }

    destroy(): void {
        this.texts.destroy();
        this.floorGraphics.destroy();
        this.topGraphics.destroy();
        this.topTextLayer.destroy({ children: false });
        this.floorLayer.destroy({ children: false });
        this.topLayer.destroy({ children: false });
    }
}
