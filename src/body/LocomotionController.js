import * as THREE from "three";

export class LocomotionController {
  constructor(rig, scene = null) {
    this.rig = rig;
    this.scene = scene;
    this.rootPosition = new THREE.Vector3(0, 0, 0);
    this.rootYaw = 0;
    this.preferredYaw = null;
    this.fullTurn = false;
    this.isTurning = false;
    this.targetPosition = new THREE.Vector3(0, 0, 0);
    this.routePoints = [];
    this.routeIndex = 0;
    this.obstacles = [
      { id: "obstacle-wall", min: [-5, 0, -2.5], max: [5, 2.5, -2.2] },
      { id: "chair-1", min: [0.575, 0, 0.175], max: [1.025, 0.8, 0.625] }
    ];
    this.chair = {
      id: "chair-1",
      position: [0.8, 0, 0.4],
      seatHeight: 0.45,
      size: [0.45, 0.8, 0.45]
    };
    this.isWalking = false;
    this.useClipDrivenPose = false;
    this.walkCycleTime = 0;
    this.walkSpeed = 0.8; // m/s
    this.currentSpeed = 0;
    this.acceleration = 1.8; // m/s²
    this.braking = 2.4; // m/s²
    this._walkDirectionLocal = new THREE.Vector3();
    this._turnDirectionLocal = new THREE.Vector3();
    this._turnFootWorld = new THREE.Vector3();
    this._turnRootCorrection = new THREE.Vector3();
    this.turnSpeedRatio = 0;
    this._worldUp = new THREE.Vector3(0, 1, 0);
    this.footContacts = {
      left: { swinging: false, anchorWorld: null, swingStartWorld: null },
      right: { swinging: false, anchorWorld: null, swingStartWorld: null }
    };
    this.externalSettle = null;
    this.comVelocity = new THREE.Vector3();
    this.locomotionTargets = null;
  }

  setRig(rig) {
    this.rig = rig;
  }

  syncFromAvatar() {
    const root = this.rig?.avatar?.scene;
    if (!root) return;
    this.rootPosition.copy(root.position);
    this.targetPosition.copy(root.position);
    this.routePoints = [];
    this.routeIndex = 0;
    this.rootYaw = root.rotation.y;
    this.preferredYaw = null;
    this.fullTurn = false;
    this.isWalking = false;
    this.isTurning = false;
    this.currentSpeed = 0;
    this.externalSettle = null;
    for (const side of ["left", "right"]) {
      this.footContacts[side].swinging = false;
      this.footContacts[side].anchorWorld = null;
      this.footContacts[side].swingStartWorld = null;
    }
    this.comVelocity.set(0, 0, 0);
    this.locomotionTargets = null;
  }

  moveTo(x, z, preferredYaw = null, fullTurn = false) {
    this.preferredYaw = Number.isFinite(preferredYaw) ? preferredYaw : null;
    this.fullTurn = Boolean(fullTurn && this.preferredYaw !== null);
    const nextTarget = new THREE.Vector3(x, 0, z);
    this._clampToObstacles(nextTarget);
    if (nextTarget.distanceToSquared(this.targetPosition) < 0.0004) {
      const yawDelta = this.preferredYaw === null ? 0
        : this.fullTurn ? this.preferredYaw - this.rootYaw
          : Math.atan2(Math.sin(this.preferredYaw - this.rootYaw), Math.cos(this.preferredYaw - this.rootYaw));
      if (!this.isWalking && Math.abs(yawDelta) > 0.01) {
        if (!this.isTurning) {
          const scene = this.rig?.avatar?.scene;
          scene?.updateMatrixWorld(true);
          for (const side of ["left", "right"]) {
            const foot = this.rig?.getBone(side + "Foot");
            const contact = this.footContacts[side];
            contact.anchorWorld = foot?.getWorldPosition(new THREE.Vector3()) ?? null;
            contact.swinging = false;
          }
        }
        this.isTurning = true;
      }
      return;
    }
    this.targetPosition.copy(nextTarget);
    this.routePoints = this._planRoute(this.rootPosition, nextTarget);
    this.routeIndex = 0;
    this.isWalking = true;
    this.isTurning = false;
  }

