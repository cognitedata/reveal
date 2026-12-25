/*!
 * Copyright 2021 Cognite AS
 */

import type { CogniteClient } from '@cognite/sdk';

import type { SectorCuller } from '@reveal/cad-geometry-loaders';
import type { CadModelBudget } from '@reveal/cad-geometry-loaders';
import type { PointCloudBudget, PointCloudIntersection } from '@reveal/pointclouds';
import type { CameraManager } from '@reveal/camera-manager';

import type { CogniteCadModel } from '@reveal/cad-model';
import type { DataSource } from '@reveal/data-source';
import type { CustomObjectEffectMaterial, EdlOptions, PointCloudBackend } from '@reveal/rendering';
import { Cognite3DViewer } from './Cognite3DViewer';
import { DefaultCameraManager } from '@reveal/camera-manager';
import type { CommonModelOptions } from '@reveal/data-providers';
import { CdfModelIdentifier } from '@reveal/data-providers';
import type { Image360, Image360AnnotationFilterOptions, Image360Collection } from '@reveal/360-images';
import type { Vector2, WebGLRenderTarget, WebGLRenderer, Matrix4, Vector3 } from 'three';
import type { CustomObjectIntersection } from '@reveal/utilities';
import type { ClassicDataSourceType, DataSourceType, DMDataSourceType } from '@reveal/data-providers';

/**
 * Callback to monitor loaded requests and progress.
 * Use OnLoadingCallback instead of onProgress/onComplete.
 * @module @cognite/reveal
 *
 * @param itemsLoaded Number of items loaded so far in this batch.
 * @param itemsRequested Total number of items to load in this batch.
 * @param itemsCulled Number of items deemed unnecessary to load in this batch.
 */
export type OnLoadingCallback = (itemsLoaded: number, itemsRequested: number, itemsCulled: number) => void;

/**
 * How much geometry was drawn in a frame. Geometry that is drawn in several passes, for example when
 * point blending is enabled, is counted once per pass.
 * @beta
 */
export type RenderStatistics = {
  /** The graphics API used for point clouds. */
  pointCloudBackend: PointCloudBackend;
  drawCalls: number;
  /** Number of points, from point clouds and other point objects such as 360 image icons. */
  points: number;
  /** Number of triangles, including points that WebGPU draws as triangles. */
  triangles: number;
  lines: number;
  /** Number of vertices, where a vertex shared between several triangles is counted for each of them. */
  vertices: number;
  /** Only available when point clouds are drawn with WebGPU. */
  webGpu?: {
    /**
     * Number of points handled by a compute shader. These are points covering at most a few pixels, and
     * points outside the view. The other points are drawn as triangles.
     */
    computePoints: number;
    /** Time the GPU spent drawing point clouds. Undefined if not measured yet, or not supported. */
    gpuTimeMs: number | undefined;
    /** GPU memory used by loaded points, in bytes. */
    pointBufferBytes: number;
  };
};

/**
 * How dragging works inside a 360 image. When dragging left, `'rotateCamera'` turns the camera left,
 * while `'dragImage'` pulls the panorama left and turns the camera right. This only affects pointer
 * dragging; keyboard rotation is unchanged.
 * @beta
 */
export type Image360DragMode = 'rotateCamera' | 'dragImage';

/**
 * Some parameters of WebGLRenderer initialized with {@link Cognite3DViewer}.
 */
export type RenderParameters = {
  /**
   * Current width and height of the renderer's output canvas, in pixels.
   */
  renderSize: Vector2;
};

/**
 * Configuration for HTML-based cluster rendering of 360 image icons.
 * Passed via {@link Cognite3DViewerOptions.htmlClusterOptions}.
 * Only takes effect when {@link Cognite3DViewerOptions.enableHtmlClusters} is true.
 * @module @cognite/reveal
 */
