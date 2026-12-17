/*!
 * Copyright 2025 Cognite AS
 */
import { Mock, It } from 'moq.ts';
import { Matrix4, PerspectiveCamera, Scene, Sphere, Vector3 } from 'three';
import TWEEN from '@tweenjs/tween.js';
import { CogniteClient } from '@cognite/sdk';
import type { WebGLRenderer } from 'three';
import { vi } from 'vitest';
import { assert } from '@reveal/utilities/assert';

import { Image360ApiHelper } from './Image360ApiHelper';
import type { SceneHandler, InputHandler, BeforeSceneRenderedDelegate } from '@reveal/utilities';
import { EventTrigger } from '@reveal/utilities';
import type { ProxyCameraManager, CameraManager, CameraManagerCallbackData } from '@reveal/camera-manager';
import { FlexibleCameraManager, DefaultCameraManager, isDefaultCameraManager } from '@reveal/camera-manager';
import type { DataSourceType } from '@reveal/data-providers';
import type {
  Image360ClusterIntersectionData,
  Image360IconIntersectionData,
  Image360Entity,
  DefaultImage360Collection,
  Image360RevisionEntity,
  Image360EnteredDelegate,
  Image360ExitedDelegate,
  IconsOptions
} from '@reveal/360-images';
import { Image360Facade } from '@reveal/360-images';
import type { Overlay3DIcon } from '@reveal/3d-overlays';
import { mockClientAuthentication, fakeGetBoundingClientRect } from '../../../../test-utilities';
import type { Image360VisualizationBox } from '../../../360-images/src/entity/Image360VisualizationBox';

function createMockRevision(params?: {
  applyFullResolutionTextures: Image360RevisionEntity<DataSourceType>['applyFullResolutionTextures'];
}): Image360RevisionEntity<DataSourceType> {
  return new Mock<Image360RevisionEntity<DataSourceType>>()
    .setup(r => r.applyFullResolutionTextures)
    .returns(params?.applyFullResolutionTextures ?? (() => Promise.resolve()))
    .object();
}

function createMockVisualization(): Image360VisualizationBox {
  return new Mock<Image360VisualizationBox>()
    .setup(v => v.visible)
    .returns(false)
    .object();
}

function createMockIcon(): Overlay3DIcon {
  return new Mock<Overlay3DIcon>()
    .setup(i => i.setVisible(It.IsAny()))
    .returns(undefined)
    .object();
}

function createMockEntity(
  mockIcon: Overlay3DIcon,
  mockVisualization: Image360VisualizationBox,
  mockRevision: Image360RevisionEntity<DataSourceType>,
  params?: { position?: Vector3; activateAnnotations?: Image360Entity<DataSourceType>['activateAnnotations'] }
): Image360Entity<DataSourceType> {
  return new Mock<Image360Entity<DataSourceType>>()
    .setup(e => e.icon)
    .returns(mockIcon)
    .setup(e => e.image360Visualization)
    .returns(mockVisualization)
    .setup(e => e.getActiveRevision())
    .returns(mockRevision)
    .setup(e => e.getMostRecentRevision())
    .returns(mockRevision)
    .setup(e => e.setActiveRevision(It.IsAny()))
    .returns(undefined)
    .setup(e => e.activateAnnotations)
    .returns(params?.activateAnnotations ?? vi.fn())
    .setup(e => e.deactivateAnnotations())
    .returns(undefined)
    .setup(e => e.transform)
    .returns(
      params?.position
        ? new Matrix4().makeTranslation(params.position.x, params.position.y, params.position.z)
        : new Matrix4()
    )
    .object();
}

function createMockSceneHandler(): SceneHandler {
  const mockScene = new Mock<Scene>()
    .setup(p => p.add(It.IsAny()))
    .returns(new Scene())
    .setup(p => p.remove(It.IsAny()))
    .returns(new Scene())
    .object();

  return new Mock<SceneHandler>()
    .setup(p => p.scene)
    .returns(mockScene)
    .object();
}

function createMockInputHandler(): InputHandler {
  return new Mock<InputHandler>()
    .setup(p => p.on(It.IsAny(), It.IsAny()))
    .returns(undefined)
    .setup(p => p.off(It.IsAny(), It.IsAny()))
    .returns(undefined)
    .setup(p => p.dispose())
    .returns(undefined)
    .object();
}

function createMockClusterData(): Image360ClusterIntersectionData<DataSourceType> {
  const mockCollection = new Mock<DefaultImage360Collection<DataSourceType>>().object();
  const mockEntity = new Mock<Image360Entity<DataSourceType>>().object();

  return {
    image360Collection: mockCollection,
    clusterPosition: new Vector3(5, 0, 0),
    clusterSize: 3,
    clusterIcons: [mockEntity],
    distanceToCamera: 15
  };
}

type CameraManagerType = 'mock' | 'flexible' | 'default';

function createTestHelper(
  domElement: HTMLElement,
  sdk: CogniteClient,
  cameraManagerType: CameraManagerType = 'mock',
  iconsOptions?: IconsOptions,
  hasEventListeners = false,
  image360Facade?: Image360Facade<DataSourceType>
): {
  helper: Image360ApiHelper<DataSourceType>;
  innerCameraManager: CameraManager;
  onBeforeSceneRendered: EventTrigger<BeforeSceneRenderedDelegate>;
  camera: PerspectiveCamera;
} {
  const mockCamera = new PerspectiveCamera();
  mockCamera.position.set(0, 0, 10);
  mockCamera.lookAt(new Vector3(0, 0, 0));
  mockCamera.updateMatrixWorld();

  const mockInputHandler = createMockInputHandler();
  const mockRaycastCallback = vi.fn<() => Promise<CameraManagerCallbackData>>();

  let innerCameraManager: CameraManager;
  switch (cameraManagerType) {
    case 'flexible':
      innerCameraManager = new FlexibleCameraManager(domElement, mockRaycastCallback, mockCamera, undefined, false);
      break;
    case 'default':
      innerCameraManager = new DefaultCameraManager(domElement, mockInputHandler, mockRaycastCallback, mockCamera);
      break;
    case 'mock':
    default:
      innerCameraManager = new Mock<CameraManager>()
        .setup(p => p.getCamera())
        .returns(mockCamera)
        .object();
      break;
  }

  const proxyCameraManager = new Mock<ProxyCameraManager>()
    .setup(p => p.getCamera())
    .returns(mockCamera)
    .setup(p => p.innerCameraManager)
    .returns(innerCameraManager)
    .setup(p => p.setActiveCameraManager(It.IsAny()))
    .returns(undefined)
    .setup(p => p.setCameraState(It.IsAny()))
    .returns(undefined)
    .object();

  const mockSceneHandler = createMockSceneHandler();
  const onBeforeSceneRendered = new EventTrigger<BeforeSceneRenderedDelegate>();

  const helper = new Image360ApiHelper(
    sdk,
    mockSceneHandler,
    domElement,
    proxyCameraManager,
    mockInputHandler,
    onBeforeSceneRendered,
    { hasEventListeners, iconsOptions },
    image360Facade
  );

  return { helper, innerCameraManager, onBeforeSceneRendered, camera: mockCamera };
}

