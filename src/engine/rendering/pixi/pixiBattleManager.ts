import { CANVAS_HEIGHT, CANVAS_WIDTH } from '@/data/gameCatalog';
import type { RoomBounds } from '@/engine/battleTypes';
import {
    type ComputedRenderResolution,
    computeRenderResolution,
    type ResolutionPreset,
} from '@/engine/rendering/renderResolution';
import type { RoomSpec } from '@/types/game';
import { PixiBattleRenderer } from './pixiBattleRenderer';

const BATTLE_CANVAS_CLASS_NAME = 'w-full h-auto max-h-[calc(100dvh-11rem)] object-contain select-none block';

export interface PersistentBattleRenderer {
    readonly canvas: HTMLCanvasElement;
    isDestroyed(): boolean;
    setResolution(nextRes: ComputedRenderResolution): void;
    hasWarmRoom(room: RoomSpec, worldW: number, worldH: number, targetBakeScale: number): boolean;
    warmUpRoom(
        room: RoomSpec,
        worldW: number,
        worldH: number,
        bounds: RoomBounds,
        resolution: ComputedRenderResolution,
    ): void;
    destroy(): void;
}

export type BattleRendererFactory<T extends PersistentBattleRenderer = PixiBattleRenderer> = (
    canvas: HTMLCanvasElement,
    initialRes: ComputedRenderResolution,
) => Promise<T>;

/**
 * Estimates the battle viewport CSS width while on the Home/Lobby screen so `'auto'`
 * resolution pre-warming targets the same `bakeScale` tier used once entering battle.
 */
export function estimateBattleViewportCssWidth(viewportInnerWidth?: number): number {
    const winW =
        viewportInnerWidth ?? (typeof window !== 'undefined' && window.innerWidth > 0 ? window.innerWidth : 1280);
    // Battle workspace spans min 1180px..max 1540px minus 40px horizontal padding and 352px sidebars.
    const workspaceW = Math.min(1500, Math.max(1140, winW - 40));
    return Math.max(640, Math.min(1150, workspaceW - 352));
}

/**
 * Owns a persistent, session-scoped PixiJS v8 battle renderer instance so returning to the
 * lobby does not destroy the WebGPU/WebGL2 device, and lobby idle time can pre-warm full-resolution
 * 2K/4K room textures before clicking play.
 */
export class PixiBattleManager<T extends PersistentBattleRenderer = PixiBattleRenderer> {
    private activeRenderer: T | null = null;
    private bootPromise: Promise<T> | null = null;
    private contextLostCleanup: (() => void) | null = null;
    private prewarmToken: number = 0;
    private readonly factory: BattleRendererFactory<T>;

    constructor(factory: BattleRendererFactory<T>) {
        this.factory = factory;
    }

    getReadyRenderer(): T | null {
        if (this.activeRenderer && !this.activeRenderer.isDestroyed()) {
            return this.activeRenderer;
        }
        return null;
    }

    async acquire(initialRes: ComputedRenderResolution): Promise<T> {
        const existing = this.getReadyRenderer();
        if (existing) {
            existing.setResolution(initialRes);
            return existing;
        }

        if (this.bootPromise) {
            const booted = await this.bootPromise;
            if (!booted.isDestroyed()) {
                booted.setResolution(initialRes);
                return booted;
            }
        }

        if (typeof document === 'undefined') {
            throw new Error('[PixiBattleManager] Cannot initialize renderer outside a browser DOM.');
        }

        const canvas = document.createElement('canvas');
        canvas.width = CANVAS_WIDTH;
        canvas.height = CANVAS_HEIGHT;
        canvas.className = BATTLE_CANVAS_CLASS_NAME;

        const handleContextLost = (event: Event) => {
            event.preventDefault();
            this.invalidateRenderer();
        };
        canvas.addEventListener('webglcontextlost', handleContextLost, false);

        const cleanupListener = () => {
            canvas.removeEventListener('webglcontextlost', handleContextLost, false);
        };

        const boot = this.factory(canvas, initialRes)
            .then((renderer) => {
                if (renderer.isDestroyed()) {
                    cleanupListener();
                    return renderer;
                }
                this.activeRenderer = renderer;
                this.contextLostCleanup = cleanupListener;
                return renderer;
            })
            .catch((err) => {
                cleanupListener();
                throw err;
            })
            .finally(() => {
                if (this.bootPromise === boot) {
                    this.bootPromise = null;
                }
            });

        this.bootPromise = boot;
        return boot;
    }

    /**
     * Cancels any in-flight background lobby pre-warm so an active match immediately takes priority.
     */
    cancelPendingPrewarm(): void {
        this.prewarmToken += 1;
    }

    /**
     * Silently boots the persistent GPU renderer and pre-bakes full-resolution room textures
     * while the user is browsing the Home or Lobby screens.
     */
    async prewarmForRoom(room: RoomSpec, preset: ResolutionPreset): Promise<void> {
        if (typeof document === 'undefined' || !room.isLoaded) return;

        const token = ++this.prewarmToken;
        const targetRes = computeRenderResolution(preset, estimateBattleViewportCssWidth());
        const worldW = room.worldWidth || 721;
        const worldH = room.worldHeight || 801;
        const bounds: RoomBounds = room.bounds ?? { x: 16, y: 103.3, w: 704, h: 544 };

        try {
            const renderer = await this.acquire(targetRes);
            if (token !== this.prewarmToken || renderer.isDestroyed()) {
                return;
            }
            renderer.warmUpRoom(room, worldW, worldH, bounds, targetRes);
        } catch (err) {
            if (token === this.prewarmToken) {
                console.warn('[PixiBattleManager] Background GPU pre-warm skipped:', err);
            }
        }
    }

    private invalidateRenderer(): void {
        this.prewarmToken += 1;
        if (this.contextLostCleanup) {
            this.contextLostCleanup();
            this.contextLostCleanup = null;
        }
        if (this.activeRenderer) {
            const toDestroy = this.activeRenderer;
            this.activeRenderer = null;
            if (!toDestroy.isDestroyed()) {
                toDestroy.destroy();
            }
        }
    }

    dispose(): void {
        this.invalidateRenderer();
        this.bootPromise = null;
    }
}

export const pixiBattleManager = new PixiBattleManager<PixiBattleRenderer>((canvas, initialRes) =>
    PixiBattleRenderer.create(canvas, initialRes),
);
