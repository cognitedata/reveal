/**
 * Copyright 2021 Cognite AS
 */

import type { NodeAppearanceProvider, NodeAppearance, PrioritizedArea } from '@reveal/cad-styling';
import { type NodeTransformProvider } from '@reveal/cad-styling';
import { throttle } from 'lodash-es';
import type { SectorScene, CadModelMetadata, WantedSector, ConsumedSector } from '@reveal/cad-parsers';
import { RootSectorNode } from '@reveal/cad-parsers';
import type { SectorRepository } from '@reveal/sector-loader';
import type { ParsedGeometry } from '@reveal/sector-parser';
import type { StyledTreeIndexSets, CadMaterial } from '@reveal/rendering';
import { setModelRenderLayers, createCadMaterial, forEachMaterial } from '@reveal/rendering';
import type { PickCacheInvalidator } from '@reveal/utilities';

import type { Plane, Object3DEventMap } from 'three';
import { Group, Object3D, Matrix4 } from 'three';

import type { DrawCallBatchingManager } from '../batching/DrawCallBatchingManager';
import { MultiBufferBatchingManager } from '../batching/MultiBufferBatchingManager';
import { TreeIndexToSectorsMap } from '../utilities/TreeIndexToSectorsMap';
import type { ParsedMeshGeometry } from '@reveal/cad-parsers';
import { CadMeshManager } from './CadMeshManager';
import type { ModelIdentifier } from '@reveal/data-providers';

export class CadNode extends Object3D<Object3DEventMap & { update: undefined }> {
  private readonly _cadModelMetadata: CadModelMetadata;
  private readonly _sectorRepository: SectorRepository;
  private readonly _modelIdentifier: ModelIdentifier;

  // savokr 01-04-22: These are made non-readonly because they need to be manually deleted when model is removed.
  // Can be made back to readonly if all references of the CadNode are removed from memory when model is removed
  // from the scene. Also possible to make the same thing only inside GeometryBatchingManager and RootSectorNode.
  private _rootSector: RootSectorNode;
  private _sectorScene: SectorScene;
  private _geometryBatchingManager?: DrawCallBatchingManager;

  private readonly _sourceTransform: Matrix4;
  private readonly _customTransform: Matrix4;
  private readonly _batchedGeometryMeshGroup: Group;
  private readonly _styledTreeIndexSets: StyledTreeIndexSets;
  //cleaup type
  private readonly _cadMaterial: CadMaterial;

  private _isDisposed: boolean = false;

  private _needsRedraw: boolean = false;
  private readonly _pickCacheInvalidator: PickCacheInvalidator;

  // Manages mesh for sectors
  private readonly _meshManager: CadMeshManager;

  public readonly treeIndexToSectorsMap: TreeIndexToSectorsMap;

  private readonly _lockedTreeIndices = new Set<number>();
  private readonly _lockedSectorIds = new Set<number>();

  private _renderOnlyVisibleInstances = true;
  private _keepLoadedSectors = true;

  public readonly type = 'CadNode';

  constructor(model: CadModelMetadata, sectorRepository: SectorRepository, pickCacheInvalidator: PickCacheInvalidator) {
    super();
    this.name = 'Sector model';
    this._pickCacheInvalidator = pickCacheInvalidator;
    this._sectorRepository = sectorRepository;
    this._modelIdentifier = model.modelIdentifier;
    this.treeIndexToSectorsMap = new TreeIndexToSectorsMap(model.scene.maxTreeIndex);
    this._cadMaterial = createCadMaterial(model.scene.maxTreeIndex, pickCacheInvalidator);

    this._styledTreeIndexSets = {
      back: this._cadMaterial.nodeAppearanceTextureBuilder.regularNodeTreeIndices,
      ghost: this._cadMaterial.nodeAppearanceTextureBuilder.ghostedNodeTreeIndices,
      inFront: this._cadMaterial.nodeAppearanceTextureBuilder.infrontNodeTreeIndices,
      visible: this._cadMaterial.nodeAppearanceTextureBuilder.visibleNodeTreeIndices
    };

    const materialUpdateThrottleDelay = 75;
    const updateMaterialsCallback: () => void = throttle(
      () => {
        if (this._cadMaterial.nodeAppearanceTextureBuilder.needsUpdate) {
          this._cadMaterial.nodeAppearanceTextureBuilder.build();
        }
        this._needsRedraw = true;
        this.setModelRenderLayers();
      },
      materialUpdateThrottleDelay,
      {
        leading: true,
        trailing: true
      }
    );

    this._cadMaterial.nodeAppearanceProvider.on('changed', updateMaterialsCallback);

    this._batchedGeometryMeshGroup = new Group();
    this._batchedGeometryMeshGroup.name = 'Batched Geometry';

    const materials = this._cadMaterial.materials;
    this._geometryBatchingManager = new MultiBufferBatchingManager(
      this._batchedGeometryMeshGroup,
      materials,
      this._styledTreeIndexSets,
      this.treeIndexToSectorsMap,
      {
        compactProxyHooks: {
          // Compact proxies are rebuilt outside the render loop, so the result must be drawn explicitly
          onDeferredRebuild: () => {
            this._needsRedraw = true;
          },
          getVisibleNodesVersion: () => this._cadMaterial.nodeAppearanceTextureBuilder.visibleNodesVersion
        }
      }
    );
    this._geometryBatchingManager.setCompactProxiesEnabled(this._renderOnlyVisibleInstances);
    this._rootSector = new RootSectorNode(model);

    this._rootSector.add(this._batchedGeometryMeshGroup);

    this._cadModelMetadata = model;
    const { scene } = model;

    this._sectorScene = scene;

    this._meshManager = new CadMeshManager(this._cadMaterial, this.treeIndexToSectorsMap);

    this.add(this._rootSector);

    this.matrixAutoUpdate = false;
    this.updateMatrixWorld();

    this._sourceTransform = new Matrix4().copy(model.modelMatrix);
    this._customTransform = new Matrix4();
  }

