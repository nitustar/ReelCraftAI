// Timeline compiler, PCM WAV lip-sync analyzer, multi-angle camera director, and action validator.

import { readFileSync } from "node:fs";
import { applyEasing, clamp, lerp } from "./math.mjs";
import {
  CHARACTER_PRESETS,
  POSE_PRESETS,
  blendPoses,
  solveCharacterSkeleton,
} from "./rig.mjs";
import { createDeskSceneObjects, getObjectGripPoint, syncAttachedObjects } from "./objects.mjs";

export const SUPPORTED_ACTIONS = new Set([
  "sit_at_desk",
  "stand_up",
  "stand",
  "walk_to",
  "turn",
  "jump",
  "look_around",
  "look_at",
  "express",
  "reach_object",
  "grab_object",
  "release_object",
  "open_book",
  "close_book",
  "turn_page",
  "write_notebook",
  "yawn",
  "rub_eyes",
  "stretch",
  "wave",
  "point_at",
  "clap",
  "idle_listen",
  "speak",
]);

const ACTION_ALIASES = {
  sit: "sit_at_desk",
  sit_down: "sit_at_desk",
  standup: "stand_up",
  get_up: "stand_up",
  walk: "walk_to",
  look: "look_at",
  scan_room: "look_around",
  reach: "reach_object",
  grab: "grab_object",
  pickup: "grab_object",
  pick_up: "grab_object",
  release: "release_object",
  put_down: "release_object",
  place_object: "release_object",
  flip_page: "turn_page",
  write: "write_notebook",
  rub_eye: "rub_eyes",
  listen: "idle_listen",
  talk: "speak",
};

export function validateChoreography(actions = []) {
  const validActions = [];
  const unsupportedActions = [];

  for (const item of actions) {
    if (!item || typeof item !== "object") continue;
    const rawName = String(item.action || "").trim().toLowerCase();
    const canonical = ACTION_ALIASES[rawName] || rawName;
    if (!SUPPORTED_ACTIONS.has(canonical)) {
      unsupportedActions.push({
        requested: item.action,
        start: item.start,
        end: item.end ?? (Number(item.start ?? 0) + Number(item.duration ?? 2)),
        actor: item.characterId || item.actor || "boy",
        reason: `Action "${item.action}" is not implemented in the 2D animation engine.`,
      });
      continue;
    }
    const start = Number(item.start ?? 0);
    const end = item.end !== undefined ? Number(item.end) : start + Number(item.duration ?? 2);
    validActions.push({
      ...item,
      action: canonical,
      actor: item.characterId || item.actor || "boy",
      start,
      end,
      duration: Math.max(0.25, end - start),
    });
  }

  return { validActions, unsupportedActions };
}

/**
 * Extract per-frame RMS speech amplitude [0..1] from a PCM16 WAV file for lip-sync.
 */
export function computeWavLipSyncEnvelope(wavPath, fps = 30) {
  const buf = readFileSync(wavPath);
  if (buf.length < 44 || buf.toString("ascii", 0, 4) !== "RIFF") {
    return { fps, sampleRate: 48000, frames: [] };
  }

  let offset = 12;
  let sampleRate = 48000;
  let channels = 1;
  let dataOffset = 44;
  let dataSize = buf.length - 44;

  while (offset + 8 <= buf.length) {
    const chunkId = buf.toString("ascii", offset, offset + 4);
    const chunkSize = buf.readUInt32LE(offset + 4);
    if (chunkId === "fmt ") {
      channels = buf.readUInt16LE(offset + 10);
      sampleRate = buf.readUInt32LE(offset + 12);
    } else if (chunkId === "data") {
      dataOffset = offset + 8;
      dataSize = Math.min(chunkSize, buf.length - dataOffset);
      break;
    }
    offset += 8 + chunkSize + (chunkSize % 2);
  }

  const samplesPerChannel = Math.floor(dataSize / (2 * Math.max(1, channels)));
  const samplesPerFrame = Math.max(1, Math.floor(sampleRate / fps));
  const totalFrames = Math.ceil(samplesPerChannel / samplesPerFrame);
  const frames = [];

  for (let f = 0; f < totalFrames; f++) {
    const startSample = f * samplesPerFrame;
    const endSample = Math.min(samplesPerChannel, startSample + samplesPerFrame);
    let sumSq = 0;
    let count = 0;
    for (let s = startSample; s < endSample; s++) {
      const bytePos = dataOffset + s * channels * 2;
      if (bytePos + 2 > buf.length) break;
      const val = buf.readInt16LE(bytePos) / 32768;
      sumSq += val * val;
      count += 1;
    }
    const rms = count > 0 ? Math.sqrt(sumSq / count) : 0;
    frames.push(clamp(rms * 5.2, 0, 1));
  }

  for (let i = 1; i < frames.length - 1; i++) {
    frames[i] = +(0.25 * frames[i - 1] + 0.5 * frames[i] + 0.25 * frames[i + 1]).toFixed(3);
  }
  return { fps, sampleRate, frames };
}

