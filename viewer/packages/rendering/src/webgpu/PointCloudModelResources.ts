/*!
 * Copyright 2026 Cognite AS
 */

import type { Camera, Texture, Vector2 } from 'three';
import { Color, Matrix3, Plane, SRGBColorSpace } from 'three';
import type { PointCloudMaterial } from '../pointcloud-rendering';
import { BUFFER_USAGE } from './constants';
import { PointBufferCache } from './PointBufferCache';
import type { PointBindGroupLayouts } from './PointPipelines';

// ModelUniforms in pointcloud.wgsl, whose size is a multiple of 16 bytes
const UNIFORM_COUNT = 36;
const VEC4_BYTE_SIZE = 16;
const CLASS_COUNT = 256;
const GRADIENT_SIZE = 64;

type TextureUpload = { texture: Texture; version: number };

/**
 * The WebGPU copy of what a {@link PointCloudMaterial} holds: point size and color settings,
 * clipping planes, and the lookup tables for object styling, classes, colors and level of detail.
 * Also holds the points of the model.
 */
export class PointCloudModelResources {
  readonly pointBuffers: PointBufferCache;

  private readonly _device: GPUDevice;
  private readonly _material: PointCloudMaterial;
  private readonly _layouts: PointBindGroupLayouts;

  private readonly _uniformBuffer: GPUBuffer;
  private readonly _visibleNodesBuffer: GPUBuffer;
  private readonly _objectStylesBuffer: GPUBuffer;
  private readonly _classificationBuffer: GPUBuffer;
  private readonly _gradientBuffer: GPUBuffer;
  private _clippingPlanesBuffer: GPUBuffer;
  private _bindGroup: GPUBindGroup | undefined;

  private readonly _lastUploads = new Map<GPUBuffer, TextureUpload>();

  private readonly _uniformData = new ArrayBuffer(UNIFORM_COUNT * 4);
  private readonly _uniformFloats = new Float32Array(this._uniformData);
  private readonly _uniformUints = new Uint32Array(this._uniformData);
  private readonly _viewNormalMatrix = new Matrix3();
  private readonly _viewPlane = new Plane();

  constructor(device: GPUDevice, layouts: PointBindGroupLayouts, material: PointCloudMaterial) {
    this._device = device;
    this._material = material;
    this._layouts = layouts;
    this.pointBuffers = new PointBufferCache(device, layouts);

    this._uniformBuffer = this.createUniformBuffer(this._uniformData.byteLength);
    this._classificationBuffer = this.createUniformBuffer(CLASS_COUNT * 4);
    this._gradientBuffer = this.createUniformBuffer(GRADIENT_SIZE * VEC4_BYTE_SIZE);
    this._visibleNodesBuffer = this.createStorageBuffer(getTextureBytes(material.uniforms.visibleNodes.value).length);
    this._objectStylesBuffer = this.createStorageBuffer(getTextureBytes(material.uniforms.objectIdLUT.value).length);
    this._clippingPlanesBuffer = this.createStorageBuffer(VEC4_BYTE_SIZE);
  }

  get bindGroup(): GPUBindGroup {
    this._bindGroup ??= this._device.createBindGroup({
      layout: this._layouts.model,
      entries: [
        this._uniformBuffer,
        this._classificationBuffer,
        this._gradientBuffer,
        this._visibleNodesBuffer,
        this._objectStylesBuffer,
        this._clippingPlanesBuffer
      ].map((buffer, binding) => ({ binding, resource: { buffer } }))
    });
    return this._bindGroup;
  }