  get needsRedraw(): boolean {
    return this._needsRedraw;
  }

  resetRedraw(): void {
    this._needsRedraw = false;
  }

  get cadMaterial(): CadMaterial {
    return this._cadMaterial;
  }

  get nodeTransformProvider(): NodeTransformProvider {
    return this._cadMaterial.nodeTransformProvider;
  }

  get nodeAppearanceProvider(): NodeAppearanceProvider {
    return this._cadMaterial.nodeAppearanceProvider;
  }

  get defaultNodeAppearance(): NodeAppearance {
    return this._cadMaterial.nodeAppearanceTextureBuilder.getDefaultAppearance();
  }

  set defaultNodeAppearance(appearance: NodeAppearance) {
    this._cadMaterial.nodeAppearanceTextureBuilder.setDefaultAppearance(appearance);
    if (this._cadMaterial.nodeAppearanceTextureBuilder.needsUpdate) {
      this._cadMaterial.nodeAppearanceTextureBuilder.build();
    }
    this.setModelRenderLayers();
    this._needsRedraw = true;
  }

  get clippingPlanes(): Plane[] {
    return this._cadMaterial.clippingPlanesProvider.getClippingPlanes();
  }

  set clippingPlanes(planes: Plane[]) {
    this._cadMaterial.clippingPlanesProvider.setClippingPlanes(planes);
  }

  get cadModelMetadata(): CadModelMetadata {
    return this._cadModelMetadata;
  }

  get cadModelIdentifier(): symbol {
    return this._cadModelMetadata.modelIdentifier.revealInternalId;
  }

  get sectorScene(): SectorScene {
    return this._sectorScene;
  }

  get rootSector(): RootSectorNode {
    return this._rootSector;
  }

  get isDisposed(): boolean {
    return this._isDisposed;
  }

  public loadSector(sector: WantedSector, abortSignal?: AbortSignal): Promise<ConsumedSector> {
    return this._sectorRepository.loadSector(sector, abortSignal);
  }

  /**
   * Releases a sector returned by {@link loadSector} that will not be shown, so the sector cache can evict it.
   */
  public releaseUnusedSector(sector: ConsumedSector): void {
    this._sectorRepository.releaseUnusedSector(sector);
  }

  /**
   * Sets transformation matrix of the model. This overrides the current transformation.
   * @param matrix Transformation matrix.
   */
  setModelTransformation(matrix: Matrix4): void {
    this._customTransform.copy(matrix);
    const customTransformFromSource = this._customTransform.clone().multiply(this._sourceTransform);
    this._rootSector.setModelTransformation(customTransformFromSource);
    this._cadModelMetadata.modelMatrix.copy(customTransformFromSource);

    this._needsRedraw = true;
    this._pickCacheInvalidator.request();
  }

  /**
   * Gets transformation matrix of the model
   * @param out Preallocated `THREE.Matrix4` (optional).
   */
  getModelTransformation(out: Matrix4 = new Matrix4()): Matrix4 {
    return out.copy(this._customTransform);
  }

  getCdfToDefaultModelTransformation(out: Matrix4 = new Matrix4()): Matrix4 {
    return out.copy(this._sourceTransform);
  }

  public setModelRenderLayers(root: Object3D = this): void {
    setModelRenderLayers(root, this._styledTreeIndexSets);
    if (root === this) {
      // The traversal above has just recomputed the layers of every batch mesh
      this._geometryBatchingManager?.updateCompactProxies({ batchLayersAreCurrent: true });
    }
  }