/**
 * Multi-shot expressive study choreography with anticipation, follow-through, and camera cuts.
 */
export function buildNightStudyChoreography(totalDuration = 26) {
  const s = Math.max(16, totalDuration) / 26;
  return [
    { start: 0.0 * s, end: 2.6 * s, actor: "boy", action: "look_around", shot: "wide" },
    { start: 2.6 * s, end: 5.4 * s, actor: "boy", action: "grab_object", target: "book", shot: "three_quarter" },
    { start: 5.4 * s, end: 8.2 * s, actor: "boy", action: "open_book", target: "book", shot: "closeup_hands" },
    { start: 8.2 * s, end: 11.2 * s, actor: "boy", action: "turn_page", target: "book", pages: 2, shot: "over_shoulder" },
    { start: 11.2 * s, end: 13.6 * s, actor: "boy", action: "grab_object", target: "pencil", shot: "medium" },
    { start: 13.6 * s, end: 17.6 * s, actor: "boy", action: "write_notebook", target: "notebook", shot: "closeup_hands" },
    { start: 17.6 * s, end: 19.2 * s, actor: "boy", action: "release_object", target: "pencil", shot: "medium" },
    { start: 19.2 * s, end: 22.4 * s, actor: "boy", action: "yawn_and_rub_eyes", shot: "closeup_face" },
    { start: 22.4 * s, end: 26.0 * s, actor: "boy", action: "stand_stretch_and_clock", target: "clock", shot: "side_angle" },
  ];
}

function resolveShotCamera(shotName, { skeleton, objects, layout }) {
  const { width, deskTopY, centerX } = layout;
  const head = skeleton.head;

  switch (shotName) {
    case "closeup_face":
      return {
        shot: "closeup_face",
        focusX: head.x + 28,
        focusY: head.y + 34,
        zoom: layout.isVertical ? 2.55 : 2.15,
        viewMode: "front",
      };
    case "closeup_hands":
      return {
        shot: "closeup_hands",
        focusX: centerX + 5,
        focusY: deskTopY - 72,
        zoom: layout.isVertical ? 1.82 : 1.72,
        viewMode: "desk_closeup",
      };
    case "over_shoulder":
      return {
        shot: "over_shoulder",
        focusX: centerX + 18,
        focusY: deskTopY - 78,
        zoom: layout.isVertical ? 1.72 : 1.55,
        viewMode: "over_shoulder",
      };
    case "three_quarter":
      return {
        shot: "three_quarter",
        focusX: centerX - 18,
        focusY: deskTopY - 96,
        zoom: layout.isVertical ? 1.48 : 1.4,
        viewMode: "three_quarter",
      };
    case "side_angle":
      return {
        shot: "side_angle",
        focusX: layout.isVertical ? centerX + 55 : centerX + 35,
        focusY: deskTopY - 195,
        zoom: layout.isVertical ? 1.24 : 1.25,
        viewMode: "side",
      };
    case "medium":
      return {
        shot: "medium",
        focusX: centerX - 25,
        focusY: deskTopY - 102,
        zoom: layout.isVertical ? 1.56 : 1.45,
        viewMode: "front",
      };
    case "wide":
    default:
      return {
        shot: "wide",
        focusX: width / 2,
        focusY: deskTopY - 155,
        zoom: layout.isVertical ? 1.12 : 1.15,
        viewMode: "wide",
      };
  }
}