  stopWalking() {
    if (!this.isWalking) {
      this.isTurning = false;
      this.preferredYaw = null;
      this.fullTurn = false;
      return;
    }
    const direction = this.targetPosition.clone().sub(this.rootPosition);
    const distance = direction.length();
    if (this.currentSpeed <= 0.015 || distance <= 0.015) {
      this.targetPosition.copy(this.rootPosition);
      this.currentSpeed = 0;
      this.isWalking = false;
      this.isTurning = false;
      this.preferredYaw = null;
      return;
    }

    const stoppingDistance = Math.min(distance, this.currentSpeed ** 2 / (2 * this.braking));
    direction.normalize().multiplyScalar(stoppingDistance);
    this.targetPosition.copy(this.rootPosition).add(direction);
    this.routePoints = [this.targetPosition.clone()];
    this.routeIndex = 0;
    this.preferredYaw = this.rootYaw;
    this.fullTurn = false;
  }

  _clampToObstacles(pos) {
    for (const obs of this.obstacles) {
      const radius = this._clearance();
      const minX = obs.min[0] - radius;
      const maxX = obs.max[0] + radius;
      const minZ = obs.min[2] - radius;
      const maxZ = obs.max[2] + radius;
      if (pos.x >= minX && pos.x <= maxX && pos.z >= minZ && pos.z <= maxZ) {
        const distances = [
          [Math.abs(pos.x - minX), minX, "x"],
          [Math.abs(maxX - pos.x), maxX, "x"],
          [Math.abs(pos.z - minZ), minZ, "z"],
          [Math.abs(maxZ - pos.z), maxZ, "z"]
        ].sort((a, b) => a[0] - b[0]);
        pos[distances[0][2]] = distances[0][1];
      }
    }
  }

  _clearance() {
    return Math.max(0.22, (this.rig?.height ?? 1.6) * 0.16) + 0.035;
  }

  _pointBlocked(x, z) {
    const clearance = this._clearance();
    return this.obstacles.some(obstacle =>
      x > obstacle.min[0] - clearance && x < obstacle.max[0] + clearance &&
      z > obstacle.min[2] - clearance && z < obstacle.max[2] + clearance
    );
  }

  _segmentClear(a, b) {
    const distance = Math.hypot(b.x - a.x, b.z - a.z);
    const count = Math.max(1, Math.ceil(distance / 0.08));
    for (let i = 1; i < count; i++) {
      const t = i / count;
      if (this._pointBlocked(a.x + (b.x - a.x) * t, a.z + (b.z - a.z) * t)) return false;
    }
    return true;
  }

  limitStraightTravel(start, destination) {
    if (!this.obstacles.length) return destination;
    const clipped = start.clone();
    const distance = Math.hypot(destination.x - start.x, destination.z - start.z);
    const count = Math.max(1, Math.ceil(distance / 0.02));
    for (let i = 1; i <= count; i++) {
      const next = start.clone().lerp(destination, i / count);
      next.y = destination.y;
      if (this._pointBlocked(next.x, next.z)) break;
      clipped.copy(next);
    }
    return clipped;
  }

