import { Body, Box, ContactMaterial, Material, Plane, Quaternion, Vec3, World } from "cannon-es";

export const CUBE_SIZE = 1;
export const ROBOT_SIZE = Object.freeze({ x: 1, y: 0.55, z: 1.2 });
export const FIXED_STEP = 1 / 60;

const CUBE_HALF = CUBE_SIZE / 2;
const HALF_CUBE_EXTENTS = new Vec3(CUBE_HALF, CUBE_HALF, CUBE_HALF);
const CUBE_START = new Vec3(0, CUBE_HALF, 0);
const ROBOT_START = new Vec3(0, ROBOT_SIZE.y / 2, 2.4);
const IDENTITY = new Quaternion();
const MAX_SPEED = 2.2;
const MAX_TURN_SPEED = 2.6;
const MAX_DRIVE_ACCELERATION = 70;
const DRIVE_RESPONSE = 40;

function clampInput(value) {
  return Number.isFinite(value) ? Math.max(-1, Math.min(1, value)) : 0;
}

// Project a rotated cube's half extents onto the three world axes.
function cubeWorldHalfExtents(quaternion, result) {
  const { x, y, z, w } = quaternion;
  const diagonalX = 1 - 2 * (y * y + z * z);
  const diagonalY = 1 - 2 * (x * x + z * z);
  const diagonalZ = 1 - 2 * (x * x + y * y);
  result.set(
    CUBE_HALF * (Math.abs(diagonalX) + 2 * Math.abs(x * y - w * z) + 2 * Math.abs(x * z + w * y)),
    CUBE_HALF * (2 * Math.abs(x * y + w * z) + Math.abs(diagonalY) + 2 * Math.abs(y * z - w * x)),
    CUBE_HALF * (2 * Math.abs(x * z - w * y) + 2 * Math.abs(y * z + w * x) + Math.abs(diagonalZ)),
  );
}

function setNormalizedQuaternion(result, value) {
  const length = Math.hypot(value.x, value.y, value.z, value.w);
  if (length > 0 && Number.isFinite(length)) {
    result.set(value.x / length, value.y / length, value.z / length, value.w / length);
  } else {
    result.copy(IDENTITY);
  }
}

