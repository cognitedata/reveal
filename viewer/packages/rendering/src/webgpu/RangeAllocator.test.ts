/*!
 * Copyright 2026 Cognite AS
 */
import { RangeAllocator } from './RangeAllocator';

describe(RangeAllocator.name, () => {
  let allocator: RangeAllocator;

  beforeEach(() => {
    allocator = new RangeAllocator(10);
  });

  test('hands out ranges until the space is used up', () => {
    expect([allocator.allocate(4), allocator.allocate(6), allocator.allocate(1)]).toEqual([0, 4, undefined]);
  });

  test('reuses the space of a freed range', () => {
    allocator.allocate(4);
    allocator.allocate(6);
    allocator.free(0, 4);

    expect([allocator.allocate(5), allocator.allocate(4)]).toEqual([undefined, 0]);
  });

  test.each([[[0, 3, 6]], [[6, 3, 0]], [[0, 6, 3]], [[3, 0, 6]]])(
    'joins free ranges when freed in order %s',
    starts => {
      [3, 3, 4].forEach(size => allocator.allocate(size));
      expect(allocator.isEmpty).toBe(false);

      starts.forEach(start => allocator.free(start, start === 6 ? 4 : 3));

      expect(allocator.isEmpty).toBe(true);
      expect(allocator.allocate(10)).toBe(0);
    }
  );
});
