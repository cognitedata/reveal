/*!
 * Copyright 2021 Cognite AS
 */

import type { WebGLRenderer } from 'three';
import { Box3, Matrix4, Mesh, MeshBasicMaterial, Sphere, SphereGeometry, Vector2, Vector3 } from 'three';
import TWEEN from '@tweenjs/tween.js';
import { CogniteClient } from '@cognite/sdk';
import { CdfModelMetadataProvider, CdfModelDataProvider, File3dFormat } from '@reveal/data-providers';
import type { SectorCuller } from '@reveal/cad-geometry-loaders';
import { FlexibleCameraManager } from '@reveal/camera-manager';

import { Cognite3DViewer } from './Cognite3DViewer';
import { Image360ApiHelper } from '../../api-helpers/Image360ApiHelper';
import { PointCloudPickingHandler } from '@reveal/pointclouds';
import { PickingHandler } from '@reveal/cad-model';

import { It, Mock } from 'moq.ts';
import type { BeforeSceneRenderedDelegate, DisposedDelegate, SceneRenderedDelegate } from '@reveal/utilities';
import { CustomObject, DeferredPromise, EventTrigger } from '@reveal/utilities';
import { mockClientAuthentication, autoMockWebGLRenderer } from '../../../../../test-utilities';
import type { DataSourceType } from '@reveal/data-providers';
import type {
  DefaultImage360Collection,
  Image360ClusterIntersectionData,
  Image360Entity,
  Image360RevisionEntity
} from '@reveal/360-images';
import { Image360Facade } from '@reveal/360-images';

import type { Mock as VitestMock, MockInstance } from 'vitest';
import { vi } from 'vitest';
import type { ResolutionOptions } from './types';

const sceneJson = (await import('./Cognite3DViewer.test-scene.json.json', { with: { type: 'json' } })).default;

