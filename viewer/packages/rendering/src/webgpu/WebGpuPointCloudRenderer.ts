/*!
 * Copyright 2026 Cognite AS
 */

import type { Camera, Vector2 } from 'three';
import { Matrix4, Vector3 } from 'three';
import { Log } from '@reveal/logger';
import { DEFAULT_POINTCLOUD_GAP_FILL_MIN_COVERAGE_WEIGHT } from '../pointcloud-rendering/constants';
import { PointShape } from '../pointcloud-rendering/enums';
import type { PointCloudMaterial } from '../pointcloud-rendering';
import { webGpuPointCloudShaders } from '../rendering/shaders';
import { BUFFER_USAGE, SHADER_STAGE, TEXTURE_USAGE } from './constants';
import { GpuPassTimer } from './GpuPassTimer';
import { GpuReadback } from './GpuReadback';
import { PointCloudModelResources } from './PointCloudModelResources';
import type { PointPage } from './PointPage';
import { DISPATCH_ARGUMENTS_OFFSET } from './PointPage';
import type { ComputePassType, TrianglePassType } from './PointPipelines';
import { DEPTH_FORMAT, PointPipelines } from './PointPipelines';
import type { PointCloudPoints, WebGpuPointCloudStatistics } from './types';

const CANVAS_FORMAT = 'rgba8unorm';
const VERTICES_PER_POINT = 3;
/** Depth and color of points drawn by the compute shader. */
const BYTES_PER_PIXEL = 8;
/** Points up to this diameter in pixels are drawn by the compute shader, and larger ones as triangles. */
const MAX_COMPUTE_POINT_SIZE = 4;

type PageDraw = {
  material: PointCloudMaterial;
  resources: PointCloudModelResources;
  page: PointPage;
  usesCompute: boolean;
};

type RenderTargets = {
  width: number;
  height: number;
  color: GPUTexture;
  depth: GPUTexture;
  /** Color and depth of points drawn by the compute shader, for each pixel. */
  pixels: GPUBuffer;
  widthUniform: GPUBuffer;
  pixelsBindGroup: GPUBindGroup;
  resolveBindGroup: GPUBindGroup;
  packBindGroup: GPUBindGroup;
};

/**
 * Draws octree nodes of point clouds with WebGPU. The result ends up in {@link canvas}, which holds both
 * color and depth and is read by the WebGL side (see WebGpuPointCloudPass.ts).
 *
 * Points covering a few pixels are drawn by a compute shader, which is much faster than drawing triangles that
 * small. It also makes a list of the larger points, which are then drawn as triangles. All points are drawn as
 * triangles when blending them, or when they are paraboloids.
 *
 * Which nodes to draw, their data and how they are styled is decided by the same code as for WebGL.
 */
export class WebGpuPointCloudRenderer {
  readonly canvas: HTMLCanvasElement;
  /** Called at most once, if WebGPU stops working and the renderer can no longer be used. */
  onFailure: (() => void) | undefined;

  private readonly _device: GPUDevice;
  private readonly _context: GPUCanvasContext;
  private readonly _colorFormat: GPUTextureFormat;
  private readonly _pointBlending: boolean;

  private readonly _pointPipelines: PointPipelines;
  private readonly _resolvePipeline: GPURenderPipeline;
  private readonly _packPipeline: GPURenderPipeline;
  private readonly _packUniformBuffer: GPUBuffer;

  private readonly _modelResources = new Map<PointCloudMaterial, PointCloudModelResources>();
  private _targets: RenderTargets | undefined;

  private readonly _triangleCountReadback: GpuReadback;
  private readonly _timer: GpuPassTimer | undefined;
  private _drawCalls = 0;
  private _pointsDrawn = 0;
  private _trianglesDrawn = 0;
  private _computePointsDrawn = 0;
  private _isDisposed = false;

  private readonly _projection = new Matrix4();
  private readonly _modelView = new Matrix4();