  _planRoute(start, destination) {
    if (this._segmentClear(start, destination)) return [destination.clone()];
    const clearance = this._clearance() + 0.025;
    const nodes = [start.clone(), destination.clone()];
    for (const obstacle of this.obstacles) {
      const minX = obstacle.min[0] - clearance;
      const maxX = obstacle.max[0] + clearance;
      const minZ = obstacle.min[2] - clearance;
      const maxZ = obstacle.max[2] + clearance;
      nodes.push(
        new THREE.Vector3(minX, 0, minZ), new THREE.Vector3(minX, 0, maxZ),
        new THREE.Vector3(maxX, 0, minZ), new THREE.Vector3(maxX, 0, maxZ)
      );
    }

    // A tiny Dijkstra search over visible obstacle corners gives a short path
    // around the room's rectangular props without a heavyweight path package.
    const costs = nodes.map(() => Infinity);
    const previous = nodes.map(() => -1);
    const visited = nodes.map(() => false);
    costs[0] = 0;
    for (let iteration = 0; iteration < nodes.length; iteration++) {
      let current = -1;
      for (let i = 0; i < nodes.length; i++) {
        if (!visited[i] && (current < 0 || costs[i] < costs[current])) current = i;
      }
      if (current < 0 || !Number.isFinite(costs[current]) || current === 1) break;
      visited[current] = true;
      for (let next = 1; next < nodes.length; next++) {
        if (visited[next] || next === current || !this._segmentClear(nodes[current], nodes[next])) continue;
        const cost = costs[current] + nodes[current].distanceTo(nodes[next]);
        if (cost < costs[next]) {
          costs[next] = cost;
          previous[next] = current;
        }
      }
    }
    if (!Number.isFinite(costs[1])) return [destination.clone()];
    const path = [];
    for (let node = 1; node > 0; node = previous[node]) path.push(nodes[node].clone());
    path.reverse();
    return path.length ? path : [destination.clone()];
  }

