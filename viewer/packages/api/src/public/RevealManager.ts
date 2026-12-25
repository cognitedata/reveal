/*!
 * Copyright 2021 Cognite AS
 */

import type { Matrix4, PerspectiveCamera, Plane, Quaternion, Vector3, WebGLRenderTarget } from 'three';

import { isEqual } from 'lodash-es';

import type { Subscription } from 'rxjs';
import { combineLatest, fromEventPattern } from 'rxjs';
import type { PointCloudBudget } from './types';

import type { GeometryFilter, CadModelSectorLoadStatistics, CadNode } from '@reveal/cad-model';
import type { PointCloudManager, PointCloudNode } from '@reveal/pointclouds';
import type { SupportedModelTypes, LoadingState } from '@reveal/model-base';
import type { CadManager, CadModelBudget } from '@reveal/cad-geometry-loaders';
import type { NodeAppearanceProvider } from '@reveal/cad-styling';
import type {
  PointCloudBackend,
  RenderMode,
  RenderPipelineExecutor,
  CadMaterialManager,
  RenderPipelineProvider,
  ResizeHandler,
  SettableRenderTarget,
  WebGpuPointCloudStatistics
} from '@reveal/rendering';
import type { PickCacheInvalidator } from '@reveal/utilities';
import { assertNever, EventTrigger } from '@reveal/utilities';
import type { CameraManager } from '@reveal/camera-manager';

import type { DataSourceType, File3dFormat, InternalDataSourceType } from '@reveal/data-providers';
import { createModelIdentifier } from '@reveal/data-providers';
import type { AddModelOptionsWithModelRevisionId } from '../../../data-providers/src/utilities/internalAddModelOptions';

/* eslint-disable jsdoc/require-jsdoc */

export type AddCadModelOptions = {
  nodeAppearanceProvider?: NodeAppearanceProvider;
  geometryFilter?: GeometryFilter;
  outputFormat?: File3dFormat;
};

/**
 * Handler for events about data being loaded.
 */
export type LoadingStateChangeListener = (loadingState: LoadingState) => any;

/** What a pick depends on: where the camera is, which way it looks, and how it projects. */
type CameraSnapshot = { position: Vector3; rotation: Quaternion; projection: Matrix4 };

export class RevealManager {
  private readonly _cadManager: CadManager;
  private readonly _pointCloudManager: PointCloudManager;
  private readonly _pipelineExecutor: RenderPipelineExecutor;
  private readonly _renderPipeline: RenderPipelineProvider & SettableRenderTarget;
  private readonly _resizeHandler: ResizeHandler;

  private _cameraInMotion: boolean = false;
  // State of the camera at the last pick cache invalidation. The camera manager also reports camera changes where the
  // camera itself did not move, such as setting the orbit target on click, which does not change what is picked.
  private _lastCameraSnapshot: CameraSnapshot | undefined;
  private readonly _pickCacheInvalidator: PickCacheInvalidator;

  private _isDisposed = false;
  private readonly _subscriptions;
  private readonly _events = {
    loadingStateChanged: new EventTrigger<LoadingStateChangeListener>()
  };

  private readonly _cameraManager: CameraManager;

  private readonly _onCameraChange: (position: Vector3, target: Vector3) => void;
  private readonly _onCameraStop: () => void;

  constructor(
    cadManager: CadManager,
    pointCloudManager: PointCloudManager,
    pipelineExecutor: RenderPipelineExecutor,
    renderPipeline: RenderPipelineProvider & SettableRenderTarget,
    resizeHandler: ResizeHandler,
    cameraManager: CameraManager,
    pickCacheInvalidator: PickCacheInvalidator
  ) {
    this._pickCacheInvalidator = pickCacheInvalidator;
    this._pipelineExecutor = pipelineExecutor;
    this._renderPipeline = renderPipeline;
    this._cadManager = cadManager;
    this._pointCloudManager = pointCloudManager;
    this._resizeHandler = resizeHandler;
    this._subscriptions = this.initLoadingStateObserver(this._cadManager, this._pointCloudManager);

    this._cameraManager = cameraManager;
    this._onCameraChange = (_position: Vector3, _target: Vector3) => {
      this._cameraInMotion = true;
      this.requestPickCacheInvalidationIfCameraChanged();
    };
    this._onCameraStop = () => {
      this._cameraInMotion = false;
    };
    this._cameraManager.on('cameraChange', this._onCameraChange);
    this._cameraManager.on('cameraStop', this._onCameraStop);
  }