  /**
   * Creates a renderer, or throws if the browser or GPU does not support WebGPU.
   * @param pointBlending Whether to blend points that lie on the same surface.
   */
  static async create(pointBlending: boolean): Promise<WebGpuPointCloudRenderer> {
    const adapter = await navigator.gpu?.requestAdapter();
    if (!adapter) {
      throw new Error('WebGPU is not supported by this browser or GPU');
    }

    const optionalFeatures: GPUFeatureName[] = ['timestamp-query', 'float32-blendable'];
    const device = await adapter.requestDevice({
      requiredFeatures: optionalFeatures.filter(feature => adapter.features.has(feature)),
      // The canvas is twice as high as the viewer
      requiredLimits: { maxTextureDimension2D: adapter.limits.maxTextureDimension2D }
    });

    return new WebGpuPointCloudRenderer(device, pointBlending);
  }

  private constructor(device: GPUDevice, pointBlending: boolean) {
    this._device = device;
    this._pointBlending = pointBlending;
    this._colorFormat = getColorFormat(device, pointBlending);

    this.listenForFailures();

    this.canvas = document.createElement('canvas');
    const context = this.canvas.getContext('webgpu') as GPUCanvasContext | null;
    if (context === null) {
      device.destroy();
      throw new Error('Could not create a WebGPU canvas');
    }
    this._context = context;
    // Opaque, since the browser would otherwise multiply the packed depth by alpha
    this._context.configure({ device, format: CANVAS_FORMAT, alphaMode: 'opaque' });

    this._timer = device.features.has('timestamp-query') ? new GpuPassTimer(device) : undefined;
    this._triangleCountReadback = new GpuReadback(device);

    this._pointPipelines = new PointPipelines(device, this._colorFormat);
    this._resolvePipeline = this.createResolvePipeline();
    this._packPipeline = this.createPackPipeline();
    this._packUniformBuffer = device.createBuffer({
      size: 16,
      usage: BUFFER_USAGE.UNIFORM | BUFFER_USAGE.COPY_DST
    });
  }

  get pointBlending(): boolean {
    return this._pointBlending;
  }

  get statistics(): WebGpuPointCloudStatistics {
    let pointBufferBytes = 0;
    this._modelResources.forEach(resources => (pointBufferBytes += resources.pointBuffers.byteSize));

    return {
      drawCalls: this._drawCalls,
      points: this._pointsDrawn,
      triangles: this._trianglesDrawn,
      vertices: this._trianglesDrawn * VERTICES_PER_POINT,
      computePoints: this._computePointsDrawn,
      pointBufferBytes,
      gpuTimeMs: this._timer?.lastTimeMs
    };
  }

  supportsResolution(resolution: Vector2): boolean {
    const { maxTextureDimension2D, maxStorageBufferBindingSize } = this._device.limits;
    return (
      Math.max(resolution.x, 2 * resolution.y) <= maxTextureDimension2D &&
      resolution.x * resolution.y * BYTES_PER_PIXEL <= maxStorageBufferBindingSize
    );
  }

  /**
   * Draws the points and submits the work to the GPU. The canvas can be read right after this returns.
   * @param nodes Octree nodes to draw.
   * @param camera Camera to draw with.
   * @param resolution Size of the resulting image in pixels.
   */
  render(nodes: PointCloudPoints[], camera: Camera, resolution: Vector2): void {
    this._projection.copy(camera.projectionMatrix);
    reverseDepth(this._projection);

    const targets = this.getTargets(resolution.x, resolution.y);
    const draws = this.prepareNodes(nodes, camera, resolution);

    const encoder = this._device.createCommandEncoder();
    const timer = this._timer?.isReady === true ? this._timer : undefined;
    this._drawCalls = 0;

    encoder.clearBuffer(targets.pixels);
    this.encodeComputePass(encoder, 'computeDepth', draws, targets, timer?.firstPassTimestamps);
    if (this._pointBlending) {
      this.encodeTrianglePass(encoder, 'blendDepth', draws, targets);
      this.encodeTrianglePass(encoder, 'blendColor', draws, targets);
    } else {
      this.encodeComputePass(encoder, 'computeColor', draws, targets);
      this.encodeTrianglePass(encoder, 'opaque', draws, targets);
    }
    this.encodePackPass(encoder, targets, timer?.lastPassTimestamps);

    timer?.resolve(encoder);
    const readTriangleCount = this.encodeTriangleCount(encoder, draws);
    this._device.queue.submit([encoder.finish()]);
    timer?.read();
    readTriangleCount?.();
  }

