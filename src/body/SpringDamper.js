import * as THREE from "three";

/**
 * Critically-damped spring (SmoothDamp) utilities for organic human motion.
 * Produces natural bell-shaped velocity profiles with inertia, acceleration,
 * and smooth deceleration without robotic instant-velocity jumps.
 */

export function smoothDampScalar(current, target, velocityRef, smoothTime, dt, maxSpeed = Infinity) {
  const clampedDt = Math.min(Math.max(dt, 1e-5), 0.1);
  const st = Math.max(0.0001, smoothTime);
  const omega = 2.0 / st;
  const x = omega * clampedDt;
  const exp = 1.0 / (1.0 + x + 0.48 * x * x + 0.235 * x * x * x);

  let change = current - target;
  const maxChange = maxSpeed * st;
  change = THREE.MathUtils.clamp(change, -maxChange, maxChange);
  const adjustedTarget = current - change;

  const temp = (velocityRef.value + omega * change) * clampedDt;
  velocityRef.value = (velocityRef.value - omega * temp) * exp;
  let output = adjustedTarget + (change + temp) * exp;

  if ((target - current > 0) === (output > target)) {
    output = target;
    velocityRef.value = (output - target) / clampedDt;
  }
  return output;
}

export function smoothDampVec3(current, target, velocityVec, smoothTime, dt, maxSpeed = Infinity) {
  const clampedDt = Math.min(Math.max(dt, 1e-5), 0.1);
  const st = Math.max(0.0001, smoothTime);
  const omega = 2.0 / st;
  const x = omega * clampedDt;
  const exp = 1.0 / (1.0 + x + 0.48 * x * x + 0.235 * x * x * x);

  const changeX = current.x - target.x;
  const changeY = current.y - target.y;
  const changeZ = current.z - target.z;

  const maxChange = maxSpeed * st;
  const sqDist = changeX * changeX + changeY * changeY + changeZ * changeZ;
  let cx = changeX;
  let cy = changeY;
  let cz = changeZ;
  if (Number.isFinite(maxChange) && sqDist > maxChange * maxChange) {
    const scale = maxChange / Math.sqrt(sqDist);
    cx *= scale;
    cy *= scale;
    cz *= scale;
  }

  const tx = current.x - cx;
  const ty = current.y - cy;
  const tz = current.z - cz;

  const tempX = (velocityVec.x + omega * cx) * clampedDt;
  const tempY = (velocityVec.y + omega * cy) * clampedDt;
  const tempZ = (velocityVec.z + omega * cz) * clampedDt;

  velocityVec.x = (velocityVec.x - omega * tempX) * exp;
  velocityVec.y = (velocityVec.y - omega * tempY) * exp;
  velocityVec.z = (velocityVec.z - omega * tempZ) * exp;

  current.set(
    tx + (cx + tempX) * exp,
    ty + (cy + tempY) * exp,
    tz + (cz + tempZ) * exp
  );
  return current;
}

const _qTarget = new THREE.Quaternion();
const _qDelta = new THREE.Quaternion();

/**
 * Critically-damped quaternion spring using shortest-arc tangent space.
 * `angularVel` is a THREE.Vector3 representing angular velocity (rad/s) in local space.
 */
export function smoothDampQuat(current, target, angularVel, smoothTime, dt) {
  const clampedDt = Math.min(Math.max(dt, 1e-5), 0.1);
  const st = Math.max(0.0001, smoothTime);
  const omega = 2.0 / st;
  const x = omega * clampedDt;
  const exp = 1.0 / (1.0 + x + 0.48 * x * x + 0.235 * x * x * x);

  _qTarget.copy(target);
  if (current.dot(_qTarget) < 0) {
    _qTarget.set(-_qTarget.x, -_qTarget.y, -_qTarget.z, -_qTarget.w);
  }

  // Error rotation from target to current: qErr = current * target^-1 (approx tangent vector)
  _qDelta.copy(_qTarget).invert().premultiply(current);
  const sinHalf = Math.min(1, Math.hypot(_qDelta.x, _qDelta.y, _qDelta.z));
  const angle = 2 * Math.atan2(sinHalf, Math.max(-1, Math.min(1, _qDelta.w)));

  let ex = 0;
  let ey = 0;
  let ez = 0;
  if (sinHalf > 1e-6) {
    const s = angle / sinHalf;
    ex = _qDelta.x * s;
    ey = _qDelta.y * s;
    ez = _qDelta.z * s;
  }

  const tempX = (angularVel.x + omega * ex) * clampedDt;
  const tempY = (angularVel.y + omega * ey) * clampedDt;
  const tempZ = (angularVel.z + omega * ez) * clampedDt;

  angularVel.x = (angularVel.x - omega * tempX) * exp;
  angularVel.y = (angularVel.y - omega * tempY) * exp;
  angularVel.z = (angularVel.z - omega * tempZ) * exp;

  const nx = (ex + tempX) * exp;
  const ny = (ey + tempY) * exp;
  const nz = (ez + tempZ) * exp;
  const newAngle = Math.hypot(nx, ny, nz);

  if (newAngle > 1e-6) {
    const half = newAngle * 0.5;
    const k = Math.sin(half) / newAngle;
    _qDelta.set(nx * k, ny * k, nz * k, Math.cos(half));
    current.copy(_qDelta).multiply(_qTarget).normalize();
  } else {
    current.copy(_qTarget);
  }
  return current;
}
