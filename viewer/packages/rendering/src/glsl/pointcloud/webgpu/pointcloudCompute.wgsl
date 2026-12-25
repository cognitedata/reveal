#include pointcloud.wgsl;

// Draws points covering a few pixels, which is much faster than with triangles. This takes two passes, since
// there are no 64-bit atomics to update depth and color together:
// 1. computeDepth goes through all points, and finds the depth of the nearest point in each pixel. Points that
//    were the nearest one so far are put in a list, and so are those that must be drawn as triangles.
// 2. computeColor goes through the first of those lists, and writes the color of the points at the final depth.

struct Pixel {
  depth: atomic<u32>,
  color: atomic<u32>,
};

struct AtomicPointLists {
  vertexCount: atomic<u32>,
  instanceCount: u32,
  firstVertex: u32,
  firstInstance: u32,
  workgroupCount: array<atomic<u32>, 3>,
  smallPointCount: atomic<u32>,
  entries: array<u32>,
};

@group(2) @binding(0) var<storage, read_write> pixels: array<Pixel>;
@group(3) @binding(0) var<storage, read_write> outputLists: AtomicPointLists;
@group(3) @binding(0) var<storage, read> lists: PointLists;

// Accepts tiny differences in how the two passes are compiled
const DEPTH_TOLERANCE = 8u;

struct PixelRange {
  first: vec2i,
  last: vec2i,
  center: vec2f,
};

fn getPixels(projected: ProjectedPoint) -> PixelRange {
  let center = (projected.clip.xy / projected.clip.w * vec2f(0.5, -0.5) + 0.5) * model.resolution;
  let radius = 0.5 * projected.size;
  return PixelRange(
    max(vec2i(ceil(center - radius - 0.5)), vec2i(0)),
    min(vec2i(ceil(center + radius - 0.5)), vec2i(model.resolution)) - 1,
    center
  );
}

fn isOutsidePoint(x: i32, y: i32, center: vec2f, size: f32) -> bool {
  return isOutsideShape((vec2f(vec2i(x, y)) + 0.5 - center) / (0.5 * size));
}

fn getPixelIndex(x: i32, y: i32) -> u32 {
  return u32(y) * u32(model.resolution.x) + u32(x);
}

// Positive floats sort in the same order as their bits. Zero means that the pixel is empty.
fn getDepthBits(projected: ProjectedPoint) -> u32 {
  return bitcast<u32>(projected.clip.z / projected.clip.w);
}

@compute @workgroup_size(POINTS_PER_JOB) fn computeDepth(
  @builtin(workgroup_id) workgroup: vec3u,
  @builtin(local_invocation_index) indexInJob: u32
) {
  let jobIndex = workgroup.x;
  if (indexInJob >= (jobs[jobIndex].nodeAndPointCount & 0x1ffu)) {
    return;
  }
  let point = getPoint(jobIndex, indexInJob);
  let lod = getLod(point.position);
  let projected = projectPoint(point, lod);
  if (!projected.isVisible) {
    return;
  }
  let entry = packEntry(Entry(jobIndex, indexInJob, lod));

  if (projected.size > model.maxComputeSize) {
    let index = atomicAdd(&outputLists.vertexCount, 3u) / 3u;
    outputLists.entries[index] = entry;
    return;
  }

  let depth = getDepthBits(projected);
  let range = getPixels(projected);
  var isNearest = false;
  for (var y = range.first.y; y <= range.last.y; y++) {
    for (var x = range.first.x; x <= range.last.x; x++) {
      if (!isOutsidePoint(x, y, range.center, projected.size)) {
        let previousDepth = atomicMax(&pixels[getPixelIndex(x, y)].depth, depth);
        isNearest = isNearest || depth + DEPTH_TOLERANCE >= previousDepth;
      }
    }
  }

  if (isNearest) {
    let index = atomicAdd(&outputLists.smallPointCount, 1u);
    outputLists.entries[arrayLength(&outputLists.entries) - 1u - index] = entry;
    if (index % POINTS_PER_JOB == 0u) {
      atomicAdd(&outputLists.workgroupCount[0], 1u);
    }
  }
}

@compute @workgroup_size(POINTS_PER_JOB) fn computeColor(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= lists.smallPointCount) {
    return;
  }
  let entry = unpackEntry(lists.entries[arrayLength(&lists.entries) - 1u - id.x]);
  let point = getPoint(entry.jobIndex, entry.indexInJob);
  let projected = projectPoint(point, entry.lod);
  let depth = getDepthBits(projected);
  let range = getPixels(projected);
  let color = pack4x8unorm(vec4f(getColor(point, entry.lod, projected), 1.0));

  for (var y = range.first.y; y <= range.last.y; y++) {
    for (var x = range.first.x; x <= range.last.x; x++) {
      let pixel = getPixelIndex(x, y);
      if (
        depth + DEPTH_TOLERANCE >= atomicLoad(&pixels[pixel].depth) &&
        !isOutsidePoint(x, y, range.center, projected.size)
      ) {
        // Gives the same result every frame when several points are at the same depth
        atomicMax(&pixels[pixel].color, color);
      }
    }
  }
}
