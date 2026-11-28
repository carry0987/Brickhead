import { clamp } from '@/utils/battleGeometry';

const UNLINKED_NODE = -2;

/**
 * Zero-allocation flat linked-list spatial hash grid backed by Int32Arrays.
 * Ideal for per-frame 2D proximity queries (enemies and placed objects) without GC pressure.
 */
export class FlatSpatialGrid {
    private cellSize: number;
    private cols: number = 0;
    private rows: number = 0;
    private capacity: number = 0;
    private heads: Int32Array = new Int32Array(0);
    private next: Int32Array = new Int32Array(0);

    constructor(cellSize: number = 64) {
        this.cellSize = cellSize;
    }

    reset(worldW: number, worldH: number, itemCount: number): void {
        const cols = Math.max(1, Math.ceil(worldW / this.cellSize));
        const rows = Math.max(1, Math.ceil(worldH / this.cellSize));
        const totalCells = cols * rows;
        const safeCount = Math.max(0, itemCount);

        this.cols = cols;
        this.rows = rows;
        this.capacity = safeCount;

        if (this.heads.length < totalCells) {
            this.heads = new Int32Array(totalCells);
        }
        this.heads.fill(-1, 0, totalCells);

        if (this.next.length < safeCount) {
            this.next = new Int32Array(Math.max(safeCount, 64));
        }
        if (safeCount > 0) {
            this.next.fill(UNLINKED_NODE, 0, safeCount);
        }
    }

    insert(index: number, x: number, y: number): void {
        if (this.cols === 0 || this.rows === 0 || index < 0 || index >= this.capacity) {
            return;
        }
        // Prevent linked-list cycles if the same index is inserted more than once per frame.
        if (this.next[index] !== UNLINKED_NODE) {
            return;
        }
        const col = clamp(Math.floor(x / this.cellSize), 0, this.cols - 1);
        const row = clamp(Math.floor(y / this.cellSize), 0, this.rows - 1);
        const cellIdx = row * this.cols + col;
        this.next[index] = this.heads[cellIdx];
        this.heads[cellIdx] = index;
    }

    /**
     * Writes all item indices in cells overlapping the AABB [x - radius, x + radius] x [y - radius, y + radius]
     * into `out` (reusing the array without allocating closures) and returns the number of items written.
     */
    queryRadiusInto(x: number, y: number, radius: number, out: number[]): number {
        out.length = 0;
        if (this.cols === 0 || this.rows === 0 || this.capacity === 0) {
            return 0;
        }

        const minCol = clamp(Math.floor((x - radius) / this.cellSize), 0, this.cols - 1);
        const maxCol = clamp(Math.floor((x + radius) / this.cellSize), 0, this.cols - 1);
        const minRow = clamp(Math.floor((y - radius) / this.cellSize), 0, this.rows - 1);
        const maxRow = clamp(Math.floor((y + radius) / this.cellSize), 0, this.rows - 1);

        let count = 0;
        for (let r = minRow; r <= maxRow; r++) {
            const rowOffset = r * this.cols;
            for (let c = minCol; c <= maxCol; c++) {
                let idx = this.heads[rowOffset + c];
                while (idx >= 0) {
                    out[count++] = idx;
                    idx = this.next[idx];
                }
            }
        }
        out.length = count;
        return count;
    }

    /**
     * Iterates over all item indices in cells overlapping the AABB [x - radius, x + radius] x [y - radius, y + radius].
     */
    queryRadius(x: number, y: number, radius: number, visitor: (index: number) => void): void {
        if (this.cols === 0 || this.rows === 0 || this.capacity === 0) {
            return;
        }

        const minCol = clamp(Math.floor((x - radius) / this.cellSize), 0, this.cols - 1);
        const maxCol = clamp(Math.floor((x + radius) / this.cellSize), 0, this.cols - 1);
        const minRow = clamp(Math.floor((y - radius) / this.cellSize), 0, this.rows - 1);
        const maxRow = clamp(Math.floor((y + radius) / this.cellSize), 0, this.rows - 1);

        for (let r = minRow; r <= maxRow; r++) {
            const rowOffset = r * this.cols;
            for (let c = minCol; c <= maxCol; c++) {
                let idx = this.heads[rowOffset + c];
                while (idx >= 0) {
                    visitor(idx);
                    idx = this.next[idx];
                }
            }
        }
    }
}
