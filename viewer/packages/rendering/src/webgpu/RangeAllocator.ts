/*!
 * Copyright 2026 Cognite AS
 */

type Range = { start: number; end: number };

/**
 * Hands out ranges of a fixed-size space, such as a buffer shared by many octree nodes.
 */
export class RangeAllocator {
  private readonly _capacity: number;
  /** Sorted, and never next to each other. */
  private readonly _freeRanges: Range[];

  constructor(capacity: number) {
    this._capacity = capacity;
    this._freeRanges = [{ start: 0, end: capacity }];
  }

  get isEmpty(): boolean {
    const [first] = this._freeRanges;
    return first !== undefined && first.start === 0 && first.end === this._capacity;
  }

  /** Returns the start of the allocated range, or undefined if there is no free range of that size. */
  allocate(size: number): number | undefined {
    const index = this._freeRanges.findIndex(range => range.end - range.start >= size);
    if (index === -1) {
      return undefined;
    }
    const range = this._freeRanges[index];
    const { start } = range;
    range.start += size;
    if (range.start === range.end) {
      this._freeRanges.splice(index, 1);
    }
    return start;
  }

  /** Releases a range returned by {@link allocate}. */
  free(start: number, size: number): void {
    const end = start + size;
    const nextIndex = this._freeRanges.findIndex(range => range.start >= end);
    const index = nextIndex === -1 ? this._freeRanges.length : nextIndex;
    const previous = this._freeRanges[index - 1];
    const next = this._freeRanges[index];

    const mergesPrevious = previous?.end === start;
    const mergesNext = next?.start === end;
    const merged = { start: mergesPrevious ? previous.start : start, end: mergesNext ? next.end : end };
    this._freeRanges.splice(
      mergesPrevious ? index - 1 : index,
      (mergesPrevious ? 1 : 0) + (mergesNext ? 1 : 0),
      merged
    );
  }
}
