/*!
 * Copyright 2026 Cognite AS
 */

import { BUFFER_USAGE } from './constants';
import type { PointBindGroupLayouts } from './PointPipelines';
import { RangeAllocator } from './RangeAllocator';

export const WORDS_PER_POINT = 6;
const BYTES_PER_POINT = WORDS_PER_POINT * 4;

// Layouts of Node, Job and PointLists in pointcloud.wgsl
export const WORDS_PER_NODE = 28;
const BYTES_PER_JOB = 8;
const POINTS_PER_JOB = 256;
const LISTS_HEADER_BYTE_SIZE = 32;
export const DISPATCH_ARGUMENTS_OFFSET = 16;
// See pointcloudJobs.wgsl
const JOBS_PER_WORKGROUP = 64;

export type PointRange = { page: PointPage; firstPoint: number; pointCount: number };

type FrameBuffers = { nodes: GPUBuffer; jobs: GPUBuffer; bindGroup: GPUBindGroup; jobsBindGroup: GPUBindGroup };

/**
 * A buffer with the points of many octree nodes, so that they can be drawn together. This is much faster than
 * one buffer per node, since the GPU does not have to finish one node before starting the next.
 */
export class PointPage {
  readonly byteSize: number;
  /**
   * Lists of points to draw after the first pass of the compute shader. Starts with the arguments for drawing
   * the large ones, followed by those for running the next compute pass on the small ones.
   */
  readonly pointLists: GPUBuffer;
  readonly pointListsBindGroups: { read: GPUBindGroup; write: GPUBindGroup };

  private readonly _device: GPUDevice;
  private readonly _layouts: PointBindGroupLayouts;
  private readonly _allocator: RangeAllocator;
  private readonly _pointBuffer: GPUBuffer;
  private readonly _countsBuffer: GPUBuffer;
  private _buffers: FrameBuffers | undefined;

  private _nodeFloats = new Float32Array(16 * WORDS_PER_NODE);
  private _nodeWords = new Uint32Array(this._nodeFloats.buffer);
  private _nodeCount = 0;
  private _pointCount = 0;
  private _jobCount = 0;

  constructor(device: GPUDevice, layouts: PointBindGroupLayouts, pointCapacity: number) {
    this._device = device;
    this._layouts = layouts;
    this._allocator = new RangeAllocator(pointCapacity);
    this._pointBuffer = device.createBuffer({
      size: pointCapacity * BYTES_PER_POINT,
      usage: BUFFER_USAGE.STORAGE | BUFFER_USAGE.COPY_DST
    });
    this._countsBuffer = device.createBuffer({ size: 16, usage: BUFFER_USAGE.UNIFORM | BUFFER_USAGE.COPY_DST });
    // A point is in at most one of the lists, so they cannot overflow
    this.pointLists = device.createBuffer({
      size: LISTS_HEADER_BYTE_SIZE + pointCapacity * 4,
      usage: BUFFER_USAGE.STORAGE | BUFFER_USAGE.INDIRECT | BUFFER_USAGE.COPY_DST | BUFFER_USAGE.COPY_SRC
    });
    this.byteSize = this._pointBuffer.size + this.pointLists.size;

    const entries = [{ binding: 0, resource: { buffer: this.pointLists } }];
    this.pointListsBindGroups = {
      read: device.createBindGroup({ layout: layouts.readPointLists, entries }),
      write: device.createBindGroup({ layout: layouts.writePointLists, entries })
    };
  }

  get isEmpty(): boolean {
    return this._allocator.isEmpty;
  }

  /** Number of points to draw in this frame. */
  get pointCount(): number {
    return this._pointCount;
  }

  /** Number of workgroups needed to go through the points to draw. */
  get jobCount(): number {
    return this._jobCount;
  }

  /** Available after {@link uploadNodes} has been called. */
  get bindGroup(): GPUBindGroup {
    return this._buffers!.bindGroup;
  }

  /** Stores points, or returns undefined if there is no room for them. */
  add(points: Uint32Array<ArrayBuffer>): PointRange | undefined {
    const pointCount = points.length / WORDS_PER_POINT;
    const firstPoint = this._allocator.allocate(pointCount);
    if (firstPoint === undefined) {
      return undefined;
    }
    this._device.queue.writeBuffer(this._pointBuffer, firstPoint * BYTES_PER_POINT, points);
    return { page: this, firstPoint, pointCount };
  }

  remove({ firstPoint, pointCount }: PointRange): void {
    this._allocator.free(firstPoint, pointCount);
  }

