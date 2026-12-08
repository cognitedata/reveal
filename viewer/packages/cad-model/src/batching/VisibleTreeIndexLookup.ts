/*!
 * Copyright 2026 Cognite AS
 */

import type { IndexSet } from '@reveal/utilities';

/**
 * Answers whether a tree index is visible from one byte per tree index. IndexSet.contains() is too
 * slow to call for every instance when sectors with hundreds of thousands of instances are added or
 * removed. The lookup is a snapshot, so update() must be called when the visible set has changed.
 */
export class VisibleTreeIndexLookup {
  private readonly _visibleTreeIndices: IndexSet;
  private _isVisibleByTreeIndex = new Uint8Array(0);

  constructor(visibleTreeIndices: IndexSet) {
    this._visibleTreeIndices = visibleTreeIndices;
  }

  /**
   * Takes a new snapshot of the visible set.
   */
  public update(): void {
    const ranges = this._visibleTreeIndices.toRangeArray();
    const size = ranges.reduce((max, range) => Math.max(max, range.toInclusive + 1), 0);
    if (this._isVisibleByTreeIndex.length < size) {
      this._isVisibleByTreeIndex = new Uint8Array(size);
    } else {
      this._isVisibleByTreeIndex.fill(0);
    }
    ranges.forEach(range => this._isVisibleByTreeIndex.fill(1, range.from, range.toInclusive + 1));
  }

  public isVisible(treeIndex: number): boolean {
    // The lookup only reaches the highest visible tree index, so hidden tree indices are often beyond
    // its end. Reading a typed array out of bounds is several times slower than checking the length
    // first, and this runs once per instance.
    return treeIndex < this._isVisibleByTreeIndex.length && this._isVisibleByTreeIndex[treeIndex] === 1;
  }
}