  /**
   * Brings the GPU data up to date with the material.
   * @param camera Camera to render with.
   * @param projection Elements of the projection matrix, with reversed depth.
   * @param resolution Size of the render target in pixels.
   * @param maxComputeSize Size in pixels of the largest points to draw with the compute shader.
   */
  update(camera: Camera, projection: ArrayLike<number>, resolution: Vector2, maxComputeSize: number): void {
    const { uniforms } = this._material;

    // Applies pending changes to object styling
    this._material.objectAppearanceTexture.onBeforeRender();

    this.uploadIfChanged(this._visibleNodesBuffer, uniforms.visibleNodes.value, getTextureBytes);
    this.uploadIfChanged(this._objectStylesBuffer, uniforms.objectIdLUT.value, getTextureBytes);
    // All rows of the texture are equal
    this.uploadIfChanged(this._classificationBuffer, uniforms.classificationLUT.value, texture =>
      getTextureBytes(texture).slice(0, CLASS_COUNT * 4)
    );
    this.uploadIfChanged(this._gradientBuffer, uniforms.gradient.value, getGradientColors);

    const clippingPlaneCount = this.updateClippingPlanes(camera);

    this._uniformFloats.set(projection, 0);
    this._uniformFloats.set(
      [
        resolution.x,
        resolution.y,
        Math.tan(uniforms.fov.value / 2),
        uniforms.size.value,
        uniforms.minSize.value,
        uniforms.maxSize.value,
        uniforms.spacing.value,
        uniforms.octreeSize.value,
        uniforms.heightMin.value,
        uniforms.heightMax.value,
        uniforms.intensityRange.value[0],
        uniforms.intensityRange.value[1],
        uniforms.intensityGamma.value,
        uniforms.intensityContrast.value,
        uniforms.intensityBrightness.value
      ],
      16
    );
    this._uniformUints[31] = clippingPlaneCount;
    this._uniformFloats[32] = maxComputeSize;
    this._device.queue.writeBuffer(this._uniformBuffer, 0, this._uniformData);
  }

  dispose(): void {
    this.pointBuffers.dispose();
    this._uniformBuffer.destroy();
    this._visibleNodesBuffer.destroy();
    this._objectStylesBuffer.destroy();
    this._classificationBuffer.destroy();
    this._gradientBuffer.destroy();
    this._clippingPlanesBuffer.destroy();
  }

  private updateClippingPlanes(camera: Camera): number {
    const planes = this._material.clippingPlanes ?? [];
    if (planes.length === 0) {
      return 0;
    }

    const byteSize = planes.length * VEC4_BYTE_SIZE;
    if (byteSize > this._clippingPlanesBuffer.size) {
      this._clippingPlanesBuffer.destroy();
      this._clippingPlanesBuffer = this.createStorageBuffer(byteSize);
      this._bindGroup = undefined;
    }

    this._viewNormalMatrix.getNormalMatrix(camera.matrixWorldInverse);
    const data = new Float32Array(planes.length * 4);
    planes.forEach((plane, i) => {
      const { normal, constant } = this._viewPlane
        .copy(plane)
        .applyMatrix4(camera.matrixWorldInverse, this._viewNormalMatrix);
      data.set([normal.x, normal.y, normal.z, constant], i * 4);
    });
    this._device.queue.writeBuffer(this._clippingPlanesBuffer, 0, data);
    return planes.length;
  }

  private uploadIfChanged(
    buffer: GPUBuffer,
    texture: Texture,
    getData: (texture: Texture) => Uint8Array<ArrayBuffer> | Float32Array<ArrayBuffer>
  ): void {
    const lastUpload = this._lastUploads.get(buffer);
    if (lastUpload?.texture === texture && lastUpload.version === texture.version) {
      return;
    }
    this._device.queue.writeBuffer(buffer, 0, getData(texture));
    this._lastUploads.set(buffer, { texture, version: texture.version });
  }

  private createUniformBuffer(byteSize: number): GPUBuffer {
    return this._device.createBuffer({ size: byteSize, usage: BUFFER_USAGE.UNIFORM | BUFFER_USAGE.COPY_DST });
  }

  private createStorageBuffer(byteSize: number): GPUBuffer {
    return this._device.createBuffer({ size: byteSize, usage: BUFFER_USAGE.STORAGE | BUFFER_USAGE.COPY_DST });
  }
}

function getTextureBytes(texture: Texture): Uint8Array<ArrayBuffer> {
  return (texture.image as { data: Uint8Array<ArrayBuffer> }).data;
}

/**
 * Reads the colors along the diagonal of the gradient canvas, which is the direction it varies in.
 */
function getGradientColors(texture: Texture): Float32Array<ArrayBuffer> {
  const canvas = texture.image as HTMLCanvasElement;
  const pixels = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.width).data;
  const colors = new Float32Array(GRADIENT_SIZE * 4);
  const color = new Color();
  for (let i = 0; i < GRADIENT_SIZE; i++) {
    const pixel = Math.floor(((i + 0.5) / GRADIENT_SIZE) * canvas.width);
    const [r, g, b] = pixels.subarray(4 * pixel * (canvas.width + 1));
    // WebGL makes the same conversion when sampling, since the texture is marked as sRGB
    color.setRGB(r / 255, g / 255, b / 255, SRGBColorSpace).toArray(colors, 4 * i);
  }
  return colors;
}
