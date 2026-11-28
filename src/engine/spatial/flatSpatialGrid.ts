import { clamp } from '@/utils/battleGeometry';

/**
 * Zero-allocation flat linked-list spatial hash grid backed by Int32Arrays.
 * Ideal for per-frame 2D proximity queries (enemies and placed objects) without GC pressure.
 */
export class FlatSpatialGrid {
    private cellSize: number;
    private cols: number = 0;
    private rows: number = 0;
    private heads: Int32Array = new Int32Array(0);
    private next: Int32Array = new Int32Array(0);

    constructor(cellSize: number = 64) {
        this.cellSize = cellSize;
    }

    reset(worldW: number, worldH: number, itemCount: number): void {
        const cols = Math.max(1, Math.ceil(worldW / this.cellSize));
        const rows = Math.max(1, Math.ceil(worldH / this.cellSize));
        const totalCells = cols * rows;

        this.cols = cols;
        this.rows = rows;

        if (this.heads.length < totalCells) {
            this.heads = new Int32Array(totalCells);
        }
        this.heads.fill(-1, 0, totalCells);

        if (this.next.length < itemCount) {
            this.next = new Int32Array(Math.max(itemCount, 64));
        }
    }

    insert(index: number, x: number, y: number): void {
        const col = clamp(Math.floor(x / this.cellSize), 0, this.cols - 1);
        const row = clamp(Math.floor(y / this.cellSize), 0, this.rows - 1);
        const cellIdx = row * this.cols + col;
        this.next[index] = this.heads[cellIdx];
        this.heads[cellIdx] = index;
    }

    /**
     * Iterates over all item indices in cells overlapping the AABB [x - radius, x + radius] x [y - radius, y + radius].
     */
    queryRadius(x: number, y: number, radius: number, visitor: (index: number) => void): void {
        const minCol = clamp(Math.floor((x - radius) / this.cellSize), 0, this.cols - 1);
        const maxCol = clamp(Math.floor((x + radius) / this.cellSize), 0, this.cols - 1);
        const minRow = clamp(Math.floor((y - radius) / this.cellSize), 0, this.rows - 1);
        const maxRow = clamp(Math.floor((y + radius) / this.cellSize), 0, this.rows - 1);

        for (let r = minRow; r <= maxRow; r++) {
            const rowOffset = r * this.cols;
            for (let c = minCol; c <= maxCol; c++) {
                let idx = this.heads[rowOffset + c];
                while (idx !== -1) {
                    visitor(idx);
                    idx = this.next[idx];
                }
            }
        }
    }
}
