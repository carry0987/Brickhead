import { Buffer, BufferUsage, type Container, Geometry, GlProgram, GpuProgram, Mesh, Shader, State } from 'pixi.js';
import type { CompiledBBModel } from '@/data/bbmodelCatalog';
import {
    emitSkeletalBBModelQuads,
    type SkeletalBBModelRenderOptions,
    type SkeletalPoseMap,
} from '@/utils/rendering/isoModelRenderer';

const FLOATS_PER_VERTEX = 10; // aPosition(2) + aUV(2) + aFaceSize(2) + aColor(4)
const STRIDE_BYTES = FLOATS_PER_VERTEX * 4;
const INITIAL_VERTEX_CAPACITY = 2048;
const INITIAL_INDEX_CAPACITY = 4096;
const ELLIPSE_SEGMENTS = 14;

const GLSL_VERTEX = `#version 300 es
precision highp float;

in vec2 aPosition;
in vec2 aUV;
in vec2 aFaceSize;
in vec4 aColor;

uniform mat3 uProjectionMatrix;
uniform mat3 uWorldTransformMatrix;
uniform vec4 uWorldColorAlpha;

uniform mat3 uTransformMatrix;
uniform vec4 uColor;

out vec2 vUV;
out vec2 vFaceSize;
out vec4 vColor;

void main(void) {
    mat3 mvp = uProjectionMatrix * uWorldTransformMatrix * uTransformMatrix;
    vec3 clipPos = mvp * vec3(aPosition, 1.0);
    gl_Position = vec4(clipPos.xy, 0.0, 1.0);
    vUV = aUV;
    vFaceSize = aFaceSize;
    vColor = aColor * uWorldColorAlpha * uColor;
}
`;

const GLSL_FRAGMENT = `#version 300 es
precision highp float;

in vec2 vUV;
in vec2 vFaceSize;
in vec4 vColor;

out vec4 finalColor;

void main(void) {
    float dx = min(vUV.x, 1.0 - vUV.x) * vFaceSize.x;
    float dy = min(vUV.y, 1.0 - vUV.y) * vFaceSize.y;
    float edgeDist = min(dx, dy);
    float minDim = min(vFaceSize.x, vFaceSize.y);
    float strokeW = min(1.2, minDim * 0.32);
    float aa = max(fwidth(edgeDist), 0.001);
    float fillMask = smoothstep(strokeW - aa, strokeW + aa, edgeDist);
    vec3 ink = vec3(9.0 / 255.0, 9.0 / 255.0, 11.0 / 255.0);
    vec3 rgb = mix(ink, vColor.rgb, fillMask);
    float a = clamp(vColor.a, 0.0, 1.0);
    finalColor = vec4(rgb * a, a);
}
`;

