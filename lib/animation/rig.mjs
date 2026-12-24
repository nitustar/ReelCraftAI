// Reusable 2D hierarchical cartoon character rigs with head yaw, weight shifts, IK arms, and pose presets.

import { clamp, lerp, solveTwoBoneIK } from "./math.mjs";

export const CHARACTER_PRESETS = {
  boy: {
    id: "boy",
    name: "Aarav",
    proportions: {
      scale: 1.22,
      headRadius: 58,
      torsoLen: 128,
      torsoWidthTop: 78,
      torsoWidthBottom: 64,
      upperArmLen: 72,
      forearmLen: 68,
      handRadius: 15,
      upperLegLen: 82,
      lowerLegLen: 80,
      footLen: 36,
    },
    palette: {
      skin: "#f3c19d",
      skinShadow: "#df9f76",
      hair: "#1f2433",
      shirt: "#2563eb",
      shirtAccent: "#60a5fa",
      collar: "#e2e8f0",
      pants: "#1e293b",
      shoes: "#f8fafc",
      shoeSole: "#334155",
      outline: "#111827",
      cheek: "rgba(244, 114, 182, 0.28)",
    },
  },
  girl: {
    id: "girl",
    name: "Meera",
    proportions: {
      scale: 1.18,
      headRadius: 56,
      torsoLen: 122,
      torsoWidthTop: 68,
      torsoWidthBottom: 62,
      upperArmLen: 68,
      forearmLen: 64,
      handRadius: 14,
      upperLegLen: 78,
      lowerLegLen: 78,
      footLen: 34,
    },
    palette: {
      skin: "#efc09e",
      skinShadow: "#d99d77",
      hair: "#2b1d28",
      shirt: "#e11d48",
      shirtAccent: "#fda4af",
      collar: "#fff1f2",
      pants: "#312e81",
      shoes: "#f1f5f9",
      shoeSole: "#475569",
      outline: "#111827",
      cheek: "rgba(251, 113, 133, 0.34)",
    },
  },
  old_man: {
    id: "old_man",
    name: "Dada Ji",
    proportions: {
      scale: 1.24,
      headRadius: 58,
      torsoLen: 132,
      torsoWidthTop: 82,
      torsoWidthBottom: 74,
      upperArmLen: 74,
      forearmLen: 68,
      handRadius: 16,
      upperLegLen: 80,
      lowerLegLen: 78,
      footLen: 38,
    },
    palette: {
      skin: "#e9b896",
      skinShadow: "#cf936e",
      hair: "#cbd5e1",
      shirt: "#0f766e",
      shirtAccent: "#5eead4",
      collar: "#f8fafc",
      pants: "#334155",
      shoes: "#451a03",
      shoeSole: "#1c1917",
      outline: "#111827",
      cheek: "rgba(244, 114, 182, 0.2)",
    },
  },
  funny_character: {
    id: "funny_character",
    name: "Chintu",
    proportions: {
      scale: 1.15,
      headRadius: 62,
      torsoLen: 114,
      torsoWidthTop: 78,
      torsoWidthBottom: 70,
      upperArmLen: 68,
      forearmLen: 64,
      handRadius: 16,
      upperLegLen: 74,
      lowerLegLen: 74,
      footLen: 36,
    },
    palette: {
      skin: "#f6c9a4",
      skinShadow: "#de9f73",
      hair: "#4c1d95",
      shirt: "#f59e0b",
      shirtAccent: "#fde68a",
      collar: "#ffffff",
      pants: "#0f172a",
      shoes: "#ef4444",
      shoeSole: "#1e293b",
      outline: "#111827",
      cheek: "rgba(249, 115, 22, 0.3)",
    },
  },
};

export function createDefaultPose(overrides = {}) {
  return {
    x: 0,
    y: 0,
    facing: 1,
    torsoLean: 0,
    shoulderTwist: 0,
    breathAmp: 1.0,
    headTilt: 0,
    headYaw: 0.25,
    headOffsetY: 0,
    gazeX: 0.25,
    gazeY: 0.05,
    blink: 0,
    browRaise: 0,
    browTilt: 0,
    mouthOpen: 0,
    mouthShape: "smile",
    leftShoulderAngle: 1.35,
    leftElbowAngle: 0.4,
    leftWristAngle: 0,
    leftGrip: "open",
    leftIK: null,
    rightShoulderAngle: 1.2,
    rightElbowAngle: 0.25,
    rightWristAngle: 0,
    rightGrip: "open",
    rightIK: null,
    leftHipAngle: 1.55,
    leftKneeAngle: 1.6,
    rightHipAngle: 1.55,
    rightKneeAngle: 1.6,
    ...overrides,
  };
}