export type HtmlClusterOptions = {
  /** Camera distance (world units) at which an occluded cluster begins to fade out.
   * @default 20
   */
  fadeStartDistance?: number;
  /** Camera distance (world units) at which an occluded cluster becomes fully invisible.
   * @default 150
   */
  fadeEndDistance?: number;
  /** Maximum distance (world units) between icons for them to be grouped into a cluster.
   * @default 11
   */
  clusterDistanceThreshold?: number;
  /** Maximum octree depth for clustering. Lower values produce fewer, larger clusters.
   * @default 2
   */
  maxOctreeDepth?: number;
};

/**
 * @module @cognite/reveal
 */
export interface Cognite3DViewerOptions {
  /** Initialized connection to CDF used to load data. */
  sdk: CogniteClient;

  /** An existing DOM element that we will render canvas into. */
  domElement?: HTMLElement;

  /** Send anonymous usage statistics. */
  logMetrics?: boolean;

  /**
   * Render to offscreen buffer instead of canvas.
   */
  renderTargetOptions?: { target: WebGLRenderTarget; autoSetSize?: boolean };

  /**
   * Style the loading indicator.
   */
  loadingIndicatorStyle?: {
    /**
     * What corner the spinner should be placed in. Defaults top topLeft.
     */
    placement: 'topLeft' | 'topRight' | 'bottomLeft' | 'bottomRight';
    /**
     * Opacity of the spinner in fractions. Valid values are between
     * 0.2 and 1.0. Defaults to 1.0.
     */
    opacity: number;
  };
  /**
   * Camera manager instance that is used for controlling the camera.
   * It is responsible for all manipulations that are done with the camera,
   * including animations and modification of state. Also, gives ability
   * to provide custom `PerspectiveCamera` instance to {@link Cognite3DViewer}.
   * Default implementation is {@link DefaultCameraManager}.
   */
  cameraManager?: CameraManager;
  /**
   * Renderer used to visualize model (optional).
   * Note that when providing a custom renderer, this should be configured with
   * `'powerPreference': 'high-performance'` for best performance.
   */
  renderer?: WebGLRenderer;

  /**
   * Generally Reveal will follow the resolution given by the size
   * of the encapsulating DOM element of the Canvas {@link Cognite3DViewerOptions.domElement}.
   * To ensure managable performance, Reveal will by default set an upper threshold to limit
   * the resolution. Setting the {@link Cognite3DViewerOptions.rendererResolutionThreshold} will
   * set this upper limit of what resolution Reveal will allow.
   *
   * @deprecated Use {@link Cognite3DViewer.setResolutionOptions} instead.
   */
  rendererResolutionThreshold?: number;

  /**
   * Hints Reveal to use a given anti-aliasing technique.
   *
   * Fast approximate anti-aliasing (FXAA) is a fast technique that will remove some, but not all aliasing effects. See
   * https://en.wikipedia.org/wiki/Fast_approximate_anti-aliasing.
   *
   * Multi-sampling anti-aliasinbg (MSAA) is a technique for taking multiple samples per pixel to avoid aliasing effects.
   * This mode requires WebGL 2. See https://www.khronos.org/opengl/wiki/Multisampling.
   *
   * The combined modes will apply both MSAA and FXAA anti-aliasing and yields the best visual result.
   *
   * When using the MSAA modes combined with FXAA Reveal will fall back to FXAA on WebGL 1. There is no fallback for the
   * "plain" MSAA modes on WebGL 1.
   *
   * Currently the default mode is FXAA, but this is subject to change.
   */
  antiAliasingHint?:
    | 'disabled'
    | 'fxaa'
    | 'msaa2+fxaa'
    | 'msaa4+fxaa'
    | 'msaa8+fxaa'
    | 'msaa16+fxaa'
    | 'msaa2'
    | 'msaa4'
    | 'msaa8'
    | 'msaa16';

  /**
   * Hints the renderer of the quality it should aim for for screen space ambient occlusion,
   * an effect creating shadows and that gives the rendered image more depth.
   */
  ssaoQualityHint?: 'medium' | 'high' | 'veryhigh' | 'disabled';

