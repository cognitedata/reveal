/*!
 * Copyright 2026 Cognite AS
 */

import { PointShape } from '../pointcloud-rendering/enums';
import type { PointCloudMaterial } from '../pointcloud-rendering';
import { webGpuPointCloudShaders } from '../rendering/shaders';
import { SHADER_STAGE } from './constants';

export const DEPTH_FORMAT = 'depth32float';

/**
 * - `opaque`: the nearest point covers the pixel.
 * - `blendDepth` and `blendColor`: points close to the nearest one are blended, which takes two passes.
 */
export type TrianglePassType = 'opaque' | 'blendDepth' | 'blendColor';

export type ComputePassType = 'computeDepth' | 'computeColor';

export type PointBindGroupLayouts = {
  jobs: GPUBindGroupLayout;
  model: GPUBindGroupLayout;
  page: GPUBindGroupLayout;
  /** Depth and color of each pixel. */
  pixels: GPUBindGroupLayout;
  writePointLists: GPUBindGroupLayout;
  readPointLists: GPUBindGroupLayout;
};

/**
 * Creates the pipelines for drawing points, with one variant for each combination of color type, size type and shape.
 */
export class PointPipelines {
  readonly layouts: PointBindGroupLayouts;
  /** Has to run before the other pipelines. */
  readonly jobsPipeline: GPUComputePipeline;

  private readonly _device: GPUDevice;
  private readonly _colorFormat: GPUTextureFormat;
  private readonly _computeShader: GPUShaderModule;
  private readonly _triangleShader: GPUShaderModule;
  private readonly _computeLayouts: Record<ComputePassType, GPUPipelineLayout>;
  private readonly _triangleLayout: GPUPipelineLayout;
  private readonly _computePipelines = new Map<string, GPUComputePipeline>();
  private readonly _trianglePipelines = new Map<string, GPURenderPipeline>();

  constructor(device: GPUDevice, colorFormat: GPUTextureFormat) {
    this._device = device;
    this._colorFormat = colorFormat;
    this._computeShader = device.createShaderModule({ code: webGpuPointCloudShaders.compute });
    this._triangleShader = device.createShaderModule({ code: webGpuPointCloudShaders.triangles });

    const allStages = SHADER_STAGE.VERTEX | SHADER_STAGE.FRAGMENT | SHADER_STAGE.COMPUTE;
    const readStages = SHADER_STAGE.VERTEX | SHADER_STAGE.COMPUTE;
    const createLayout = (visibility: number, types: GPUBufferBindingType[]) =>
      device.createBindGroupLayout({
        entries: types.map((type, binding) => ({ binding, visibility, buffer: { type } }))
      });
    const readOnly = 'read-only-storage';

    // A shader can be sure to have only 8 storage buffers, which the two compute passes use all of
    this.layouts = {
      jobs: createLayout(SHADER_STAGE.COMPUTE, [readOnly, 'storage', 'uniform']),
      model: device.createBindGroupLayout({
        entries: [
          { binding: 0, visibility: allStages, buffer: { type: 'uniform' } },
          { binding: 1, visibility: readStages, buffer: { type: 'uniform' } },
          { binding: 2, visibility: readStages, buffer: { type: 'uniform' } },
          { binding: 3, visibility: readStages, buffer: { type: readOnly } },
          { binding: 4, visibility: readStages, buffer: { type: readOnly } },
          { binding: 5, visibility: readStages, buffer: { type: readOnly } }
        ]
      }),
      page: createLayout(readStages, [readOnly, readOnly, readOnly]),
      pixels: createLayout(SHADER_STAGE.COMPUTE, ['storage']),
      writePointLists: createLayout(SHADER_STAGE.COMPUTE, ['storage']),
      readPointLists: createLayout(readStages, [readOnly])
    };

    const { jobs, model, page, pixels, writePointLists, readPointLists } = this.layouts;
    this.jobsPipeline = device.createComputePipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [jobs] }),
      compute: { module: device.createShaderModule({ code: webGpuPointCloudShaders.jobs }), entryPoint: 'createJobs' }
    });
    this._computeLayouts = {
      computeDepth: device.createPipelineLayout({ bindGroupLayouts: [model, page, pixels, writePointLists] }),
      computeColor: device.createPipelineLayout({ bindGroupLayouts: [model, page, pixels, readPointLists] })
    };
    this._triangleLayout = device.createPipelineLayout({ bindGroupLayouts: [model, page, readPointLists] });
  }

  getComputePipeline(passType: ComputePassType, material: PointCloudMaterial): GPUComputePipeline {
    const { pointColorType, pointSizeType, shape } = material;
    return getOrCreate(this._computePipelines, [passType, pointColorType, pointSizeType, shape], () =>
      this._device.createComputePipeline({
        layout: this._computeLayouts[passType],
        compute: {
          module: this._computeShader,
          entryPoint: passType,
          constants: { COLOR_TYPE: pointColorType, SIZE_TYPE: pointSizeType, SHAPE: shape }
        }
      })
    );
  }

  getTrianglePipeline(passType: TrianglePassType, material: PointCloudMaterial): GPURenderPipeline {
    const { pointColorType, pointSizeType } = material;
    // Blending always uses circles, as in WebGL
    const shape = passType === 'opaque' ? material.shape : PointShape.Circle;
    return getOrCreate(this._trianglePipelines, [passType, pointColorType, pointSizeType, shape], () =>
      this.createTrianglePipeline(passType, shape, { COLOR_TYPE: pointColorType, SIZE_TYPE: pointSizeType })
    );
  }

  private createTrianglePipeline(
    passType: TrianglePassType,
    shape: PointShape,
    types: Record<string, number>
  ): GPURenderPipeline {
    const additive: GPUBlendComponent = { operation: 'add', srcFactor: 'src-alpha', dstFactor: 'one' };
    const fragments: Record<TrianglePassType, { entryPoint: string; target: GPUColorTargetState }> = {
      opaque: {
        entryPoint: shape === PointShape.Paraboloid ? 'fragmentParaboloid' : 'fragmentMain',
        target: { format: this._colorFormat }
      },
      blendDepth: { entryPoint: 'fragmentMain', target: { format: this._colorFormat, writeMask: 0 } },
      blendColor: {
        entryPoint: 'fragmentWeighted',
        target: { format: this._colorFormat, blend: { color: additive, alpha: additive } }
      }
    };
    const { entryPoint, target } = fragments[passType];

    return this._device.createRenderPipeline({
      layout: this._triangleLayout,
      vertex: {
        module: this._triangleShader,
        entryPoint: 'vertexMain',
        constants: { ...types, SHAPE: shape, BLENDING_DEPTH_PASS: passType === 'blendDepth' ? 1 : 0 }
      },
      fragment: {
        module: this._triangleShader,
        entryPoint,
        constants: { SHAPE: shape, COLOR_TYPE: types.COLOR_TYPE },
        targets: [target]
      },
      primitive: { topology: 'triangle-list' },
      depthStencil: {
        format: DEPTH_FORMAT,
        depthCompare: 'greater-equal',
        depthWriteEnabled: passType !== 'blendColor'
      }
    });
  }
}

function getOrCreate<T>(pipelines: Map<string, T>, keyParts: (string | number)[], create: () => T): T {
  const key = keyParts.join('_');
  let pipeline = pipelines.get(key);
  if (pipeline === undefined) {
    pipeline = create();
    pipelines.set(key, pipeline);
  }
  return pipeline;
}