describe('Cognite3DViewer', () => {
  const sdk = new CogniteClient({ appId: 'cognite.reveal.unittest', project: 'dummy', getToken: async () => 'dummy' });
  mockClientAuthentication(sdk);

  const renderer = autoMockWebGLRenderer(new Mock<WebGLRenderer>()).object();
  renderer.render = vi.fn();
  const _sectorCuller = new Mock<SectorCuller>()
    .setup(p => p.determineSectors(It.IsAny()))
    .returns({ wantedSectors: [], spentBudget: {} as any })
    .setup(p => p.dispose)
    .returns(vi.fn())
    .object();

  beforeAll(() => {
    vi.spyOn(global, 'fetch').mockResolvedValue(new Response('', { status: 200 }));

    // Mock function for retriving model metadata, such as transformation
    vi.spyOn(sdk.revisions3D, 'retrieve').mockImplementation(async (_modelId, revisionId) => ({
      id: revisionId,
      fileId: 42,
      published: false,
      status: 'Done',
      createdTime: new Date(),
      assetMappingCount: 0
    }));
  });

  afterAll(() => {
    vi.restoreAllMocks();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  test('dispose does not dispose of externally supplied renderer', () => {
    const disposeSpy = vi.spyOn(renderer, 'dispose');
    const viewer = new Cognite3DViewer({ sdk, renderer, _sectorCuller, logMetrics: false });
    viewer.dispose();
    expect(disposeSpy).not.toHaveBeenCalled();
  });

  test('dispose disposes of sector culler', () => {
    const viewer = new Cognite3DViewer({ sdk, renderer, _sectorCuller, logMetrics: false });
    viewer.dispose();
    expect(_sectorCuller.dispose).toHaveBeenCalledTimes(1);
  });

  test('dispose raises disposed-event', () => {
    const disposedListener: DisposedDelegate = vi.fn();
    const viewer = new Cognite3DViewer({ sdk, renderer, _sectorCuller, logMetrics: false });
    viewer.on('disposed', disposedListener);

    viewer.dispose();

    expect(disposedListener).toHaveBeenCalledTimes(1);
  });

  test('dispose removes and disposes all models', async () => {
    // Arrange
    vi.spyOn(CdfModelMetadataProvider.prototype, 'getModelOutputs').mockResolvedValue([
      { format: File3dFormat.GltfCadModel, version: 9, blobId: 1 }
    ]);
    vi.spyOn(CdfModelDataProvider.prototype, 'getJsonFile').mockResolvedValue(sceneJson);

    const viewer = new Cognite3DViewer({ sdk, renderer, _sectorCuller, logMetrics: false });
    const model = await viewer.addModel({ modelId: 1, revisionId: 2 });
    const disposeSpy = vi.spyOn(model, 'dispose');

    viewer.dispose();

    expect(viewer.models).toHaveLength(0);
    expect(disposeSpy).toHaveBeenCalledTimes(1);
  });

  test('on cameraChange triggers when position and target is changed', () => {
    // Arrange
    const onCameraChange: (position: Vector3, target: Vector3) => void = vi.fn();
    const viewer = new Cognite3DViewer({ sdk, renderer, _sectorCuller, logMetrics: false });
    viewer.on('cameraChange', onCameraChange);

    // Act
    viewer.cameraManager.setCameraState({ position: new Vector3(123, 456, 789) });
    viewer.cameraManager.setCameraState({ target: new Vector3(1, 2, 3) });

    // Assert
    expect(onCameraChange).toHaveBeenCalledTimes(2);
  });

  test('addModel with remote model and fit viewer, updates camera', async () => {
    // Arrange
    vi.spyOn(CdfModelMetadataProvider.prototype, 'getModelOutputs').mockResolvedValue([
      { format: File3dFormat.GltfCadModel, version: 9, blobId: 1 }
    ]);
    vi.spyOn(CdfModelDataProvider.prototype, 'getJsonFile').mockResolvedValue(sceneJson);

    const onCameraChange: (position: Vector3, target: Vector3) => void = vi.fn();
    const viewer = new Cognite3DViewer({ sdk, renderer, _sectorCuller, logMetrics: false });
    viewer.on('cameraChange', onCameraChange);

    // Act
    const model = await viewer.addModel({ modelId: 1, revisionId: 2 });
    viewer.fitCameraToModel(model);
    TWEEN.update(TWEEN.now());

    // Assert
    expect(onCameraChange).toHaveBeenCalled();
  });

  test('addModel looks up the ids of a data modeling CAD model once', async () => {
    vi.spyOn(CdfModelMetadataProvider.prototype, 'getModelOutputs').mockResolvedValue([
      { format: File3dFormat.GltfCadModel, version: 9, blobId: 1 }
    ]);
    vi.spyOn(CdfModelDataProvider.prototype, 'getJsonFile').mockResolvedValue(sceneJson);
    const postSpy = vi.spyOn(sdk, 'post').mockResolvedValue({
      status: 200,
      headers: {},
      data: {
        items: {
          revision: [
            {
              properties: {
                cdf_cdm: { 'Cognite3DRevision/v1': { model3D: { externalId: 'cog_3d_model_789', space: 'my-space' } } }
              }
            }
          ]
        }
      }
    });
    const viewer = new Cognite3DViewer<DataSourceType>({ sdk, renderer, _sectorCuller, logMetrics: false });

    const model = await viewer.addModel({
      modelId: 1,
      revisionId: 2,
      revisionExternalId: 'cog_3d_revision_2',
      revisionSpace: 'my-space'
    });

    const lookups = postSpy.mock.calls.filter(([url]) => url.endsWith('/models/instances/query'));
    expect(lookups).toHaveLength(1);
    expect(model.modelId).toBe(789);
  });

  test('fitCameraToBoundingBox with 0 duration, moves camera immediatly', () => {
    // Arrange
    const viewer = new Cognite3DViewer({ sdk, renderer, _sectorCuller, logMetrics: false });
    const bbox = new Box3(new Vector3(1, 1, 1), new Vector3(2, 2, 2));
    const bSphere = bbox.getBoundingSphere(new Sphere());
    bSphere.radius *= 3;

    // Act
    viewer.fitCameraToBoundingBox(bbox, 0);
    TWEEN.update(TWEEN.now());

    // Assert
    const cameraState = viewer.cameraManager.getCameraState();
    expect(cameraState.target).toEqual(bbox.getCenter(new Vector3()));
    expect(bSphere.containsPoint(cameraState.position)).toBeTruthy();
  });

  test('fitCameraToBoundingBox with 1000 duration, moves camera over time', () => {
    // Arrange
    const viewer = new Cognite3DViewer({ sdk, renderer, _sectorCuller, logMetrics: false });
    const cameraManager = viewer.cameraManager;
    cameraManager.setCameraState({ position: new Vector3(30, 10, 50), target: new Vector3() });
    const bbox = new Box3(new Vector3(1, 1, 1), new Vector3(2, 2, 2));
    const bSphere = bbox.getBoundingSphere(new Sphere());
    bSphere.radius *= 3;

    // Act
    viewer.fitCameraToBoundingBox(bbox, 1000);
    const now = TWEEN.now();
    TWEEN.update(now + 500);
    const cameraState1 = viewer.cameraManager.getCameraState();
    expect(cameraState1.target).not.toEqual(bbox.getCenter(new Vector3()));
    expect(bSphere.containsPoint(cameraState1.position)).toBeFalsy();
    TWEEN.update(now + 1000);

    // Assert
    const cameraState2 = viewer.cameraManager.getCameraState();
    expect(cameraState2.target).toEqual(bbox.getCenter(new Vector3()));
    expect(bSphere.containsPoint(cameraState2.position)).toBeTruthy();
  });

  test('viewer can add/remove Object3d on scene', () => {
    const viewer = new Cognite3DViewer({ sdk, renderer, _sectorCuller, logMetrics: false });
    const obj = new Mesh(new SphereGeometry(), new MeshBasicMaterial());

    expect(() => viewer.addObject3D(obj)).not.toThrow();
    expect(() => viewer.removeObject3D(obj)).not.toThrow();
  });

  test('viewer can add/remove CustomObject on scene', () => {
    const viewer = new Cognite3DViewer({ sdk, renderer, _sectorCuller, logMetrics: false });

    // Create 10 custom objects
    const customObjects: CustomObject[] = [];
    for (let i = 0; i < 10; i++) {
      const obj = new Mesh(new SphereGeometry(i), new MeshBasicMaterial());
      customObjects.push(new CustomObject(obj));
    }
    // Add them to the viewer
    for (const customObject of customObjects) {
      expect(() => viewer.addCustomObject(customObject)).not.toThrow();
    }
    // Remove them from the viewer
    for (const customObject of customObjects) {
      expect(() => viewer.removeCustomObject(customObject)).not.toThrow();
    }
  });

  test('beforeSceneRendered and sceneRendered triggers before/after rendering', () => {
    const computedStyleMock = vi.spyOn(window, 'getComputedStyle').mockImplementation(() => {
      return {
        visibility: 'visible',
        display: 'block'
      } as Partial<CSSStyleDeclaration> as CSSStyleDeclaration;
    });
    // Setup a fake rendering loop
    const requestAnimationFrameSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation(cb => {
      requestAnimationFrameCallback = cb;
      return 1;
    });
    let requestAnimationFrameCallback: FrameRequestCallback | undefined;
    const viewer = new Cognite3DViewer({ sdk, renderer, _sectorCuller, logMetrics: false });
    const onBeforeRendered: BeforeSceneRenderedDelegate = vi.fn();
    const onRendered: SceneRenderedDelegate = vi.fn();
    if (!requestAnimationFrameCallback) throw new Error('Animation frame not triggered');

    try {
      viewer.on('beforeSceneRendered', onBeforeRendered);
      viewer.on('sceneRendered', onRendered);
      viewer.requestRedraw();
      requestAnimationFrameCallback(1000);
      expect(onBeforeRendered).toHaveBeenCalledTimes(1);
      expect(onRendered).toHaveBeenCalledTimes(1);

      vi.clearAllMocks();
      viewer.off('sceneRendered', onRendered);
      viewer.off('beforeSceneRendered', onBeforeRendered);
      viewer.requestRedraw();
      requestAnimationFrameCallback(1000);
      expect(onBeforeRendered).not.toHaveBeenCalled();
      expect(onRendered).not.toHaveBeenCalled();
    } finally {
      requestAnimationFrameSpy.mockRestore();
      computedStyleMock.mockReset();
    }
  });

  describe('pick cache invalidation', () => {
    let domElement: HTMLDivElement;
    let viewer: Cognite3DViewer;
    let pointCloudInvalidateSpy: MockInstance<PointCloudPickingHandler['invalidatePickCache']>;
    let cadInvalidateSpy: MockInstance<PickingHandler['invalidatePickCache']>;
    let onRendered: VitestMock<SceneRenderedDelegate>;

    beforeEach(() => {
      pointCloudInvalidateSpy = vi.spyOn(PointCloudPickingHandler.prototype, 'invalidatePickCache');
      cadInvalidateSpy = vi.spyOn(PickingHandler.prototype, 'invalidatePickCache');

      // The viewer only renders while its canvas is visible, which needs the viewer to be part of the document
      // and the visibility to be set, as the test DOM does not compute it
      domElement = document.body.appendChild(document.createElement('div'));
      viewer = new Cognite3DViewer({ sdk, renderer, domElement, _sectorCuller, logMetrics: false });
      viewer.canvas.style.visibility = 'visible';
      viewer.canvas.style.display = 'block';

      onRendered = vi.fn<SceneRenderedDelegate>();
      viewer.on('sceneRendered', onRendered);
    });

    afterEach(() => {
      viewer.dispose();
      viewer.canvas.style.removeProperty('visibility');
      viewer.canvas.style.removeProperty('display');
      domElement.remove();
      pointCloudInvalidateSpy.mockRestore();
      cadInvalidateSpy.mockRestore();
    });

    test('plain redraws do not invalidate the pick caches, a restored WebGL context does', () => {
      // Settle anything requested while the viewer was created
      viewer.requestRedraw();
      vi.advanceTimersToNextFrame();
      expect(onRendered).toHaveBeenCalledTimes(1);
      pointCloudInvalidateSpy.mockClear();
      cadInvalidateSpy.mockClear();

      viewer.requestRedraw();
      vi.advanceTimersToNextFrame();
      expect(onRendered).toHaveBeenCalledTimes(2);
      expect(pointCloudInvalidateSpy).not.toHaveBeenCalled();
      expect(cadInvalidateSpy).not.toHaveBeenCalled();

      viewer.canvas.dispatchEvent(new Event('webglcontextrestored'));
      vi.advanceTimersToNextFrame();
      expect(onRendered).toHaveBeenCalledTimes(3);
      expect(pointCloudInvalidateSpy).toHaveBeenCalledTimes(1);
      expect(cadInvalidateSpy).toHaveBeenCalledTimes(1);

      // The request is consumed, so the next frame does not invalidate again
      viewer.requestRedraw();
      vi.advanceTimersToNextFrame();
      expect(onRendered).toHaveBeenCalledTimes(4);
      expect(pointCloudInvalidateSpy).toHaveBeenCalledTimes(1);
      expect(cadInvalidateSpy).toHaveBeenCalledTimes(1);
    });
  });

  describe('rendering while picking CAD models', () => {
    let domElement: HTMLDivElement;
    let viewer: Cognite3DViewer;
    let cadPick: DeferredPromise<Awaited<ReturnType<PickingHandler['intersectCadNodes']>>>;
    let intersectCadNodesSpy: MockInstance<PickingHandler['intersectCadNodes']>;
    let hidesModelsWhilePickingSpy: MockInstance<PickingHandler['hidesModelsWhilePicking']>;
    let onRendered: VitestMock<SceneRenderedDelegate>;

    beforeEach(() => {
      cadPick = new DeferredPromise();
      intersectCadNodesSpy = vi.spyOn(PickingHandler.prototype, 'intersectCadNodes').mockReturnValue(cadPick);
      hidesModelsWhilePickingSpy = vi.spyOn(PickingHandler.prototype, 'hidesModelsWhilePicking');

      // The viewer only renders while its canvas is visible, see the pick cache invalidation tests
      domElement = document.body.appendChild(document.createElement('div'));
      viewer = new Cognite3DViewer({ sdk, renderer, domElement, _sectorCuller, logMetrics: false });
      viewer.canvas.style.visibility = 'visible';
      viewer.canvas.style.display = 'block';

      onRendered = vi.fn<SceneRenderedDelegate>();
      viewer.on('sceneRendered', onRendered);
    });

    afterEach(() => {
      viewer.dispose();
      domElement.remove();
      intersectCadNodesSpy.mockRestore();
      hidesModelsWhilePickingSpy.mockRestore();
    });

    function rendersNextFrame(): boolean {
      onRendered.mockClear();
      viewer.requestRedraw();
      vi.advanceTimersToNextFrame();
      return onRendered.mock.calls.length > 0;
    }

    function startCadPick(hidesModels: boolean): {
      pick: ReturnType<Cognite3DViewer['getAnyIntersectionFromPixel']>;
      cadPickStarted: Promise<void>;
    } {
      hidesModelsWhilePickingSpy.mockReturnValue(hidesModels);
      const pick = viewer.getAnyIntersectionFromPixel(new Vector2(1, 1));
      const cadPickStarted = vi.waitFor(() => expect(intersectCadNodesSpy).toHaveBeenCalledTimes(1));
      return { pick, cadPickStarted };
    }

    test('keeps rendering during a pick that does not hide models', async () => {
      const { pick, cadPickStarted } = startCadPick(false);
      await cadPickStarted;

      expect(rendersNextFrame()).toBe(true);

      cadPick.resolve([]);
      await pick;
    });

    test('pauses rendering during a pick that hides models and resumes when it has finished', async () => {
      const { pick, cadPickStarted } = startCadPick(true);
      await cadPickStarted;

      expect(rendersNextFrame()).toBe(false);

      cadPick.resolve([]);
      await pick;
      expect(rendersNextFrame()).toBe(true);
    });

    test('resumes rendering when a pick that hides models fails', async () => {
      const { pick, cadPickStarted } = startCadPick(true);
      await cadPickStarted;

      cadPick.reject(new Error('Pick failed'));

      await expect(pick).rejects.toThrow('Pick failed');
      expect(rendersNextFrame()).toBe(true);
    });
  });

  test('fitCameraToBoundingBox with zero duration updates camera immediatly', () => {
    // Arrange
    const viewer = new Cognite3DViewer({ sdk, renderer, _sectorCuller, logMetrics: false });
    const box = new Box3(new Vector3(-1001, -1001, -1001), new Vector3(-1000, -1000, -1000));
    const { position: originalCameraPosition, target: originalCameraTarget } = viewer.cameraManager.getCameraState();

    // Act
    viewer.fitCameraToBoundingBox(box, 0);

    // Assert
    const cameraState = viewer.cameraManager.getCameraState();
    expect(cameraState.position).not.toEqual(originalCameraPosition);
    expect(cameraState.target).not.toEqual(originalCameraTarget);
  });

  test('resolution options are persisted when set', () => {
    const resolutionOptions: ResolutionOptions = { movingCameraResolutionFactor: 0.35, maxRenderResolution: 4e6 };

    const viewer = new Cognite3DViewer({ sdk, renderer, _sectorCuller, logMetrics: false });

    viewer.setResolutionOptions(resolutionOptions);

    expect(viewer.getResolutionOptions()).toEqual(resolutionOptions);
  });

  test('getAnyIntersectionFromPixel returns cluster intersection when a cluster is hit', async () => {
    const mockClusterData: Image360ClusterIntersectionData<DataSourceType> = {
      image360Collection: new Mock<DefaultImage360Collection<DataSourceType>>().object(),
      clusterPosition: new Vector3(5, 0, 0),
      clusterSize: 3,
      clusterIcons: [new Mock<Image360Entity<DataSourceType>>().object()],
      distanceToCamera: 15
    };

    const spyIntersectClusters = vi
      .spyOn(Image360ApiHelper.prototype, 'intersect360ImageClusters')
      .mockReturnValue(mockClusterData);

    const viewer = new Cognite3DViewer({ sdk, renderer, _sectorCuller, logMetrics: false });

    const result = await viewer.getAnyIntersectionFromPixel(new Vector2(100, 200));

    expect(result).toEqual({ type: 'image360Cluster', ...mockClusterData });

    spyIntersectClusters.mockRestore();
  });

  test('applies the configured 360 drag mode on first entry and allows changing it while inside', async () => {
    const revision = new Mock<Image360RevisionEntity<DataSourceType>>()
      .setup(r => r.applyFullResolutionTextures())
      .returns(Promise.resolve())
      .object();
    const icon = new Mock<Image360Entity<DataSourceType>['icon']>()
      .setup(i => i.setVisible(false))
      .returns(undefined)
      .object();
    const entity = new Mock<Image360Entity<DataSourceType>>()
      .setup(e => e.setActiveRevision(revision))
      .returns(undefined)
      .setup(e => e.activateAnnotations())
      .returns(undefined)
      .setup(e => e.icon)
      .returns(icon)
      .setup(e => e.image360Visualization)
      .returns(new Mock<Image360Entity<DataSourceType>['image360Visualization']>().object())
      .setup(e => e.transform)
      .returns(new Matrix4())
      .object();
    const collection = new Mock<DefaultImage360Collection<DataSourceType>>()
      .setup(c => c.events)
      .returns({ image360Entered: new EventTrigger(), image360Exited: new EventTrigger() })
      .object();
    vi.spyOn(Image360Facade.prototype, 'preload').mockResolvedValue(undefined);
    vi.spyOn(Image360Facade.prototype, 'getCollectionContainingEntity').mockReturnValue(collection);

    const domElement = document.body.appendChild(document.createElement('div'));
    const viewer = new Cognite3DViewer<DataSourceType>({
      sdk,
      renderer,
      domElement,
      _sectorCuller,
      logMetrics: false,
      image360DragMode: 'dragImage'
    });
    try {
      viewer.canvas.style.visibility = 'visible';
      viewer.canvas.style.display = 'block';
      expect(viewer.getImage360DragMode()).toBe('dragImage');

      viewer.cameraManager.setCameraState({ position: new Vector3(0, 0, 10), target: new Vector3() });
      const entering = viewer.enter360Image(entity, revision);
      await vi.advanceTimersByTimeAsync(2000);
      await entering;

      const camera = viewer.cameraManager.getCamera();
      const forward = new Vector3();
      const initialDirectionX = camera.getWorldDirection(forward).x;
      viewer.domElement.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 1, clientX: 100 }));
      window.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, clientX: 90 }));
      const dragImageDirectionX = camera.getWorldDirection(forward).x;
      expect(dragImageDirectionX).toBeGreaterThan(initialDirectionX);

      viewer.setImage360DragMode('rotateCamera');
      expect(viewer.getImage360DragMode()).toBe('rotateCamera');
      window.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, clientX: 80 }));
      expect(camera.getWorldDirection(forward).x).toBeLessThan(dragImageDirectionX);

      viewer.setImage360DragMode('dragImage');
      const newCameraManager = new FlexibleCameraManager(viewer.domElement, async () => ({
        intersection: null,
        modelsBoundingBox: new Box3(),
        pickedBoundingBox: undefined
      }));
      const setRotationInvertedSpy = vi.spyOn(newCameraManager.controls, 'setStationaryRotationInverted');
      viewer.setCameraManager(newCameraManager);
      expect(newCameraManager.controls.isStationary).toBe(true);
      expect(setRotationInvertedSpy).toHaveBeenLastCalledWith(true);
    } finally {
      viewer.dispose();
      viewer.canvas.style.removeProperty('visibility');
      viewer.canvas.style.removeProperty('display');
      domElement.remove();
    }
  });

  test('throws when getting or setting the 360 drag mode without a CDF connection', () => {
    const viewer = new Cognite3DViewer({ sdk, renderer, _localModels: true, _sectorCuller, logMetrics: false });
    try {
      expect(() => viewer.getImage360DragMode()).toThrow('only supported when connecting to Cognite Data Fusion');
      expect(() => viewer.setImage360DragMode('dragImage')).toThrow(
        'only supported when connecting to Cognite Data Fusion'
      );
    } finally {
      viewer.dispose();
    }
  });

  describe('htmlClusterOptions', () => {
    test('accepts htmlClusterOptions without error', () => {
      const viewer = new Cognite3DViewer({
        sdk,
        renderer,
        _sectorCuller,
        logMetrics: false,
        enableHtmlClusters: true,
        htmlClusterOptions: { fadeStartDistance: 10, fadeEndDistance: 100, clusterDistanceThreshold: 5 }
      });
      expect(() => viewer.dispose()).not.toThrow();
    });
  });
});