  /**
   * Point cloud visualisation effects parameteres.
   */
  pointCloudEffects?: {
    /**
     * Point blending effect, creates more "stable" texture on objects surfaces if point sizing is
     * big enough. Can cause significant decrease in performance on some machines.
     */
    pointBlending?: boolean;
    /**
     * Eye Dome Lighting (EDL) effect, considerably improves depth perception of point cloud model.
     */
    edlOptions?: Partial<EdlOptions> | 'disabled';
  };

  /**
   * Enables / disables visualizing the edges of geometry. Defaults to true.
   */
  enableEdges?: boolean;

  /**
   * Enables shadows cast by CAD geometry, and the world-space sun shading that goes with
   * them. Turning shadows on changes the CAD look even where no shadow is cast, including
   * ghosted nodes. Defaults to false. Can also be toggled at runtime through
   * {@link Cognite3DViewer.shadowsEnabled}.
   * Custom objects receive shadows when they use {@link CustomObjectEffectMaterial} and request
   * it with {@link CustomObjectEffectMaterial.setReceivesShadow}. GPU resources are only allocated
   * when first enabled.
   * @beta
   */
  enableShadows?: boolean;

  /** Callback to download stream progress. */
  onLoading?: OnLoadingCallback;

  /**
   * Allows providing a custom data source that Reveal will
   * use to load model data. Note that some features might not
   * work when implementing a custom data source. Please refer
   * to the Reveal documentation for details.
   *
   * Note that the data source must support {@link CdfModelIdentifier}.
   *
   * This cannot be used together with {@link Cognite3DViewerOptions._localModels}.
   */
  customDataSource?: DataSource;

  /**
   * Allows for controlling if geometry streaming should be halted when
   * the camera is moving. Note that this option should left to false on
   * low-end devices as more loading can cause frame drops.
   *
   * Default value is set to true.
   */
  continuousModelStreaming?: boolean;

  /**
   * Utility used to determine what parts of the model will be visible on screen and loaded.
   * This is only meant for unit testing.
   * @internal
   */
  _sectorCuller?: SectorCuller;

  /**
   * When true, the viewer will load models stored locally and ignore
   * the provided CogniteClient. This is only meant for development.
   * Note! Marked as internal so when using this in debugging you must
   * use e.g. @ts-expect-error to ignore type checks.
   * @internal
   */
  _localModels?: boolean;

  /**
   * Use the new flexible camera manager or not, default not to be used.
   * @beta
   */
  useFlexibleCameraManager?: boolean;

  /**
   * Add event listeners around, default is having event listeners.
   * @beta
   */
  hasEventListeners?: boolean;

  /**
   * Enable HTML-based cluster rendering for 360 image icons.
   * When enabled, nearby icons are grouped into cluster badges that show a count.
   * Configure appearance and thresholds via htmlClusterOptions.
   * @default false
   */
  enableHtmlClusters?: boolean;

  /**
   * Fine-grained options for HTML cluster rendering.
   * Only applies when enableHtmlClusters is true.
   * Controls the 3D clustering distance, occlusion fade range,
   * and advanced DOM rendering settings.
   * See {@link HtmlClusterOptions}.
   */
  htmlClusterOptions?: HtmlClusterOptions;

  /**
   * Show floor disc icons for nearby 360 images when the user is inside a 360 image.
   * @default false
   */
  enableFloorIcons?: boolean;

  /**
   * Initial drag mode inside 360 images. Does not affect camera controls outside 360 images.
   * Requires a connection to Cognite Data Fusion. The getter and setter for this mode throw when 360
   * image support is unavailable.
   * @default 'rotateCamera'
   * @beta
   */
  image360DragMode?: Image360DragMode;
}

/**
 * @module @cognite/reveal
 */
export type AddModelOptions<T extends DataSourceType = ClassicDataSourceType> = CommonModelOptions &
  T['modelIdentifier'];

/**
 * Add model options for models of classic format, identified by modelId and revisionId.
 */
export type ClassicAddModelOptions = AddModelOptions<ClassicDataSourceType>;

/**
 * Add model options for models of DM format, identified by revisionExternalId and revisionSpace.
 */
export type DMAddModelOptions = AddModelOptions<DMDataSourceType>;

