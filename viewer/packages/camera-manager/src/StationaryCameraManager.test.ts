/*!
 * Copyright 2026 Cognite AS
 */
import { Euler, PerspectiveCamera, Vector3 } from 'three';
import { StationaryCameraManager } from './StationaryCameraManager';
import type { CameraManager } from './CameraManager';

describe(StationaryCameraManager.name, () => {
  it.each([
    { inverted: false, expectedDirection: -1 },
    { inverted: true, expectedDirection: 1 }
  ])('applies drag direction (inverted: $inverted)', ({ inverted, expectedDirection }) => {
    const domElement = document.createElement('div');
    const camera = new PerspectiveCamera();
    const manager = new StationaryCameraManager(domElement, camera);
    const previousManager = {
      getCamera: () => camera,
      getCameraState: () => ({
        position: camera.position,
        rotation: camera.quaternion,
        target: new Vector3(0, 0, -1)
      })
    } as CameraManager;

    manager.setDragRotationInverted(inverted);
    manager.activate(previousManager);

    domElement.dispatchEvent(new PointerEvent('pointerdown', { clientX: 100, clientY: 100, pointerId: 1 }));
    window.dispatchEvent(new PointerEvent('pointermove', { clientX: 110, clientY: 110, pointerId: 1 }));

    const euler = new Euler().setFromQuaternion(camera.quaternion, 'YXZ');
    expect(Math.sign(euler.y)).toBe(expectedDirection);
    expect(Math.sign(euler.x)).toBe(expectedDirection);

    manager.dispose();
  });
});