  update(dt) {
    if (!this.rig || !this.rig.avatar) return;

    let speedRatio = 0;
    this.turnSpeedRatio = 0;
    if (this.isWalking) {
      const waypoint = this.routePoints[this.routeIndex] ?? this.targetPosition;
      const diffX = waypoint.x - this.rootPosition.x;
      const diffZ = waypoint.z - this.rootPosition.z;
      const dist = Math.hypot(diffX, diffZ);

      if (dist < 0.015) {
        this.rootPosition.x = waypoint.x;
        this.rootPosition.z = waypoint.z;
        if (this.routeIndex + 1 < this.routePoints.length) {
          this.routeIndex++;
        } else {
          this.isWalking = false;
          this.currentSpeed = 0;
          if (this.preferredYaw !== null) {
            const yawDelta = this.fullTurn ? this.preferredYaw - this.rootYaw
              : Math.atan2(Math.sin(this.preferredYaw - this.rootYaw), Math.cos(this.preferredYaw - this.rootYaw));
            if (Math.abs(yawDelta) <= 0.01) {
              this.rootYaw = this.preferredYaw;
              this.preferredYaw = null;
              this.fullTurn = false;
              this.isTurning = false;
            } else {
              this.isTurning = true;
            }
          }
        }
      } else {
        // Limit speed by remaining stopping distance, then accelerate toward it.
        const requestedSpeed = this.requestedWalkSpeed ?? this.walkSpeed;
        const safeSpeed = Math.min(requestedSpeed, Math.sqrt(2 * this.braking * dist));
        const rate = safeSpeed < this.currentSpeed ? this.braking : this.acceleration;
        this.currentSpeed += THREE.MathUtils.clamp(safeSpeed - this.currentSpeed, -rate * dt, rate * dt);
        const step = Math.min(dist, this.currentSpeed * dt);
        const dirX = diffX / dist;
        const dirZ = diffZ / dist;

        const collisionRadius = Math.max(0.22, (this.rig.height ?? 1.6) * 0.16);
        const probeCount = Math.max(1, Math.ceil(step / 0.04));
        let safeFraction = 1;
        for (let probe = 1; probe <= probeCount; probe++) {
          const fraction = probe / probeCount;
          const x = this.rootPosition.x + dirX * step * fraction;
          const z = this.rootPosition.z + dirZ * step * fraction;
          const blocked = this.obstacles.some(obstacle =>
            x >= obstacle.min[0] - collisionRadius && x <= obstacle.max[0] + collisionRadius &&
            z >= obstacle.min[2] - collisionRadius && z <= obstacle.max[2] + collisionRadius
          );
          if (blocked) {
            safeFraction = Math.max(0, (probe - 1) / probeCount);
            break;
          }
        }
        this.rootPosition.x += dirX * step * safeFraction;
        this.rootPosition.z += dirZ * step * safeFraction;
        if (safeFraction < 1) {
          this.targetPosition.copy(this.rootPosition);
          this.routePoints = [this.rootPosition.clone()];
          this.routeIndex = 0;
          this.currentSpeed = 0;
          this.isWalking = false;
          this.preferredYaw = null;
          this.isTurning = false;
        }
        // VRM front is rootLocal -Z; face travel direction while walking (unless stepping straight backward),
        // and only align to preferredYaw once arriving near the destination.
        const onFinalLeg = this.routeIndex + 1 >= this.routePoints.length;
        const travelYaw = Math.atan2(-dirX, -dirZ);
        const forwardX = -Math.sin(this.rootYaw);
        const forwardZ = -Math.cos(this.rootYaw);
        const isBackwardStep = (dirX * forwardX + dirZ * forwardZ) < -0.7 && dist < 0.65;
        const desiredYaw = (onFinalLeg && this.preferredYaw !== null && (dist < 0.12 || isBackwardStep))
          ? this.preferredYaw : travelYaw;
        const yawDelta = Math.atan2(Math.sin(desiredYaw - this.rootYaw), Math.cos(desiredYaw - this.rootYaw));
        this.rootYaw += yawDelta * (1 - Math.exp(-8 * dt));
        this.comVelocity.set(dirX * this.currentSpeed, 0, dirZ * this.currentSpeed);
        this._walkDirectionLocal.set(dirX, 0, dirZ)
          .applyAxisAngle(this._worldUp, -this.rootYaw)
          .normalize();

        // 歩行サイクル（左右足の交互接地・遊脚）
        speedRatio = THREE.MathUtils.clamp(this.currentSpeed / requestedSpeed, 0, 1);
        this.walkCycleTime += dt * (2.6 + speedRatio * 4.2);
      }
    } else {
      this.currentSpeed = 0;
      this.comVelocity.set(0, 0, 0);
      if (this.isTurning && this.preferredYaw !== null) {
        const yawDelta = this.fullTurn ? this.preferredYaw - this.rootYaw
          : Math.atan2(Math.sin(this.preferredYaw - this.rootYaw), Math.cos(this.preferredYaw - this.rootYaw));
        // A sampled full-turn track is already time-eased by ActionScheduler.
        // Do not add another lagging spring or the avatar can finish speaking
        // before it completes the rotation.
        const yawStep = this.fullTurn ? yawDelta : yawDelta * (1 - Math.exp(-3.5 * dt));
        this.rootYaw += yawStep;
        this.turnSpeedRatio = this.fullTurn ? 0
          : THREE.MathUtils.clamp(Math.abs(yawStep) / Math.max(dt * 2.5, 1e-4), 0.16, 0.42);
        if (!this.fullTurn) this.walkCycleTime += dt * (0.5 + this.turnSpeedRatio * 4.5);
        this._turnDirectionLocal.set(-Math.sign(yawStep || yawDelta), 0, 0);
        if (Math.abs(yawDelta) <= 0.01) {
          this.rootYaw = this.preferredYaw;
          this.preferredYaw = null;
          this.fullTurn = false;
          this.isTurning = false;
        }
      }
    }

    const avatarScene = this.rig.avatar.scene;
    if (avatarScene) {
      avatarScene.position.copy(this.rootPosition);
      avatarScene.rotation.y = this.rootYaw;
      avatarScene.updateMatrixWorld(true);
      if (!this.useClipDrivenPose && this.isTurning && !this.isWalking && !this.fullTurn) {
        this._correctRootAroundFootAnchors(avatarScene);
      }
    }
    if (this.useClipDrivenPose) {
      this.locomotionTargets = null;
      return;
    }
    if (this.isWalking) {
      this.locomotionTargets = this._computeUnconsciousWalkTargets(speedRatio, dt, this._walkDirectionLocal);
    } else if (this.isTurning && !this.fullTurn) {
      this.locomotionTargets = this._computeUnconsciousWalkTargets(this.turnSpeedRatio, dt, this._turnDirectionLocal);
    } else {
      this.turnSpeedRatio = 0;
      for (const side of ["left", "right"]) {
        this.footContacts[side].swinging = false;
        this.footContacts[side].anchorWorld = null;
        this.footContacts[side].swingStartWorld = null;
      }
      this.locomotionTargets = null;
    }
  }