export function compileSceneTimeline({
  width = 1080,
  height = 1920,
  fps = 30,
  duration = 26,
  actors = [{ id: "boy", preset: "boy" }],
  actions,
  dialogueLines = [],
  lipSyncFrames = [],
} = {}) {
  const rawActions = Array.isArray(actions) && actions.length ? actions : buildNightStudyChoreography(duration);

  const expanded = [];
  for (const act of rawActions) {
    if (act.action === "yawn_and_rub_eyes") {
      const mid = lerp(act.start, act.end, 0.52);
      expanded.push({ ...act, action: "yawn", end: mid });
      expanded.push({ ...act, action: "rub_eyes", start: mid });
    } else if (act.action === "stand_stretch_and_clock" || act.action === "stretch_and_check_clock") {
      const t1 = lerp(act.start, act.end, 0.36);
      const t2 = lerp(act.start, act.end, 0.7);
      expanded.push({ ...act, action: "stand_up", end: t1 });
      expanded.push({ ...act, action: "stretch", start: t1, end: t2 });
      expanded.push({ ...act, action: "look_at", target: "clock", start: t2 });
    } else {
      expanded.push(act);
    }
  }

  const { validActions, unsupportedActions } = validateChoreography(expanded);
  const baseObjects = createDeskSceneObjects({ width, height });
  const deskY = baseObjects.layout.deskTopY;
  const chairX = baseObjects.chair.x;
  const seatY = baseObjects.chair.seatY;

  function evaluateAt(t) {
    const objects = createDeskSceneObjects({ width, height });
    const frameIdx = Math.min(lipSyncFrames.length - 1, Math.max(0, Math.floor(t * fps)));
    const activeLine = dialogueLines.find((l) => t >= l.start && t <= l.end) || null;
    const isActorSpeaking = Boolean(activeLine && activeLine.profile && activeLine.profile !== "narrator");
    const audioAmp = lipSyncFrames[frameIdx] || 0;

    const clockProg = Math.min(1, t / Math.max(1, duration * 0.85));
    objects.clock.minuteAngle = -Math.PI / 2 - 0.52 * (1 - clockProg);
    objects.clock.hourAngle = -Math.PI / 2 - 0.06 * (1 - clockProg);

    const firstAction = validActions[0]?.action || "sit_at_desk";
    let pose =
      firstAction === "stand" || firstAction === "walk_to"
        ? POSE_PRESETS.standing()
        : POSE_PRESETS.sitting_desk();

    if (firstAction === "stand" || firstAction === "walk_to") {
      pose.x = baseObjects.layout.centerX - 150;
      pose.y = baseObjects.layout.floorY - 190;
    } else {
      // Elevated hip so torso, collar, and chin sit well above deskTopY
      pose.x = chairX + 10;
      pose.y = seatY - 22;
    }

    let activeShot = validActions[0]?.shot || "wide";

    for (const act of validActions) {
      if (t < act.start) break;
      const span = Math.max(0.25, act.end - act.start);
      const rawU = clamp((t - act.start) / span, 0, 1);
      const u = applyEasing(rawU, "easeInOutCubic");
      const finished = t >= act.end;

      if (act.shot || act.camera?.shot) {
        activeShot = act.shot || act.camera.shot;
      }

      if (act.action === "sit_at_desk") {
        const target = POSE_PRESETS.sitting_desk();
        target.x = chairX + 10;
        target.y = seatY - 22;
        pose = blendPoses(pose, target, finished ? 1 : u);
      } else if (act.action === "look_around") {
        if (!finished) {
          // Anticipation -> look left (window) -> right (clock) -> down (book)
          const p1 = clamp(rawU / 0.35, 0, 1);
          const p2 = clamp((rawU - 0.35) / 0.35, 0, 1);
          const p3 = clamp((rawU - 0.7) / 0.3, 0, 1);
          if (rawU < 0.35) {
            const e = applyEasing(p1, "easeInOutCubic");
            pose.headYaw = lerp(0.25, -0.75, e);
            pose.headTilt = lerp(0.05, -0.1, e);
            pose.torsoLean = lerp(0.06, -0.06, e);
            pose.shoulderTwist = lerp(0, -0.45, e);
            pose.gazeX = lerp(0.2, -0.8, e);
            pose.gazeY = lerp(0.1, -0.25, e);
            pose.browRaise = lerp(0, 0.3, e);
          } else if (rawU < 0.7) {
            const e = applyEasing(p2, "easeInOutCubic");
            pose.headYaw = lerp(-0.75, 0.85, e);
            pose.headTilt = lerp(-0.1, -0.14, e);
            pose.torsoLean = lerp(-0.06, 0.04, e);
            pose.shoulderTwist = lerp(-0.45, 0.4, e);
            pose.gazeX = lerp(-0.8, 0.85, e);
            pose.gazeY = lerp(-0.25, -0.35, e);
          } else {
            const e = applyEasing(p3, "easeInOutCubic");
            pose.headYaw = lerp(0.85, 0.35, e);
            pose.headTilt = lerp(-0.14, 0.16, e);
            pose.torsoLean = lerp(0.04, 0.14, e);
            pose.shoulderTwist = lerp(0.4, 0.15, e);
            pose.gazeX = lerp(0.85, 0.65, e);
            pose.gazeY = lerp(-0.35, 0.45, e);
            pose.browRaise = lerp(0.3, 0.1, e);
          }
          // Subtle shifting of hands on desk edge
          pose.rightShoulderAngle = 1.12 - Math.sin(rawU * Math.PI) * 0.15;
        } else {
          pose.headYaw = 0.35;
          pose.headTilt = 0.16;
          pose.torsoLean = 0.14;
        }
      } else if (act.action === "stand_up") {
        // Weight shift forward -> hands push off desk edge -> stand tall beside chair
        const target = POSE_PRESETS.standing();
        target.x = chairX + 26;
        target.y = baseObjects.layout.floorY - 190;
        target.torsoLean = 0.04;
        target.headYaw = 0.25;
        const leanFwd = !finished && rawU < 0.35 ? Math.sin((rawU / 0.35) * Math.PI) * 0.22 : 0;
        pose = blendPoses(pose, target, finished ? 1 : u);
        pose.torsoLean += leanFwd;
        if (!finished && rawU < 0.58) {
          const dLeft = baseObjects.layout.deskLeft;
          pose.rightIK = { x: dLeft + 145, y: deskY - 8, weight: 0.9, bendDir: 1 };
          pose.leftIK = { x: dLeft + 95, y: deskY - 8, weight: 0.85, bendDir: 1 };
        }
      } else if (act.action === "stand") {
        const target = POSE_PRESETS.standing();
        target.x = act.x ?? pose.x;
        target.y = baseObjects.layout.floorY - 190;
        pose = blendPoses(pose, target, finished ? 1 : u);
      } else if (act.action === "walk_to") {
        const fromX = pose.x;
        const toX = act.x ?? baseObjects.layout.centerX + 80;
        pose.x = lerp(fromX, toX, u);
        pose.y = baseObjects.layout.floorY - 190 - Math.abs(Math.sin(rawU * Math.PI * 4)) * 10;
        pose.facing = toX >= fromX ? 1 : -1;
        if (!finished) {
          const walkPhase = rawU * Math.PI * 4;
          pose.leftHipAngle = 1.55 + Math.sin(walkPhase) * 0.45;
          pose.leftKneeAngle = pose.leftHipAngle + Math.max(0, -Math.cos(walkPhase)) * 0.52;
          pose.rightHipAngle = 1.55 - Math.sin(walkPhase) * 0.45;
          pose.rightKneeAngle = pose.rightHipAngle + Math.max(0, Math.cos(walkPhase)) * 0.52;
        }
      } else if (act.action === "jump") {
        const arc = finished ? 0 : Math.sin(rawU * Math.PI);
        pose.y -= arc * 95;
      } else if (act.action === "turn") {
        pose.facing = act.facing ?? -pose.facing;
      } else if (act.action === "grab_object" || act.action === "reach_object") {
        const gripPt = getObjectGripPoint(objects, act.target || "book");
        if (gripPt) {
          if (act.target === "book") {
            const centerBookX = baseObjects.layout.centerX + 20;
            const centerBookY = deskY - 14;
            if (!finished) {
              if (rawU < 0.16) {
                const ant = applyEasing(rawU / 0.16, "easeOutCubic");
                pose.torsoLean = lerp(0.14, 0.05, ant);
                pose.rightIK = { x: gripPt.x - 85, y: gripPt.y - 48, weight: ant, bendDir: 1 };
                pose.rightGrip = "open";
              } else if (rawU < 0.46) {
                // Lean forward so arm comfortably reaches the exact book edge without clamping
                const reachU = applyEasing((rawU - 0.16) / 0.3, "easeOutCubic");
                pose.x = lerp(chairX + 10, chairX + 28, reachU);
                pose.torsoLean = lerp(0.05, 0.32, reachU);
                pose.shoulderTwist = lerp(0, 0.38, reachU);
                pose.rightIK = {
                  x: lerp(gripPt.x - 85, gripPt.x, reachU),
                  y: lerp(gripPt.y - 48, gripPt.y, reachU),
                  weight: 1,
                  bendDir: 1,
                };
                pose.rightGrip = reachU > 0.78 ? "grab" : "open";
                pose.gazeX = lerp(0.55, 0.85, reachU);
                pose.gazeY = lerp(0.35, 0.65, reachU);
              } else {
                // Lift book visibly upward in a smooth arc and set down near desk center
                const moveU = applyEasing((rawU - 0.46) / 0.54, "easeInOutCubic");
                const arcY = Math.sin(moveU * Math.PI) * 92;
                const handX = lerp(gripPt.x, centerBookX - 28, moveU);
                const handY = lerp(gripPt.y, centerBookY - 12, moveU) - arcY;
                pose.x = lerp(chairX + 28, chairX + 16, moveU);
                pose.rightIK = { x: handX, y: handY, weight: 1, bendDir: 1 };
                pose.rightGrip = "grab";
                objects.book.attachedTo = {
                  hand: "right",
                  offsetX: 28,
                  offsetY: 12,
                  fixedRot: -0.1 * Math.sin(moveU * Math.PI),
                  worldOffset: true,
                };
                pose.torsoLean = lerp(0.32, 0.18, moveU);
                pose.headTilt = lerp(0.18, 0.14, moveU);
              }
            } else {
              objects.book.attachedTo = null;
              objects.book.x = centerBookX;
              objects.book.y = deskY - 12;
            }
          } else if (act.target === "pencil") {
            const penX0 = objects.notebook.x - 56;
            const penY0 = objects.notebook.y - 32.4;
            const writeStartHandX = penX0 - 32.1;
            const writeStartHandY = penY0 - 12.9;
            if (!finished) {
              if (rawU < 0.48) {
                const reachU = applyEasing(rawU / 0.48, "easeOutCubic");
                pose.x = lerp(chairX + 10, chairX + 28, reachU);
                pose.torsoLean = lerp(0.16, 0.34, reachU);
                pose.shoulderTwist = lerp(0.1, 0.36, reachU);
                pose.rightIK = {
                  x: lerp(objects.book.x + 15, gripPt.x, reachU),
                  y: lerp(deskY - 38, gripPt.y, reachU),
                  weight: 1,
                  bendDir: 1,
                };
                pose.rightGrip = reachU > 0.78 ? "pinch" : "open";
                pose.gazeX = lerp(0.5, 0.85, reachU);
                pose.gazeY = lerp(0.45, 0.65, reachU);
              } else {
                const liftU = applyEasing((rawU - 0.48) / 0.52, "easeInOutCubic");
                const arcY = Math.sin(liftU * Math.PI) * 76;
                pose.x = lerp(chairX + 28, chairX + 16, liftU);
                pose.torsoLean = lerp(0.34, 0.24, liftU);
                pose.rightIK = {
                  x: lerp(gripPt.x, writeStartHandX, liftU),
                  y: lerp(gripPt.y, writeStartHandY, liftU) - arcY,
                  weight: 1,
                  bendDir: 1,
                };
                pose.rightGrip = "pinch";
                objects.pencil.attachedTo = {
                  hand: "right",
                  offsetX: lerp(16, -10, liftU),
                  offsetY: lerp(8, -12, liftU),
                  fixedRot: lerp(-0.14, 0.72, liftU),
                  worldOffset: true,
                };
              }
            } else {
              objects.pencil.attachedTo = { hand: "right", offsetX: -10, offsetY: -12, fixedRot: 0.72, worldOffset: true };
            }
          }
        }
      } else if (act.action === "open_book") {
        if (!finished) {
          objects.book.coverOpen = applyEasing(rawU, "easeInOutCubic");
          const bx = objects.book.x;
          const by = objects.book.y - 16;
          pose.leftIK = { x: bx - 52, y: by + 4, weight: Math.min(1, Math.sin(rawU * Math.PI) * 1.4), bendDir: 1 };
          pose.rightIK = {
            x: lerp(bx + 54, bx - 48, u),
            y: by - Math.sin(rawU * Math.PI) * 65,
            weight: Math.min(1, Math.sin(rawU * Math.PI) * 1.5),
            bendDir: 1,
          };
          pose.rightGrip = "pinch";
          pose.torsoLean = 0.2;
          pose.headTilt = 0.18;
          pose.gazeX = 0.55;
          pose.gazeY = 0.55;
        } else {
          objects.book.coverOpen = 1;
        }
      } else if (act.action === "turn_page") {
        objects.book.coverOpen = 1;
        const pages = act.pages || 2;
        if (!finished) {
          const cycle = (rawU * pages) % 1;
          objects.book.pageFlip = applyEasing(cycle, "easeInOutQuad");
          const sweepX = lerp(objects.book.x + 56, objects.book.x - 52, objects.book.pageFlip);
          const sweepY = objects.book.y - 20 - Math.sin(cycle * Math.PI) * 58;
          pose.rightIK = { x: sweepX, y: sweepY, weight: 0.96, bendDir: 1 };
          pose.rightGrip = "pinch";
          pose.leftIK = { x: objects.book.x - 58, y: objects.book.y - 8, weight: 0.9, bendDir: 1 };
          pose.headTilt = 0.16 + Math.sin(rawU * Math.PI * 2) * 0.05;
          pose.headYaw = lerp(0.45, 0.25, Math.sin(cycle * Math.PI));
          pose.gazeX = lerp(0.4, 0.72, Math.sin(cycle * Math.PI));
          pose.gazeY = 0.52;
        } else {
          objects.book.pageFlip = 0;
          objects.book.pageCount += pages;
        }
      } else if (act.action === "write_notebook") {
        objects.book.coverOpen = 1;
        if (!finished) {
          // 3 distinct horizontal writing strokes with pixel-exact pencil tip alignment on the active ink tip
          const row = Math.min(2, Math.floor(rawU * 3));
          const rowU = rawU * 3 - row;
          const penX = objects.notebook.x - 56 + 108 * rowU + Math.sin(rowU * Math.PI * 6) * 7;
          const penY = objects.notebook.y - 20 - 12.4 + row * 12.4 + Math.cos(rowU * Math.PI * 6) * 3;
          pose.x = chairX + 16;
          pose.rightIK = { x: penX - 32.1, y: penY - 12.9, weight: 1, bendDir: 1 };
          pose.rightGrip = "pinch";
          pose.leftIK = { x: objects.notebook.x - 76, y: objects.notebook.y - 6, weight: 0.92, bendDir: 1 };
          objects.pencil.attachedTo = { hand: "right", offsetX: -10, offsetY: -12, fixedRot: 0.72, worldOffset: true };
          objects.notebook.inkProgress = u;
          pose.torsoLean = 0.24;
          pose.headTilt = 0.22 + Math.sin(rawU * Math.PI * 8) * 0.03;
          pose.headYaw = lerp(0.18, 0.44, rowU);
          pose.gazeX = 0.48 + (rowU - 0.5) * 0.28;
          pose.gazeY = 0.62;
        } else {
          objects.notebook.inkProgress = 1;
        }
      } else if (act.action === "release_object") {
        if (act.target === "pencil") {
          const restPt = getObjectGripPoint(createDeskSceneObjects({ width, height }), "pencil");
          if (!finished) {
            pose.rightIK = {
              x: lerp(objects.notebook.x - 10, restPt.x, u),
              y: lerp(objects.notebook.y - 18, restPt.y, u) - Math.sin(rawU * Math.PI) * 38,
              weight: 1 - Math.max(0, (rawU - 0.8) / 0.2),
              bendDir: 1,
            };
            objects.pencil.attachedTo =
              rawU < 0.78
                ? { hand: "right", offsetX: lerp(-10, 16, u), offsetY: lerp(-12, 8, u), fixedRot: lerp(0.72, -0.14, u), worldOffset: true }
                : null;
            if (rawU >= 0.78) {
              objects.pencil.x = restPt.x + 16;
              objects.pencil.y = deskY - 2;
            }
          } else {
            objects.pencil.attachedTo = null;
          }
        }
      } else if (act.action === "yawn") {
        if (!finished) {
          const bell = Math.sin(rawU * Math.PI);
          const yawnTarget = POSE_PRESETS.yawning();
          yawnTarget.x = pose.x;
          yawnTarget.y = pose.y;
          pose = blendPoses(pose, yawnTarget, bell);
          pose.mouthShape = bell > 0.2 ? "yawn" : "tired";
        }
      } else if (act.action === "rub_eyes") {
        if (!finished) {
          const bell = Math.min(1, Math.sin(rawU * Math.PI) * 1.6);
          const rubX = pose.x + 34 + Math.sin(rawU * Math.PI * 6) * 8;
          const rubY = pose.y - 210 + Math.cos(rawU * Math.PI * 6) * 6;
          pose.rightIK = { x: rubX, y: rubY, weight: bell, bendDir: -1 };
          pose.rightGrip = "fist";
          pose.blink = Math.max(pose.blink, bell * 0.96);
          pose.browTilt = -0.55 * bell;
          pose.headTilt = -0.12 * bell;
          pose.mouthShape = "tired";
        }
      } else if (act.action === "stretch") {
        if (!finished) {
          const bell = Math.sin(rawU * Math.PI);
          const stretchTarget = POSE_PRESETS.stretching();
          stretchTarget.x = pose.x;
          stretchTarget.y = pose.y;
          pose = blendPoses(pose, stretchTarget, bell);
        }
      } else if (act.action === "look_at") {
        if (act.target === "clock") {
          const lookU = finished ? 1 : u;
          pose.headTilt = lerp(pose.headTilt, -0.26, lookU);
          pose.headYaw = lerp(pose.headYaw, 0.72, lookU);
          pose.torsoLean = lerp(pose.torsoLean, -0.04, lookU);
          pose.gazeX = lerp(pose.gazeX, 0.85, lookU);
          pose.gazeY = lerp(pose.gazeY, -0.68, lookU);
          pose.browRaise = lerp(pose.browRaise, 0.5, lookU);
          pose.mouthShape = "smile";
          objects.clock.pulse = Math.sin(rawU * Math.PI * 4) * 0.5 + 0.5;
        }
      } else if (act.action === "wave") {
        if (!finished) {
          const waveSwing = Math.sin(rawU * Math.PI * 6) * 0.44;
          pose.rightShoulderAngle = -0.85;
          pose.rightElbowAngle = -1.55 + waveSwing;
          pose.rightGrip = "wave";
          pose.mouthShape = "smile";
        }
      } else if (act.action === "point_at") {
        if (!finished) {
          pose.rightShoulderAngle = -0.1;
          pose.rightElbowAngle = 0.05;
          pose.rightGrip = "point";
        }
      } else if (act.action === "clap") {
        if (!finished) {
          const clapCycle = Math.abs(Math.sin(rawU * Math.PI * 6));
          pose.leftIK = { x: pose.x + 70 - clapCycle * 20, y: pose.y - 84, weight: 1, bendDir: 1 };
          pose.rightIK = { x: pose.x + 70 + clapCycle * 20, y: pose.y - 84, weight: 1, bendDir: 1 };
        }
      } else if (act.action === "express") {
        pose.browRaise = act.browRaise ?? 0.35;
        pose.mouthShape = act.expression || "smile";
      }
    }

    if (isActorSpeaking && audioAmp > 0.04) {
      pose.mouthShape = "speak";
      pose.mouthOpen = clamp(audioAmp, 0.1, 1.0);
    } else if (activeLine && activeLine.profile === "narrator" && audioAmp > 0.08) {
      pose.headTilt += Math.sin(t * 3.1) * 0.015;
    }

    const preset = CHARACTER_PRESETS[actors[0]?.preset || "boy"] || CHARACTER_PRESETS.boy;
    const skeleton = solveCharacterSkeleton(preset, pose, t);
    syncAttachedObjects(objects, skeleton);
    const camera = resolveShotCamera(activeShot, { skeleton, objects, layout: baseObjects.layout });

    return {
      t,
      preset,
      pose,
      skeleton,
      objects,
      camera,
      subtitle: activeLine?.shown || "",
      activeProfile: activeLine?.profile || null,
      unsupportedActions,
    };
  }

  return {
    duration,
    fps,
    totalFrames: Math.max(1, Math.round(duration * fps)),
    validActions,
    unsupportedActions,
    evaluateAt,
  };
}