const WGSL_SOURCE = /* wgsl */ `
struct GlobalUniforms {
    uProjectionMatrix: mat3x3<f32>,
    uWorldTransformMatrix: mat3x3<f32>,
    uWorldColorAlpha: vec4<f32>,
    uResolution: vec2<f32>,
};

struct LocalUniforms {
    uTransformMatrix: mat3x3<f32>,
    uColor: vec4<f32>,
    uRound: f32,
};

@group(0) @binding(0) var<uniform> globalUniforms : GlobalUniforms;
@group(1) @binding(0) var<uniform> localUniforms : LocalUniforms;

struct VSOutput {
    @builtin(position) position: vec4<f32>,
    @location(0) vUV: vec2<f32>,
    @location(1) vFaceSize: vec2<f32>,
    @location(2) vColor: vec4<f32>,
};

@vertex
fn mainVert(
    @location(0) aPosition: vec2<f32>,
    @location(1) aUV: vec2<f32>,
    @location(2) aFaceSize: vec2<f32>,
    @location(3) aColor: vec4<f32>,
) -> VSOutput {
    var out: VSOutput;
    let mvp = globalUniforms.uProjectionMatrix * globalUniforms.uWorldTransformMatrix * localUniforms.uTransformMatrix;
    let clipPos = mvp * vec3<f32>(aPosition, 1.0);
    out.position = vec4<f32>(clipPos.xy, 0.0, 1.0);
    out.vUV = aUV;
    out.vFaceSize = aFaceSize;
    out.vColor = aColor * globalUniforms.uWorldColorAlpha * localUniforms.uColor;
    return out;
}

@fragment
fn mainFrag(input: VSOutput) -> @location(0) vec4<f32> {
    let dx = min(input.vUV.x, 1.0 - input.vUV.x) * input.vFaceSize.x;
    let dy = min(input.vUV.y, 1.0 - input.vUV.y) * input.vFaceSize.y;
    let edgeDist = min(dx, dy);
    let minDim = min(input.vFaceSize.x, input.vFaceSize.y);
    let strokeW = min(1.2, minDim * 0.32);
    let aa = max(fwidth(edgeDist), 0.001);
    let fillMask = smoothstep(strokeW - aa, strokeW + aa, edgeDist);
    let ink = vec3<f32>(9.0 / 255.0, 9.0 / 255.0, 11.0 / 255.0);
    let rgb = mix(ink, input.vColor.rgb, fillMask);
    let a = clamp(input.vColor.a, 0.0, 1.0);
    return vec4<f32>(rgb * a, a);
}
`;

let sharedShader: Shader | null = null;

function getSharedBBModelShader(): Shader {
    if (!sharedShader) {
        sharedShader = new Shader({
            glProgram: GlProgram.from({
                name: 'bbmodel-outlined-quad-gl',
                vertex: GLSL_VERTEX,
                fragment: GLSL_FRAGMENT,
            }),
            gpuProgram: GpuProgram.from({
                name: 'bbmodel-outlined-quad-gpu',
                vertex: { source: WGSL_SOURCE, entryPoint: 'mainVert' },
                fragment: { source: WGSL_SOURCE, entryPoint: 'mainFrag' },
            }),
        });
    }
    return sharedShader;
}

interface MeshSlice {
    mesh: Mesh<Geometry, Shader>;
    vertexData: Float32Array;
    indexData: Uint32Array;
    vertexBuffer: Buffer;
    indexBuffer: Buffer;
    geometry: Geometry;
    vertexCount: number;
    indexCount: number;
}

function createMeshSlice(shader: Shader): MeshSlice {
    const vertexData = new Float32Array(INITIAL_VERTEX_CAPACITY * FLOATS_PER_VERTEX);
    const indexData = new Uint32Array(INITIAL_INDEX_CAPACITY);

    const vertexBuffer = new Buffer({
        data: vertexData,
        usage: BufferUsage.VERTEX | BufferUsage.COPY_DST,
    });
    const indexBuffer = new Buffer({
        data: indexData,
        usage: BufferUsage.INDEX | BufferUsage.COPY_DST,
    });

    const geometry = new Geometry({
        attributes: {
            aPosition: { buffer: vertexBuffer, format: 'float32x2', stride: STRIDE_BYTES, offset: 0 },
            aUV: { buffer: vertexBuffer, format: 'float32x2', stride: STRIDE_BYTES, offset: 8 },
            aFaceSize: { buffer: vertexBuffer, format: 'float32x2', stride: STRIDE_BYTES, offset: 16 },
            aColor: { buffer: vertexBuffer, format: 'float32x4', stride: STRIDE_BYTES, offset: 24 },
        },
        indexBuffer,
        indexCount: 0,
    });

    const state = State.for2d();
    state.blend = true;

    const mesh = new Mesh({
        geometry,
        shader,
        state,
    });
    mesh.visible = false;

    return {
        mesh,
        vertexData,
        indexData,
        vertexBuffer,
        indexBuffer,
        geometry,
        vertexCount: 0,
        indexCount: 0,
    };
}