  getLocomotionTargets() {
    return this.locomotionTargets;
  }

  /**
   * Generates unconscious Capture-Point walking targets when an external
   * ActionScheduler `root` track moves the character in world space.
   */
  computeWalkTargetsForVelocity(velX, velZ, dt, requestedSpeed = this.walkSpeed) {
    const speed = Math.hypot(velX, velZ);
    if (speed < 0.005) {
      this.comVelocity.set(0, 0, 0);
      return this._settleExternalSteps(dt);
    }
    this.externalSettle = null;
    const speedRatio = THREE.MathUtils.clamp(speed / Math.max(0.12, requestedSpeed), 0.2, 1.2);
    this.comVelocity.set(velX, 0, velZ);
    this.walkCycleTime += dt * (2.6 + speedRatio * 4.2);
    this._walkDirectionLocal.set(velX / speed, 0, velZ / speed)
      .applyAxisAngle(this._worldUp, -this.rootYaw)
      .normalize();
    this.locomotionTargets = this._computeUnconsciousWalkTargets(speedRatio, dt, this._walkDirectionLocal);
    return this.locomotionTargets;
  }

  /**
   * Unconscious whole-body locomotion target generator:
   * - Capture-Point footstep prediction from CoM velocity & lateral hip width
   * - Double-support & swing-arc vertical lift + ankle heel-strike/toe-off pitch
   * - Pelvic vertical bob, lateral weight-shift, yaw twist & chest counter-twist
   * - Anti-phase natural arm swing targets
   */
  _settleExternalSteps(dt) {
    const scene = this.rig.avatar.scene;
    const sides = ["left", "right"];
    if (!this.externalSettle && this.locomotionTargets) {
      const first = sides.find(side => this.footContacts[side].swinging) ?? "left";
      this.externalSettle = {
        elapsed: 0,
        order: [first, first === "left" ? "right" : "left"],
        starts: Object.fromEntries(sides.map(side => [
          side, new THREE.Vector3(...this.locomotionTargets[side + "Foot"].position)
        ]))
      };
    }
    const settle = this.externalSettle;
    if (!settle) return null;
    const stepDuration = 0.26;
    settle.elapsed += dt;
    const out = {
      active: true,
      speedRatio: 0,
      walkArmSwing: { left: 0, right: 0, amplitude: 0 }
    };
    for (const [index, side] of settle.order.entries()) {
      const rest = this.rig.legRestFootPositions.get(side);
      const start = settle.starts[side];
      const end = rest ? scene.localToWorld(rest.clone()) : start;
      const u = THREE.MathUtils.clamp(settle.elapsed / stepDuration - index, 0, 1);
      const eased = u * u * (3 - 2 * u);
      const position = start.clone().lerp(end, eased);
      position.y += Math.min(0.065, start.distanceTo(end) * 0.45) * Math.sin(Math.PI * eased);
      out[side + "Foot"] = { position: position.toArray(), frame: "world", blend: 1 };
    }
    if (settle.elapsed >= stepDuration * 2) {
      this.externalSettle = null;
      this.locomotionTargets = null;
      for (const contact of Object.values(this.footContacts)) {
        contact.swinging = false;
        contact.anchorWorld = null;
        contact.swingStartWorld = null;
      }
    }
    return out;
  }

