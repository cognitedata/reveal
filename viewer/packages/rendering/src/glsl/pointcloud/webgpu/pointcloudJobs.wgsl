#include pointcloud.wgsl;

// Splits the nodes to draw into jobs of up to POINTS_PER_JOB points, for the workgroups of
// pointcloudCompute.wgsl to handle. This saves uploading a long list every frame.

@group(0) @binding(0) var<storage, read> inputNodes: array<Node>;
@group(0) @binding(1) var<storage, read_write> outputJobs: array<Job>;
@group(0) @binding(2) var<uniform> counts: vec4u;     // Number of nodes and jobs

@compute @workgroup_size(64) fn createJobs(@builtin(global_invocation_id) id: vec3u) {
  let jobIndex = id.x;
  if (jobIndex >= counts.y) {
    return;
  }

  // Finds the last node that starts at or before the job
  var low = 0u;
  var high = counts.x;
  while (high - low > 1u) {
    let middle = (low + high) / 2u;
    if (inputNodes[middle].firstJob <= jobIndex) {
      low = middle;
    } else {
      high = middle;
    }
  }

  let firstPoint = (jobIndex - inputNodes[low].firstJob) * POINTS_PER_JOB;
  let pointCount = min(inputNodes[low].pointCount - firstPoint, POINTS_PER_JOB);
  outputJobs[jobIndex] = Job(inputNodes[low].firstPoint + firstPoint, (low << 9u) | pointCount);
}
