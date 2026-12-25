/*!
 * Copyright 2026 Cognite AS
 */

import { BUFFER_USAGE, MAP_MODE_READ } from './constants';

/**
 * Copies small amounts of data back from the GPU. The data arrives some frames later, and nothing more can
 * be read until then.
 */
export class GpuReadback {
  private readonly _device: GPUDevice;
  private _buffer: GPUBuffer | undefined;
  private _isReading = false;

  constructor(device: GPUDevice) {
    this._device = device;
  }

  /** False while waiting for previously copied data. */
  get isReady(): boolean {
    return !this._isReading;
  }

  /**
   * Returns a buffer of at least the given size to copy the data to.
   */
  getTarget(byteSize: number): GPUBuffer {
    if (this._buffer === undefined || this._buffer.size < byteSize) {
      this._buffer?.destroy();
      this._buffer = this._device.createBuffer({
        size: byteSize,
        usage: BUFFER_USAGE.COPY_DST | BUFFER_USAGE.MAP_READ
      });
    }
    return this._buffer;
  }

  /** Call after the copy has been submitted. */
  async read(onData: (data: ArrayBuffer) => void): Promise<void> {
    if (this._buffer === undefined) {
      return;
    }
    this._isReading = true;
    try {
      await this._buffer.mapAsync(MAP_MODE_READ);
      onData(this._buffer.getMappedRange());
      this._buffer.unmap();
    } catch {
      // The device was lost or disposed
    } finally {
      this._isReading = false;
    }
  }
}