  public dispose(): void {
    if (this._isDisposed) {
      return;
    }
    this._cadManager.dispose();
    this._pointCloudManager.dispose();
    this._pipelineExecutor.dispose();
    this._renderPipeline.dispose();
    this._resizeHandler.dispose();
    this._subscriptions.unsubscribe();
    this._isDisposed = true;

    this._cameraManager.off('cameraChange', this._onCameraChange);
    this._cameraManager.off('cameraStop', this._onCameraStop);
  }

  public requestRedraw(): void {
    this._cadManager.requestRedraw();
    this._pointCloudManager.requestRedraw();
  }

  public resetRedraw(): void {
    this._cadManager.resetRedraw();
    this._pointCloudManager.resetRedraw();
    this._resizeHandler.resetRedraw();
  }

  public setOutputRenderTarget(target: WebGLRenderTarget | null, autoSizeRenderTarget?: boolean): void {
    this._renderPipeline.setOutputRenderTarget(target, autoSizeRenderTarget);
  }

  get materialManager(): CadMaterialManager {
    return this._cadManager.materialManager;
  }

  get needsRedraw(): boolean {
    return (
      this._cadManager.needsRedraw ||
      this._pointCloudManager.needsRedraw ||
      this._resizeHandler.needsRedraw ||
      (this._renderPipeline.needsRedraw ?? false)
    );
  }

  /**
   * Flag that is set whenever something that can change what a pick hits changes. See {@link PickCacheInvalidator}.
   */
  get pickCacheInvalidator(): PickCacheInvalidator {
    return this._pickCacheInvalidator;
  }

  get cameraInMotion(): boolean {
    return this._cameraInMotion;
  }

  public update(camera: PerspectiveCamera): void {
    this._cadManager.updateCamera(camera, this._cameraInMotion);

    if (this._cameraInMotion) {
      this._pointCloudManager.updateCamera(camera);
    }
  }

  public get cadBudget(): CadModelBudget {
    return this._cadManager.budget;
  }

  public set cadBudget(budget: CadModelBudget) {
    this._cadManager.budget = budget;
  }

  public get cadLoadedStatistics(): CadModelSectorLoadStatistics {
    return this._cadManager.loadedStatistics;
  }

  public get cadRenderMode(): RenderMode {
    return this._cadManager.renderMode;
  }

  public set cadRenderMode(renderMode: RenderMode) {
    this._cadManager.renderMode = renderMode;
  }

  public get shadowsEnabled(): boolean {
    return this._renderPipeline.shadowsEnabled ?? false;
  }

  public set shadowsEnabled(enabled: boolean) {
    this._renderPipeline.shadowsEnabled = enabled;
  }

  public get pointCloudBackend(): PointCloudBackend {
    return this._renderPipeline.pointCloudBackend ?? 'webgl2';
  }

  public async setPointCloudBackend(backend: PointCloudBackend): Promise<void> {
    await this._renderPipeline.setPointCloudBackend?.(backend);
  }

  public get webGpuPointCloudStatistics(): WebGpuPointCloudStatistics | undefined {
    return this._renderPipeline.webGpuPointCloudStatistics;
  }

  public get pointCloudBudget(): PointCloudBudget {
    return { numberOfPoints: this._pointCloudManager.pointBudget };
  }

  public set pointCloudBudget(budget: PointCloudBudget) {
    this._pointCloudManager.pointBudget = budget.numberOfPoints;
  }

  public set clippingPlanes(clippingPlanes: Plane[]) {
    this._cadManager.clippingPlanes = clippingPlanes;
    this._pointCloudManager.clippingPlanes = clippingPlanes;
  }

  public get clippingPlanes(): Plane[] {
    return this._cadManager.clippingPlanes;
  }

  public on(event: 'loadingStateChanged', listener: LoadingStateChangeListener): void {
    switch (event) {
      case 'loadingStateChanged':
        this._events.loadingStateChanged.subscribe(listener as LoadingStateChangeListener);
        break;

      default:
        throw new Error(`Unsupported event '${event}'`);
    }
  }

  public off(event: 'loadingStateChanged', listener: LoadingStateChangeListener): void {
    switch (event) {
      case 'loadingStateChanged':
        this._events.loadingStateChanged.unsubscribe(listener as LoadingStateChangeListener);
        break;

      default:
        throw new Error(`Unsupported event '${event}'`);
    }
  }

  public getResolutionThreshold(): number {
    return this._resizeHandler.getStoppedCameraResolutionThreshold();
  }

  public setResolutionThreshold(threshold: number): void {
    this._resizeHandler.setResolutionThreshold(threshold);
    this.requestRedraw();
  }

