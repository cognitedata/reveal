/*!
 * Copyright 2022 Cognite AS
 */
import { Frustum, Matrix4, Quaternion, Raycaster, Sphere, Vector2, Vector3 } from 'three';
import TWEEN from '@tweenjs/tween.js';

import type { CogniteClient, Metadata } from '@cognite/sdk';
import type {
  Image360Collection,
  Image360,
  IconsOptions,
  Image360RevisionEntity,
  DefaultImage360Collection,
  Image360AnnotationIntersection,
  Image360AnnotationFilterOptions,
  Image360CollectionSourceType,
  Image360IconIntersectionData,
  Image360ClusterIntersectionData,
  Image360HoveredDelegate,
  Image360Provider
} from '@reveal/360-images';
import {
  Image360Entity,
  Image360CollectionFactory,
  Image360Facade,
  Image360History,
  createCollectionIdString,
  DEFAULT_IMAGE_360_OPACITY,
  Image360Action,
  HtmlClusterCoordinator,
  Cdf360ImageAnnotationProvider,
  CoreDm360ImageAnnotationProvider,
  Image360ProviderCombiner
} from '@reveal/360-images';
import type {
  ClassicDataSourceType,
  DataSourceType,
  DMDataSourceType,
  Image360DataModelIdentifier
} from '@reveal/data-providers';
import {
  Cdf360CdmDescriptorProvider,
  Cdf360DataModelsDescriptorProvider,
  Cdf360EventDescriptorProvider,
  Cdf360ImageFileProvider,
  isFdm360ImageCollectionIdentifier,
  createCdf360ImageAnnotationCache
} from '@reveal/data-providers';
import type { BeforeSceneRenderedDelegate, InputHandler, PointerEventData, SceneHandler } from '@reveal/utilities';
import { determineCurrentDevice, EventTrigger, getNormalizedPixelCoordinates, WaitCursor } from '@reveal/utilities';
import type { CameraManager, ProxyCameraManager } from '@reveal/camera-manager';
import { FlexibleCameraManager, isDefaultCameraManager, StationaryCameraManager } from '@reveal/camera-manager';
import { MetricsLogger } from '@reveal/metrics';
import { debounce } from 'lodash-es';
import type { Image360DragMode, Image360WithCollection } from '../public/types';
import { moveCameraPositionAndTargetTo } from '@reveal/camera-manager/src/Flexible/moveCamera';

type Image360ApiHelperOptions = {
  hasEventListeners?: boolean;
  dragMode?: Image360DragMode;
  iconsOptions?: IconsOptions;
};

export class Image360ApiHelper<DataSourceT extends DataSourceType> {
  private readonly _image360Facade: Image360Facade<DataSourceT>;
  private readonly _domElement: HTMLElement;
  private _transitionInProgress: boolean = false;
  private readonly _waitCursor: WaitCursor;
  private readonly _raycaster = new Raycaster();
  private _needsRedraw: boolean = false;
  private readonly _hasEventListeners: boolean;
  private readonly _inputHandler?: InputHandler;
  private readonly _history = new Image360History();
  private readonly _image360HoveredEvent = new EventTrigger<Image360HoveredDelegate<DataSourceT>>();

  private readonly _interactionState: {
    currentImage360Hovered?: Image360Entity<DataSourceT>;
    currentImage360Entered?: Image360Entity<DataSourceT>;
    revisionSelectedForEntry?: Image360RevisionEntity<DataSourceT>;
    enteredCollection?: DefaultImage360Collection<DataSourceT>;
    lastMousePosition?: { offsetX: number; offsetY: number };
  };

  private readonly _debouncePreLoad = debounce(
    entity => {
      this._image360Facade.preload(entity, this.findRevisionIdToEnter(entity)).catch(() => {});
    },
    300,
    {
      leading: true
    }
  );

  private readonly _activeCameraManager: ProxyCameraManager;
  private _image360DragMode: Image360DragMode;
  private readonly _stationaryCameraManager: StationaryCameraManager | undefined;
  private readonly _onBeforeSceneRenderedEvent: EventTrigger<BeforeSceneRenderedDelegate>;
  private _cachedCameraManager: CameraManager | undefined;
  private readonly _enableFloorIcons: boolean;
  private readonly _htmlClusterCoordinator: HtmlClusterCoordinator | undefined;

  // Reused across frames to avoid per-frame allocations in the per-collection visibility
  // check in onBeforeRender below.
  private readonly _iconUpdateFrustum = new Frustum();
  private readonly _iconUpdateProjScreenMatrix = new Matrix4();
  private readonly _iconUpdateBoundingSphere = new Sphere();
  // Collections that were updated while inside the frustum on the previous frame. A collection
  // that has just left the frustum gets one last update so that state derived from the camera
  // (visible clusters, HTML cluster elements, floor discs) is cleared rather than left stale.
  // A WeakSet so removed collections need no explicit pruning.
  private readonly _collectionsUpdatedLastFrame = new WeakSet<DefaultImage360Collection<DataSourceT>>();

