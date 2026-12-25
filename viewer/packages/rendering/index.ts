/**
 * Copyright 2021 Cognite AS
 */

export type { CadMaterial } from './src/CadMaterialManager';
export { CadMaterialManager, createCadMaterial } from './src/CadMaterialManager';
export { PointCloudMaterialManager } from './src/PointCloudMaterialManager';

export type { RenderOptions, SsaoParameters, EdlOptions } from './src/rendering/types';
export { defaultRenderOptions, SsaoSampleQuality, AntiAliasingMode } from './src/rendering/types';
export { shouldApplyEdl } from './src/render-pipeline-providers/pointCloudParameterUtils';

export * from './src/pointcloud-rendering/constants';
export * from './src/pointcloud-rendering/enums';
export type * from './src/pointcloud-rendering/types';
export type * from './src/pointcloud-rendering/PointCloudObjectIdMaps';
export { DEFAULT_CLASSIFICATION } from './src/pointcloud-rendering/classification';

export { RenderMode } from './src/rendering/RenderMode';
export { RenderLayer, setModelRenderLayers } from './src/utilities/renderUtilities';
export type { StyledTreeIndexSets } from './src/utilities/types';

export { type Materials, initializeDefinesAndUniforms, forEachMaterial } from './src/rendering/materials';
export type { OctreeMaterialParams } from './src/pointcloud-rendering';
export { PointCloudMaterial } from './src/pointcloud-rendering';
export {
  CustomObjectEffectMaterial,
  CadShadowReceiverForCustomObjectMaterial,
  type TextureVariationType
} from './src/rendering/CustomObjectEffectMaterial';

export { DefaultRenderPipelineProvider } from './src/render-pipeline-providers/DefaultRenderPipelineProvider';
export { CadGeometryRenderModePipelineProvider } from './src/render-pipeline-providers/CadGeometryRenderModePipelineProvider';

export { BasicPipelineExecutor } from './src/pipeline-executors/BasicPipelineExecutor';
export type { RenderPipelineExecutor } from './src/RenderPipelineExecutor';
export type { RenderPipelineProvider } from './src/RenderPipelineProvider';
export { ResizeHandler } from './src/ResizeHandler';
export type { PointCloudBackend, WebGpuPointCloudStatistics } from './src/webgpu/types';
export type { SettableRenderTarget } from './src/rendering/SettableRenderTarget';