  _computeUnconsciousWalkTargets(speedRatio, dt, localTravelDirection) {
    const scene = this.rig?.avatar?.scene;
    if (!scene) return null;

    const cycle = ((this.walkCycleTime / (2 * Math.PI)) % 1 + 1) % 1;
    const swingDuration = 0.42; // 8% double-support per half-cycle
    const out = { active: true, speedRatio };

    for (const [side, offset] of [["left", 0], ["right", 0.5]]) {
      const state = this.footContacts[side];
      const phase = ((cycle + offset) % 1 + 1) % 1;
      const swinging = phase < swingDuration;
      const foot = this.rig.getBone(side + "Foot");
      const restFootLocal = this.rig.legRestFootPositions.get(side) || new THREE.Vector3(side === "left" ? -0.1 : 0.1, 0.08, 0);
      const groundY = restFootLocal.y;

      // Ideal rest foot position in world space under current root
      const restFootWorld = restFootLocal.clone().applyAxisAngle(this._worldUp, this.rootYaw).add(this.rootPosition);
      restFootWorld.y = groundY;

      if (!state.anchorWorld) {
        const currentFootWorld = foot ? foot.getWorldPosition(new THREE.Vector3()) : restFootWorld.clone();
        currentFootWorld.y = groundY;
        state.anchorWorld = currentFootWorld;
      }

      if (swinging !== state.swinging) {
        state.swinging = swinging;
        if (swinging) {
          state.swingStartWorld = state.anchorWorld.clone();
        } // On landing, retain the last swing position as the stance anchor.
      }

      let targetFootWorld;
      let anklePitch = 0;
      if (swinging) {
        const progress = THREE.MathUtils.clamp(phase / swingDuration, 0, 1);
        const smoothP = progress * progress * (3 - 2 * progress);
        // Capture Point: lookahead from current CoM + velocity + lateral hip offset
        const captureWorld = restFootWorld.clone().addScaledVector(this.comVelocity, 0.24);
        // Also step slightly in localTravelDirection for in-place turning
        if (this.comVelocity.lengthSq() < 0.002 && localTravelDirection?.lengthSq() > 0.01) {
          const worldStepDir = localTravelDirection.clone().applyAxisAngle(this._worldUp, this.rootYaw).normalize();
          captureWorld.addScaledVector(worldStepDir, 0.08 * speedRatio);
        }
        captureWorld.y = groundY;

        const startPos = state.swingStartWorld || state.anchorWorld;
        targetFootWorld = startPos.clone().lerp(captureWorld, smoothP);
        targetFootWorld.y = groundY + (0.045 + 0.055 * speedRatio) * Math.sin(Math.PI * progress);

        // Heel-strike & toe-off ankle roll
        if (progress < 0.3) {
          anklePitch = 0.16 * speedRatio * (1 - progress / 0.3);
        } else if (progress > 0.65) {
          anklePitch = -0.20 * speedRatio * ((progress - 0.65) / 0.35);
        }
        state.anchorWorld.copy(targetFootWorld);
        state.anchorWorld.y = groundY;
      } else {
        targetFootWorld = state.anchorWorld.clone();
        targetFootWorld.y = groundY;
      }

      out[side + "Foot"] = {
        position: targetFootWorld.toArray(),
        frame: "world",
        anklePitch,
        blend: 1
      };
    }

    // Pelvic dynamics: vertical bob (2x per stride), lateral weight-shift, yaw twist
    const angle = cycle * Math.PI * 2;
    const hipsBob = -0.022 * speedRatio * Math.abs(Math.sin(angle));
    const hipsSwayX = Math.sin(angle) * 0.024 * speedRatio;
    const hipsYaw = Math.cos(angle) * 0.065 * speedRatio;
    const hipsRoll = -Math.sin(angle) * 0.03 * speedRatio;

    out.hips = {
      offsetLocal: [hipsSwayX, hipsBob, 0],
      rotation: [0.02 * speedRatio, hipsYaw, hipsRoll],
      blend: 1
    };

    // Thoracic counter-rotation (natural human gait twist)
    out.chest = {
      rotation: [-0.02 * speedRatio, -hipsYaw * 1.15, -hipsRoll * 0.6],
      frame: "rootLocal",
      blend: 0.85
    };

    // Anti-phase natural arm swing driven via anatomical FK in WholeBodySolver
    // (avoids body-collider repulsion & elbow snapping caused by side-skimming hand IK)
    const leftArmPhase = Math.cos(angle); // + when right leg forward -> left arm forward
    const rightArmPhase = -leftArmPhase;
    out.walkArmSwing = {
      left: leftArmPhase,
      right: rightArmPhase,
      amplitude: THREE.MathUtils.clamp(speedRatio, 0.35, 1.15)
    };

    return out;
  }