export type AddImage360Options = {
  /**
   * An optional transformation which will be applied to all 360 images that are fetched.
   */
  collectionTransform?: Matrix4;
  /**
   * Set this to false if the 360 images' rotation is not pre-multiplied to fit the given model.
   * @default true
   */
  preMultipliedRotation?: boolean;
  /**
   * Annotation options.
   */
  annotationFilter?: Image360AnnotationFilterOptions;
};

export type CadIntersection = {
  /**
   * The intersection type.
   */
  type: 'cad';
  /**
   * The model that was intersected.
   */
  model: CogniteCadModel;
  /**
   * Coordinate of the intersection.
   */
  point: Vector3;
  /**
   * Tree index of the intersected 3D node.
   */
  treeIndex: number;
  /**
   * Distance from the camera to the intersection.
   */
  distanceToCamera: number;
};

/**
 * Options to control resolution of the viewer. This includes
 * settings for max resolution and limiting resolution when moving the camera.
 *
 * @module @cognite/reveal
 */
export type ResolutionOptions = {
  /**
   * Generally Reveal will follow the resolution given by the size
   * of the encapsulating DOM element of the Canvas {@link Cognite3DViewerOptions.domElement}.
   * To ensure managable performance, Reveal will by default set an upper threshold to limit
   * the resolution. The `maxRenderResolution` option will
   * directly control this upper limit. It corresponds to the number of pixels in the render target.
   */
  maxRenderResolution?: number;

  /**
   * A factor that will scale down the resolution when moving the camera. This can
   * be used to achieve a better user experience on devices with limited hardware.
   * Values must be greater than 0 and at most 1.
   * This factor is applied to the number of physical pixels of the canvas.
   * A value of e.g. 0.25 will approximately divide the number of pixels rendered on the screen by four.
   */
  movingCameraResolutionFactor?: number;
};

/**
 * Represents the result from {@link Cognite3DViewer.getIntersectionFromPixel}.
 * @module @cognite/reveal
 */
export type Intersection<T extends DataSourceType = ClassicDataSourceType> =
  CadIntersection | PointCloudIntersection<T>;

/**
 * Represents the result from a 360 intersection test.
 * @module @cognite/reveal
 * @beta
 */
export type Image360IconIntersection<T extends DataSourceType = DataSourceType> = {
  /**
   * The intersection type.
   */
  type: 'image360Icon';
  /**
   * The image360 that was intersected.
   */
  image360: Image360<T>;
  /**
   * The image360 collection that was intersected.
   */
  image360Collection: Image360Collection<T>;
  /**
   * Coordinate of the intersection.
   */
  point: Vector3;
  /**
   * Distance from the camera to the intersection.
   */
  distanceToCamera: number;
};

/**
 * Represents the result from a 360 cluster intersection test.
 * @module @cognite/reveal
 * @beta
 */
export type Image360ClusterIntersection<T extends DataSourceType = DataSourceType> = {
  /**
   * The intersection type.
   */
  type: 'image360Cluster';
  /**
   * The image360 collection containing the cluster.
   */
  image360Collection: Image360Collection<T>;
  /**
   * The world position of the cluster centroid.
   */
  clusterPosition: Vector3;
  /**
   * The number of icons in the cluster.
   */
  clusterSize: number;
  /**
   * The image360 entities in the cluster.
   */
  clusterIcons: Image360<T>[];
  /**
   * Distance from the camera to the cluster.
   */
  distanceToCamera: number;
};

/**
 * Represents the result from {@link Cognite3DViewer.getAnyIntersectionFromPixel}.
 * @module @cognite/reveal
 * @beta
 */
export type AnyIntersection<T extends DataSourceType = DataSourceType> =
  | CadIntersection
  | PointCloudIntersection<T>
  | Image360IconIntersection<T>
  | Image360ClusterIntersection<T>
  | CustomObjectIntersection;

/**
 * @module @cognite/reveal
 */
export type { CameraConfiguration } from '@reveal/utilities';

export type { CadModelBudget, PointCloudBudget, EdlOptions, PointCloudIntersection };