export const POSE_PRESETS = {
  standing: () =>
    createDefaultPose({
      torsoLean: 0.02,
      headYaw: 0.18,
      leftShoulderAngle: 1.72,
      leftElbowAngle: 1.62,
      rightShoulderAngle: 1.42,
      rightElbowAngle: 1.52,
      leftHipAngle: 1.62,
      leftKneeAngle: 1.58,
      rightHipAngle: 1.52,
      rightKneeAngle: 1.56,
    }),
  sitting_desk: () =>
    createDefaultPose({
      torsoLean: 0.08,
      headTilt: 0.05,
      headYaw: 0.3,
      gazeX: 0.5,
      gazeY: 0.25,
      leftShoulderAngle: 1.28,
      leftElbowAngle: 0.25,
      rightShoulderAngle: 1.12,
      rightElbowAngle: 0.12,
      leftHipAngle: 0.08,
      leftKneeAngle: 1.56,
      rightHipAngle: 0.02,
      rightKneeAngle: 1.52,
    }),
  yawning: () =>
    createDefaultPose({
      torsoLean: -0.14,
      headTilt: -0.26,
      headYaw: 0.1,
      gazeX: 0.1,
      gazeY: -0.25,
      blink: 0.92,
      browRaise: -0.3,
      browTilt: -0.65,
      mouthOpen: 0.95,
      mouthShape: "yawn",
      leftShoulderAngle: 1.95,
      leftElbowAngle: 0.45,
      rightShoulderAngle: 1.2,
      rightElbowAngle: -0.55,
      leftHipAngle: 0.08,
      leftKneeAngle: 1.56,
      rightHipAngle: 0.02,
      rightKneeAngle: 1.52,
    }),
  stretching: () =>
    createDefaultPose({
      torsoLean: -0.2,
      headTilt: -0.22,
      headYaw: 0.15,
      gazeX: 0.2,
      gazeY: -0.4,
      blink: 0.65,
      browRaise: 0.45,
      mouthOpen: 0.35,
      mouthShape: "smile",
      leftShoulderAngle: -1.18,
      leftElbowAngle: -1.48,
      rightShoulderAngle: -1.08,
      rightElbowAngle: -1.38,
      leftHipAngle: 1.62,
      leftKneeAngle: 1.58,
      rightHipAngle: 1.52,
      rightKneeAngle: 1.56,
    }),
};

/**
 * Blend two poses smoothly with factor u in [0, 1].
 */
export function blendPoses(a, b, u) {
  const t = clamp(u, 0, 1);
  const out = {};
  const numericKeys = [
    "x", "y", "torsoLean", "shoulderTwist", "breathAmp", "headTilt", "headYaw", "headOffsetY",
    "gazeX", "gazeY", "blink", "browRaise", "browTilt", "mouthOpen",
    "leftShoulderAngle", "leftElbowAngle", "leftWristAngle",
    "rightShoulderAngle", "rightElbowAngle", "rightWristAngle",
    "leftHipAngle", "leftKneeAngle", "rightHipAngle", "rightKneeAngle",
  ];
  for (const k of numericKeys) {
    out[k] = lerp(a[k] ?? 0, b[k] ?? 0, t);
  }
  out.facing = t < 0.5 ? a.facing : b.facing;
  out.mouthShape = t < 0.5 ? a.mouthShape : b.mouthShape;
  out.leftGrip = t < 0.5 ? a.leftGrip : b.leftGrip;
  out.rightGrip = t < 0.5 ? a.rightGrip : b.rightGrip;

  for (const side of ["leftIK", "rightIK"]) {
    const ia = a[side];
    const ib = b[side];
    if (!ia && !ib) out[side] = null;
    else if (ia && ib) {
      out[side] = {
        x: lerp(ia.x, ib.x, t),
        y: lerp(ia.y, ib.y, t),
        weight: lerp(ia.weight ?? 1, ib.weight ?? 1, t),
        bendDir: t < 0.5 ? ia.bendDir ?? 1 : ib.bendDir ?? 1,
      };
    } else if (ib) {
      out[side] = { ...ib, weight: lerp(0, ib.weight ?? 1, t) };
    } else {
      out[side] = { ...ia, weight: lerp(ia.weight ?? 1, 0, t) };
    }
  }
  return out;
}

/**
 * Compute world-space joint positions for a rigged character given preset, pose, and time t.
 */
