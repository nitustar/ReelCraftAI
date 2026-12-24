// Deterministic 2D animation math, easing, keyframe interpolation, and 2-bone Inverse Kinematics (IK).

export function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

export function lerp(a, b, t) {
  return a + (b - a) * t;
}

export function lerpAngle(a, b, t) {
  let diff = ((b - a + Math.PI) % (Math.PI * 2)) - Math.PI;
  if (diff < -Math.PI) diff += Math.PI * 2;
  return a + diff * t;
}

export const EASINGS = {
  linear: (t) => t,
  easeInQuad: (t) => t * t,
  easeOutQuad: (t) => 1 - (1 - t) * (1 - t),
  easeInOutQuad: (t) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2),
  easeInCubic: (t) => t * t * t,
  easeOutCubic: (t) => 1 - Math.pow(1 - t, 3),
  easeInOutCubic: (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2),
  easeOutBack: (t) => {
    const c1 = 1.70158;
    const c3 = c1 + 1;
    return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
  },
};

export function applyEasing(t, name = "easeInOutCubic") {
  const clamped = clamp(t, 0, 1);
  const fn = EASINGS[name] || EASINGS.easeInOutCubic;
  return fn(clamped);
}

/**
 * Sample a sorted keyframe track [{ time, value, ease }] at time t.
 */
export function sampleTrack(keyframes, t, fallback = 0) {
  if (!Array.isArray(keyframes) || keyframes.length === 0) return fallback;
  if (t <= keyframes[0].time) return keyframes[0].value;
  const last = keyframes[keyframes.length - 1];
  if (t >= last.time) return last.value;

  for (let i = 0; i < keyframes.length - 1; i++) {
    const a = keyframes[i];
    const b = keyframes[i + 1];
    if (t >= a.time && t <= b.time) {
      const span = Math.max(1e-6, b.time - a.time);
      const u = applyEasing((t - a.time) / span, b.ease || a.ease || "easeInOutCubic");
      return lerp(a.value, b.value, u);
    }
  }
  return last.value;
}

/**
 * Analytical two-bone Inverse Kinematics solver in 2D space.
 * Angles are in radians relative to the +X axis (0 = right, PI/2 = down).
 * bendDir: +1 or -1 controls elbow bend orientation.
 */
export function solveTwoBoneIK({ rootX, rootY, targetX, targetY, len1, len2, bendDir = 1 }) {
  const dx = targetX - rootX;
  const dy = targetY - rootY;
  const rawDist = Math.hypot(dx, dy);
  const minDist = Math.max(4, Math.abs(len1 - len2) + 2);
  const maxDist = Math.max(minDist + 1, len1 + len2 - 1);
  const d = clamp(rawDist, minDist, maxDist);

  const baseAngle = Math.atan2(dy, dx);
  const cosShoulder = clamp((len1 * len1 + d * d - len2 * len2) / (2 * len1 * d), -1, 1);
  const shoulderOffset = Math.acos(cosShoulder);
  const upperAngle = baseAngle + bendDir * shoulderOffset;

  const elbowX = rootX + Math.cos(upperAngle) * len1;
  const elbowY = rootY + Math.sin(upperAngle) * len1;

  const cosElbow = clamp((len1 * len1 + len2 * len2 - d * d) / (2 * len1 * len2), -1, 1);
  const interior = Math.acos(cosElbow);
  const lowerAngle = upperAngle - bendDir * (Math.PI - interior);

  const handX = elbowX + Math.cos(lowerAngle) * len2;
  const handY = elbowY + Math.sin(lowerAngle) * len2;

  return {
    upperAngle,
    lowerAngle,
    elbowX,
    elbowY,
    handX,
    handY,
    reached: rawDist <= len1 + len2 + 1,
  };
}