  /** Starts a new frame, without any nodes to draw. */
  clearNodes(): void {
    this._nodeCount = 0;
    this._pointCount = 0;
    this._jobCount = 0;
  }

  /**
   * Adds a node to draw in this frame.
   * @param points Points of the node, which must be in this page.
   * @param modelView Elements of the model view matrix.
   * @param model Elements of the model matrix.
   * @param level Level of the node in the octree.
   * @param visibleNodesStart Where to find the node in the list of visible nodes.
   */
  addNode(
    points: PointRange,
    modelView: ArrayLike<number>,
    model: ArrayLike<number>,
    level: number,
    visibleNodesStart: number
  ): void {
    const offset = this._nodeCount * WORDS_PER_NODE;
    if (offset + WORDS_PER_NODE > this._nodeFloats.length) {
      const previous = this._nodeFloats;
      this._nodeFloats = new Float32Array(2 * previous.length);
      this._nodeFloats.set(previous);
      this._nodeWords = new Uint32Array(this._nodeFloats.buffer);
    }

    this._nodeFloats.set(modelView, offset);
    // Row of the model matrix giving world space y
    for (let column = 0; column < 4; column++) {
      this._nodeFloats[offset + 16 + column] = model[4 * column + 1];
    }
    this._nodeFloats[offset + 20] = level;
    this._nodeWords[offset + 21] = visibleNodesStart;
    this._nodeWords[offset + 22] = points.firstPoint;
    this._nodeWords[offset + 23] = points.pointCount;
    this._nodeWords[offset + 24] = this._jobCount;

    this._nodeCount++;
    this._pointCount += points.pointCount;
    this._jobCount += Math.ceil(points.pointCount / POINTS_PER_JOB);
  }

  /** Call after all nodes of the frame have been added. */
  uploadNodes(): void {
    const nodesByteSize = this._nodeCount * WORDS_PER_NODE * 4;
    const jobsByteSize = this._jobCount * BYTES_PER_JOB;
    if (
      this._buffers === undefined ||
      this._buffers.nodes.size < nodesByteSize ||
      this._buffers.jobs.size < jobsByteSize
    ) {
      this._buffers?.nodes.destroy();
      this._buffers?.jobs.destroy();
      // Room to grow, since nodes are typically added a few at a time
      this._buffers = this.createFrameBuffers(2 * nodesByteSize, 2 * jobsByteSize);
    }

    const { queue } = this._device;
    queue.writeBuffer(this._buffers.nodes, 0, this._nodeFloats, 0, this._nodeCount * WORDS_PER_NODE);
    queue.writeBuffer(this._countsBuffer, 0, new Uint32Array([this._nodeCount, this._jobCount]));
    // One instance with no vertices, and no workgroups. The compute shader counts up from there.
    queue.writeBuffer(this.pointLists, 0, new Uint32Array([0, 1, 0, 0, 0, 1, 1, 0]));
  }

  /** Splits the nodes into jobs. The jobs pipeline must have been set on the pass. */
  encodeJobs(pass: GPUComputePassEncoder): void {
    pass.setBindGroup(0, this._buffers!.jobsBindGroup);
    pass.dispatchWorkgroups(Math.ceil(this._jobCount / JOBS_PER_WORKGROUP));
  }

  dispose(): void {
    this._pointBuffer.destroy();
    this.pointLists.destroy();
    this._countsBuffer.destroy();
    this._buffers?.nodes.destroy();
    this._buffers?.jobs.destroy();
  }

  private createFrameBuffers(nodesByteSize: number, jobsByteSize: number): FrameBuffers {
    const nodes = this._device.createBuffer({
      size: nodesByteSize,
      usage: BUFFER_USAGE.STORAGE | BUFFER_USAGE.COPY_DST
    });
    const jobs = this._device.createBuffer({ size: jobsByteSize, usage: BUFFER_USAGE.STORAGE });
    const createBindGroup = (layout: GPUBindGroupLayout, buffers: GPUBuffer[]) =>
      this._device.createBindGroup({
        layout,
        entries: buffers.map((buffer, binding) => ({ binding, resource: { buffer } }))
      });
    return {
      nodes,
      jobs,
      bindGroup: createBindGroup(this._layouts.page, [this._pointBuffer, nodes, jobs]),
      jobsBindGroup: createBindGroup(this._layouts.jobs, [nodes, jobs, this._countsBuffer])
    };
  }
}