  dispose(): void {
    if (this._isDisposed) {
      return;
    }
    this._isDisposed = true;
    [...this._modelResources.keys()].forEach(material => this.removeModelResources(material));
    // Frees everything else that was created from the device
    this._device.destroy();
  }

  private listenForFailures(): void {
    let hasFailed = false;
    const fail = (reason: string) => {
      if (hasFailed || this._isDisposed) {
        return;
      }
      hasFailed = true;
      Log.warn(`Rendering point clouds with WebGPU failed: ${reason}`);
      this.onFailure?.();
    };
    this._device.lost.then(info => fail(info.message));
    this._device.addEventListener('uncapturederror', event => fail(event.error.message));
  }

  /** Uploads what is needed to draw the nodes, and groups them by the buffers their points are in. */
  private prepareNodes(nodes: PointCloudPoints[], camera: Camera, resolution: Vector2): PageDraw[] {
    const draws = new Map<PointPage, PageDraw>();
    const usedResources = new Set<PointCloudModelResources>();
    this._pointsDrawn = 0;

    // Front to back, so that hidden points are rejected early
    const cameraPosition = new Vector3().setFromMatrixPosition(camera.matrixWorld);
    const nodePosition = new Vector3();
    const sortedNodes = nodes
      .map(node => ({
        node,
        distance: nodePosition.setFromMatrixPosition(node.matrixWorld).distanceToSquared(cameraPosition)
      }))
      .sort((a, b) => a.distance - b.distance);

    for (const { node } of sortedNodes) {
      const { geometry, material, matrixWorld, userData, name } = node;
      const resources = this.getModelResources(material);
      const points = resources.pointBuffers.getOrCreate(geometry);
      if (points === undefined) {
        continue;
      }

      const usesCompute = !this._pointBlending && material.shape !== PointShape.Paraboloid;
      if (!usedResources.has(resources)) {
        usedResources.add(resources);
        resources.update(camera, this._projection.elements, resolution, usesCompute ? MAX_COMPUTE_POINT_SIZE : 0);
      }

      const { page } = points;
      if (!draws.has(page)) {
        page.clearNodes();
        draws.set(page, { material, resources, page, usesCompute });
      }
      page.addNode(
        points,
        this._modelView.multiplyMatrices(camera.matrixWorldInverse, matrixWorld).elements,
        matrixWorld.elements,
        userData.level,
        material.visibleNodeTextureOffsets.get(name) ?? 0
      );
      this._pointsDrawn += points.pointCount * (this._pointBlending ? 2 : 1);
    }

    draws.forEach((_, page) => page.uploadNodes());
    return [...draws.values()];
  }

  private encodeComputePass(
    encoder: GPUCommandEncoder,
    passType: ComputePassType,
    draws: PageDraw[],
    targets: RenderTargets,
    timestampWrites?: GPUComputePassTimestampWrites
  ): void {
    const pass = encoder.beginComputePass({ timestampWrites });
    if (passType === 'computeDepth') {
      pass.setPipeline(this._pointPipelines.jobsPipeline);
      draws.forEach(({ page }) => page.encodeJobs(pass));
    }
    pass.setBindGroup(2, targets.pixelsBindGroup);
    for (const { material, resources, page } of draws) {
      pass.setPipeline(this._pointPipelines.getComputePipeline(passType, material));
      pass.setBindGroup(0, resources.bindGroup);
      pass.setBindGroup(1, page.bindGroup);
      if (passType === 'computeDepth') {
        pass.setBindGroup(3, page.pointListsBindGroups.write);
        pass.dispatchWorkgroups(page.jobCount);
      } else {
        pass.setBindGroup(3, page.pointListsBindGroups.read);
        pass.dispatchWorkgroupsIndirect(page.pointLists, DISPATCH_ARGUMENTS_OFFSET);
      }
      this._drawCalls++;
    }
    pass.end();
  }

