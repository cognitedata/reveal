/*!
 * Copyright 2026 Cognite AS
 */

import { IndexSet, NumericRange } from '@reveal/utilities';
import { VisibleTreeIndexLookup } from './VisibleTreeIndexLookup';

describe(VisibleTreeIndexLookup.name, () => {
  let visibleTreeIndices: IndexSet;
  let lookup: VisibleTreeIndexLookup;

  beforeEach(() => {
    visibleTreeIndices = new IndexSet();
    lookup = new VisibleTreeIndexLookup(visibleTreeIndices);
  });

  test('isVisible() is false for every tree index before the first update', () => {
    visibleTreeIndices.add(3);

    expect(lookup.isVisible(3)).toBe(false);
  });

  test('isVisible() is true for exactly the tree indices in the visible set', () => {
    visibleTreeIndices.add(1);
    visibleTreeIndices.addRange(new NumericRange(4, 3));

    lookup.update();

    const visible = [0, 1, 2, 3, 4, 5, 6, 7].filter(treeIndex => lookup.isVisible(treeIndex));
    expect(visible).toEqual([1, 4, 5, 6]);
  });

  test('isVisible() is false for tree indices above the highest visible one', () => {
    visibleTreeIndices.add(2);

    lookup.update();

    expect(lookup.isVisible(3)).toBe(false);
    expect(lookup.isVisible(1_000_000)).toBe(false);
  });

  test('update() picks up tree indices added to the visible set', () => {
    visibleTreeIndices.add(2);
    lookup.update();

    visibleTreeIndices.add(50);
    expect(lookup.isVisible(50)).toBe(false);
    lookup.update();

    expect(lookup.isVisible(2)).toBe(true);
    expect(lookup.isVisible(50)).toBe(true);
  });

  test('update() picks up tree indices removed from the visible set', () => {
    visibleTreeIndices.addRange(new NumericRange(0, 10));
    lookup.update();

    visibleTreeIndices.removeRange(new NumericRange(5, 5));
    lookup.update();

    expect(lookup.isVisible(4)).toBe(true);
    expect(lookup.isVisible(5)).toBe(false);
    expect(lookup.isVisible(9)).toBe(false);
  });
});