/**
 * Dynamic GPU Mesh batcher for skeletal `.bbmodel` characters, enemies, corpses, weapons,
 * and ground shadows. Automatically merges consecutive 3D actors between interleaving sprites/walls
 * into minimal GPU draw calls while maintaining crisp `fwidth()`-antialiased outlines at 2K/4K.
 */
export class BBModelMeshBatcher {
    private shader: Shader;
    private slices: MeshSlice[] = [];
    private activeSliceIndex: number = -1;
    private usedSliceCount: number = 0;

    constructor() {
        this.shader = getSharedBBModelShader();
    }

    beginFrame(): void {
        for (let i = 0; i < this.slices.length; i++) {
            const s = this.slices[i];
            s.vertexCount = 0;
            s.indexCount = 0;
            s.geometry.indexCount = 0;
            s.mesh.visible = false;
        }
        this.activeSliceIndex = -1;
        this.usedSliceCount = 0;
    }

    /**
     * Ensures an active mesh slice is attached to `parent` at the current display order.
     * Consecutive calls without an intervening non-mesh display object reuse the same slice.
     */
    private acquireSlice(parent: Container): MeshSlice {
        if (this.activeSliceIndex >= 0) {
            return this.slices[this.activeSliceIndex];
        }

        const idx = this.usedSliceCount++;
        let slice = this.slices[idx];
        if (!slice) {
            slice = createMeshSlice(this.shader);
            this.slices.push(slice);
        }

        slice.vertexCount = 0;
        slice.indexCount = 0;
        slice.mesh.visible = true;
        parent.addChild(slice.mesh);
        this.activeSliceIndex = idx;
        return slice;
    }

    /**
     * Closes the current batch slice so an interleaving Sprite/Graphics object can be placed
     * in exact 2.5D Y-sort order between 3D mesh groups.
     */
    breakBatch(): void {
        if (this.activeSliceIndex >= 0) {
            this.uploadSlice(this.slices[this.activeSliceIndex]);
            this.activeSliceIndex = -1;
        }
    }

    endFrame(): void {
        this.breakBatch();
    }

    private uploadSlice(slice: MeshSlice): void {
        if (slice.indexCount === 0) {
            slice.mesh.visible = false;
            slice.geometry.indexCount = 0;
            return;
        }
        slice.vertexBuffer.update();
        slice.indexBuffer.update();
        slice.geometry.indexCount = slice.indexCount;
    }

    private ensureCapacity(slice: MeshSlice, addVertices: number, addIndices: number): void {
        const neededVerts = slice.vertexCount + addVertices;
        const currentVertCap = slice.vertexData.length / FLOATS_PER_VERTEX;
        if (neededVerts > currentVertCap) {
            let nextCap = Math.max(INITIAL_VERTEX_CAPACITY, currentVertCap);
            while (nextCap < neededVerts) nextCap *= 2;
            const nextData = new Float32Array(nextCap * FLOATS_PER_VERTEX);
            nextData.set(slice.vertexData);
            slice.vertexData = nextData;
            slice.vertexBuffer.data = nextData;
        }

        const neededIndices = slice.indexCount + addIndices;
        if (neededIndices > slice.indexData.length) {
            let nextCap = Math.max(INITIAL_INDEX_CAPACITY, slice.indexData.length);
            while (nextCap < neededIndices) nextCap *= 2;
            const nextIdx = new Uint32Array(nextCap);
            nextIdx.set(slice.indexData);
            slice.indexData = nextIdx;
            slice.indexBuffer.data = nextIdx;
        }
    }