  /** Draws the points that the depth pass of the compute shader found to be too large for it. */
  private encodeTrianglePass(
    encoder: GPUCommandEncoder,
    passType: TrianglePassType,
    draws: PageDraw[],
    targets: RenderTargets
  ): void {
    const pass = encoder.beginRenderPass({
      colorAttachments: [
        { view: targets.color.createView(), loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 0] }
      ],
      depthStencilAttachment: {
        view: targets.depth.createView(),
        depthLoadOp: passType === 'blendColor' ? 'load' : 'clear',
        depthStoreOp: 'store',
        depthClearValue: 0
      }
    });

    if (passType === 'opaque') {
      pass.setPipeline(this._resolvePipeline);
      pass.setBindGroup(0, targets.resolveBindGroup);
      pass.draw(3);
    }
    for (const { material, resources, page } of draws) {
      pass.setPipeline(this._pointPipelines.getTrianglePipeline(passType, material));
      pass.setBindGroup(0, resources.bindGroup);
      pass.setBindGroup(1, page.bindGroup);
      pass.setBindGroup(2, page.pointListsBindGroups.read);
      pass.drawIndirect(page.pointLists, 0);
      this._drawCalls++;
    }
    pass.end();
  }

  /**
   * Copies the number of points drawn as triangles back from the GPU, as only the GPU knows it.
   * @returns A function to call after the commands have been submitted, or undefined if still waiting for
   * the count of an earlier frame.
   */
  private encodeTriangleCount(encoder: GPUCommandEncoder, draws: PageDraw[]): (() => void) | undefined {
    if (draws.length === 0) {
      this._trianglesDrawn = 0;
      this._computePointsDrawn = 0;
      return undefined;
    }
    if (!this._triangleCountReadback.isReady) {
      return undefined;
    }
    const target = this._triangleCountReadback.getTarget(draws.length * 4);
    draws.forEach(({ page }, i) => encoder.copyBufferToBuffer(page.pointLists, 0, target, i * 4, 4));

    const pointCounts = draws.map(({ page, usesCompute }) => (usesCompute ? page.pointCount : 0));

    return () =>
      this._triangleCountReadback.read(data => {
        const triangleCounts = [...new Uint32Array(data, 0, draws.length)].map(count => count / VERTICES_PER_POINT);
        this._trianglesDrawn = sum(triangleCounts) * (this._pointBlending ? 2 : 1);
        this._computePointsDrawn = sum(pointCounts.map((count, i) => Math.max(count - triangleCounts[i], 0)));
      });
  }

  private encodePackPass(
    encoder: GPUCommandEncoder,
    targets: RenderTargets,
    timestampWrites?: GPURenderPassTimestampWrites
  ): void {
    this._device.queue.writeBuffer(this._packUniformBuffer, 0, new Float32Array(getDepthElements(this._projection)));

    const pass = encoder.beginRenderPass({
      colorAttachments: [{ view: this._context.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store' }],
      timestampWrites
    });
    pass.setPipeline(this._packPipeline);
    pass.setBindGroup(0, targets.packBindGroup);
    pass.draw(3);
    pass.end();
  }

  private createResolvePipeline(): GPURenderPipeline {
    const module = this._device.createShaderModule({ code: webGpuPointCloudShaders.resolve });
    return this._device.createRenderPipeline({
      layout: 'auto',
      vertex: { module, entryPoint: 'vertexMain' },
      fragment: { module, entryPoint: 'fragmentMain', targets: [{ format: this._colorFormat }] },
      depthStencil: { format: DEPTH_FORMAT, depthCompare: 'always', depthWriteEnabled: true }
    });
  }

  private createPackPipeline(): GPURenderPipeline {
    const module = this._device.createShaderModule({ code: webGpuPointCloudShaders.pack });
    const layout = this._device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: SHADER_STAGE.FRAGMENT, texture: { sampleType: 'unfilterable-float' } },
        { binding: 1, visibility: SHADER_STAGE.FRAGMENT, texture: { sampleType: 'depth' } },
        { binding: 2, visibility: SHADER_STAGE.FRAGMENT, buffer: { type: 'uniform' } }
      ]
    });
    return this._device.createRenderPipeline({
      layout: this._device.createPipelineLayout({ bindGroupLayouts: [layout] }),
      vertex: { module, entryPoint: 'vertexMain' },
      fragment: {
        module,
        entryPoint: 'fragmentMain',
        constants: {
          POINT_BLENDING: this._pointBlending ? 1 : 0,
          MIN_COVERAGE_WEIGHT: DEFAULT_POINTCLOUD_GAP_FILL_MIN_COVERAGE_WEIGHT
        },
        targets: [{ format: CANVAS_FORMAT }]
      }
    });
  }

  private getTargets(width: number, height: number): RenderTargets {
    if (this._targets?.width === width && this._targets.height === height) {
      return this._targets;
    }
    this._targets?.color.destroy();
    this._targets?.depth.destroy();
    this._targets?.pixels.destroy();
    this._targets?.widthUniform.destroy();

    this.canvas.width = width;
    this.canvas.height = 2 * height;

    const usage = TEXTURE_USAGE.RENDER_ATTACHMENT | TEXTURE_USAGE.TEXTURE_BINDING;
    const color = this._device.createTexture({ size: [width, height], format: this._colorFormat, usage });
    const depth = this._device.createTexture({ size: [width, height], format: DEPTH_FORMAT, usage });

    const pixels = this._device.createBuffer({
      size: width * height * BYTES_PER_PIXEL,
      usage: BUFFER_USAGE.STORAGE | BUFFER_USAGE.COPY_DST
    });
    const widthUniform = this._device.createBuffer({
      size: 16,
      usage: BUFFER_USAGE.UNIFORM | BUFFER_USAGE.COPY_DST
    });
    this._device.queue.writeBuffer(widthUniform, 0, new Uint32Array([width]));

    const createBindGroup = (layout: GPUBindGroupLayout, resources: GPUBindingResource[]) =>
      this._device.createBindGroup({ layout, entries: resources.map((resource, binding) => ({ binding, resource })) });

    this._targets = {
      width,
      height,
      color,
      depth,
      pixels,
      widthUniform,
      pixelsBindGroup: createBindGroup(this._pointPipelines.layouts.pixels, [{ buffer: pixels }]),
      resolveBindGroup: createBindGroup(this._resolvePipeline.getBindGroupLayout(0), [
        { buffer: pixels },
        { buffer: widthUniform }
      ]),
      packBindGroup: createBindGroup(this._packPipeline.getBindGroupLayout(0), [
        color.createView(),
        depth.createView(),
        { buffer: this._packUniformBuffer }
      ])
    };
    return this._targets;
  }

  private getModelResources(material: PointCloudMaterial): PointCloudModelResources {
    let resources = this._modelResources.get(material);
    if (resources === undefined) {
      resources = new PointCloudModelResources(this._device, this._pointPipelines.layouts, material);
      this._modelResources.set(material, resources);
      material.addEventListener('dispose', this._onMaterialDisposed);
    }
    return resources;
  }

  private readonly _onMaterialDisposed = (event: { target: unknown }): void =>
    this.removeModelResources(event.target as PointCloudMaterial);

  private removeModelResources(material: PointCloudMaterial): void {
    material.removeEventListener('dispose', this._onMaterialDisposed);
    this._modelResources.get(material)?.dispose();
    this._modelResources.delete(material);
  }
}

function sum(values: number[]): number {
  return values.reduce((total, value) => total + value, 0);
}

function getColorFormat(device: GPUDevice, pointBlending: boolean): GPUTextureFormat {
  if (!pointBlending) {
    return 'rgba8unorm';
  }
  // Half floats lose precision when very many points are added up in the same pixel
  return device.features.has('float32-blendable') ? 'rgba32float' : 'rgba16float';
}

/**
 * Changes a projection matrix from depth in [-1, 1] (near to far) as in WebGL, to depth in [1, 0].
 */
export function reverseDepth(projection: Matrix4): void {
  const e = projection.elements;
  for (let column = 0; column < 4; column++) {
    e[4 * column + 2] = (e[4 * column + 3] - e[4 * column + 2]) / 2;
  }
}

/**
 * Returns the elements of a projection matrix that map between view space z and depth.
 */
export function getDepthElements(projection: Matrix4): [number, number, number, number] {
  const e = projection.elements;
  return [e[10], e[14], e[11], e[15]];
}
