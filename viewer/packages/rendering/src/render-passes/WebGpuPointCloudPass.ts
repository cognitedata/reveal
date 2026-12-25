/*!
 * Copyright 2026 Cognite AS
 */

import type { Object3D, PerspectiveCamera, WebGLRenderTarget, WebGLRenderer, Mesh } from 'three';
import {
  AlwaysDepth,
  GLSL3,
  NearestFilter,
  NoBlending,
  Points,
  RawShaderMaterial,
  Texture,
  Vector2,
  Vector4
} from 'three';
import type { SceneHandler } from '@reveal/utilities';
import type { RenderPass } from '../RenderPass';
import { DEFAULT_POINTCLOUD_GAP_FILL_MIN_COVERAGE_WEIGHT } from '../pointcloud-rendering/constants';
import { PointCloudMaterial } from '../pointcloud-rendering';
import { webGpuPointCloudShaders } from '../rendering/shaders';
import { createFullScreenTriangleMesh } from '../utilities/renderUtilities';
import type { WebGpuPointCloudRenderer } from '../webgpu/WebGpuPointCloudRenderer';
import { getDepthElements } from '../webgpu/WebGpuPointCloudRenderer';
import type { PointCloudPoints, WebGpuPointCloudStatistics } from '../webgpu/types';

type PointCloudOutputTargets = {
  logDepthAndDepthOutput: WebGLRenderTarget;
  output: WebGLRenderTarget;
};

/**
 * Draws the point clouds with WebGPU, and copies the result into the same WebGL render targets as
 * the WebGL point cloud passes write to.
 */
export class WebGpuPointCloudPass implements RenderPass {
  readonly renderer: WebGpuPointCloudRenderer;

  private readonly _sceneHandler: SceneHandler;
  private readonly _targets: PointCloudOutputTargets;
  private readonly _canvasTexture: Texture;
  private readonly _uniforms: Record<string, { value: unknown }>;
  private readonly _copyMesh: Mesh;
  private readonly _copyWeightedColorMesh: Mesh;

  constructor(sceneHandler: SceneHandler, renderer: WebGpuPointCloudRenderer, targets: PointCloudOutputTargets) {
    this._sceneHandler = sceneHandler;
    this.renderer = renderer;
    this._targets = targets;

    this._canvasTexture = new Texture(renderer.canvas);
    this._canvasTexture.minFilter = NearestFilter;
    this._canvasTexture.magFilter = NearestFilter;
    this._canvasTexture.generateMipmaps = false;
    this._canvasTexture.flipY = false;

    this._uniforms = {
      tWebGpu: { value: this._canvasTexture },
      height: { value: 1 },
      projectionDepth: { value: new Vector4() },
      // Anything below the limit makes gap filling treat the pixel as a gap
      weakCoverageWeight: { value: 0.5 * DEFAULT_POINTCLOUD_GAP_FILL_MIN_COVERAGE_WEIGHT }
    };
    this._copyMesh = this.createCopyMesh({});
    this._copyWeightedColorMesh = this.createCopyMesh({ output_weighted_color: true });
  }

  get statistics(): WebGpuPointCloudStatistics {
    return this.renderer.statistics;
  }

  supportsResolution(resolution: Vector2): boolean {
    return this.renderer.supportsResolution(resolution);
  }

  render(renderer: WebGLRenderer, camera: PerspectiveCamera): void {
    if (camera.parent === null) {
      camera.updateMatrixWorld();
    }

    const { canvas } = this.renderer;
    const previousSize = new Vector2(canvas.width, canvas.height);
    const resolution = new Vector2(this._targets.output.width, this._targets.output.height);
    this.renderer.render(this.getVisibleNodes(), camera, resolution);

    if (canvas.width !== previousSize.x || canvas.height !== previousSize.y) {
      // The size of a texture cannot change once it has been uploaded
      this._canvasTexture.dispose();
    }
    this._canvasTexture.needsUpdate = true;
    this._uniforms.height.value = resolution.y;
    (this._uniforms.projectionDepth.value as Vector4).fromArray(getDepthElements(camera.projectionMatrix));

    // Eye-dome lighting also reads empty pixels, so the clear colors must be the same as for the WebGL passes
    if (this.renderer.pointBlending) {
      this.copyTo(renderer, this._targets.logDepthAndDepthOutput, this._copyMesh, camera);
      renderer.setClearColor('#000000', 0.0);
      this.copyTo(renderer, this._targets.output, this._copyWeightedColorMesh, camera);
    } else {
      this.copyTo(renderer, this._targets.output, this._copyMesh, camera);
    }
  }

  dispose(): void {
    this._canvasTexture.dispose();
    for (const mesh of [this._copyMesh, this._copyWeightedColorMesh]) {
      mesh.geometry.dispose();
      (mesh.material as RawShaderMaterial).dispose();
    }
    this.renderer.dispose();
  }

  private copyTo(renderer: WebGLRenderer, target: WebGLRenderTarget, mesh: Mesh, camera: PerspectiveCamera): void {
    const cameraMask = camera.layers.mask;
    try {
      camera.layers.enableAll();
      renderer.setRenderTarget(target);
      renderer.render(mesh, camera);
    } finally {
      camera.layers.mask = cameraMask;
    }
  }

  private getVisibleNodes(): PointCloudPoints[] {
    const nodes: PointCloudPoints[] = [];
    this._sceneHandler.pointCloudModels.forEach(({ pointCloudNode }) =>
      pointCloudNode.traverseVisible(object => {
        if (isPointCloudPoints(object)) {
          nodes.push(object);
        }
      })
    );
    return nodes;
  }

  private createCopyMesh(defines: Record<string, boolean>): Mesh {
    return createFullScreenTriangleMesh(
      new RawShaderMaterial({
        vertexShader: webGpuPointCloudShaders.unpack.vertex,
        fragmentShader: webGpuPointCloudShaders.unpack.fragment,
        uniforms: this._uniforms,
        defines,
        glslVersion: GLSL3,
        blending: NoBlending,
        depthFunc: AlwaysDepth
      })
    );
  }
}

function isPointCloudPoints(object: Object3D): object is PointCloudPoints {
  return object instanceof Points && object.material instanceof PointCloudMaterial;
}