  private readonly onBeforeRender: BeforeSceneRenderedDelegate = params => {
    const { camera } = params;
    camera.updateMatrixWorld();
    this._iconUpdateProjScreenMatrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this._iconUpdateFrustum.setFromProjectionMatrix(this._iconUpdateProjScreenMatrix);

    for (const collection of this._image360Facade.collections) {
      // Skip LOD/adaptive-scale icon updates for collections that aren't anywhere near the
      // camera - this work otherwise runs for every collection every frame regardless of
      // whether it's visible, which scales badly with the number of loaded collections.
      const bounds = collection.getWorldBoundingSphere(this._iconUpdateBoundingSphere);
      if (!this._iconUpdateFrustum.intersectsSphere(bounds)) {
        if (this._collectionsUpdatedLastFrame.delete(collection)) {
          collection.updateIcons(params);
        }
        continue;
      }
      this._collectionsUpdatedLastFrame.add(collection);
      collection.updateIcons(params);
    }
    this._htmlClusterCoordinator?.runCoordinator(this._image360Facade.collections);
  };

  private readonly onKeyPressed = (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      this.exit360ImageByTween();
    }
  };
  public readonly onHover = (event: PointerEvent): void => this.setHoverIconOnIntersect(event.offsetX, event.offsetY);
  public readonly onPointerLeave = (): void => this.clearHoverIntersection();
  public readonly onClick = (event: PointerEventData): Promise<boolean> => this.enter360ImageOnIntersect(event);

  public on(_event: 'image360Hovered', callback: Image360HoveredDelegate<DataSourceT>): void {
    this._image360HoveredEvent.subscribe(callback);
  }

  public off(_event: 'image360Hovered', callback: Image360HoveredDelegate<DataSourceT>): void {
    this._image360HoveredEvent.unsubscribe(callback);
  }

  // Tracks the camera pose as of the last hover check, so the per-render hover recheck
  // below can be skipped when neither the pointer nor the camera has moved since - see
  // updateHoverStateOnRenderHandler.
  private readonly _lastHoverCheckCameraPosition = new Vector3();
  private readonly _lastHoverCheckCameraQuaternion = new Quaternion();
  private readonly _lastHoverCheckProjectionMatrix = new Matrix4();
  private _hoverCheckCameraStateInitialized = false;

  public getImage360DragMode(): Image360DragMode {
    return this._image360DragMode;
  }

  public setImage360DragMode(mode: Image360DragMode): void {
    this._image360DragMode = mode;
    this.applyImage360DragMode();
  }

  public onCameraManagerChanged(): void {
    if (this._interactionState.currentImage360Entered !== undefined) {
      this.setStationaryCameraManager();
    } else {
      this.applyImage360DragMode();
    }
  }

  private readonly updateHoverStateOnRenderHandler = () => {
    const lastOffset = this._interactionState.lastMousePosition;
    if (lastOffset === undefined) {
      return;
    }

    // setHoverIconOnIntersect (called from the pointermove handler, onHover) already
    // reacts immediately to actual pointer movement. This handler's job is only to keep
    // the hover state correct when something other than the pointer changes what is under
    // it - so skip the (raycast-based, per-collection) recheck when the camera pose and
    // projection (FOV, aspect ratio, zoom) are unchanged since we last checked, and no
    // collection or icon state has requested a redraw (collection added/removed, icon
    // visibility, opacity and so on).
    const camera = this._activeCameraManager.getCamera();
    const cameraChanged =
      !this._hoverCheckCameraStateInitialized ||
      !camera.position.equals(this._lastHoverCheckCameraPosition) ||
      !camera.quaternion.equals(this._lastHoverCheckCameraQuaternion) ||
      !camera.projectionMatrix.equals(this._lastHoverCheckProjectionMatrix);

    if (!cameraChanged && !this.needsRedraw) {
      return;
    }

    // setHoverIconOnIntersect updates the baseline itself once it runs.
    this.setHoverIconOnIntersect(lastOffset.offsetX, lastOffset.offsetY);
  };

  constructor(
    cogniteClient: CogniteClient,
    sceneHandler: SceneHandler,
    domElement: HTMLElement,
    activeCameraManager: ProxyCameraManager,
    inputHandler: InputHandler,
    onBeforeSceneRendered: EventTrigger<BeforeSceneRenderedDelegate>,
    options?: Image360ApiHelperOptions,
    image360Facade?: Image360Facade<DataSourceT>
  ) {
    const iconsOptions = options?.iconsOptions;
    this._hasEventListeners = options?.hasEventListeners ?? true;
    this._enableFloorIcons = iconsOptions?.enableFloorIcons ?? false;
    this._image360DragMode = options?.dragMode ?? 'rotateCamera';
    const image360EventDescriptorProvider = new Cdf360EventDescriptorProvider(cogniteClient);
    const image360DataModelsDescriptorProvider = new Cdf360DataModelsDescriptorProvider(cogniteClient);
    const image360CdmDescriptorProvider = new Cdf360CdmDescriptorProvider(cogniteClient);

    const cdm360ImageAnnotationProvider = new CoreDm360ImageAnnotationProvider(cogniteClient);
    const cdf360ImageAnnotationProvider = new Cdf360ImageAnnotationProvider(
      createCdf360ImageAnnotationCache(cogniteClient)
    );

    const cdfFileProvider = new Cdf360ImageFileProvider(cogniteClient);

    const eventBased360ImageProvider = new Image360ProviderCombiner(
      image360EventDescriptorProvider,
      cdfFileProvider,
      cdf360ImageAnnotationProvider
    );

    const legacyDm360ImageProvider = new Image360ProviderCombiner(
      image360DataModelsDescriptorProvider,
      cdfFileProvider,
      cdf360ImageAnnotationProvider
    );

    const cdm360ImageProvider = new Image360ProviderCombiner(
      image360CdmDescriptorProvider,
      cdfFileProvider,
      cdm360ImageAnnotationProvider
    );

    const image360ProviderMap = new Map<
      Image360CollectionSourceType,
      Image360Provider<DMDataSourceType> | Image360Provider<ClassicDataSourceType>
    >([
      ['event', eventBased360ImageProvider],
      ['dm', legacyDm360ImageProvider],
      ['cdm', cdm360ImageProvider]
    ]);

    const setNeedsRedraw: () => void = () => (this._needsRedraw = true);

    const device = determineCurrentDevice();
    const image360EntityFactory = new Image360CollectionFactory(
      image360ProviderMap,
      sceneHandler,
      setNeedsRedraw,
      device,
      iconsOptions
    );
    this._image360Facade = image360Facade ?? new Image360Facade<DataSourceT>(image360EntityFactory);

    this._domElement = domElement;
    this._waitCursor = new WaitCursor(domElement);
    this._interactionState = {};

    this._activeCameraManager = activeCameraManager;
    this._onBeforeSceneRenderedEvent = onBeforeSceneRendered;
    if (iconsOptions?.enableHtmlClusters) {
      this._htmlClusterCoordinator = new HtmlClusterCoordinator();
    }
    onBeforeSceneRendered.subscribe(this.onBeforeRender);
    if (!FlexibleCameraManager.as(activeCameraManager.innerCameraManager)) {
      this._stationaryCameraManager = new StationaryCameraManager(domElement, activeCameraManager.getCamera().clone());
      this._cachedCameraManager = activeCameraManager.innerCameraManager;
    }
    if (this._hasEventListeners) {
      domElement.addEventListener('pointermove', this.onHover);
      domElement.addEventListener('pointerleave', this.onPointerLeave);
      this._inputHandler = inputHandler;
      this._inputHandler.on('click', this.onClick);
    }
    onBeforeSceneRendered.subscribe(this.updateHoverStateOnRenderHandler);
  }

  get needsRedraw(): boolean {
    return this._needsRedraw || this._image360Facade.collections.some(collection => collection.needsRedraw);
  }

  resetRedraw(): void {
    this._needsRedraw = false;
    this._image360Facade.collections.forEach(collection => collection.resetRedraw());
  }

  public async add360ImageSet(
    collectionIdentifier: Metadata | Image360DataModelIdentifier,
    collectionTransform: Matrix4,
    preMultipliedRotation: boolean,
    annotationOptions?: Image360AnnotationFilterOptions
  ): Promise<Image360Collection<DataSourceT>> {
    validateIds(this._image360Facade);

    const imageCollection = await this._image360Facade.create(
      collectionIdentifier,
      annotationOptions,
      collectionTransform,
      preMultipliedRotation
    );

    this._needsRedraw = true;
    return imageCollection;

    function validateIds(image360Facade: Image360Facade<DataSourceT>) {
      if (!isFdm360ImageCollectionIdentifier(collectionIdentifier)) {
        const id = createCollectionIdString(collectionIdentifier);
        if (id === undefined) {
          throw new Error('Image set filter must contain site_id');
        }
        if (image360Facade.collections.map(collection => collection.id).includes(id)) {
          throw new Error(`Image set with id=${collectionIdentifier} has already been added`);
        }
      } else {
        if (
          image360Facade.collections
            .map(collection => collection.id)
            .includes(collectionIdentifier.image360CollectionExternalId)
        ) {
          throw new Error(
            `Image set with id=${collectionIdentifier.image360CollectionExternalId} has already been added`
          );
        }
      }
    }
  }

  public getImageCollections(): Image360Collection<DataSourceT>[] {
    return [...this._image360Facade.collections];
  }

  public async remove360Images(entities: Image360<DataSourceT>[]): Promise<void> {
    if (
      this._interactionState.currentImage360Entered !== undefined &&
      entities.includes(this._interactionState.currentImage360Entered)
    ) {
      this.exit360Image();
    }
    this._history.clear();
    await Promise.all(entities.map(entity => this._image360Facade.delete(entity as Image360Entity<DataSourceT>)));
    this._needsRedraw = true;
  }

  public remove360ImageCollection(collection: Image360Collection<DataSourceT>): void {
    if (
      this._interactionState.currentImage360Entered !== undefined &&
      collection.image360Entities.includes(this._interactionState.currentImage360Entered)
    ) {
      this.exit360Image();
    }

    this._history.clear();
    this._image360Facade.removeSet(collection as DefaultImage360Collection<DataSourceT>);
    this._needsRedraw = true;
  }

  public getCurrentlyEnteredImageInfo(): Image360WithCollection<DataSourceT> | undefined {
    const entity = this._interactionState.currentImage360Entered;

    if (entity === undefined) {
      return undefined;
    }

    const collection = this._image360Facade.getCollectionContainingEntity(entity);

    return {
      image360: entity,
      image360Collection: collection
    };
  }

  public async enter360Image(
    image360Entity: Image360Entity<DataSourceT>,
    revision?: Image360RevisionEntity<DataSourceT>
  ): Promise<void> {
    this._waitCursor.refAndUpdate();
    try {
      await this.enter360ImageInternal(image360Entity, revision);
    } finally {
      this._waitCursor.derefAndUpdate();
    }
  }

  public async enter360ImageInternal(
    image360Entity: Image360Entity<DataSourceT>,
    revision?: Image360RevisionEntity<DataSourceT>,
    updateHistory = true
  ): Promise<boolean> {
    const revisionToEnter = revision ?? this.findRevisionIdToEnter(image360Entity);
    if (revisionToEnter === this._interactionState.revisionSelectedForEntry) {
      return false;
    }
    this._interactionState.revisionSelectedForEntry = revisionToEnter;
    try {
      await this._image360Facade.preload(image360Entity, revisionToEnter, true);
    } catch (error) {
      if (this._interactionState.revisionSelectedForEntry === revisionToEnter) {
        this._interactionState.revisionSelectedForEntry = undefined;
      }
      return false;
    }
    if (this._interactionState.revisionSelectedForEntry !== revisionToEnter) {
      return false;
    }
    const lastEntered360ImageEntity = this._interactionState.currentImage360Entered;
    this._interactionState.currentImage360Entered = image360Entity;
    lastEntered360ImageEntity?.deactivateAnnotations();
    image360Entity.setActiveRevision(revisionToEnter);

    this.setStationaryCameraManager();

    const imageCollection = this._image360Facade.getCollectionContainingEntity(image360Entity);
    this._interactionState.enteredCollection = imageCollection;

    if (lastEntered360ImageEntity) {
      lastEntered360ImageEntity.icon.setVisible(imageCollection.isCollectionVisible);
    }

    image360Entity.icon.setVisible(false);
    image360Entity.image360Visualization.visible = true;

    const currentOpacity = this.getImageOpacity();

    // Hide floating icons during the camera transition.
    const collectionVisibilities = this._image360Facade.collections.map(c => c.getIconsVisibility());
    this._image360Facade.collections.forEach(c => c.setIconsVisibility(false));

    // Only do transition if we are switching between entities.
    // Revisions are updated instantly (for now).
    if (lastEntered360ImageEntity === image360Entity) {
      image360Entity.activateAnnotations();
      this._needsRedraw = true;
    } else {
      this._transitionInProgress = true;
      try {
        if (lastEntered360ImageEntity !== undefined) {
          await this.transition(lastEntered360ImageEntity, image360Entity, currentOpacity);
          // Apply full-res textures after the transition so texture quality swaps don't
          // happen mid-fade and create a perceived "instant" transition.
          await this.applyFullResolutionTextures(revisionToEnter);
          MetricsLogger.trackEvent('360ImageEntered', {});
        } else {
          const transitionDuration = 1000;
          const position = new Vector3().setFromMatrixPosition(image360Entity.transform);
          image360Entity.image360Visualization.opacity = 0;
          const flexibleCameraManager = FlexibleCameraManager.as(this._activeCameraManager.innerCameraManager);
          if (flexibleCameraManager) {
            await Promise.all([
              moveCameraPositionTo(flexibleCameraManager, position, transitionDuration),
              this.tweenVisualizationAlpha(image360Entity, 0, currentOpacity, transitionDuration)
            ]);
          } else if (this._stationaryCameraManager) {
            await Promise.all([
              this._stationaryCameraManager.moveTo(position, transitionDuration),
              this.tweenVisualizationAlpha(image360Entity, 0, currentOpacity, transitionDuration)
            ]);
          }
          await this.applyFullResolutionTextures(revisionToEnter);
          image360Entity.activateAnnotations();
          MetricsLogger.trackEvent('360ImageTransitioned', {});
        }
      } finally {
        this._transitionInProgress = false;
      }
    }

    // Restore icon visibility before entering floor mode so setFloorMode saves the correct state.
    collectionVisibilities.forEach((v, i) => this._image360Facade.collections[i].setIconsVisibility(v));
    if (this._enableFloorIcons) {
      this._image360Facade.collections.forEach(c => c.setFloorMode(true));
      const referenceWorldY = new Vector3().setFromMatrixPosition(image360Entity.transform).y;
      this._image360Facade.setReferenceIcon(referenceWorldY);
    } else {
      // Switch to proximity culling when inside a 360 image so nearby icons
      // are shown without clustering (mirrors the behaviour when floor mode is on).
      this._image360Facade.allIconCullingScheme = 'proximity';
    }
    if (this._hasEventListeners) {
      this._domElement.addEventListener('keydown', this.onKeyPressed);
    }

    imageCollection.events.image360Entered.fire(image360Entity, revisionToEnter);
    if (updateHistory) {
      this._history.start(image360Entity);
    }
    return true;
  }

  private async applyFullResolutionTextures(revision: Image360RevisionEntity<DataSourceT>) {
    await revision.applyFullResolutionTextures();
    this._needsRedraw = true;
  }

  private async transition(
    from360Entity: Image360Entity<DataSourceT>,
    to360Entity: Image360Entity<DataSourceT>,
    expectedOpacity: number
  ) {
    const cameraTransitionDuration = 1000;
    const fovTweenDuration = 800;
    const default360ImageRenderOrder = 3;

    const toVisualizationCube = to360Entity.image360Visualization;
    const fromVisualizationCube = from360Entity.image360Visualization;

    const fromPosition = new Vector3().setFromMatrixPosition(from360Entity.transform);
    const toPosition = new Vector3().setFromMatrixPosition(to360Entity.transform);
    const length = new Vector3().subVectors(toPosition, fromPosition).length();

    setPreTransitionState();

    fromVisualizationCube.opacity = expectedOpacity;
    toVisualizationCube.opacity = expectedOpacity;

    from360Entity.deactivateAnnotations();
    const flexibleCameraManager = FlexibleCameraManager.as(this._activeCameraManager.innerCameraManager);
    if (flexibleCameraManager) {
      flexibleCameraManager.controls.isStationary = true;
      await Promise.all([
        moveCameraPositionTo(flexibleCameraManager, toPosition, cameraTransitionDuration),
        tweenCameraToDefaultFov(flexibleCameraManager, fovTweenDuration),
        this.tweenVisualizationAlpha(from360Entity, expectedOpacity, 0, cameraTransitionDuration)
      ]);
    } else if (this._stationaryCameraManager) {
      const fromZoom = this._stationaryCameraManager.getCamera().fov;
      const toZoom = this._stationaryCameraManager.defaultFOV;
      await Promise.all([
        this._stationaryCameraManager.moveTo(toPosition, cameraTransitionDuration),
        this.tweenVisualizationZoom(this._stationaryCameraManager, fromZoom, toZoom, cameraTransitionDuration),
        this.tweenVisualizationAlpha(from360Entity, expectedOpacity, 0, cameraTransitionDuration)
      ]);
    }
    to360Entity.activateAnnotations();

    restorePostTransitionState(expectedOpacity);

    function setPreTransitionState() {
      const fillingScaleMagnitude = length * 2;
      const uniformScaling = new Vector3(1, 1, 1).multiplyScalar(fillingScaleMagnitude);

      fromVisualizationCube.scale = uniformScaling;
      fromVisualizationCube.renderOrder = default360ImageRenderOrder + 1;

      toVisualizationCube.scale = uniformScaling;
      toVisualizationCube.renderOrder = default360ImageRenderOrder;
    }

    function restorePostTransitionState(opacity: number) {
      const defaultScaling = new Vector3(1, 1, 1);

      fromVisualizationCube.scale = defaultScaling;
      fromVisualizationCube.renderOrder = default360ImageRenderOrder;

      toVisualizationCube.scale = defaultScaling;
      toVisualizationCube.renderOrder = default360ImageRenderOrder;

      fromVisualizationCube.visible = false;
      fromVisualizationCube.opacity = opacity;
    }
  }

  private tweenVisualizationAlpha(
    entity: Image360Entity<DataSourceT>,
    alphaFrom: number,
    alphaTo: number,
    duration: number
  ): Promise<void> {
    const from = { alpha: alphaFrom };
    const to = { alpha: alphaTo };
    const tween = new TWEEN.Tween(from)
      .to(to, duration)
      .onUpdate(() => {
        entity.image360Visualization.opacity = from.alpha;
        this._needsRedraw = true;
      })
      .easing(num => TWEEN.Easing.Quintic.InOut(num))
      .start(TWEEN.now());
    TWEEN.add(tween);

    return new Promise(resolve => {
      tween.onComplete(() => {
        tween.stop();
        resolve();
      });
    });
  }

  private tweenVisualizationZoom(
    camera: StationaryCameraManager,
    fovFrom: number,
    fovTo: number,
    duration: number
  ): Promise<void> {
    const from = { fov: fovFrom };
    const to = { fov: fovTo };
    const delay = duration * 0.25;
    const tween = new TWEEN.Tween(from)
      .to(to, duration * 0.5)
      .onUpdate(() => {
        camera.setFOV(from.fov);
      })
      .delay(delay)
      .easing(num => TWEEN.Easing.Quintic.InOut(num))
      .start(TWEEN.now());
    TWEEN.add(tween);

    return new Promise(resolve => {
      tween.onComplete(() => {
        tween.stop();
        resolve();
      });
    });
  }

  private setStationaryCameraManager() {
    this.applyImage360DragMode();
    const flexibleCameraManager = FlexibleCameraManager.as(this._activeCameraManager.innerCameraManager);
    if (flexibleCameraManager) {
      flexibleCameraManager.controls.isStationary = true;
    } else if (
      this._stationaryCameraManager &&
      this._activeCameraManager.innerCameraManager !== this._stationaryCameraManager
    ) {
      this._cachedCameraManager = this._activeCameraManager.innerCameraManager;
      this._activeCameraManager.setActiveCameraManager(this._stationaryCameraManager);
    }
  }

  private applyImage360DragMode(): void {
    const inverted = this._image360DragMode === 'dragImage';
    const flexibleCameraManager = FlexibleCameraManager.as(this._activeCameraManager.innerCameraManager);
    flexibleCameraManager?.controls.setStationaryRotationInverted(inverted);
    this._stationaryCameraManager?.setDragRotationInverted(inverted);
  }

  public exit360Image(): boolean {
    this._image360Facade.allIconCullingScheme = 'clustered';
    if (this._interactionState.currentImage360Entered === undefined) {
      return false;
    }
    const imageCollection = this._image360Facade.getCollectionContainingEntity(
      this._interactionState.currentImage360Entered
    );
    this._image360Facade.collections.forEach(collection => collection.setFloorMode(false));
    this._image360Facade.setReferenceIcon(undefined);
    this._interactionState.currentImage360Entered.icon.setVisible(imageCollection.isCollectionVisible);
    imageCollection.events.image360Exited.fire();

    this._interactionState.currentImage360Entered.deactivateAnnotations();
    this._interactionState.currentImage360Entered.image360Visualization.visible = false;
    this._interactionState.currentImage360Entered = undefined;
    this._interactionState.revisionSelectedForEntry = undefined;
    this._interactionState.enteredCollection = undefined;
    MetricsLogger.trackEvent('360ImageExited', {});

    const flexibleCameraManager = FlexibleCameraManager.as(this._activeCameraManager.innerCameraManager);
    if (flexibleCameraManager) {
      flexibleCameraManager.controls.isStationary = false;
      const { position, rotation } = flexibleCameraManager.getCameraState();
      setCameraTarget1MeterInFrontOfCamera(flexibleCameraManager, position, rotation);
    } else if (this._stationaryCameraManager && this._cachedCameraManager) {
      const { position, rotation } = this._stationaryCameraManager.getCameraState();
      this._activeCameraManager.setActiveCameraManager(this._cachedCameraManager);
      setCameraTarget1MeterInFrontOfCamera(this._activeCameraManager, position, rotation);
    }
    if (this._hasEventListeners) {
      this._domElement.removeEventListener('keydown', this.onKeyPressed);
    }
    return true;

    function setCameraTarget1MeterInFrontOfCamera(manager: CameraManager, position: Vector3, rotation: Quaternion) {
      manager.setCameraState({
        position,
        target: new Vector3(0, 0, -1).applyQuaternion(rotation).add(position)
      });
    }
  }

  public canDoImage360Action(action: Image360Action): boolean {
    const insideImage = this._interactionState.currentImage360Entered !== undefined;
    switch (action) {
      case Image360Action.Exit:
        return insideImage;

      case Image360Action.Enter:
        if (insideImage) {
          return false;
        }
        break;
      default:
        if (!insideImage) {
          return false;
        }
    }
    return this._history.canDoAction(action);
  }

  public async image360Action(action: Image360Action): Promise<void> {
    if (!this.canDoImage360Action(action)) {
      return;
    }
    switch (action) {
      case Image360Action.Exit:
        await this.exit360ImageByTween();
        return;
      default:
        const image360 = this._history.doAction(action);
        if (image360 === undefined || !(image360 instanceof Image360Entity)) {
          return;
        }
        await this.enter360ImageInternal(image360, undefined, false);
    }
  }

  public dispose(): void {
    this._image360HoveredEvent.unsubscribeAll();
    this.clearHoverIntersection();
    this._onBeforeSceneRenderedEvent.unsubscribe(this.updateHoverStateOnRenderHandler);
    this._onBeforeSceneRenderedEvent.unsubscribe(this.onBeforeRender);
    if (this._hasEventListeners) {
      this._domElement.removeEventListener('pointermove', this.onHover);
      this._domElement.removeEventListener('pointerleave', this.onPointerLeave);
      this._domElement.removeEventListener('keydown', this.onKeyPressed);
      if (this._inputHandler != undefined) {
        this._inputHandler.off('click', this.onClick);
      }
    }

    if (this._stationaryCameraManager && this._cachedCameraManager) {
      if (this._activeCameraManager.innerCameraManager === this._stationaryCameraManager) {
        this._activeCameraManager.setActiveCameraManager(this._cachedCameraManager);
      }
      this._stationaryCameraManager.dispose();
    }
    this._image360Facade.dispose();
    this._waitCursor.dispose();
  }

  private findRevisionIdToEnter(image360Entity: Image360Entity<DataSourceT>): Image360RevisionEntity<DataSourceT> {
    const targetDate = this._image360Facade.getCollectionContainingEntity(image360Entity).targetRevisionDate;
    return targetDate ? image360Entity.getRevisionClosestToDate(targetDate) : image360Entity.getMostRecentRevision();
  }

  private async enter360ImageOnIntersect(event: PointerEventData): Promise<boolean> {
    if (this._transitionInProgress) {
      return false;
    }

    // First, check for cluster intersection
    const clusterIntersection = this.intersect360ImageClusters(event.offsetX, event.offsetY);
    if (clusterIntersection !== undefined) {
      return this.zoomToCluster(clusterIntersection);
    }

    // Fall back to individual icon intersection
    const intersection = this.intersect360ImageIcons(event.offsetX, event.offsetY);
    if (intersection === undefined) {
      return false;
    }

    this._waitCursor.refAndUpdate();
    try {
      return await this.enter360ImageInternal(intersection.image360);
    } finally {
      this._waitCursor.derefAndUpdate();
    }
  }

  public intersect360ImageIcons(
    offsetX: number,
    offsetY: number
  ): Image360IconIntersectionData<DataSourceT> | undefined {
    const ndcCoordinates = getNormalizedPixelCoordinates(this._domElement, offsetX, offsetY);
    return this._image360Facade.intersect(
      new Vector2(ndcCoordinates.x, ndcCoordinates.y),
      this._activeCameraManager.getCamera()
    );
  }

  /**
   * Intersect with cluster icons at the given screen position.
   * @param offsetX - X offset in pixels from the DOM element
   * @param offsetY - Y offset in pixels from the DOM element
   * @returns Cluster intersection data if a cluster is hit, undefined otherwise
   */
  public intersect360ImageClusters(
    offsetX: number,
    offsetY: number
  ): Image360ClusterIntersectionData<DataSourceT> | undefined {
    const ndcCoordinates = getNormalizedPixelCoordinates(this._domElement, offsetX, offsetY);
    return this._image360Facade.intersectCluster(
      new Vector2(ndcCoordinates.x, ndcCoordinates.y),
      this._activeCameraManager.getCamera()
    );
  }

  /**
   * Zoom the camera toward a cluster position.
   * The camera moves to a position nearby the cluster centroid (not exactly at it)
   * so that the cluster icons become visible and expand.
   * @param clusterData - The cluster intersection data
   * @returns Promise that resolves to true when the zoom is complete
   */
  public async zoomToCluster(clusterData: Image360ClusterIntersectionData<DataSourceT>): Promise<boolean> {
    if (this._transitionInProgress) {
      return false;
    }

    this._transitionInProgress = true;
    const transitionDuration = 800;

    const camera = this._activeCameraManager.getCamera();
    const currentPosition = camera.position.clone();
    const clusterPosition = clusterData.clusterPosition.clone();

    // Calculate direction from camera to cluster
    const directionToCluster = new Vector3().subVectors(clusterPosition, currentPosition).normalize();
    const distanceToCluster = currentPosition.distanceTo(clusterPosition);

    // Calculate target position: move toward the cluster but stop at a fraction of the distance
    const targetDistance = Math.max(distanceToCluster * 0.3, 5);
    const targetPosition = clusterPosition.clone().sub(directionToCluster.multiplyScalar(targetDistance));

    const innerCameraManager = this._activeCameraManager.innerCameraManager;
    const flexibleCameraManager = FlexibleCameraManager.as(innerCameraManager);
    if (flexibleCameraManager) {
      moveCameraPositionAndTargetTo(flexibleCameraManager, targetPosition, clusterPosition, transitionDuration);
      await new Promise(resolve => setTimeout(resolve, transitionDuration));
    } else if (isDefaultCameraManager(innerCameraManager)) {
      innerCameraManager.moveCameraTo(targetPosition, clusterPosition, transitionDuration);
      await new Promise(resolve => setTimeout(resolve, transitionDuration));
    }

    this._transitionInProgress = false;
    this._needsRedraw = true;

    return true;
  }

  public intersect360ImageAnnotations(
    offsetX: number,
    offsetY: number
  ): Image360AnnotationIntersection<DataSourceT> | undefined {
    const currentEntity = this._interactionState.currentImage360Entered;

    if (currentEntity === undefined) {
      return undefined;
    }

    const point = getNormalizedPixelCoordinates(this._domElement, offsetX, offsetY);
    this._raycaster.setFromCamera(point, this._activeCameraManager.getCamera());

    const annotation = currentEntity.intersectAnnotations(this._raycaster);

    if (annotation === undefined) {
      return undefined;
    }

    return {
      type: 'image360Annotation',
      annotation,
      direction: this._raycaster.ray.direction
    };
  }

  /**
   * Finds the best next 360 image station to navigate to from the current station,
   * given a target world position that the user clicked.
   *
   * Prefers stations that are close and roughly in the direction from the current station toward the clicked point.
   *
   * @param clickedWorldPosition  The world-space position the user clicked on.
   * @returns The best next Image360 entity and its collection, or `undefined` if none qualify.
   */
  public findBestNext360ImageEntity(clickedWorldPosition: Vector3): Image360WithCollection<DataSourceT> | undefined {
    const currentEntity = this._interactionState.currentImage360Entered;
    if (currentEntity === undefined) return undefined;

    const currentPos = new Vector3().setFromMatrixPosition(currentEntity.transform);
    const clickDir = new Vector3().subVectors(clickedWorldPosition, currentPos);

    let bestDistSq = Infinity;
    let bestResult: Image360WithCollection<DataSourceT> | undefined;

    const entityPos = new Vector3();
    const toEntity = new Vector3();

    for (const collection of this._image360Facade.collections) {
      for (const entity of collection.image360Entities) {
        if (entity === currentEntity) continue;

        entityPos.setFromMatrixPosition(entity.transform);

        // Only consider entities in the forward half-space of the click direction.
        toEntity.subVectors(entityPos, currentPos);
        if (toEntity.dot(clickDir) <= 0) continue;

        const distSq = clickedWorldPosition.distanceToSquared(entityPos);
        if (distSq < bestDistSq) {
          bestDistSq = distSq;
          bestResult = { image360: entity, image360Collection: collection };
        }
      }
    }

    return bestResult;
  }

  private setHoverIconOnIntersect(offsetX: number, offsetY: number) {
    this._interactionState.lastMousePosition = { offsetX, offsetY };
    this._image360Facade.allIconsSelected = false;
    const ndcCoordinates = getNormalizedPixelCoordinates(this._domElement, offsetX, offsetY);
    const ndcVector = new Vector2(ndcCoordinates.x, ndcCoordinates.y);
    const camera = this._activeCameraManager.getCamera();

    // Keep the per-render dirty-check baseline (updateHoverStateOnRenderHandler) in sync
    // regardless of what triggered this check, so a pointermove doesn't leave it stale.
    this._lastHoverCheckCameraPosition.copy(camera.position);
    this._lastHoverCheckCameraQuaternion.copy(camera.quaternion);
    this._lastHoverCheckProjectionMatrix.copy(camera.projectionMatrix);
    this._hoverCheckCameraStateInitialized = true;

    const clusterIntersection = this._image360Facade.intersectCluster(ndcVector, camera);

    const intersection = this._image360Facade.intersect(ndcVector, camera);
    const entity = intersection?.image360;

    const isHoveringInteractable = entity !== undefined || clusterIntersection !== undefined;
    this._domElement.style.cursor = isHoveringInteractable ? 'pointer' : '';

    if (entity === this._interactionState.currentImage360Hovered && clusterIntersection === undefined) {
      entity?.icon.updateHoverSpriteScale();
      return;
    }

    if (entity !== undefined) {
      this._image360Facade.setHoverIconVisibilityForEntity(entity, true);
      entity.icon.selected = true;
      this._debouncePreLoad(entity);
      this._needsRedraw = true;
    } else if (this._image360Facade.hideAllHoverIcons() || clusterIntersection !== undefined) {
      this._needsRedraw = true;
    }
    this.updateHoveredImage(entity);
  }

  clearHoverIntersection(): void {
    this._interactionState.lastMousePosition = undefined;
    this._image360Facade.allIconsSelected = false;
    this._image360Facade.hideAllHoverIcons();
    this._needsRedraw = true;
    this.updateHoveredImage(undefined);
  }

  private updateHoveredImage(entity: Image360Entity<DataSourceT> | undefined): void {
    if (entity === this._interactionState.currentImage360Hovered) {
      return;
    }

    this._interactionState.currentImage360Hovered = entity;
    this._image360HoveredEvent.fire(entity);
  }

  private async exit360ImageByTween(): Promise<boolean> {
    const lastEntered = this._interactionState.currentImage360Entered;
    if (lastEntered !== undefined) {
      const transitionOutDuration = 600;
      const currentOpacity = lastEntered.image360Visualization.opacity;
      lastEntered.deactivateAnnotations();
      await this.tweenVisualizationAlpha(lastEntered, currentOpacity, 0, transitionOutDuration);
      lastEntered.image360Visualization.opacity = currentOpacity;
    }
    return this.exit360Image();
  }

  private getImageOpacity(): number {
    for (const image360Collection of this._image360Facade.collections) {
      return image360Collection.getImagesOpacity();
    }
    return DEFAULT_IMAGE_360_OPACITY;
  }
}

