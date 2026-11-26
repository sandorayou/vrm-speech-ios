/**
 * Shared coordinate frame conventions for VRM web runtime and AI planners.
 *
 * 1. Character-local frame ("rootLocal"):
 *    - Forward (chest / face side): -Z  [0, 0, -1]
 *    - Back (spine / rear side):    +Z  [0, 0, +1]
 *    - Character's right side:      +X  [+1, 0, 0]
 *    - Character's left side:       -X  [-1, 0, 0]
 *    - Up:                          +Y  [0, +1, 0]
 *
 * 2. World frame ("world"):
 *    - Right-handed Y-up (+Y is up, floor is Y = 0).
 *    - Camera / listener starts on the -Z side facing the origin.
 *    - When rootYaw = 0, character forward (-Z local) aligns with world [0, 0, -1].
 *    - Rotation around +Y by rootYaw maps local [x, y, z] to world:
 *        worldX = rootX + x * cos(yaw) + z * sin(yaw)
 *        worldY = rootY + y
 *        worldZ = rootZ - x * sin(yaw) + z * cos(yaw)
 */

export const CHARACTER_LOCAL_AXES = Object.freeze({
  forward: Object.freeze([0, 0, -1]),
  back: Object.freeze([0, 0, 1]),
  right: Object.freeze([1, 0, 0]),
  left: Object.freeze([-1, 0, 0]),
  up: Object.freeze([0, 1, 0])
});

export function characterAxesInWorld(yawRad = 0) {
  const yaw = Number.isFinite(Number(yawRad)) ? Number(yawRad) : 0;
  const c = Math.cos(yaw);
  const s = Math.sin(yaw);
  return {
    forward: [-s, 0, -c],
    back: [s, 0, c],
    right: [c, 0, -s],
    left: [-c, 0, s],
    up: [0, 1, 0]
  };
}

export function rootLocalOffsetToWorld(localOffset, yawRad = 0) {
  const [x = 0, y = 0, z = 0] = Array.isArray(localOffset) ? localOffset.map(Number) : [0, 0, 0];
  const yaw = Number.isFinite(Number(yawRad)) ? Number(yawRad) : 0;
  const c = Math.cos(yaw);
  const s = Math.sin(yaw);
  return [
    x * c + z * s,
    y,
    -x * s + z * c
  ];
}

export function rootLocalPointToWorld(localPoint, rootPosition = [0, 0, 0], yawRad = 0) {
  const offset = rootLocalOffsetToWorld(localPoint, yawRad);
  const [rx = 0, ry = 0, rz = 0] = Array.isArray(rootPosition) ? rootPosition.map(Number) : [0, 0, 0];
  return [rx + offset[0], ry + offset[1], rz + offset[2]];
}

export function worldOffsetToRootLocal(worldOffset, yawRad = 0) {
  const [dx = 0, dy = 0, dz = 0] = Array.isArray(worldOffset) ? worldOffset.map(Number) : [0, 0, 0];
  const yaw = Number.isFinite(Number(yawRad)) ? Number(yawRad) : 0;
  const c = Math.cos(yaw);
  const s = Math.sin(yaw);
  return [
    dx * c - dz * s,
    dy,
    dx * s + dz * c
  ];
}

export function worldDirectionToYaw(dirX, dirZ) {
  return Math.atan2(-dirX, -dirZ);
}
