/*!
 * Copyright 2023 Cognite AS
 */

import type { ParsedGeometry } from '@reveal/sector-parser';

export interface DrawCallBatchingManager {
  batchGeometries(geometryBatchingQueue: ParsedGeometry[], sectorId: number): void;
  removeSectorBatches(sectorId: number): void;
  /**
   * Must be called after node styling has changed and the render layers of the batch meshes are updated.
   */
  updateCompactProxies(): void;
  dispose(): void;
}