  _settleWalkingPose(dt) {
    const blend = 1 - Math.exp(-12 * dt);
    for (const side of ["left", "right"]) {
      for (const part of [side + "UpperLeg", side + "LowerLeg", side + "Foot"]) {
        const bone = this.rig.getBone(part);
        const rest = part.endsWith("Foot")
          ? this.rig.legRestFootRotations.get(side)
          : this.rig.getRestRotation(part);
        if (bone && rest) bone.quaternion.slerp(rest, blend);
      }
    }
  }

  _correctRootAroundFootAnchors(scene) {
    let count = 0;
    this._turnRootCorrection.set(0, 0, 0);
    for (const side of ["left", "right"]) {
      const contact = this.footContacts[side];
      const foot = this.rig.getBone(side + "Foot");
      if (!contact.anchorWorld || contact.swinging || !foot) continue;
      foot.getWorldPosition(this._turnFootWorld);
      this._turnRootCorrection.x += contact.anchorWorld.x - this._turnFootWorld.x;
      this._turnRootCorrection.z += contact.anchorWorld.z - this._turnFootWorld.z;
      count++;
    }
    if (!count) return;

    this._turnRootCorrection.multiplyScalar(1 / count);
    const correctionLength = Math.hypot(this._turnRootCorrection.x, this._turnRootCorrection.z);
    if (correctionLength > 0.02) this._turnRootCorrection.multiplyScalar(0.02 / correctionLength);
    this.rootPosition.x += this._turnRootCorrection.x;
    this.rootPosition.z += this._turnRootCorrection.z;
    scene.position.copy(this.rootPosition);
    scene.updateMatrixWorld(true);
  }

  _applyWalkingPose(speedRatio, dt, localTravelDirection) {
    const scene = this.rig.avatar.scene;
    const smooth = 1 - Math.exp(-18 * dt);
    const cycle = this.walkCycleTime / (2 * Math.PI);

    for (const [side, offset] of [["left", 0], ["right", 0.5]]) {
      const state = this.footContacts[side];
      const phase = ((cycle + offset) % 1 + 1) % 1;
      const swingDuration = 0.38;
      const swinging = phase < swingDuration;
      const foot = this.rig.getBone(side + "Foot");
      const upper = this.rig.getBone(side + "UpperLeg");
      const lower = this.rig.getBone(side + "LowerLeg");
      const hip = this.rig.getBone("hips");
      if (!foot || !upper || !lower) continue;

      const currentFootWorld = foot.getWorldPosition(new THREE.Vector3());
      if (!state.anchorWorld) state.anchorWorld = currentFootWorld.clone();
      if (swinging !== state.swinging) {
        state.swinging = swinging;
        if (!swinging) {
          state.anchorWorld = currentFootWorld.clone();
        }
      }

      let targetFootWorld;
      if (swinging && state.anchorWorld) {
        const progress = THREE.MathUtils.clamp(phase / swingDuration, 0, 1);
        const angularSpeed = 0.5 + speedRatio * 4.5;
        const stepLength = THREE.MathUtils.clamp(
          this.currentSpeed * Math.PI / angularSpeed, 0.08, 0.55
        );
        const lift = 0.09 * speedRatio * Math.sin(Math.PI * progress);
        // The stance anchor is already in world space. Advancing a root-local
        // copy by the full stride double-counted the avatar's own root motion,
        // overstretched the leg, and made the foot skate into/through the floor.
        const travelWorld = localTravelDirection.clone()
          .applyAxisAngle(this._worldUp, this.rootYaw).normalize();
        targetFootWorld = state.anchorWorld.clone()
          .addScaledVector(travelWorld, stepLength * progress);
        targetFootWorld.y += lift;
      } else {
        targetFootWorld = state.anchorWorld;
      }

      this._solveLegToFoot(side, targetFootWorld, smooth);

      const anklePitch = swinging ? -0.08 * speedRatio : 0;
      foot.quaternion.slerp(
        this.rig.getRestRotation(side + "Foot").multiply(
          new THREE.Quaternion().setFromEuler(new THREE.Euler(anklePitch, 0, 0))
        ), 0.2
      );
    }

    const leftArm = this.rig.getBone("leftUpperArm");
    const rightArm = this.rig.getBone("rightUpperArm");
    if (leftArm && rightArm) {
      const armSwing = Math.sin(this.walkCycleTime) * 0.1 * speedRatio;
      leftArm.quaternion.slerp(
        this.rig.getRestRotation("leftUpperArm").multiply(
          new THREE.Quaternion().setFromEuler(new THREE.Euler(-armSwing, 0, 0))
        ), 0.25
      );
      rightArm.quaternion.slerp(
        this.rig.getRestRotation("rightUpperArm").multiply(
          new THREE.Quaternion().setFromEuler(new THREE.Euler(armSwing, 0, 0))
        ), 0.25
      );
    }
  }