export function createSimulation() {
  const world = new World({ gravity: new Vec3(0, -9.81, 0), allowSleep: true });
  world.solver.iterations = 20;
  const groundMaterial = new Material();
  const cubeMaterial = new Material();
  const robotMaterial = new Material();
  world.addContactMaterial(new ContactMaterial(groundMaterial, cubeMaterial, { friction: 0.25, restitution: 0.05 }));
  // The motor controls planar traction directly. Ground contact still supports the chassis.
  world.addContactMaterial(new ContactMaterial(groundMaterial, robotMaterial, { friction: 0, restitution: 0 }));
  world.addContactMaterial(new ContactMaterial(robotMaterial, cubeMaterial, { friction: 0.05, restitution: 0 }));

  const ground = new Body({ mass: 0, material: groundMaterial, shape: new Plane() });
  ground.quaternion.setFromEuler(-Math.PI / 2, 0, 0);
  world.addBody(ground);

  const cube = new Body({
    mass: 1,
    material: cubeMaterial,
    shape: new Box(HALF_CUBE_EXTENTS),
    position: CUBE_START,
    linearDamping: 0.08,
    angularDamping: 0.22,
  });
  world.addBody(cube);

  const robot = new Body({
    mass: 4,
    material: robotMaterial,
    shape: new Box(new Vec3(ROBOT_SIZE.x / 2, ROBOT_SIZE.y / 2, ROBOT_SIZE.z / 2)),
    position: ROBOT_START,
    angularFactor: new Vec3(0, 1, 0),
    allowSleep: false,
  });
  world.addBody(robot);

  const target = Object.freeze({ x: 0, z: -3.2, halfSize: 0.85 });
  const cubeExtents = new Vec3();
  const robotHeading = new Vec3();
  const driveForce = new Vec3();
  const dragPosition = new Vec3();
  const dragQuaternion = new Quaternion();
  const inverseCubeQuaternion = new Quaternion();
  const rotationError = new Quaternion();
  const springForce = new Vec3();
  const springTorque = new Vec3();
  let moveCube = false;
  let rotateCube = false;
  let succeeded = false;

  function stopAtCurrentPose(body) {
    body.velocity.setZero();
    body.angularVelocity.setZero();
    body.force.setZero();
    body.torque.setZero();
    body.previousPosition.copy(body.position);
    body.interpolatedPosition.copy(body.position);
    body.previousQuaternion.copy(body.quaternion);
    body.interpolatedQuaternion.copy(body.quaternion);
    body.aabbNeedsUpdate = true;
    world.broadphase.dirty = true;
    body.updateInertiaWorld(true);
    body.wakeUp();
  }

  function setCubePose(position, quaternion) {
    if (position == null && quaternion == null) return;
    if (position != null) cube.position.copy(position);
    if (quaternion != null) setNormalizedQuaternion(cube.quaternion, quaternion);
    cubeWorldHalfExtents(cube.quaternion, cubeExtents);
    cube.position.y = Math.max(cube.position.y, cubeExtents.y);
    stopAtCurrentPose(cube);
    moveCube = false;
    rotateCube = false;
  }

  function resetCube() {
    setCubePose(CUBE_START, IDENTITY);
    succeeded = false;
  }

  function reset() {
    resetCube();
    robot.position.copy(ROBOT_START);
    robot.quaternion.copy(IDENTITY);
    stopAtCurrentPose(robot);
  }

  // Targets apply to the next fixed step. Pass null for an unused component.
  function applyDrag(position, quaternion) {
    moveCube = position != null;
    rotateCube = quaternion != null;
    if (moveCube) dragPosition.copy(position);
    if (rotateCube) setNormalizedQuaternion(dragQuaternion, quaternion);
  }

  function applyDragForces() {
    if (moveCube) {
      springForce.set(
        70 * (dragPosition.x - cube.position.x) - 13 * cube.velocity.x,
        70 * (dragPosition.y - cube.position.y) - 13 * cube.velocity.y + cube.mass * 9.81,
        70 * (dragPosition.z - cube.position.z) - 13 * cube.velocity.z,
      );
      const force = springForce.length();
      if (force > 130) springForce.scale(130 / force, springForce);
      cube.applyForce(springForce);
    }
    if (rotateCube) {
      cube.quaternion.conjugate(inverseCubeQuaternion);
      dragQuaternion.mult(inverseCubeQuaternion, rotationError);
      // Quaternions q and -q encode the same pose. Use the shorter rotation.
      const gain = rotationError.w < 0 ? -30 : 30;
      springTorque.set(
        gain * rotationError.x - 3 * cube.angularVelocity.x,
        gain * rotationError.y - 3 * cube.angularVelocity.y,
        gain * rotationError.z - 3 * cube.angularVelocity.z,
      );
      cube.applyTorque(springTorque);
    }
    moveCube = false;
    rotateCube = false;
  }

  function step(input) {
    const speed = clampInput(input?.forward) * MAX_SPEED;
    robot.quaternion.vmult(Vec3.UNIT_Z, robotHeading);
    driveForce.set(-speed * robotHeading.x - robot.velocity.x, 0, -speed * robotHeading.z - robot.velocity.z);
    driveForce.scale(DRIVE_RESPONSE, driveForce);
    const acceleration = driveForce.length();
    driveForce.scale(robot.mass * Math.min(1, MAX_DRIVE_ACCELERATION / (acceleration || 1)), driveForce);
    robot.applyForce(driveForce);
    // About +Y, local forward (-Z) rotates toward the driver's left (-X).
    robot.angularVelocity.set(0, clampInput(input?.turn) * MAX_TURN_SPEED, 0);

    applyDragForces();
    world.step(FIXED_STEP);

    if (!succeeded) {
      cubeWorldHalfExtents(cube.quaternion, cubeExtents);
      succeeded = cube.position.y - cubeExtents.y <= 0.05
        && Math.abs(cube.position.x - target.x) + cubeExtents.x <= target.halfSize
        && Math.abs(cube.position.z - target.z) + cubeExtents.z <= target.halfSize;
    }
  }

  return {
    cube,
    robot,
    target,
    step,
    reset,
    setCubePose,
    resetCube,
    applyDrag,
    get succeeded() { return succeeded; },
  };
}