    /**
     * Appends an outlined 2.5D parallelogram quad (used for `.bbmodel` cube faces).
     */
    pushOutlinedQuad(
        parent: Container,
        x0: number,
        y0: number,
        x1: number,
        y1: number,
        x2: number,
        y2: number,
        x3: number,
        y3: number,
        r: number,
        g: number,
        b: number,
        a: number,
    ): void {
        const slice = this.acquireSlice(parent);
        this.ensureCapacity(slice, 4, 6);

        // Exact Euclidean perpendicular widths for any skewed 2.5D parallelogram
        const e1x = x1 - x0;
        const e1y = y1 - y0;
        const e2x = x3 - x0;
        const e2y = y3 - y0;
        const area = Math.abs(e1x * e2y - e1y * e2x);
        const len1 = Math.hypot(e1x, e1y);
        const len2 = Math.hypot(e2x, e2y);
        const perpU = len2 > 0.001 ? area / len2 : len1;
        const perpV = len1 > 0.001 ? area / len1 : len2;

        const baseV = slice.vertexCount;
        let offset = baseV * FLOATS_PER_VERTEX;
        const vd = slice.vertexData;

        // Vertex 0 (u=0, v=0)
        vd[offset++] = x0;
        vd[offset++] = y0;
        vd[offset++] = 0;
        vd[offset++] = 0;
        vd[offset++] = perpU;
        vd[offset++] = perpV;
        vd[offset++] = r;
        vd[offset++] = g;
        vd[offset++] = b;
        vd[offset++] = a;

        // Vertex 1 (u=1, v=0)
        vd[offset++] = x1;
        vd[offset++] = y1;
        vd[offset++] = 1;
        vd[offset++] = 0;
        vd[offset++] = perpU;
        vd[offset++] = perpV;
        vd[offset++] = r;
        vd[offset++] = g;
        vd[offset++] = b;
        vd[offset++] = a;

        // Vertex 2 (u=1, v=1)
        vd[offset++] = x2;
        vd[offset++] = y2;
        vd[offset++] = 1;
        vd[offset++] = 1;
        vd[offset++] = perpU;
        vd[offset++] = perpV;
        vd[offset++] = r;
        vd[offset++] = g;
        vd[offset++] = b;
        vd[offset++] = a;

        // Vertex 3 (u=0, v=1)
        vd[offset++] = x3;
        vd[offset++] = y3;
        vd[offset++] = 0;
        vd[offset++] = 1;
        vd[offset++] = perpU;
        vd[offset++] = perpV;
        vd[offset++] = r;
        vd[offset++] = g;
        vd[offset++] = b;
        vd[offset++] = a;

        slice.vertexCount = baseV + 4;

        let iOff = slice.indexCount;
        const id = slice.indexData;
        id[iOff++] = baseV;
        id[iOff++] = baseV + 1;
        id[iOff++] = baseV + 2;
        id[iOff++] = baseV;
        id[iOff++] = baseV + 2;
        id[iOff++] = baseV + 3;
        slice.indexCount = iOff;
    }