//================================================
// STATIC METHODS: Tweens for FlexibleCameraManager
//================================================

function moveCameraPositionTo(manager: FlexibleCameraManager, position: Vector3, duration: number): void {
  if (manager.isDisposed) {
    return;
  }
  const cameraPosition = manager.camera.position;
  const from = {
    x: cameraPosition.x,
    y: cameraPosition.y,
    z: cameraPosition.z
  };
  const to = {
    x: position.x,
    y: position.y,
    z: position.z
  };

  const tempPosition = new Vector3();
  manager.controls.temporarilyDisableKeyboard = true;

  const tween = new TWEEN.Tween(from)
    .to(to, duration)
    .onUpdate(() => {
      tempPosition.set(from.x, from.y, from.z);
      manager.setPosition(tempPosition);
    })
    .easing(num => TWEEN.Easing.Quintic.InOut(num))
    .onStop(() => {
      manager.setPosition(tempPosition);
      manager.controls.temporarilyDisableKeyboard = false;
    })
    .onComplete(() => {
      manager.setPosition(position);
      manager.controls.temporarilyDisableKeyboard = false;
    })
    .start(TWEEN.now());

  TWEEN.add(tween);
}

function tweenCameraToDefaultFov(manager: FlexibleCameraManager, duration: number): void {
  const from = { fov: manager.controls.fov };
  const to = { fov: manager.controls.options.defaultFov };
  const delay = duration * 0.25;
  const tween = new TWEEN.Tween(from)
    .to(to, duration * 0.5)
    .onUpdate(() => {
      manager.controls.setFov(from.fov);
    })
    .onComplete(() => {
      manager.controls.setFov(to.fov);
    })
    .delay(delay)
    .easing(num => TWEEN.Easing.Quintic.InOut(num))
    .start(TWEEN.now());

  TWEEN.add(tween);
}
