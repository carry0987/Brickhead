export interface WorldRenderItem {
    sortY: number;
    xRange?: readonly [number, number];
    draw: () => void;
}

export interface WorldVisibleBounds {
    left: number;
    right: number;
    top: number;
    bottom: number;
}
