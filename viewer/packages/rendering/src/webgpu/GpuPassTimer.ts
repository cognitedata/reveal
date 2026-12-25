/*!
 * Copyright 2026 Cognite AS
 */

import { BUFFER_USAGE } from './constants';
import { GpuReadback } from './GpuReadback';

const TIMESTAMPS_BYTE_SIZE = 2 * 8;

type TimestampWrites = GPURenderPassTimestampWrites & GPUComputePassTimestampWrites;

/**
 * Measures the time the GPU spends from the start of one pass to the end of another.
 * Results arrive some frames later. Frames drawn while waiting for a result are not measured.
 */
export class GpuPassTimer {
  private readonly _querySet: GPUQuerySet;
  private readonly _resolveBuffer: GPUBuffer;
  private readonly _readback: GpuReadback;
  private _lastTimeMs: number | undefined;

  constructor(device: GPUDevice) {
    this._querySet = device.createQuerySet({ type: 'timestamp', count: 2 });
    this._resolveBuffer = device.createBuffer({
      size: TIMESTAMPS_BYTE_SIZE,
      usage: BUFFER_USAGE.QUERY_RESOLVE | BUFFER_USAGE.COPY_SRC
    });
    this._readback = new GpuReadback(device);
  }

  get lastTimeMs(): number | undefined {
    return this._lastTimeMs;
  }

  /** False while the previous measurement is still being read back. */
  get isReady(): boolean {
    return this._readback.isReady;
  }

  get firstPassTimestamps(): TimestampWrites {
    return { querySet: this._querySet, beginningOfPassWriteIndex: 0 };
  }

  get lastPassTimestamps(): TimestampWrites {
    return { querySet: this._querySet, endOfPassWriteIndex: 1 };
  }

  /** Call after the last pass has ended. */
  resolve(encoder: GPUCommandEncoder): void {
    encoder.resolveQuerySet(this._querySet, 0, 2, this._resolveBuffer, 0);
    encoder.copyBufferToBuffer(
      this._resolveBuffer,
      0,
      this._readback.getTarget(TIMESTAMPS_BYTE_SIZE),
      0,
      TIMESTAMPS_BYTE_SIZE
    );
  }

  /** Call after the commands have been submitted. */
  read(): void {
    this._readback.read(data => {
      const [start, end] = new BigInt64Array(data);
      const nanoseconds = Number(end - start);
      // The driver may reset the clock between the two timestamps
      if (nanoseconds >= 0) {
        this._lastTimeMs = nanoseconds / 1e6;
      }
    });
  }
}