    /**
     * Appends an un-outlined filled ellipse (e.g. ground cast shadow) into the same GPU mesh batch.
     */
    pushFlatEllipse(
        parent: Container,
        cx: number,
        cy: number,
        rx: number,
        ry: number,
        rotation: number,
        r: number,
        g: number,
        b: number,
        a: number,
    ): void {
        if (a <= 0.001 || rx <= 0 || ry <= 0) return;
        const slice = this.acquireSlice(parent);
        const vertsNeeded = ELLIPSE_SEGMENTS + 1;
        const indicesNeeded = ELLIPSE_SEGMENTS * 3;
        this.ensureCapacity(slice, vertsNeeded, indicesNeeded);

        const cosR = Math.cos(rotation);
        const sinR = Math.sin(rotation);
        const baseV = slice.vertexCount;
        let offset = baseV * FLOATS_PER_VERTEX;
        const vd = slice.vertexData;

        // Center vertex — large virtual face size with UV (0.5, 0.5) disables outline in shader
        vd[offset++] = cx;
        vd[offset++] = cy;
        vd[offset++] = 0.5;
        vd[offset++] = 0.5;
        vd[offset++] = 10000;
        vd[offset++] = 10000;
        vd[offset++] = r;
        vd[offset++] = g;
        vd[offset++] = b;
        vd[offset++] = a;

        const step = (Math.PI * 2) / ELLIPSE_SEGMENTS;
        for (let i = 0; i < ELLIPSE_SEGMENTS; i++) {
            const theta = i * step;
            const lx = Math.cos(theta) * rx;
            const ly = Math.sin(theta) * ry;
            vd[offset++] = cx + lx * cosR - ly * sinR;
            vd[offset++] = cy + lx * sinR + ly * cosR;
            vd[offset++] = 0.5;
            vd[offset++] = 0.5;
            vd[offset++] = 10000;
            vd[offset++] = 10000;
            vd[offset++] = r;
            vd[offset++] = g;
            vd[offset++] = b;
            vd[offset++] = a;
        }

        slice.vertexCount = baseV + vertsNeeded;

        let iOff = slice.indexCount;
        const id = slice.indexData;
        for (let i = 0; i < ELLIPSE_SEGMENTS; i++) {
            const next = i + 1 === ELLIPSE_SEGMENTS ? 0 : i + 1;
            id[iOff++] = baseV;
            id[iOff++] = baseV + 1 + i;
            id[iOff++] = baseV + 1 + next;
        }
        slice.indexCount = iOff;
    }

    /**
     * Appends an un-outlined filled axis-aligned rectangle (e.g. HP bars, 3D particles) into the GPU mesh batch.
     */
    pushFlatRect(
        parent: Container,
        x: number,
        y: number,
        w: number,
        h: number,
        r: number,
        g: number,
        b: number,
        a: number,
    ): void {
        if (a <= 0.001 || w <= 0 || h <= 0) return;
        const slice = this.acquireSlice(parent);
        this.ensureCapacity(slice, 4, 6);

        const baseV = slice.vertexCount;
        let offset = baseV * FLOATS_PER_VERTEX;
        const vd = slice.vertexData;

        const writeVert = (vx: number, vy: number) => {
            vd[offset++] = vx;
            vd[offset++] = vy;
            vd[offset++] = 0.5;
            vd[offset++] = 0.5;
            vd[offset++] = 10000;
            vd[offset++] = 10000;
            vd[offset++] = r;
            vd[offset++] = g;
            vd[offset++] = b;
            vd[offset++] = a;
        };

        writeVert(x, y);
        writeVert(x + w, y);
        writeVert(x + w, y + h);
        writeVert(x, y + h);

        slice.vertexCount = baseV + 4;

        let iOff = slice.indexCount;
        const id = slice.indexData;
        id[iOff++] = baseV;
        id[iOff++] = baseV + 1;
        id[iOff++] = baseV + 2;
        id[iOff++] = baseV;
        id[iOff++] = baseV + 2;
        id[iOff++] = baseV + 3;
        slice.indexCount = iOff;
    }

    /**
     * Projects a skeletal `.bbmodel` (and optional mounted weapon) directly into the GPU mesh batch.
     */
    pushSkeletalBBModel(
        parent: Container,
        model: CompiledBBModel,
        screenX: number,
        screenY: number,
        angle: number,
        pose: SkeletalPoseMap,
        options?: SkeletalBBModelRenderOptions,
    ): void {
        emitSkeletalBBModelQuads(
            model,
            screenX,
            screenY,
            angle,
            pose,
            (x0, y0, x1, y1, x2, y2, x3, y3, r, g, b, a) => {
                this.pushOutlinedQuad(parent, x0, y0, x1, y1, x2, y2, x3, y3, r, g, b, a);
            },
            options,
        );
    }

    destroy(): void {
        for (let i = 0; i < this.slices.length; i++) {
            const slice = this.slices[i];
            slice.mesh.destroy({ context: false });
            slice.geometry.destroy(true);
        }
        this.slices = [];
        this.activeSliceIndex = -1;
        this.usedSliceCount = 0;
    }
}
