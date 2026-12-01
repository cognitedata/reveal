/*!
 * Copyright 2021 Cognite AS
 */

import { firstValueFrom } from 'rxjs';
import { map } from 'rxjs/operators';
import { Mock, It } from 'moq.ts';
import { BufferGeometry, Float32BufferAttribute, Points } from 'three';
import type { Object3D } from 'three';

import { PointCloudLoadingStateHandler } from './PointCloudLoadingStateHandler';
import type { PointCloudNode } from './PointCloudNode';
import type { PointCloudOctree } from './potree-three-loader/tree/PointCloudOctree';
import type { DataSourceType } from '@reveal/data-providers';
import { waitUntill } from '../../../test-utilities';

function createPointCloudNode(visiblePointCounts: number[]): PointCloudNode<DataSourceType> {
  const visibleObjects: Object3D[] = visiblePointCounts.map(count => {
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new Float32BufferAttribute(new Array<number>(count * 3).fill(0), 3));
    return new Points(geometry);
  });

  const octree = new Mock<PointCloudOctree>()
    .setup(o => o.id)
    .returns(1)
    .setup(o => o.traverseVisible(It.IsAny()))
    .callback(({ args }) => visibleObjects.forEach(object => args[0](object)))
    .object();

  return new Mock<PointCloudNode<DataSourceType>>()
    .setup(n => n.octree)
    .returns(octree)
    .object();
}

describe(PointCloudLoadingStateHandler.name, () => {
  const pollLoadingStatusInterval = 1;

  test('getLoadingStateObserver() triggers false initially', async () => {
    const manager = new PointCloudLoadingStateHandler(pollLoadingStatusInterval);
    const isLoading = await firstValueFrom(manager.getLoadingStateObserver().pipe(map(x => x.isLoading)));
    expect(isLoading).toBe(false);
  });

  test('getLoadingStateObserver() triggers true after add', async () => {
    const manager = new PointCloudLoadingStateHandler(pollLoadingStatusInterval);
    const isLoadingObs = manager.getLoadingStateObserver().pipe(map(x => x.isLoading));

    const receivedValues: boolean[] = [];
    let resolveTrue!: () => void;
    const trueReceived = new Promise<void>(resolve => {
      resolveTrue = resolve;
    });

    // Subscribe before triggering onModelAdded so the shared observable stays active
    const sub = isLoadingObs.subscribe(v => {
      receivedValues.push(v);
      if (v === true) resolveTrue();
    });

    await waitUntill(() => receivedValues.length >= 1);
    expect(receivedValues[0]).toBe(false);

    manager.onModelAdded();
    await trueReceived;
    expect(receivedValues).toContain(true);

    sub.unsubscribe();
  });

  test('needsRedraw is false for the points that were last drawn', () => {
    const handler = new PointCloudLoadingStateHandler(pollLoadingStatusInterval);
    handler.updatePointBuffersHash([createPointCloudNode([10])]);

    expect(handler.needsRedraw([createPointCloudNode([10])])).toBe(false);
  });

  // Potree loads nodes and makes them visible on its own schedule, not only when the manager asks
  // for an update, so the visible points have to be read when asked.
  test('needsRedraw is true when visible points changed since the last draw', () => {
    const handler = new PointCloudLoadingStateHandler(pollLoadingStatusInterval);
    handler.updatePointBuffersHash([createPointCloudNode([10])]);

    expect(handler.needsRedraw([createPointCloudNode([20])])).toBe(true);
  });
});