  public getMovingCameraResolutionFactor(): number {
    return this._resizeHandler.getMovingCameraResolutionFactor();
  }

  public setMovingCameraResolutionFactor(factor: number): void {
    this._resizeHandler.setMovingCameraResolutionFactor(factor);
    this.requestRedraw();
  }

  public render(camera: PerspectiveCamera): void {
    this._resizeHandler.handleResize(camera);
    this._pointCloudManager.requestPickCacheInvalidationOnUpdatedData();
    this._renderPipeline.setShadowFocus?.(this._cameraManager.getCameraState().target);
    this._pipelineExecutor.render(this._renderPipeline, camera);
    this.resetRedraw();
  }

  public addModel<T extends InternalDataSourceType>(
    type: 'cad',
    modelIdentifier: AddModelOptionsWithModelRevisionId<T>,
    options?: AddCadModelOptions
  ): Promise<CadNode>;
  public addModel<T extends DataSourceType>(
    type: 'pointcloud',
    modelIdentifier: AddModelOptionsWithModelRevisionId<T>
  ): Promise<PointCloudNode<T>>;
  public async addModel<T extends DataSourceType>(
    type: SupportedModelTypes,
    modelIdentifier: AddModelOptionsWithModelRevisionId<T>,
    options?: AddCadModelOptions
  ): Promise<PointCloudNode<T> | CadNode> {
    switch (type) {
      case 'cad': {
        return this._cadManager.addModel(
          createModelIdentifier(
            { ...modelIdentifier, ...modelIdentifier.classicModelRevisionId },
            options?.outputFormat
          ),
          options?.geometryFilter,
          options?.outputFormat
        );
      }

      case 'pointcloud': {
        return this._pointCloudManager.addModel<T>(
          modelIdentifier,
          createModelIdentifier({ ...modelIdentifier, ...modelIdentifier.classicModelRevisionId })
        );
      }

      default:
        throw new Error(`Model type '${type}' is not supported`);
    }
  }

  public removeModel(type: 'cad', model: CadNode): void;
  public removeModel(type: 'pointcloud', model: PointCloudNode): void;
  public removeModel(type: 'cad' | 'pointcloud', model: CadNode | PointCloudNode): void {
    switch (type) {
      case 'cad':
        this._cadManager.removeModel(model as CadNode);
        break;

      case 'pointcloud':
        this._pointCloudManager.removeModel(model as PointCloudNode);
        break;

      default:
        assertNever(type);
    }
  }

  private initLoadingStateObserver(cadManager: CadManager, pointCloudManager: PointCloudManager): Subscription {
    let lastLoadingState: LoadingState | undefined;

    return combineLatest([
      fromEventPattern<LoadingState>(
        eventHandler => cadManager.on('loadingStateChanged', eventHandler),
        eventHandler => cadManager.off('loadingStateChanged', eventHandler)
      ),
      pointCloudManager.getLoadingStateObserver()
    ]).subscribe(([cadLoadingState, pointCloudLoadingState]) => {
      const state: LoadingState = {
        isLoading: cadLoadingState.isLoading || pointCloudLoadingState.isLoading,
        itemsLoaded: cadLoadingState.itemsLoaded + pointCloudLoadingState.itemsLoaded,
        itemsRequested: cadLoadingState.itemsRequested + pointCloudLoadingState.itemsRequested,
        itemsCulled: cadLoadingState.itemsCulled + pointCloudLoadingState.itemsCulled
      };

      if (isEqual(state, lastLoadingState)) {
        return;
      }

      lastLoadingState = state;
      this._events.loadingStateChanged.fire(state);
    });
  }

  private requestPickCacheInvalidationIfCameraChanged(): void {
    const camera = this._cameraManager.getCamera();
    const lastSnapshot = this._lastCameraSnapshot;
    if (
      lastSnapshot !== undefined &&
      camera.position.equals(lastSnapshot.position) &&
      camera.quaternion.equals(lastSnapshot.rotation) &&
      camera.projectionMatrix.equals(lastSnapshot.projection)
    ) {
      return;
    }
    if (lastSnapshot === undefined) {
      this._lastCameraSnapshot = {
        position: camera.position.clone(),
        rotation: camera.quaternion.clone(),
        projection: camera.projectionMatrix.clone()
      };
    } else {
      lastSnapshot.position.copy(camera.position);
      lastSnapshot.rotation.copy(camera.quaternion);
      lastSnapshot.projection.copy(camera.projectionMatrix);
    }
    this._pickCacheInvalidator.request();
  }
}
