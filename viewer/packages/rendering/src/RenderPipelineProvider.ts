/*!
 * Copyright 2022 Cognite AS
 */

import type { WebGLRenderer, Vector3 } from 'three';
import type { RenderPass } from './RenderPass';
import type { PointCloudBackend, WebGpuPointCloudStatistics } from './webgpu/types';

/**
 * Defines a provider that provides a set of renderpasses
 * in the form of a generator.
 * Note that though a render pipeline may be terminated early
 * skipping any passes may yield undefined behaviour for following
 * render passes given some dependency.
 */
export interface RenderPipelineProvider {
  pipeline(renderer: WebGLRenderer): Generator<RenderPass>;
  dispose(): void;
  shadowsEnabled?: boolean;
  setShadowFocus?(focus: Vector3): void;
  readonly needsRedraw?: boolean;
  readonly pointCloudBackend?: PointCloudBackend;
  setPointCloudBackend?(backend: PointCloudBackend): Promise<void>;
  /** What was drawn with WebGPU in the last frame, or undefined if WebGPU was not used. */
  readonly webGpuPointCloudStatistics?: WebGpuPointCloudStatistics;
}