describe(Image360ApiHelper.name, () => {
  let helper: Image360ApiHelper<DataSourceType>;
  let domElement: HTMLElement;

  let sdk: CogniteClient;
  beforeEach(() => {
    domElement = document.createElement('div');
    domElement.style.width = '640px';
    domElement.style.height = '480px';
    fakeGetBoundingClientRect(domElement, 0, 0, 640, 480);

    sdk = new CogniteClient({
      appId: 'cognite.reveal.unittest',
      project: 'dummy',
      oidcTokenProvider: async () => 'dummy'
    });
    mockClientAuthentication(sdk);

    ({ helper } = createTestHelper(domElement, sdk));

    vi.useFakeTimers();
  });

  test('configures the 360 drag mode on the flexible camera manager', () => {
    const { helper: flexibleHelper, innerCameraManager } = createTestHelper(domElement, sdk, 'flexible');
    const flexibleCameraManager = FlexibleCameraManager.as(innerCameraManager)!;
    const setDirectionSpy = vi.spyOn(flexibleCameraManager.controls, 'setStationaryRotationInverted');

    flexibleHelper.setImage360DragMode('dragImage');

    expect(setDirectionSpy).toHaveBeenLastCalledWith(true);

    flexibleHelper.dispose();
  });

  afterEach(async () => {
    helper.dispose();
    await vi.runOnlyPendingTimersAsync();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  async function enterImage(entity: Image360Entity<DataSourceType>): Promise<void> {
    const enterPromise = helper.enter360ImageInternal(entity);
    await Promise.resolve(); // flush preload microtask so tweens are created
    TWEEN.update(TWEEN.now() + 2000); // drive tween animations to completion
    await enterPromise;
  }

  describe('enter360ImageOnIntersect (via onClick)', () => {
    test('returns false when no cluster or icon intersection found', async () => {
      const clusterSpy = vi.spyOn(helper, 'intersect360ImageClusters').mockReturnValue(undefined);
      const iconSpy = vi.spyOn(helper, 'intersect360ImageIcons').mockReturnValue(undefined);

      const event = { offsetX: 320, offsetY: 240 };
      const result = await helper.onClick(event);

      expect(result).toBe(false);
      expect(clusterSpy).toHaveBeenCalledWith(320, 240);
      expect(iconSpy).toHaveBeenCalledWith(320, 240);
    });

    test('prioritizes cluster intersection over icon intersection', async () => {
      const mockClusterData = createMockClusterData();

      vi.spyOn(helper, 'intersect360ImageClusters').mockReturnValue(mockClusterData);
      const iconIntersectSpy = vi.spyOn(helper, 'intersect360ImageIcons');

      const zoomSpy = vi.spyOn(helper, 'zoomToCluster').mockResolvedValue(true);

      const event = { offsetX: 320, offsetY: 240 };
      const result = await helper.onClick(event);

      expect(result).toBe(true);
      expect(helper.intersect360ImageClusters).toHaveBeenCalledWith(320, 240);
      expect(iconIntersectSpy).not.toHaveBeenCalled();
      expect(zoomSpy).toHaveBeenCalledWith(mockClusterData);
    });

    test('falls back to icon intersection when no cluster is hit', async () => {
      const mockCollection = new Mock<DefaultImage360Collection<DataSourceType>>().object();

      const mockIcon = new Mock<Overlay3DIcon>()
        .setup(p => p.getPosition())
        .returns(new Vector3(0, 0, 0))
        .setup(p => p.selected)
        .returns(false)
        .setup(p => p.setVisible(It.IsAny()))
        .returns(undefined)
        .object();

      const mockEntity = new Mock<Image360Entity<DataSourceType>>()
        .setup(p => p.icon)
        .returns(mockIcon)
        .setup(p => p.image360Visualization.visible)
        .returns(false)
        .object();

      const mockIconIntersection: Image360IconIntersectionData<DataSourceType> = {
        image360Collection: mockCollection,
        image360: mockEntity,
        point: new Vector3(0, 0, 0),
        distanceToCamera: 10
      };

      vi.spyOn(helper, 'intersect360ImageClusters').mockReturnValue(undefined);
      vi.spyOn(helper, 'intersect360ImageIcons').mockReturnValue(mockIconIntersection);

      const enterInternalSpy = vi
        .spyOn(helper, 'enter360ImageInternal')
        .mockImplementation(() => Promise.resolve(true));

      const event = { offsetX: 320, offsetY: 240 };
      const result = await helper.onClick(event);

      expect(result).toBe(true);
      expect(helper.intersect360ImageClusters).toHaveBeenCalledWith(320, 240);
      expect(helper.intersect360ImageIcons).toHaveBeenCalledWith(320, 240);
      expect(enterInternalSpy).toHaveBeenCalledWith(mockEntity);
    });
  });

  describe('intersect360ImageClusters', () => {
    test('returns undefined when no cluster is hit', () => {
      const result = helper.intersect360ImageClusters(320, 240);

      expect(result).toBeUndefined();
    });

    test('returns cluster data when facade finds a cluster', () => {
      const mockClusterData = createMockClusterData();
      vi.spyOn(Image360Facade.prototype, 'intersectCluster').mockReturnValue(mockClusterData);

      const result = helper.intersect360ImageClusters(320, 240);

      expect(result).toEqual(mockClusterData);
    });
  });

  describe('intersect360ImageIcons', () => {
    test('returns undefined when no icon is hit', () => {
      const result = helper.intersect360ImageIcons(320, 240);

      expect(result).toBeUndefined();
    });

    test('returns icon data when facade finds an icon', () => {
      const mockIconData: Image360IconIntersectionData<DataSourceType> = {
        image360Collection: new Mock<DefaultImage360Collection<DataSourceType>>().object(),
        image360: new Mock<Image360Entity<DataSourceType>>().object(),
        point: new Vector3(1, 2, 3),
        distanceToCamera: 10
      };
      vi.spyOn(Image360Facade.prototype, 'intersect').mockReturnValue(mockIconData);

      const result = helper.intersect360ImageIcons(320, 240);

      expect(result).toEqual(mockIconData);
    });
  });

  describe('zoomToCluster', () => {
    test('returns false when transition is already in progress for DefaultCameraManager', async () => {
      const { helper: defaultHelper } = createTestHelper(domElement, sdk, 'default');
      const mockClusterData = createMockClusterData();

      const firstZoomPromise = defaultHelper.zoomToCluster(mockClusterData);

      // Second call should detect transition in progress and return false
      const secondResult = await defaultHelper.zoomToCluster(mockClusterData);
      expect(secondResult).toBe(false);

      await vi.advanceTimersByTimeAsync(1000);
      await firstZoomPromise;
      defaultHelper.dispose();
    });

    test('uses DefaultCameraManager path and returns true', async () => {
      const { helper: defaultHelper, innerCameraManager } = createTestHelper(domElement, sdk, 'default');
      expect(isDefaultCameraManager(innerCameraManager)).toBe(true);

      const defaultCameraManager = innerCameraManager as DefaultCameraManager;
      const moveCameraToSpy = vi.spyOn(defaultCameraManager, 'moveCameraTo');
      const mockClusterData = createMockClusterData();

      const zoomPromise = defaultHelper.zoomToCluster(mockClusterData);
      await vi.advanceTimersByTimeAsync(1000);
      const result = await zoomPromise;

      expect(result).toBe(true);
      expect(moveCameraToSpy).toHaveBeenCalledTimes(1);

      const [targetPosition, clusterTarget, duration] = moveCameraToSpy.mock.calls[0];
      expect(targetPosition).toBeInstanceOf(Vector3);
      expect(clusterTarget).toBeInstanceOf(Vector3);
      expect(clusterTarget.x).toBe(5); // cluster position x from createMockClusterData
      expect(clusterTarget.y).toBe(0);
      expect(clusterTarget.z).toBe(0);
      expect(duration).toBe(800);

      innerCameraManager.dispose();
      defaultHelper.dispose();
    });

    test('uses FlexibleCameraManager path and returns true', async () => {
      const { helper: flexibleHelper } = createTestHelper(domElement, sdk, 'flexible');
      const mockClusterData = createMockClusterData();

      const zoomPromise = flexibleHelper.zoomToCluster(mockClusterData);
      await vi.advanceTimersByTimeAsync(1000);
      const result = await zoomPromise;

      expect(result).toBe(true);

      flexibleHelper.dispose();
    });

    test('returns false when transition is already in progress for FlexibleCameraManager', async () => {
      const { helper: flexibleHelper } = createTestHelper(domElement, sdk, 'flexible');
      const mockClusterData = createMockClusterData();

      const firstZoomPromise = flexibleHelper.zoomToCluster(mockClusterData);

      const secondResult = await flexibleHelper.zoomToCluster(mockClusterData);
      expect(secondResult).toBe(false);

      await vi.advanceTimersByTimeAsync(1000);
      await firstZoomPromise;
      flexibleHelper.dispose();
    });
  });

  describe('floor mode', () => {
    function createMockCollection(): DefaultImage360Collection<DataSourceType> {
      return new Mock<DefaultImage360Collection<DataSourceType>>()
        .setup(c => c.setFloorMode)
        .returns(vi.fn())
        .setup(c => c.getIconsVisibility())
        .returns(true)
        .setup(c => c.setIconsVisibility(It.IsAny()))
        .returns(undefined)
        .setup(c => c.isCollectionVisible)
        .returns(true)
        .setup(c => c.getImagesOpacity())
        .returns(1)
        .setup(c => c.events)
        .returns({
          image360Entered: new EventTrigger<Image360EnteredDelegate<DataSourceType>>(),
          image360Exited: new EventTrigger<Image360ExitedDelegate>()
        })
        .object();
    }

    // Sets up the three facade spies (preload, getCollectionContainingEntity, collections)
    function mockFacadeForEntry() {
      const mockEntity = createMockEntity(createMockIcon(), createMockVisualization(), createMockRevision());
      const mockCollection = createMockCollection();

      vi.spyOn(Image360Facade.prototype, 'preload').mockResolvedValue(undefined);
      vi.spyOn(Image360Facade.prototype, 'getCollectionContainingEntity').mockReturnValue(mockCollection);
      vi.spyOn(Image360Facade.prototype, 'collections', 'get').mockReturnValue([mockCollection]);

      return { mockEntity, mockCollection };
    }

    test('does not call setFloorMode(true) on enter when enableFloorIcons is false (default)', async () => {
      const { mockEntity } = mockFacadeForEntry();
      const mockCollection = createMockCollection();
      vi.spyOn(Image360Facade.prototype, 'collections', 'get').mockReturnValue([mockCollection]);

      await enterImage(mockEntity);

      expect(vi.mocked(mockCollection.setFloorMode)).not.toHaveBeenCalledWith(true);
    });

    test('calls setFloorMode(true) on ALL collections on enter when enableFloorIcons is true', async () => {
      const { helper: floorHelper } = createTestHelper(domElement, sdk, 'mock', { enableFloorIcons: true });
      const { mockEntity } = mockFacadeForEntry();
      const mockCollection1 = createMockCollection();
      const mockCollection2 = createMockCollection();
      vi.spyOn(Image360Facade.prototype, 'collections', 'get').mockReturnValue([mockCollection1, mockCollection2]);

      const enterPromise = floorHelper.enter360ImageInternal(mockEntity);
      await Promise.resolve();
      TWEEN.update(TWEEN.now() + 2000);
      await enterPromise;

      expect(vi.mocked(mockCollection1.setFloorMode)).toHaveBeenCalledExactlyOnceWith(true);
      expect(vi.mocked(mockCollection2.setFloorMode)).toHaveBeenCalledExactlyOnceWith(true);
      floorHelper.dispose();
    });

    test('switches to proximity culling on enter and restores clustered on exit when enableFloorIcons is false', async () => {
      const { mockEntity } = mockFacadeForEntry();
      const cullingSetSpy = vi.spyOn(Image360Facade.prototype, 'allIconCullingScheme', 'set');

      await enterImage(mockEntity);

      expect(cullingSetSpy).toHaveBeenCalledWith('proximity');

      cullingSetSpy.mockClear();
      helper.exit360Image();

      expect(cullingSetSpy).toHaveBeenCalledWith('clustered');
    });

    test('calls setFloorMode(false) on ALL collections when exiting regardless of enableFloorIcons', async () => {
      const { helper: floorHelper } = createTestHelper(domElement, sdk, 'mock', { enableFloorIcons: true });
      const { mockEntity } = mockFacadeForEntry();
      const mockCollection1 = createMockCollection();
      const mockCollection2 = createMockCollection();
      vi.spyOn(Image360Facade.prototype, 'collections', 'get').mockReturnValue([mockCollection1, mockCollection2]);

      const enterPromise = floorHelper.enter360ImageInternal(mockEntity);
      await Promise.resolve();
      TWEEN.update(TWEEN.now() + 2000);
      await enterPromise;
      vi.mocked(mockCollection1.setFloorMode).mockClear();
      vi.mocked(mockCollection2.setFloorMode).mockClear();

      floorHelper.exit360Image();

      expect(vi.mocked(mockCollection1.setFloorMode)).toHaveBeenCalledExactlyOnceWith(false);
      expect(vi.mocked(mockCollection2.setFloorMode)).toHaveBeenCalledExactlyOnceWith(false);
      floorHelper.dispose();
    });

    test('calls setReferenceIcon with world Y on enter when enableFloorIcons is true', async () => {
      const { helper: floorHelper } = createTestHelper(domElement, sdk, 'mock', { enableFloorIcons: true });
      const { mockEntity } = mockFacadeForEntry();
      const setReferenceIconSpy = vi.spyOn(Image360Facade.prototype, 'setReferenceIcon');

      const enterPromise = floorHelper.enter360ImageInternal(mockEntity);
      await Promise.resolve();
      TWEEN.update(TWEEN.now() + 2000);
      await enterPromise;

      // mockEntity.transform is identity → world Y = 0
      expect(setReferenceIconSpy).toHaveBeenCalledWith(0);
      floorHelper.dispose();
    });

    test('does not call setReferenceIcon on enter when enableFloorIcons is false', async () => {
      const { mockEntity } = mockFacadeForEntry();
      const setReferenceIconSpy = vi.spyOn(Image360Facade.prototype, 'setReferenceIcon');

      await enterImage(mockEntity);

      expect(setReferenceIconSpy).not.toHaveBeenCalled();
    });

    test('calls setReferenceIcon(undefined) on exit', async () => {
      const { helper: floorHelper } = createTestHelper(domElement, sdk, 'mock', { enableFloorIcons: true });
      const { mockEntity } = mockFacadeForEntry();
      const setReferenceIconSpy = vi.spyOn(Image360Facade.prototype, 'setReferenceIcon');

      const enterPromise = floorHelper.enter360ImageInternal(mockEntity);
      await Promise.resolve();
      TWEEN.update(TWEEN.now() + 2000);
      await enterPromise;
      setReferenceIconSpy.mockClear();

      floorHelper.exit360Image();

      expect(setReferenceIconSpy).toHaveBeenCalledWith(undefined);
      floorHelper.dispose();
    });

    test('calls applyFullResolutionTextures on first entry', async () => {
      const applyFullResolutionMock = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
      const mockRevision = new Mock<Image360RevisionEntity<DataSourceType>>()
        .setup(r => r.applyFullResolutionTextures())
        .callback(() => applyFullResolutionMock());
      const mockEntity = createMockEntity(createMockIcon(), createMockVisualization(), mockRevision.object());

      mockFacadeForEntry();

      await enterImage(mockEntity);

      expect(applyFullResolutionMock).toHaveBeenCalledTimes(1);
    });

    test('executes transition and applies full-res textures when switching between two entities', async () => {
      const applyFullResMock = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
      const revision2 = new Mock<Image360RevisionEntity<DataSourceType>>()
        .setup(r => r.applyFullResolutionTextures())
        .callback(() => applyFullResMock());

      const entity1 = createMockEntity(createMockIcon(), createMockVisualization(), createMockRevision());
      const entity2 = createMockEntity(createMockIcon(), createMockVisualization(), revision2.object());

      mockFacadeForEntry();

      // Enter entity1 first (first-entry path — no transition)
      await enterImage(entity1);

      // Enter entity2: triggers transition() from entity1 to entity2
      const enter2Promise = helper.enter360ImageInternal(entity2);
      await Promise.resolve();
      TWEEN.update(TWEEN.now() + 2000);
      await enter2Promise;

      // applyFullResolutionTextures is called after transition completes (not on first entry)
      expect(applyFullResMock).toHaveBeenCalledTimes(1);
    });

    test('re-entering same entity with a different revision activates annotations without camera transition', async () => {
      // transition() calls applyFullResolutionTextures on the revision — if skipped, this stays at 0
      const applyFullResSpy = vi.fn();
      const activateAnnotationsSpy = vi.fn();
      const revision1 = createMockRevision();
      const revision2 = createMockRevision({ applyFullResolutionTextures: applyFullResSpy });
      const mockEntity = createMockEntity(createMockIcon(), createMockVisualization(), revision1, {
        activateAnnotations: activateAnnotationsSpy
      });

      mockFacadeForEntry();

      // First entry — uses revision1 via getMostRecentRevision
      await enterImage(mockEntity);

      // Spy after first entry so we only count calls from the same-entity branch
      activateAnnotationsSpy.mockReset();

      // Second entry with explicit revision2 — lastEntered === mockEntity, so takes the same-entity branch
      const secondPromise = helper.enter360ImageInternal(mockEntity, revision2);
      await Promise.resolve();
      TWEEN.update(TWEEN.now() + 2000);
      const result = await secondPromise;

      expect(result).toBe(true);
      expect(activateAnnotationsSpy).toHaveBeenCalledTimes(1);
      expect(applyFullResSpy).not.toHaveBeenCalled();
    });

    test('first-entry with FlexibleCameraManager uses camera position tween', async () => {
      const { helper: flexHelper } = createTestHelper(domElement, sdk, 'flexible');
      const { mockEntity } = mockFacadeForEntry();

      const enterPromise = flexHelper.enter360ImageInternal(mockEntity);
      await Promise.resolve();
      TWEEN.update(TWEEN.now() + 2000);
      const result = await enterPromise;

      expect(result).toBe(true);
      flexHelper.dispose();
    });

    test('registers keydown listener on enter when hasEventListeners is true', async () => {
      const { helper: listenerHelper } = createTestHelper(domElement, sdk, 'mock', undefined, true);
      const addEventSpy = vi.spyOn(domElement, 'addEventListener');

      const mockEntity = createMockEntity(createMockIcon(), createMockVisualization(), createMockRevision());
      mockFacadeForEntry();

      const enterPromise = listenerHelper.enter360ImageInternal(mockEntity);
      await Promise.resolve();
      TWEEN.update(TWEEN.now() + 2000);
      await enterPromise;

      const keydownCalls = addEventSpy.mock.calls.filter(([event]) => event === 'keydown');
      expect(keydownCalls.length).toBeGreaterThan(0);
      listenerHelper.dispose();
    });

    test('transition between entities with FlexibleCameraManager uses camera and fov tweens', async () => {
      const { helper: flexHelper } = createTestHelper(domElement, sdk, 'flexible');
      const entity1 = createMockEntity(createMockIcon(), createMockVisualization(), createMockRevision());
      const entity2 = createMockEntity(createMockIcon(), createMockVisualization(), createMockRevision());
      mockFacadeForEntry();

      // First entry (no transition)
      const enter1 = flexHelper.enter360ImageInternal(entity1);
      await Promise.resolve();
      TWEEN.update(TWEEN.now() + 2000);
      await enter1;

      // Second entry: triggers transition() through the FlexibleCameraManager branch
      const enter2 = flexHelper.enter360ImageInternal(entity2);
      await Promise.resolve();
      TWEEN.update(TWEEN.now() + 2000);
      const result = await enter2;

      expect(result).toBe(true);
      flexHelper.dispose();
    });
  });

  describe('cursor pointer on hover', () => {
    function makeHoverEvent(offsetX = 320, offsetY = 240): PointerEvent {
      return { offsetX, offsetY } as PointerEvent;
    }

    function createIconIntersection(): Image360IconIntersectionData<DataSourceType> {
      return {
        image360Collection: new Mock<DefaultImage360Collection<DataSourceType>>().object(),
        image360: new Mock<Image360Entity<DataSourceType>>()
          .setup(e => e.icon)
          .returns(
            new Mock<Overlay3DIcon>()
              .setup(i => i.setVisible(It.IsAny()))
              .returns(undefined)
              .setup(i => (i.selected = It.IsAny()))
              .returns(undefined)
              .setup(i => i.updateHoverSpriteScale())
              .returns(undefined)
              .object()
          )
          .setup(e => e.getMostRecentRevision())
          .returns(createMockRevision())
          .object(),
        point: new Vector3(0, 0, 0),
        distanceToCamera: 10
      };
    }

    test('reports changes to the hovered icon without extra picks or entering the image', () => {
      helper.dispose();
      ({ helper } = createTestHelper(domElement, sdk, 'mock', undefined, true));

      const first = createIconIntersection();
      const second = createIconIntersection();
      const onHover = vi.fn();
      helper.on('image360Hovered', onHover);
      const enter = vi.spyOn(helper, 'enter360ImageInternal');

      const mockCollection = new Mock<DefaultImage360Collection<DataSourceType>>().object();
      vi.spyOn(Image360Facade.prototype, 'intersectCluster').mockReturnValue(undefined);
      const intersect = vi.spyOn(Image360Facade.prototype, 'intersect').mockReturnValue(first);
      vi.spyOn(Image360Facade.prototype, 'setHoverIconVisibilityForEntity').mockReturnValue(undefined);
      vi.spyOn(Image360Facade.prototype, 'hideAllHoverIcons').mockReturnValue(false);
      vi.spyOn(Image360Facade.prototype, 'getCollectionContainingEntity').mockReturnValue(mockCollection);
      vi.spyOn(Image360Facade.prototype, 'preload').mockResolvedValue(undefined);

      helper.onHover(makeHoverEvent(10, 20));
      expect(domElement.style.cursor).toBe('pointer');
      helper.onHover(makeHoverEvent(11, 21));

      intersect.mockReturnValue(second);
      helper.onHover(makeHoverEvent(30, 40));

      intersect.mockReturnValue(undefined);
      helper.onHover(makeHoverEvent(50, 60));
      helper.onHover(makeHoverEvent(51, 61));

      intersect.mockReturnValue(first);
      helper.onHover(makeHoverEvent(70, 80));
      domElement.dispatchEvent(new PointerEvent('pointerleave'));
      domElement.dispatchEvent(new PointerEvent('pointerleave'));

      expect(onHover.mock.calls).toEqual([
        [first.image360],
        [second.image360],
        [undefined],
        [first.image360],
        [undefined]
      ]);
      expect(intersect).toHaveBeenCalledTimes(6);
      expect(enter).not.toHaveBeenCalled();

      helper.off('image360Hovered', onHover);
      helper.onHover(makeHoverEvent(90, 100));
      expect(onHover).toHaveBeenCalledTimes(5);
    });

    test('sets cursor to pointer when hovering over a cluster', () => {
      const mockClusterData = createMockClusterData();

      vi.spyOn(Image360Facade.prototype, 'intersectCluster').mockReturnValue(mockClusterData);
      vi.spyOn(Image360Facade.prototype, 'intersect').mockReturnValue(undefined);
      vi.spyOn(Image360Facade.prototype, 'hideAllHoverIcons').mockReturnValue(false);

      helper.onHover(makeHoverEvent());

      expect(domElement.style.cursor).toBe('pointer');
    });

    test('resets cursor when not hovering over any icon or cluster', () => {
      domElement.style.cursor = 'pointer';

      vi.spyOn(Image360Facade.prototype, 'intersectCluster').mockReturnValue(undefined);
      vi.spyOn(Image360Facade.prototype, 'intersect').mockReturnValue(undefined);
      vi.spyOn(Image360Facade.prototype, 'hideAllHoverIcons').mockReturnValue(false);

      helper.onHover(makeHoverEvent());

      expect(domElement.style.cursor).toBe('');
    });
  });

  function createMockFacade(params: {
    collections?: DefaultImage360Collection<DataSourceType>[];
    onIntersectCluster?: () => void;
  }): Image360Facade<DataSourceType> {
    return new Mock<Image360Facade<DataSourceType>>()
      .setup(f => f.collections)
      .returns(params.collections ?? [])
      .setup(f => (f.allIconsSelected = It.IsAny()))
      .returns(true)
      .setup(f => f.intersectCluster(It.IsAny(), It.IsAny()))
      .callback(() => {
        params.onIntersectCluster?.();
        return undefined;
      })
      .setup(f => f.intersect(It.IsAny(), It.IsAny()))
      .returns(undefined)
      .setup(f => f.hideAllHoverIcons())
      .returns(false)
      .setup(f => f.dispose())
      .returns(undefined)
      .object();
  }

  function createPointerEvent(offsetX: number, offsetY: number): PointerEvent {
    return new Mock<PointerEvent>()
      .setup(e => e.offsetX)
      .returns(offsetX)
      .setup(e => e.offsetY)
      .returns(offsetY)
      .object();
  }

  describe('per-frame updates', () => {
    function createCollectionWithBounds(
      sphere: Sphere,
      onUpdateIcons: () => void
    ): DefaultImage360Collection<DataSourceType> {
      return new Mock<DefaultImage360Collection<DataSourceType>>()
        .setup(c => c.getWorldBoundingSphere(It.IsAny()))
        .returns(sphere)
        .setup(c => c.updateIcons(It.IsAny()))
        .callback(() => {
          onUpdateIcons();
        })
        .object();
    }

    function createRenderParams(camera: PerspectiveCamera): Parameters<BeforeSceneRenderedDelegate>[0] {
      return { frameNumber: 0, renderer: new Mock<WebGLRenderer>().object(), camera };
    }

    test('only updates icons of collections whose bounds intersect the camera frustum', () => {
      const visibleUpdates = vi.fn();
      const behindCameraUpdates = vi.fn();
      const farAwayUpdates = vi.fn();
      // The test camera is at z=10 looking at the origin
      const collections = [
        createCollectionWithBounds(new Sphere(new Vector3(0, 0, 0), 1), visibleUpdates),
        createCollectionWithBounds(new Sphere(new Vector3(0, 0, 500), 1), behindCameraUpdates),
        createCollectionWithBounds(new Sphere(new Vector3(0, 0, -100000), 1), farAwayUpdates)
      ];
      const {
        helper: testHelper,
        onBeforeSceneRendered,
        camera
      } = createTestHelper(domElement, sdk, 'mock', undefined, false, createMockFacade({ collections }));

      onBeforeSceneRendered.fire(createRenderParams(camera));

      expect(visibleUpdates).toHaveBeenCalledTimes(1);
      expect(behindCameraUpdates).not.toHaveBeenCalled();
      expect(farAwayUpdates).not.toHaveBeenCalled();
      testHelper.dispose();
    });

    test('updates a collection again once the camera moves so that its bounds become visible', () => {
      const updates = vi.fn();
      const collection = createCollectionWithBounds(new Sphere(new Vector3(0, 0, 500), 1), updates);
      const {
        helper: testHelper,
        onBeforeSceneRendered,
        camera
      } = createTestHelper(domElement, sdk, 'mock', undefined, false, createMockFacade({ collections: [collection] }));

      onBeforeSceneRendered.fire(createRenderParams(camera));
      expect(updates).not.toHaveBeenCalled();

      camera.position.set(0, 0, 510);
      camera.lookAt(new Vector3(0, 0, 500));
      camera.updateMatrixWorld();
      onBeforeSceneRendered.fire(createRenderParams(camera));

      expect(updates).toHaveBeenCalledTimes(1);
      testHelper.dispose();
    });

    test('does one final update when a collection leaves the frustum, then skips it until it is visible again', () => {
      const updates = vi.fn();
      // The test camera is at z=10 looking at the origin, so z=500 is behind it
      const bounds = new Sphere(new Vector3(0, 0, 0), 1);
      const collection = createCollectionWithBounds(bounds, updates);
      const {
        helper: testHelper,
        onBeforeSceneRendered,
        camera
      } = createTestHelper(domElement, sdk, 'mock', undefined, false, createMockFacade({ collections: [collection] }));
      const params = createRenderParams(camera);

      onBeforeSceneRendered.fire(params);
      expect(updates).toHaveBeenCalledTimes(1);

      // Leaves the frustum: one last update clears camera-derived state (clusters, floor discs)
      bounds.center.set(0, 0, 500);
      onBeforeSceneRendered.fire(params);
      expect(updates).toHaveBeenCalledTimes(2);

      // Still outside: skipped
      onBeforeSceneRendered.fire(params);
      onBeforeSceneRendered.fire(params);
      expect(updates).toHaveBeenCalledTimes(2);

      // Back inside: updated again
      bounds.center.set(0, 0, 0);
      onBeforeSceneRendered.fire(params);
      expect(updates).toHaveBeenCalledTimes(3);
      testHelper.dispose();
    });

    test('never updates a collection that has not been inside the frustum', () => {
      const updates = vi.fn();
      const collection = createCollectionWithBounds(new Sphere(new Vector3(0, 0, 500), 1), updates);
      const {
        helper: testHelper,
        onBeforeSceneRendered,
        camera
      } = createTestHelper(domElement, sdk, 'mock', undefined, false, createMockFacade({ collections: [collection] }));

      onBeforeSceneRendered.fire(createRenderParams(camera));
      onBeforeSceneRendered.fire(createRenderParams(camera));

      expect(updates).not.toHaveBeenCalled();
      testHelper.dispose();
    });
  });

  describe('hover recheck on render', () => {
    test('rechecks hover when the camera projection changed even though the pose did not', () => {
      const intersectCluster = vi.fn();
      const {
        helper: testHelper,
        onBeforeSceneRendered,
        camera
      } = createTestHelper(
        domElement,
        sdk,
        'mock',
        undefined,
        false,
        createMockFacade({ onIntersectCluster: intersectCluster })
      );
      const params = { frameNumber: 0, renderer: new Mock<WebGLRenderer>().object(), camera };

      testHelper.onHover(createPointerEvent(320, 240));
      expect(intersectCluster).toHaveBeenCalledTimes(1);

      // E.g. a canvas resize or a FOV change
      camera.aspect = 2;
      camera.fov = 90;
      camera.updateProjectionMatrix();
      onBeforeSceneRendered.fire(params);
      expect(intersectCluster).toHaveBeenCalledTimes(2);

      onBeforeSceneRendered.fire(params);
      expect(intersectCluster).toHaveBeenCalledTimes(2);
      testHelper.dispose();
    });

    test('rechecks hover while a collection has requested a redraw, even if the camera is still', () => {
      const intersectCluster = vi.fn();
      let collectionNeedsRedraw = false;
      const collection = new Mock<DefaultImage360Collection<DataSourceType>>()
        .setup(c => c.getWorldBoundingSphere(It.IsAny()))
        .returns(new Sphere(new Vector3(0, 0, 0), 1))
        .setup(c => c.updateIcons(It.IsAny()))
        .returns(undefined)
        .setup(c => c.needsRedraw)
        .callback(() => collectionNeedsRedraw)
        .object();
      const {
        helper: testHelper,
        onBeforeSceneRendered,
        camera
      } = createTestHelper(
        domElement,
        sdk,
        'mock',
        undefined,
        false,
        createMockFacade({ collections: [collection], onIntersectCluster: intersectCluster })
      );
      const params = { frameNumber: 0, renderer: new Mock<WebGLRenderer>().object(), camera };

      testHelper.onHover(createPointerEvent(320, 240));
      expect(intersectCluster).toHaveBeenCalledTimes(1);

      onBeforeSceneRendered.fire(params);
      expect(intersectCluster).toHaveBeenCalledTimes(1);

      // E.g. icon visibility was toggled or a collection was added or removed
      collectionNeedsRedraw = true;
      onBeforeSceneRendered.fire(params);
      expect(intersectCluster).toHaveBeenCalledTimes(2);

      collectionNeedsRedraw = false;
      onBeforeSceneRendered.fire(params);
      expect(intersectCluster).toHaveBeenCalledTimes(2);
      testHelper.dispose();
    });

    test('rechecks hover only when the camera moved since the last check', () => {
      const intersectCluster = vi.fn();
      const {
        helper: testHelper,
        onBeforeSceneRendered,
        camera
      } = createTestHelper(
        domElement,
        sdk,
        'mock',
        undefined,
        false,
        createMockFacade({ onIntersectCluster: intersectCluster })
      );
      const params = { frameNumber: 0, renderer: new Mock<WebGLRenderer>().object(), camera };

      // Pointer move establishes the camera baseline
      testHelper.onHover(createPointerEvent(320, 240));
      expect(intersectCluster).toHaveBeenCalledTimes(1);

      // Camera and pointer are both still: no recheck
      onBeforeSceneRendered.fire(params);
      onBeforeSceneRendered.fire(params);
      expect(intersectCluster).toHaveBeenCalledTimes(1);

      // Camera position moves: recheck once, then the baseline is refreshed
      camera.position.x += 1;
      onBeforeSceneRendered.fire(params);
      expect(intersectCluster).toHaveBeenCalledTimes(2);
      onBeforeSceneRendered.fire(params);
      expect(intersectCluster).toHaveBeenCalledTimes(2);

      // Camera rotation only: recheck as well
      camera.rotateY(0.1);
      onBeforeSceneRendered.fire(params);
      expect(intersectCluster).toHaveBeenCalledTimes(3);
      testHelper.dispose();
    });

    test('does nothing on render when the pointer has not been over the viewer', () => {
      const intersectCluster = vi.fn();
      const {
        helper: testHelper,
        onBeforeSceneRendered,
        camera
      } = createTestHelper(
        domElement,
        sdk,
        'mock',
        undefined,
        false,
        createMockFacade({ onIntersectCluster: intersectCluster })
      );

      onBeforeSceneRendered.fire({ frameNumber: 0, renderer: new Mock<WebGLRenderer>().object(), camera });

      expect(intersectCluster).not.toHaveBeenCalled();
      testHelper.dispose();
    });
  });

  describe('findBestNext360ImageEntity', () => {
    function makeCandidateEntityAt(position: Vector3): Image360Entity<DataSourceType> {
      return new Mock<Image360Entity<DataSourceType>>()
        .setup(e => e.transform)
        .returns(new Matrix4().makeTranslation(position.x, position.y, position.z))
        .object();
    }

    function makeCandidateCollection(
      entities: Image360Entity<DataSourceType>[]
    ): DefaultImage360Collection<DataSourceType> {
      return new Mock<DefaultImage360Collection<DataSourceType>>()
        .setup(c => c.image360Entities)
        .returns(entities)
        .object();
    }

    async function enterAt(position: Vector3): Promise<Image360Entity<DataSourceType>> {
      const entity = createMockEntity(createMockIcon(), createMockVisualization(), createMockRevision(), { position });
      const enterCollection = new Mock<DefaultImage360Collection<DataSourceType>>()
        .setup(c => c.isCollectionVisible)
        .returns(true)
        .setup(c => c.events)
        .returns({
          image360Entered: new EventTrigger<Image360EnteredDelegate<DataSourceType>>(),
          image360Exited: new EventTrigger<Image360ExitedDelegate>()
        })
        .object();
      vi.spyOn(Image360Facade.prototype, 'preload').mockResolvedValue(undefined);
      vi.spyOn(Image360Facade.prototype, 'getCollectionContainingEntity').mockReturnValue(enterCollection);
      await enterImage(entity);
      return entity;
    }

    test('returns undefined when not inside a 360 image', () => {
      vi.spyOn(Image360Facade.prototype, 'collections', 'get').mockReturnValue([]);

      expect(helper.findBestNext360ImageEntity(new Vector3(10, 0, 0))).toBeUndefined();
    });

    test('returns undefined when no entity lies in the click direction', async () => {
      const current = await enterAt(new Vector3(0, 0, 0));
      const behind = makeCandidateEntityAt(new Vector3(-5, 0, 0));
      vi.spyOn(Image360Facade.prototype, 'collections', 'get').mockReturnValue([
        makeCandidateCollection([current, behind])
      ]);

      // Click toward +X; behind entity is at -X
      expect(helper.findBestNext360ImageEntity(new Vector3(10, 0, 0))).toBeUndefined();
    });

    test('returns the nearest entity in the click direction', async () => {
      const current = await enterAt(new Vector3(0, 0, 0));
      const near = makeCandidateEntityAt(new Vector3(3, 0, 0));
      const far = makeCandidateEntityAt(new Vector3(8, 0, 0));
      vi.spyOn(Image360Facade.prototype, 'collections', 'get').mockReturnValue([
        makeCandidateCollection([current, near, far])
      ]);

      // Click at (5, 0, 0): near is closer to the click point than far
      const result = helper.findBestNext360ImageEntity(new Vector3(5, 0, 0));
      expect(result?.image360).toBe(near);
    });

    test('ignores entities behind the current position', async () => {
      const current = await enterAt(new Vector3(0, 0, 0));
      const forward = makeCandidateEntityAt(new Vector3(5, 0, 0));
      const backward = makeCandidateEntityAt(new Vector3(-5, 0, 0));
      vi.spyOn(Image360Facade.prototype, 'collections', 'get').mockReturnValue([
        makeCandidateCollection([current, forward, backward])
      ]);

      const result = helper.findBestNext360ImageEntity(new Vector3(10, 0, 0));
      expect(result?.image360).toBe(forward);
    });
  });

  describe('wait cursor', () => {
    function waitCursorOverlayCount(): number {
      return Array.from(domElement.children).filter(el => (el as HTMLElement).style?.cursor === 'wait').length;
    }

    function hasWaitCursorOverlay(): boolean {
      return waitCursorOverlayCount() > 0;
    }

    test('enter360Image adds wait cursor overlay synchronously and removes it on completion', async () => {
      vi.spyOn(helper, 'enter360ImageInternal').mockResolvedValue(true);
      const mockEntity = createMockEntity(createMockIcon(), createMockVisualization(), createMockRevision());

      const enterPromise = helper.enter360Image(mockEntity);

      // showWaitCursor runs synchronously before the first await inside enter360Image
      expect(hasWaitCursorOverlay()).toBe(true);

      await enterPromise;

      // hideWaitCursor called in finally block after enter360ImageInternal resolves
      expect(hasWaitCursorOverlay()).toBe(false);
    });

    test('concurrent enter360Image calls share one overlay and remove it only when all complete', async () => {
      let resolve1: ((v: boolean) => void) | undefined;
      let resolve2: ((v: boolean) => void) | undefined;
      vi.spyOn(helper, 'enter360ImageInternal')
        .mockImplementationOnce(() => new Promise<boolean>(r => (resolve1 = r)))
        .mockImplementationOnce(() => new Promise<boolean>(r => (resolve2 = r)));

      const entity = createMockEntity(createMockIcon(), createMockVisualization(), createMockRevision());
      const p1 = helper.enter360Image(entity);
      const p2 = helper.enter360Image(entity);

      // Only one overlay is created even for two concurrent calls
      expect(waitCursorOverlayCount()).toBe(1);

      assert(resolve1 !== undefined);
      resolve1(true);
      await p1;
      // Second call still in progress — overlay must remain
      expect(hasWaitCursorOverlay()).toBe(true);

      assert(resolve2 !== undefined);
      resolve2(true);
      await p2;
      // Both complete — overlay removed
      expect(hasWaitCursorOverlay()).toBe(false);
    });

    test('onClick shows wait cursor when an icon is hit and removes it on completion', async () => {
      const mockEntity = createMockEntity(createMockIcon(), createMockVisualization(), createMockRevision());
      const mockIconIntersection: Image360IconIntersectionData<DataSourceType> = {
        image360Collection: new Mock<DefaultImage360Collection<DataSourceType>>().object(),
        image360: mockEntity,
        point: new Vector3(0, 0, 0),
        distanceToCamera: 10
      };

      vi.spyOn(helper, 'intersect360ImageClusters').mockReturnValue(undefined);
      vi.spyOn(helper, 'intersect360ImageIcons').mockReturnValue(mockIconIntersection);

      let resolveEnter: ((v: boolean) => void) | undefined;
      vi.spyOn(helper, 'enter360ImageInternal').mockImplementation(
        () =>
          new Promise<boolean>(r => {
            resolveEnter = r;
          })
      );

      const clickPromise = helper.onClick({ offsetX: 320, offsetY: 240 });

      // showWaitCursor runs synchronously before the first await in enter360ImageOnIntersect
      expect(hasWaitCursorOverlay()).toBe(true);

      assert(resolveEnter !== undefined);
      resolveEnter(true);
      await clickPromise;

      // hideWaitCursor called in finally block after enter360ImageInternal resolves
      expect(hasWaitCursorOverlay()).toBe(false);
    });
  });
});