export function solveCharacterSkeleton(preset, pose, t = 0) {
  const p = preset.proportions;
  const s = p.scale;
  const facing = pose.facing >= 0 ? 1 : -1;

  const breath = Math.sin(t * 2.5) * 3.0 * (pose.breathAmp ?? 1.0);
  const idleSway = Math.sin(t * 1.4) * 0.016;

  const hipX = pose.x;
  const hipY = pose.y;

  const torsoAngle = -Math.PI / 2 + (pose.torsoLean + idleSway) * facing;
  const shoulderCenterX = hipX + Math.cos(torsoAngle) * (p.torsoLen * s - breath * 0.45);
  const shoulderCenterY = hipY + Math.sin(torsoAngle) * (p.torsoLen * s - breath * 0.45);

  const neckX = shoulderCenterX + Math.cos(torsoAngle) * (14 * s);
  const neckY = shoulderCenterY + Math.sin(torsoAngle) * (14 * s);

  const headAngle = (pose.headTilt + idleSway * 0.65) * facing;
  const headCenterX = neckX + Math.sin(headAngle) * (p.headRadius * 0.72 * s);
  const headCenterY = neckY - Math.cos(headAngle) * (p.headRadius * 0.72 * s) + (pose.headOffsetY || 0);

  const solveArm = (side) => {
    const isRight = side === "right";
    const twistShift = (pose.shoulderTwist || 0) * 10 * s;
    const shoulderOffsetX = ((isRight ? -10 : 14) * s + (isRight ? -twistShift : twistShift)) * facing;
    const shoulderOffsetY = (isRight ? 6 : 4) * s;
    const shX = shoulderCenterX + shoulderOffsetX;
    const shY = shoulderCenterY + shoulderOffsetY;

    const fkUpper = isRight ? pose.rightShoulderAngle : pose.leftShoulderAngle;
    const fkLower = isRight ? pose.rightElbowAngle : pose.leftElbowAngle;
    let upperA = facing === 1 ? fkUpper : Math.PI - fkUpper;
    let lowerA = facing === 1 ? fkLower : Math.PI - fkLower;

    const ik = isRight ? pose.rightIK : pose.leftIK;
    if (ik && (ik.weight ?? 1) > 0.01) {
      const solved = solveTwoBoneIK({
        rootX: shX,
        rootY: shY,
        targetX: ik.x,
        targetY: ik.y,
        len1: p.upperArmLen * s,
        len2: p.forearmLen * s,
        bendDir: (ik.bendDir ?? 1) * facing,
      });
      const w = clamp(ik.weight ?? 1, 0, 1);
      upperA = lerp(upperA, solved.upperAngle, w);
      lowerA = lerp(lowerA, solved.lowerAngle, w);
    }

    const elbowX = shX + Math.cos(upperA) * (p.upperArmLen * s);
    const elbowY = shY + Math.sin(upperA) * (p.upperArmLen * s);
    const handX = elbowX + Math.cos(lowerA) * (p.forearmLen * s);
    const handY = elbowY + Math.sin(lowerA) * (p.forearmLen * s);

    return {
      shoulder: { x: shX, y: shY },
      elbow: { x: elbowX, y: elbowY },
      hand: { x: handX, y: handY },
      upperAngle: upperA,
      lowerAngle: lowerA,
      wristAngle: lowerA + (isRight ? pose.rightWristAngle : pose.leftWristAngle) * facing,
      grip: isRight ? pose.rightGrip : pose.leftGrip,
    };
  };

  const solveLeg = (side) => {
    const isRight = side === "right";
    const hX = hipX + (isRight ? -10 : 14) * s * facing;
    const hY = hipY + 4 * s;
    const fkHip = isRight ? pose.rightHipAngle : pose.leftHipAngle;
    const fkKnee = isRight ? pose.rightKneeAngle : pose.leftKneeAngle;
    const upperA = facing === 1 ? fkHip : Math.PI - fkHip;
    const lowerA = facing === 1 ? fkKnee : Math.PI - fkKnee;
    const kneeX = hX + Math.cos(upperA) * (p.upperLegLen * s);
    const kneeY = hY + Math.sin(upperA) * (p.upperLegLen * s);
    const ankleX = kneeX + Math.cos(lowerA) * (p.lowerLegLen * s);
    const ankleY = kneeY + Math.sin(lowerA) * (p.lowerLegLen * s);
    return {
      hip: { x: hX, y: hY },
      knee: { x: kneeX, y: kneeY },
      ankle: { x: ankleX, y: ankleY },
      upperAngle: upperA,
      lowerAngle: lowerA,
    };
  };

  const blinkCycle = t % 3.2;
  const autoBlink = blinkCycle > 3.04 ? Math.sin(((blinkCycle - 3.04) / 0.16) * Math.PI) : 0;

  return {
    facing,
    scale: s,
    breath,
    hip: { x: hipX, y: hipY },
    shoulderCenter: { x: shoulderCenterX, y: shoulderCenterY },
    neck: { x: neckX, y: neckY },
    head: {
      x: headCenterX,
      y: headCenterY,
      angle: headAngle,
      yaw: clamp(pose.headYaw ?? 0.25, -1, 1),
      radius: p.headRadius * s,
    },
    face: {
      blink: Math.max(pose.blink || 0, autoBlink),
      gazeX: pose.gazeX || 0,
      gazeY: pose.gazeY || 0,
      browRaise: pose.browRaise || 0,
      browTilt: pose.browTilt || 0,
      mouthOpen: pose.mouthOpen || 0,
      mouthShape: pose.mouthShape || "smile",
    },
    leftArm: solveArm("left"),
    rightArm: solveArm("right"),
    leftLeg: solveLeg("left"),
    rightLeg: solveLeg("right"),
  };
}