  _solveLegToFoot(side, targetFootWorld, blend) {
    const upper = this.rig.getBone(side + "UpperLeg");
    const lower = this.rig.getBone(side + "LowerLeg");
    const foot = this.rig.getBone(side + "Foot");
    if (!upper || !lower || !foot) return;

    const lengths = this.rig.legLengths.get(side);
    if (!lengths) return;
    const hipWorld = upper.getWorldPosition(new THREE.Vector3());
    const target = targetFootWorld.clone().sub(hipWorld);
    const rawDistance = target.length();
    const distance = THREE.MathUtils.clamp(rawDistance,
      Math.abs(lengths.upper - lengths.lower) + 0.005,
      (lengths.upper + lengths.lower) * 0.99);
    const direction = target.normalize();
    const hips = this.rig.getBone("hips");
    const hipsWorldRotation = hips?.getWorldQuaternion(new THREE.Quaternion()) ?? new THREE.Quaternion();
    const pole = lengths.bendDirection.clone().applyQuaternion(hipsWorldRotation);
    pole.addScaledVector(direction, -pole.dot(direction));
    if (pole.lengthSq() < 1e-5) pole.set(0, 0, 1).addScaledVector(direction, -direction.z);
    pole.normalize();

    const along = (lengths.upper ** 2 - lengths.lower ** 2 + distance ** 2) / (2 * distance);
    const height = Math.sqrt(Math.max(0, lengths.upper ** 2 - along ** 2));
    const kneeWorld = hipWorld.clone().addScaledVector(direction, along).addScaledVector(pole, height);
    const desiredUpper = kneeWorld.sub(hipWorld).normalize();
    this._rotateBoneToward(upper, lower, desiredUpper, blend);
    this.rig.avatar.scene.updateMatrixWorld(true);

    const kneePosition = lower.getWorldPosition(new THREE.Vector3());
    const desiredLower = targetFootWorld.clone().sub(kneePosition).normalize();
    this._rotateBoneToward(lower, foot, desiredLower, blend);
    this.rig.avatar.scene.updateMatrixWorld(true);
  }

  _rotateBoneToward(bone, child, desiredDirection, blend) {
    const origin = bone.getWorldPosition(new THREE.Vector3());
    const currentEnd = child.getWorldPosition(new THREE.Vector3());
    const currentDirection = currentEnd.sub(origin).normalize();
    if (currentDirection.lengthSq() < 1e-6 || desiredDirection.lengthSq() < 1e-6) return;
    const delta = new THREE.Quaternion().setFromUnitVectors(currentDirection, desiredDirection);
    const targetWorld = delta.multiply(bone.getWorldQuaternion(new THREE.Quaternion()));
    const parentWorld = bone.parent.getWorldQuaternion(new THREE.Quaternion()).invert();
    bone.quaternion.slerp(parentWorld.multiply(targetWorld), blend);
  }
}
