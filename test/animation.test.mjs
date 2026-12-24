import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";

import { solveTwoBoneIK, sampleTrack } from "../lib/animation/math.mjs";
import { CHARACTER_PRESETS, POSE_PRESETS, solveCharacterSkeleton } from "../lib/animation/rig.mjs";
import { compileSceneTimeline, computeWavLipSyncEnvelope, validateChoreography } from "../lib/animation/timeline.mjs";
import { ROOT } from "../lib/store.mjs";

test("solveTwoBoneIK reaches reachable targets and clamps unreachable ones cleanly", () => {
  const reach = solveTwoBoneIK({ rootX: 0, rootY: 0, targetX: 80, targetY: 40, len1: 68, len2: 64, bendDir: 1 });
  assert.equal(reach.reached, true);
  assert.ok(Math.abs(reach.handX - 80) < 1e-4);
  assert.ok(Math.abs(reach.handY - 40) < 1e-4);

  const far = solveTwoBoneIK({ rootX: 0, rootY: 0, targetX: 400, targetY: 0, len1: 68, len2: 64, bendDir: 1 });
  assert.equal(far.reached, false);
  assert.ok(far.handX <= 132.1);
});

test("sampleTrack interpolates keyframes smoothly", () => {
  const kf = [
    { time: 0, value: 0, ease: "linear" },
    { time: 2, value: 100, ease: "linear" },
  ];
  assert.equal(sampleTrack(kf, -1), 0);
  assert.equal(sampleTrack(kf, 1), 50);
  assert.equal(sampleTrack(kf, 3), 100);
});

test("validateChoreography maps aliases and reports unsupported actions explicitly", () => {
  const { validActions, unsupportedActions } = validateChoreography([
    { start: 0, end: 2, actor: "boy", action: "sit" },
    { start: 2, end: 4, actor: "boy", action: "backflip_on_mars" },
    { start: 4, end: 6, actor: "boy", action: "write", target: "notebook" },
  ]);
  assert.equal(validActions.length, 2);
  assert.equal(validActions[0].action, "sit_at_desk");
  assert.equal(validActions[1].action, "write_notebook");
  assert.equal(unsupportedActions.length, 1);
  assert.equal(unsupportedActions[0].requested, "backflip_on_mars");
});

test("compileSceneTimeline animates character skeleton, object interactions, and lip-sync across frames", () => {
  const timeline = compileSceneTimeline({
    width: 1080,
    height: 1920,
    fps: 30,
    duration: 26,
    dialogueLines: [
      { profile: "narrator", start: 0, end: 6, shown: "Narrator line" },
      { profile: "boy", start: 13, end: 17, shown: "Boy speaks" },
    ],
    lipSyncFrames: Array.from({ length: 26 * 30 }, (_, i) => (i > 390 && i < 510 ? 0.75 : 0.0)),
  });

  const sStart = timeline.evaluateAt(0.5);
  const sLookRight = timeline.evaluateAt(1.5);
  const sOpen = timeline.evaluateAt(7.8);
  const sWrite = timeline.evaluateAt(15.2);
  const sYawn = timeline.evaluateAt(20.0);
  const sRub = timeline.evaluateAt(21.5);
  const sStand = timeline.evaluateAt(24.5);

  // Look around changes headYaw, book opens, notebook gains ink, pencil attaches
  assert.notEqual(Math.sign(sStart.skeleton.head.yaw), Math.sign(sLookRight.skeleton.head.yaw));
  assert.ok(sStart.objects.book.coverOpen < 0.1);
  assert.ok(sOpen.objects.book.coverOpen > 0.7);
  assert.ok(sWrite.objects.notebook.inkProgress > 0.1);
  assert.notEqual(sWrite.objects.pencil.attachedTo, null);

  // Multi-angle camera shots actually change across actions
  assert.equal(sStart.camera.shot, "wide");
  assert.equal(sOpen.camera.shot, "closeup_hands");
  assert.equal(sYawn.camera.shot, "closeup_face");
  assert.equal(sStand.camera.shot, "side_angle");

  // Standing up transitions legs from seated (~0.08 rad) to standing (~1.62 rad)
  assert.ok(sStart.pose.leftHipAngle < 0.3);
  assert.ok(sStand.pose.leftHipAngle > 1.2);

  // Boy's mouth lip-syncs during boy dialogue, yawns during yawn phase, rubs eyes, and gazes up at clock
  assert.equal(sWrite.skeleton.face.mouthShape, "speak");
  assert.ok(sWrite.skeleton.face.mouthOpen > 0.5);
  assert.equal(sYawn.skeleton.face.mouthShape, "yawn");
  assert.equal(sRub.skeleton.face.mouthShape, "tired");
  assert.ok(sStand.skeleton.face.gazeY < -0.2);

  // Hand coordinates actually change significantly across choreography
  assert.ok(Math.hypot(sWrite.skeleton.rightArm.hand.x - sStart.skeleton.rightArm.hand.x, sWrite.skeleton.rightArm.hand.y - sStart.skeleton.rightArm.hand.y) > 20);
});

test("solveCharacterSkeleton computes valid hierarchical joints for standing and sitting presets", () => {
  const sk = solveCharacterSkeleton(CHARACTER_PRESETS.boy, POSE_PRESETS.sitting_desk(), 1.5);
  assert.ok(sk.head.y < sk.neck.y);
  assert.ok(sk.neck.y < sk.hip.y);
  assert.ok(sk.rightArm.hand.x > sk.rightArm.shoulder.x);
});

test("computeWavLipSyncEnvelope reads existing Kokoro sample WAV cleanly when present", (t) => {
  const wav = join(ROOT, "data", "tts-samples", "01-hi-narrator.wav");
  if (!existsSync(wav)) {
    t.skip("Sample WAV not generated");
    return;
  }
  const env = computeWavLipSyncEnvelope(wav, 30);
  assert.equal(env.sampleRate, 24000);
  assert.ok(env.frames.length > 100);
  assert.ok(Math.max(...env.frames) > 0.1);
});