  get renderOnlyVisibleInstances(): boolean {
    return this._renderOnlyVisibleInstances;
  }

  set renderOnlyVisibleInstances(enabled: boolean) {
    if (this._renderOnlyVisibleInstances === enabled) {
      return;
    }
    this._renderOnlyVisibleInstances = enabled;
    this._geometryBatchingManager?.setCompactProxiesEnabled(enabled);
    this._needsRedraw = true;
  }

  get keepLoadedSectors(): boolean {
    return this._keepLoadedSectors;
  }

  set keepLoadedSectors(enabled: boolean) {
    this._keepLoadedSectors = enabled;
  }

  get prioritizedAreas(): PrioritizedArea[] {
    return this.nodeAppearanceProvider.getPrioritizedAreas();
  }

  get lockedSectorIds(): ReadonlySet<number> {
    return this._lockedSectorIds;
  }

  lockTreeIndices(treeIndices: number[]): void {
    for (const treeIndex of treeIndices) {
      this._lockedTreeIndices.add(treeIndex);
      for (const sectorId of this.treeIndexToSectorsMap.getSectorIdsForTreeIndex(treeIndex)) {
        this._lockedSectorIds.add(sectorId);
      }
    }
  }

  unlockTreeIndices(treeIndices: number[]): void {
    for (const treeIndex of treeIndices) {
      this._lockedTreeIndices.delete(treeIndex);
    }
    this.recomputeLockedSectorIds();
  }

  unlockAllTreeIndices(): void {
    this._lockedTreeIndices.clear();
    this._lockedSectorIds.clear();
  }

  /**
   * Called when a new sector is discovered for a tree index.
   * If that tree index is locked, the sector is added to the locked set.
   */
  onTreeIndexSectorDiscovered(treeIndex: number, sectorId: number): void {
    if (this._lockedTreeIndices.has(treeIndex)) {
      this._lockedSectorIds.add(sectorId);
    }
  }

  private recomputeLockedSectorIds(): void {
    this._lockedSectorIds.clear();
    for (const treeIndex of this._lockedTreeIndices) {
      for (const sectorId of this.treeIndexToSectorsMap.getSectorIdsForTreeIndex(treeIndex)) {
        this._lockedSectorIds.add(sectorId);
      }
    }
  }

  public batchGeometry(geometryBatchingQueue: ParsedGeometry[], sectorId: number): void {
    this._geometryBatchingManager?.batchGeometries(geometryBatchingQueue, sectorId);
  }

  public removeBatchedSectorGeometries(sectorId: number): void {
    this._geometryBatchingManager?.removeSectorBatches(sectorId);
  }

  /**
   * Removes sector mesh group and properly dereferences it in the sector repository.
   * This ensures proper reference counting for shared geometry between duplicate models.
   * @param sectorId The sector ID to remove and dereference
   */
  public removeSectorMeshGroupWithDereferencing(sectorId: number): void {
    this._meshManager.removeSectorMeshGroupAndDereference(sectorId, this._sectorRepository, this._modelIdentifier);
  }

  public createMeshesFromParsedGeometries(parsedMeshGeometries: ParsedMeshGeometry[], sectorId: number): Group {
    if (this._meshManager.hasManagedSector(sectorId)) {
      this._meshManager.removeSectorMeshGroupAndDereference(sectorId, this._sectorRepository, this._modelIdentifier);
    }
    return this._meshManager.createMeshesFromParsedGeometries(parsedMeshGeometries, sectorId);
  }

  public setCacheSize(sectorCount: number): void {
    this._sectorRepository.setCacheSize(sectorCount);
  }

  public dispose(): void {
    this.nodeAppearanceProvider.dispose();

    forEachMaterial(this.cadMaterial.materials, mat => mat.dispose());

    this.cadMaterial.nodeTransformTextureBuilder.dispose();
    this.cadMaterial.nodeAppearanceTextureBuilder.dispose();
    this.cadMaterial.clippingPlanesProvider.dispose();

    this._geometryBatchingManager?.dispose();

    // Remove all mesh groups from the scene and dereference sectors in cache
    // but don't dispose shared geometries
    const managedSectorIds = this._meshManager.getManagedSectorIds();
    for (const sectorId of managedSectorIds) {
      this._meshManager.removeSectorMeshGroupAndDereference(sectorId, this._sectorRepository, this._modelIdentifier);
    }

    // Clear the scene hierarchy (dereferencing is already handled above)
    this._rootSector?.clear();
    this.clear();
    this._isDisposed = true;

    delete this._geometryBatchingManager;
    // @ts-ignore
    delete this._rootSector;
    // @ts-ignore
    delete this._sectorScene;
  }
}
