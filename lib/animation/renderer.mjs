// True 30 FPS multi-shot 2D cartoon renderer (Playwright Canvas + Devanagari subtitles -> FFmpeg H.264/AAC MP4).
// Uses clean Kokoro speech audio only (no synthetic continuous background drone).

import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { resolveBinary } from "../platform.mjs";
import { synthesizeScript } from "../video/tts.mjs";
import { writeSubtitleFiles } from "../video/subtitles.mjs";
import { buildContactSheet, extractCoverFrame, resolveDimensions, createUniqueOutputBundleDir } from "../video/engine.mjs";
import { runVideoQA } from "../video/qa.mjs";
import { compileSceneTimeline, computeWavLipSyncEnvelope } from "./timeline.mjs";

function buildRendererHtml({ width, height, language = "hi" }) {
  const isVertical = height > width;
  const fontStack =
    language === "hi"
      ? `'Nirmala UI', 'Kohinoor Devanagari', 'Devanagari Sangam MN', 'Mangal', 'Segoe UI', sans-serif`
      : `'Inter', 'Segoe UI', 'SF Pro Display', 'Nirmala UI', sans-serif`;
  const subBottom = isVertical ? Math.round(height * 0.08) : Math.round(height * 0.05);
  const subFont = isVertical ? 42 : 34;

  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: ${width}px;
    height: ${height}px;
    overflow: hidden;
    background: #090d1a;
    font-family: ${fontStack};
  }
  canvas#stage {
    display: block;
    width: ${width}px;
    height: ${height}px;
  }
  #sub-wrap {
    position: absolute;
    left: 0;
    right: 0;
    bottom: ${subBottom}px;
    display: flex;
    justify-content: center;
    padding: 0 42px;
    pointer-events: none;
  }
  #sub-pill {
    max-width: ${isVertical ? "92%" : "80%"};
    background: rgba(9, 13, 26, 0.88);
    border: 2px solid rgba(250, 204, 21, 0.78);
    border-radius: 20px;
    padding: 16px 26px;
    color: #f8fafc;
    font-size: ${subFont}px;
    font-weight: 800;
    line-height: 1.35;
    text-align: center;
    box-shadow: 0 12px 30px rgba(0,0,0,0.65);
    display: none;
  }
</style>
</head>
<body>
<canvas id="stage" width="${width}" height="${height}"></canvas>
<div id="sub-wrap"><div id="sub-pill"></div></div>
<script>
const canvas = document.getElementById("stage");
const ctx = canvas.getContext("2d");
const subPill = document.getElementById("sub-pill");

function drawCapsule(x1, y1, x2, y2, radius, fill, stroke, lineWidth = 4) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len = Math.hypot(dx, dy) || 1;
  const angle = Math.atan2(dy, dx);
  ctx.save();
  ctx.translate(x1, y1);
  ctx.rotate(angle);
  ctx.beginPath();
  ctx.roundRect(-radius * 0.4, -radius, len + radius * 0.8, radius * 2, radius);
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.lineWidth = lineWidth;
  ctx.strokeStyle = stroke;
  ctx.stroke();
  ctx.restore();
}

function drawRoomBackground(st) {
  const { width, height } = st.objects.layout;
  const { window: win, clock, lamp, desk, chair } = st.objects;
  const t = st.t;

  const wallGrad = ctx.createLinearGradient(0, 0, 0, height);
  wallGrad.addColorStop(0, "#10172b");
  wallGrad.addColorStop(0.68, "#18223d");
  wallGrad.addColorStop(1, "#0d1323");
  ctx.fillStyle = wallGrad;
  ctx.fillRect(0, 0, width, height);

  ctx.fillStyle = "rgba(255,255,255,0.02)";
  for (let x = 0; x < width; x += 64) {
    ctx.fillRect(x, 0, 4, desk.floorY);
  }

  ctx.fillStyle = "#1e1b2e";
  ctx.fillRect(0, desk.floorY, width, height - desk.floorY);
  ctx.fillStyle = "#2b2540";
  ctx.fillRect(0, desk.floorY, width, 8);

  // Night Window (gentle stars, subtle compared to character)
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(win.x, win.y, win.width, win.height, 18);
  const skyGrad = ctx.createLinearGradient(win.x, win.y, win.x, win.y + win.height);
  skyGrad.addColorStop(0, "#050b1c");
  skyGrad.addColorStop(1, "#0f1e42");
  ctx.fillStyle = skyGrad;
  ctx.fill();
  ctx.clip();

  const moonX = win.x + win.width * 0.72;
  const moonY = win.y + win.height * 0.28;
  ctx.beginPath();
  ctx.arc(moonX, moonY, 30, 0, Math.PI * 2);
  ctx.fillStyle = "#fef08a";
  ctx.fill();
  ctx.beginPath();
  ctx.arc(moonX + 11, moonY - 5, 26, 0, Math.PI * 2);
  ctx.fillStyle = "#08122b";
  ctx.fill();

  const stars = [[0.2, 0.22], [0.38, 0.18], [0.54, 0.34], [0.24, 0.58], [0.46, 0.7], [0.78, 0.66]];
  stars.forEach(([sx, sy], idx) => {
    const twinkle = 0.6 + 0.3 * Math.sin(t * 1.4 + idx);
    ctx.fillStyle = "rgba(255, 251, 200, " + twinkle.toFixed(2) + ")";
    ctx.beginPath();
    ctx.arc(win.x + win.width * sx, win.y + win.height * sy, 2.5, 0, Math.PI * 2);
    ctx.fill();
  });
  ctx.restore();

  ctx.strokeStyle = "#334155";
  ctx.lineWidth = 10;
  ctx.beginPath();
  ctx.roundRect(win.x, win.y, win.width, win.height, 18);
  ctx.stroke();
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.moveTo(win.x + win.width / 2, win.y);
  ctx.lineTo(win.x + win.width / 2, win.y + win.height);
  ctx.moveTo(win.x, win.y + win.height / 2);
  ctx.lineTo(win.x + win.width, win.y + win.height / 2);
  ctx.stroke();

  // Wall Clock
  ctx.save();
  ctx.translate(clock.x, clock.y);
  if (clock.pulse > 0.05) {
    ctx.beginPath();
    ctx.arc(0, 0, clock.radius + 14 + clock.pulse * 8, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(250, 204, 21, " + (0.22 * clock.pulse).toFixed(2) + ")";
    ctx.fill();
  }
  ctx.beginPath();
  ctx.arc(0, 0, clock.radius, 0, Math.PI * 2);
  ctx.fillStyle = "#f8fafc";
  ctx.fill();
  ctx.lineWidth = 8;
  ctx.strokeStyle = "#475569";
  ctx.stroke();

  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2;
    ctx.beginPath();
    ctx.moveTo(Math.cos(a) * (clock.radius - 14), Math.sin(a) * (clock.radius - 14));
    ctx.lineTo(Math.cos(a) * (clock.radius - 6), Math.sin(a) * (clock.radius - 6));
    ctx.lineWidth = i % 3 === 0 ? 4 : 2;
    ctx.strokeStyle = "#334155";
    ctx.stroke();
  }
  ctx.lineCap = "round";
  ctx.strokeStyle = "#0f172a";
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(Math.cos(clock.hourAngle) * (clock.radius * 0.5), Math.sin(clock.hourAngle) * (clock.radius * 0.5));
  ctx.stroke();
  ctx.lineWidth = 3.5;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(Math.cos(clock.minuteAngle) * (clock.radius * 0.72), Math.sin(clock.minuteAngle) * (clock.radius * 0.72));
  ctx.stroke();
  const secAngle = -Math.PI / 2 + Math.floor(t) * (Math.PI / 30);
  ctx.strokeStyle = "#ef4444";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(Math.cos(secAngle) * (clock.radius * 0.78), Math.sin(secAngle) * (clock.radius * 0.78));
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(0, 0, 5, 0, Math.PI * 2);
  ctx.fillStyle = "#0f172a";
  ctx.fill();
  ctx.restore();

  // Lamp ambient light cone
  const coneGrad = ctx.createRadialGradient(lamp.x - 45, lamp.y - 165, 16, lamp.x - 140, lamp.y + 40, 400);
  coneGrad.addColorStop(0, "rgba(253, 224, 71, 0.30)");
  coneGrad.addColorStop(0.6, "rgba(253, 224, 71, 0.08)");
  coneGrad.addColorStop(1, "rgba(253, 224, 71, 0)");
  ctx.fillStyle = coneGrad;
  ctx.beginPath();
  ctx.moveTo(lamp.x - 36, lamp.y - 165);
  ctx.lineTo(desk.x + 20, desk.y + 10);
  ctx.lineTo(desk.x + desk.width, desk.y + 10);
  ctx.closePath();
  ctx.fill();

  // Chair
  ctx.fillStyle = "#475569";
  ctx.strokeStyle = "#111827";
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.roundRect(chair.x - 52, chair.seatY - 135, 24, 145, 10);
  ctx.fill();
  ctx.stroke();
  ctx.beginPath();
  ctx.roundRect(chair.x - 50, chair.seatY, 102, 18, 8);
  ctx.fill();
  ctx.stroke();
  ctx.fillRect(chair.x - 8, chair.seatY + 18, 16, chair.floorY - (chair.seatY + 18));
}

function drawHand(arm, pal, radius) {
  ctx.save();
  ctx.translate(arm.hand.x, arm.hand.y);
  ctx.rotate(arm.wristAngle);
  ctx.fillStyle = pal.skin;
  ctx.strokeStyle = pal.outline;
  ctx.lineWidth = 3.5;

  ctx.beginPath();
  ctx.ellipse(0, 0, radius * 1.1, radius * 0.86, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  if (arm.grip === "wave" || arm.grip === "open") {
    for (let f = -1; f <= 1; f++) {
      ctx.beginPath();
      ctx.roundRect(radius * 0.65, f * 7.5 - 3, 13, 6.2, 3);
      ctx.fill();
      ctx.stroke();
    }
  } else if (arm.grip === "pinch") {
    // Index finger + thumb pinching pencil/page clearly
    ctx.beginPath();
    ctx.roundRect(radius * 0.45, -radius * 0.72, 15, 6.5, 3);
    ctx.fill();
    ctx.stroke();
    ctx.beginPath();
    ctx.roundRect(radius * 0.55, 0, 14, 6.5, 3);
    ctx.fill();
    ctx.stroke();
  } else if (arm.grip === "point") {
    ctx.beginPath();
    ctx.roundRect(radius * 0.6, -4, 19, 7, 3.5);
    ctx.fill();
    ctx.stroke();
  } else {
    // Curled fingers gripping book
    for (let f = 0; f < 3; f++) {
      ctx.beginPath();
      ctx.roundRect(radius * 0.3, -radius * 0.5 + f * 6.5, 11, 5.5, 2.5);
      ctx.fill();
      ctx.stroke();
    }
  }
  ctx.restore();
}

function drawCharacter(st) {
  const { preset, skeleton } = st;
  const pal = preset.palette;
  const p = preset.proportions;
  const s = skeleton.scale;
  const facing = skeleton.facing;
  const yaw = skeleton.head.yaw || 0;

  // 1. Legs
  for (const leg of [skeleton.rightLeg, skeleton.leftLeg]) {
    drawCapsule(leg.hip.x, leg.hip.y, leg.knee.x, leg.knee.y, 19 * s, pal.pants, pal.outline);
    drawCapsule(leg.knee.x, leg.knee.y, leg.ankle.x, leg.ankle.y, 16 * s, pal.pants, pal.outline);
    ctx.save();
    ctx.translate(leg.ankle.x, leg.ankle.y);
    ctx.fillStyle = pal.shoes;
    ctx.strokeStyle = pal.outline;
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.roundRect(-10 * facing, -6, p.footLen * s * facing, 19 * s, 8);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  // 2. Back arm (leftArm)
  drawCapsule(skeleton.leftArm.shoulder.x, skeleton.leftArm.shoulder.y, skeleton.leftArm.elbow.x, skeleton.leftArm.elbow.y, 14.5 * s, pal.shirt, pal.outline);
  drawCapsule(skeleton.leftArm.elbow.x, skeleton.leftArm.elbow.y, skeleton.leftArm.hand.x, skeleton.leftArm.hand.y, 12.5 * s, pal.skin, pal.outline);
  drawHand(skeleton.leftArm, pal, p.handRadius * s);

  // 3. Torso
  ctx.save();
  ctx.beginPath();
  const topW = (p.torsoWidthTop * s) / 2;
  const botW = (p.torsoWidthBottom * s) / 2;
  ctx.moveTo(skeleton.hip.x - botW, skeleton.hip.y + 8);
  ctx.lineTo(skeleton.shoulderCenter.x - topW, skeleton.shoulderCenter.y - 6);
  ctx.lineTo(skeleton.shoulderCenter.x + topW, skeleton.shoulderCenter.y - 6);
  ctx.lineTo(skeleton.hip.x + botW, skeleton.hip.y + 8);
  ctx.closePath();
  ctx.fillStyle = pal.shirt;
  ctx.fill();
  ctx.lineWidth = 4.5;
  ctx.strokeStyle = pal.outline;
  ctx.stroke();
  ctx.fillStyle = pal.collar;
  ctx.beginPath();
  ctx.ellipse(skeleton.neck.x, skeleton.neck.y + 10, 21 * s, 9 * s, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.restore();

  // 4. Neck & Head with true yaw shift!
  drawCapsule(skeleton.shoulderCenter.x, skeleton.shoulderCenter.y, skeleton.neck.x, skeleton.neck.y - 10, 14 * s, pal.skinShadow, pal.outline, 4);

  ctx.save();
  ctx.translate(skeleton.head.x, skeleton.head.y);
  ctx.rotate(skeleton.head.angle);
  const r = skeleton.head.radius;
  const yawShift = yaw * r * 0.34 * facing;

  // Ears (back ear visible unless profile, front ear visible on strong opposite yaw)
  ctx.beginPath();
  ctx.arc(-r * 0.88 * facing - yawShift * 0.3, 6, 13 * s, 0, Math.PI * 2);
  ctx.fillStyle = pal.skinShadow;
  ctx.fill();
  ctx.lineWidth = 4;
  ctx.strokeStyle = pal.outline;
  ctx.stroke();

  // Head circle
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, Math.PI * 2);
  ctx.fillStyle = pal.skin;
  ctx.fill();
  ctx.lineWidth = 4.5;
  ctx.strokeStyle = pal.outline;
  ctx.stroke();

  // Cheek blush
  ctx.beginPath();
  ctx.ellipse(yawShift + r * 0.14 * facing, r * 0.25, 13 * s, 8 * s, 0, 0, Math.PI * 2);
  ctx.fillStyle = pal.cheek;
  ctx.fill();

  // Hair cap
  ctx.beginPath();
  ctx.arc(0, -r * 0.14, r * 1.03, Math.PI * 0.94, Math.PI * 2.08);
  ctx.quadraticCurveTo(yawShift + r * 0.45 * facing, -r * 0.28, yawShift + r * 0.05 * facing, -r * 0.42);
  ctx.quadraticCurveTo(yawShift - r * 0.4 * facing, -r * 0.18, -r * 0.96 * facing, -r * 0.08);
  ctx.closePath();
  ctx.fillStyle = pal.hair;
  ctx.fill();
  ctx.lineWidth = 4;
  ctx.strokeStyle = pal.outline;
  ctx.stroke();

  // Eyes shifted by headYaw
  const f = st.skeleton.face;
  const eyeConfigs = [
    { x: yawShift - r * 0.24 * facing, y: -r * 0.08, rx: 11.5 * s, ry: 13.5 * s },
    { x: yawShift + r * 0.28 * facing, y: -r * 0.08, rx: 10.5 * s, ry: 12.8 * s },
  ];
  for (const ec of eyeConfigs) {
    const openFactor = Math.max(0.06, 1 - f.blink);
    if (openFactor <= 0.14) {
      ctx.beginPath();
      ctx.moveTo(ec.x - ec.rx, ec.y);
      ctx.quadraticCurveTo(ec.x, ec.y + 5, ec.x + ec.rx, ec.y);
      ctx.lineWidth = 4;
      ctx.strokeStyle = pal.outline;
      ctx.stroke();
    } else {
      ctx.save();
      ctx.beginPath();
      ctx.ellipse(ec.x, ec.y, ec.rx, ec.ry * openFactor, 0, 0, Math.PI * 2);
      ctx.fillStyle = "#ffffff";
      ctx.fill();
      ctx.lineWidth = 3;
      ctx.strokeStyle = pal.outline;
      ctx.stroke();
      ctx.clip();

      const px = ec.x + f.gazeX * 5.2 * s;
      const py = ec.y + f.gazeY * 5.2 * s;
      ctx.beginPath();
      ctx.arc(px, py, 5.4 * s, 0, Math.PI * 2);
      ctx.fillStyle = "#0f172a";
      ctx.fill();
      ctx.beginPath();
      ctx.arc(px - 1.8 * s, py - 2 * s, 1.9 * s, 0, Math.PI * 2);
      ctx.fillStyle = "#ffffff";
      ctx.fill();
      ctx.restore();
    }

    const browY = ec.y - ec.ry - 9 * s - f.browRaise * 7 * s;
    ctx.beginPath();
    ctx.moveTo(ec.x - ec.rx, browY + f.browTilt * 4.5);
    ctx.quadraticCurveTo(ec.x, browY - 4.5, ec.x + ec.rx, browY - f.browTilt * 4.5);
    ctx.lineWidth = 4.4;
    ctx.lineCap = "round";
    ctx.strokeStyle = pal.hair;
    ctx.stroke();
  }

  // Nose shifted by yaw
  ctx.beginPath();
  ctx.moveTo(yawShift + r * 0.06 * facing, r * 0.04);
  ctx.quadraticCurveTo(yawShift + r * 0.24 * facing, r * 0.14, yawShift + r * 0.04 * facing, r * 0.21);
  ctx.lineWidth = 3.2;
  ctx.strokeStyle = pal.skinShadow;
  ctx.stroke();

  // Mouth (expression + Kokoro lip-sync!)
  const mx = yawShift + r * 0.04 * facing;
  const my = r * 0.44;
  if (f.mouthShape === "yawn" || (f.mouthShape === "speak" && f.mouthOpen > 0.15)) {
    const mw = f.mouthShape === "yawn" ? 16 * s : (9 + f.mouthOpen * 8) * s;
    const mh = f.mouthShape === "yawn" ? (7 + f.mouthOpen * 17) * s : (3 + f.mouthOpen * 12) * s;
    ctx.beginPath();
    ctx.ellipse(mx, my, mw, mh, 0, 0, Math.PI * 2);
    ctx.fillStyle = "#7f1d1d";
    ctx.fill();
    ctx.lineWidth = 3.4;
    ctx.strokeStyle = pal.outline;
    ctx.stroke();
    ctx.beginPath();
    ctx.ellipse(mx, my + mh * 0.45, mw * 0.65, mh * 0.35, 0, 0, Math.PI * 2);
    ctx.fillStyle = "#fb7185";
    ctx.fill();
  } else if (f.mouthShape === "tired") {
    ctx.beginPath();
    ctx.moveTo(mx - 11 * s, my + 2);
    ctx.quadraticCurveTo(mx, my - 5, mx + 11 * s, my + 2);
    ctx.lineWidth = 3.6;
    ctx.strokeStyle = pal.outline;
    ctx.stroke();
  } else {
    ctx.beginPath();
    ctx.moveTo(mx - 13 * s, my - 2);
    ctx.quadraticCurveTo(mx, my + 9 * s, mx + 15 * s, my - 3);
    ctx.lineWidth = 3.8;
    ctx.lineCap = "round";
    ctx.strokeStyle = pal.outline;
    ctx.stroke();
  }

  ctx.restore();
}

function drawDeskAndProps(st) {
  const { desk, lamp, book, notebook, pencil } = st.objects;

  // Desk legs
  ctx.fillStyle = "#5c3a21";
  ctx.strokeStyle = "#111827";
  ctx.lineWidth = 4;
  ctx.fillRect(desk.x + 28, desk.y + desk.height, 26, desk.floorY - (desk.y + desk.height));
  ctx.strokeRect(desk.x + 28, desk.y + desk.height, 26, desk.floorY - (desk.y + desk.height));
  ctx.fillRect(desk.x + desk.width - 54, desk.y + desk.height, 26, desk.floorY - (desk.y + desk.height));
  ctx.strokeRect(desk.x + desk.width - 54, desk.y + desk.height, 26, desk.floorY - (desk.y + desk.height));

  // 2.5D top surface of desk so objects have perspective depth!
  ctx.beginPath();
  ctx.moveTo(desk.x + 24, desk.y - desk.depth);
  ctx.lineTo(desk.x + desk.width - 10, desk.y - desk.depth);
  ctx.lineTo(desk.x + desk.width, desk.y);
  ctx.lineTo(desk.x, desk.y);
  ctx.closePath();
  ctx.fillStyle = "#9c6838";
  ctx.fill();
  ctx.stroke();

  // Desk front lip
  ctx.beginPath();
  ctx.roundRect(desk.x, desk.y, desk.width, desk.height, 6);
  ctx.fillStyle = "#7c4f24";
  ctx.fill();
  ctx.stroke();

  // Desk Lamp
  ctx.save();
  ctx.strokeStyle = "#111827";
  ctx.lineWidth = 4;
  ctx.fillStyle = "#334155";
  ctx.beginPath();
  ctx.roundRect(lamp.x - 32, lamp.y - 16, 64, 14, 6);
  ctx.fill();
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(lamp.x, lamp.y - 16);
  ctx.lineTo(lamp.x + 18, lamp.y - 110);
  ctx.lineTo(lamp.x - 30, lamp.y - 165);
  ctx.lineWidth = 8;
  ctx.strokeStyle = "#475569";
  ctx.stroke();
  ctx.translate(lamp.x - 34, lamp.y - 167);
  ctx.rotate(lamp.headTilt);
  ctx.beginPath();
  ctx.moveTo(-24, -14);
  ctx.lineTo(24, -14);
  ctx.lineTo(36, 16);
  ctx.lineTo(-36, 16);
  ctx.closePath();
  ctx.fillStyle = "#f59e0b";
  ctx.fill();
  ctx.lineWidth = 4;
  ctx.strokeStyle = "#111827";
  ctx.stroke();
  ctx.restore();

  // 2.5D Spiral Notebook with visible progressive blue ink lines!
  ctx.save();
  ctx.translate(notebook.x, notebook.y - 20);
  const nw = notebook.width;
  const nh = notebook.height;
  ctx.fillStyle = "#f8fafc";
  ctx.strokeStyle = "#111827";
  ctx.lineWidth = 3.5;
  ctx.beginPath();
  ctx.moveTo(-nw * 0.44, -nh * 0.45);
  ctx.lineTo(nw * 0.52, -nh * 0.45);
  ctx.lineTo(nw * 0.44, nh * 0.45);
  ctx.lineTo(-nw * 0.52, nh * 0.45);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  // Spiral rings on left edge
  for (let s = 0; s < 5; s++) {
    const sy = -nh * 0.34 + s * (nh * 0.17);
    ctx.beginPath();
    ctx.arc(-nw * 0.48 + s * 1.5, sy, 4, 0, Math.PI * 2);
    ctx.fillStyle = "#64748b";
    ctx.fill();
  }

  // Ruled lines & thick visible ink strokes
  for (let row = 0; row < 3; row++) {
    const ry = -nh * 0.2 + row * (nh * 0.2);
    ctx.strokeStyle = "#cbd5e1";
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.moveTo(-nw * 0.34, ry);
    ctx.lineTo(nw * 0.36, ry);
    ctx.stroke();

    const lineStart = row / 3;
    const lineSpan = Math.max(0, Math.min(1, (notebook.inkProgress - lineStart) * 3));
    if (lineSpan > 0.02) {
      ctx.strokeStyle = "#1d4ed8";
      ctx.lineWidth = 3.5;
      ctx.lineCap = "round";
      ctx.beginPath();
      const x0 = -nw * 0.34;
      const x1 = x0 + nw * 0.66 * lineSpan;
      ctx.moveTo(x0, ry);
      for (let x = x0 + 8; x <= x1; x += 8) {
        ctx.lineTo(x, ry + Math.sin(x * 0.5 + row) * 3);
      }
      ctx.stroke();
    }
  }
  ctx.restore();

  if (!book.attachedTo) drawBookProp(book);
  if (!pencil.attachedTo) drawPencilProp(pencil);
}

function drawBookProp(book) {
  ctx.save();
  ctx.translate(book.x, book.y - 18);
  ctx.rotate(book.rotation || 0);
  ctx.strokeStyle = "#111827";
  ctx.lineWidth = 3.5;
  const bw = book.width;
  const bh = book.height;

  if (book.coverOpen <= 0.1) {
    // 2.5D closed red hardcover book with gold badge & page block edge
    ctx.fillStyle = "#f8fafc";
    ctx.beginPath();
    ctx.roundRect(-bw * 0.45, -bh * 0.28, bw * 0.9, bh * 0.62, 5);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = "#dc2626";
    ctx.beginPath();
    ctx.moveTo(-bw * 0.42, -bh * 0.48);
    ctx.lineTo(bw * 0.5, -bh * 0.48);
    ctx.lineTo(bw * 0.44, bh * 0.14);
    ctx.lineTo(-bw * 0.48, bh * 0.14);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = "#facc15";
    ctx.beginPath();
    ctx.roundRect(-18, -bh * 0.28, 38, 12, 3);
    ctx.fill();
  } else {
    // Open 2.5D book spread + curved flipping page!
    const spread = 0.6 + 0.4 * book.coverOpen;
    const halfW = bw * 0.56 * spread;

    ctx.fillStyle = "#dc2626";
    ctx.beginPath();
    ctx.roundRect(-halfW - 8, -bh * 0.52, (halfW + 8) * 2, bh * 0.92, 6);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = "#fffbeb";
    ctx.beginPath();
    ctx.roundRect(-halfW, -bh * 0.44, halfW * 2, bh * 0.76, 4);
    ctx.fill();
    ctx.stroke();

    // Spine crease
    ctx.beginPath();
    ctx.moveTo(0, -bh * 0.44);
    ctx.lineTo(0, bh * 0.32);
    ctx.lineWidth = 2.5;
    ctx.stroke();

    // Printed text lines on both open pages
    ctx.strokeStyle = "#94a3b8";
    ctx.lineWidth = 2;
    for (let p = -1; p <= 1; p += 2) {
      for (let r = 0; r < 3; r++) {
        const lx = p < 0 ? -halfW + 12 : 12;
        const ly = -bh * 0.25 + r * 12;
        ctx.beginPath();
        ctx.moveTo(lx, ly);
        ctx.lineTo(lx + halfW - 24, ly);
        ctx.stroke();
      }
    }

    // Actual filled curved flipping page!
    if (book.pageFlip > 0.02 && book.pageFlip < 0.98) {
      const tipX = (1 - 2 * book.pageFlip) * halfW;
      const liftY = Math.sin(book.pageFlip * Math.PI) * 52;
      ctx.fillStyle = "#fef3c7";
      ctx.strokeStyle = "#111827";
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.moveTo(0, -bh * 0.42);
      ctx.quadraticCurveTo(tipX * 0.5, -bh * 0.52 - liftY, tipX, -bh * 0.42 - liftY * 0.65);
      ctx.lineTo(tipX, bh * 0.3 - liftY * 0.45);
      ctx.quadraticCurveTo(tipX * 0.5, bh * 0.22 - liftY * 0.6, 0, bh * 0.32);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }
  }
  ctx.restore();
}

function drawPencilProp(pencil) {
  ctx.save();
  ctx.translate(pencil.x, pencil.y - 12);
  ctx.rotate(pencil.rotation || 0);
  const len = pencil.length;
  ctx.fillStyle = "#facc15";
  ctx.strokeStyle = "#111827";
  ctx.lineWidth = 3.2;
  ctx.beginPath();
  ctx.roundRect(-len * 0.5, -6, len * 0.78, 12, 2);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = "#fb7185";
  ctx.beginPath();
  ctx.roundRect(-len * 0.64, -6, len * 0.14, 12, 3);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = "#fde68a";
  ctx.beginPath();
  ctx.moveTo(len * 0.28, -6);
  ctx.lineTo(len * 0.5, 0);
  ctx.lineTo(len * 0.28, 6);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = "#0f172a";
  ctx.beginPath();
  ctx.moveTo(len * 0.42, -2.5);
  ctx.lineTo(len * 0.5, 0);
  ctx.lineTo(len * 0.42, 2.5);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function drawFrontArmAndHeldProps(st) {
  const { preset, skeleton, objects } = st;
  const pal = preset.palette;
  const p = preset.proportions;
  const s = skeleton.scale;

  drawCapsule(skeleton.rightArm.shoulder.x, skeleton.rightArm.shoulder.y, skeleton.rightArm.elbow.x, skeleton.rightArm.elbow.y, 14.5 * s, pal.shirt, pal.outline);
  drawCapsule(skeleton.rightArm.elbow.x, skeleton.rightArm.elbow.y, skeleton.rightArm.hand.x, skeleton.rightArm.hand.y, 12.5 * s, pal.skin, pal.outline);

  if (objects.book.attachedTo) drawBookProp(objects.book);
  if (objects.pencil.attachedTo) drawPencilProp(objects.pencil);

  drawHand(skeleton.rightArm, pal, p.handRadius * s);
}

window.renderCartoonFrame = function(st) {
  const { width, height } = st.objects.layout;
  ctx.clearRect(0, 0, width, height);
  ctx.save();
  const cam = st.camera || { focusX: width / 2, focusY: height / 2, zoom: 1 };
  const z = cam.zoom || 1;
  ctx.translate(width / 2, height * 0.48);
  ctx.scale(z, z);
  ctx.translate(-cam.focusX, -cam.focusY);

  drawRoomBackground(st);
  drawCharacter(st);
  drawDeskAndProps(st);
  drawFrontArmAndHeldProps(st);
  ctx.restore();

  if (st.subtitle) {
    subPill.textContent = st.subtitle;
    subPill.style.display = "block";
  } else {
    subPill.style.display = "none";
  }
};
</script>
</body>
</html>`;
}

async function encodeFramesToMp4({ page, timeline, audioWav, outMp4, fps }) {
  const ffmpegBin = resolveBinary("ffmpeg");
  const args = [
    "-y",
    "-f",
    "image2pipe",
    "-vcodec",
    "mjpeg",
    "-framerate",
    String(fps),
    "-i",
    "-",
    "-i",
    audioWav,
    "-c:v",
    "libx264",
    "-preset",
    "veryfast",
    "-pix_fmt",
    "yuv420p",
    "-r",
    String(fps),
    "-c:a",
    "aac",
    "-b:a",
    "192k",
    "-movflags",
    "+faststart",
    "-shortest",
    outMp4,
  ];

  const proc = spawn(ffmpegBin, args, { stdio: ["pipe", "ignore", "pipe"] });
  let stderr = "";
  proc.stderr.on("data", (d) => {
    if (stderr.length < 4000) stderr += d.toString("utf8");
  });

  const closedPromise = once(proc, "close");

  try {
    for (let f = 0; f < timeline.totalFrames; f++) {
      const t = f / fps;
      const state = timeline.evaluateAt(t);
      await page.evaluate((st) => window.renderCartoonFrame(st), state);
      const jpg = await page.screenshot({ type: "jpeg", quality: 90 });
      if (!proc.stdin.write(jpg)) {
        await once(proc.stdin, "drain");
      }
    }
  } finally {
    proc.stdin.end();
  }

  const [code] = await closedPromise;
  if (code !== 0) {
    throw new Error(`FFmpeg pipe encoding exited with code ${code}: ${stderr}`);
  }
}

function normalizeSpeechAudio(narrationWav, outWav) {
  // Pure clean speech track without continuous background drone/buzzing
  execFileSync(
    resolveBinary("ffmpeg"),
    ["-y", "-i", narrationWav, "-af", "loudnorm=I=-16:TP=-1.5:LRA=11", "-ar", "48000", "-ac", "2", "-c:a", "pcm_s16le", outWav],
    { stdio: "ignore" }
  );
  return outWav;
}

/**
 * Render an animated 2D cartoon episode with Kokoro speech, multi-angle shots, lip-sync, and QA.
 */
export async function renderAnimatedCartoonEpisode({
  episode = "cartoon-v2",
  slug = "boy-study",
  title = "रात की पढ़ाई",
  dialogueLines,
  actions,
  actors = [{ id: "boy", preset: "boy" }],
  outRoot,
  workRoot,
  language = "hi",
  aspect = "9:16",
  fps = 30,
  ttsProvider = "auto",
} = {}) {
  const startWall = performance.now();
  const { width, height } = resolveDimensions(aspect);
  const outputDir = createUniqueOutputBundleDir(outRoot, `${episode}-${slug}`);

  mkdirSync(workRoot, { recursive: true });
  const tempWork = mkdtempSync(join(workRoot, `${episode}-`));

  try {
    const tts = await synthesizeScript(dialogueLines, tempWork, {
      language,
      provider: ttsProvider,
    });
    const timingFile = join(outputDir, "timing.json");
    writeFileSync(
      timingFile,
      JSON.stringify({ episode, slug, title, language, aspect, fps, totalDuration: tts.totalDuration, lines: tts.lines }, null, 2),
      "utf8"
    );

    const { srtPath, vttPath } = writeSubtitleFiles(tts.lines, outputDir, `${episode}-${slug}`);
    const cleanSpeechWav = normalizeSpeechAudio(tts.narrationWav, join(tempWork, "speech-clean.wav"));

    const lipSync = computeWavLipSyncEnvelope(tts.narrationWav, fps);
    const timeline = compileSceneTimeline({
      width,
      height,
      fps,
      duration: tts.totalDuration,
      actors,
      actions,
      dialogueLines: tts.lines,
      lipSyncFrames: lipSync.frames,
    });

    const videoFile = join(outputDir, `${episode}-${slug}.mp4`);
    const { chromium } = await import("playwright");
    let browser;
    try {
      browser = await chromium.launch({ channel: "chrome", headless: true });
    } catch {
      browser = await chromium.launch({ headless: true });
    }
    try {
      const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1 });
      const page = await context.newPage();
      await page.setContent(buildRendererHtml({ width, height, language }), { waitUntil: "load" });
      await encodeFramesToMp4({ page, timeline, audioWav: cleanSpeechWav, outMp4: videoFile, fps });
    } finally {
      await browser.close().catch(() => {});
    }

    const sheetFile = join(outputDir, `${episode}-contact-sheet.jpg`);
    buildContactSheet(videoFile, sheetFile, { cols: 4, rows: 4 });

    const coverFile = join(outputDir, `${episode}-cover.jpg`);
    extractCoverFrame(videoFile, coverFile, Math.min(tts.totalDuration * 0.56, tts.totalDuration - 0.5));

    const qa = await runVideoQA({
      videoFile,
      sheetFile,
      expectedWidth: width,
      expectedHeight: height,
      expectedDuration: tts.totalDuration,
      useLLM: false,
    });

    const qaFile = join(outputDir, "qa-report.json");
    writeFileSync(
      qaFile,
      JSON.stringify(
        {
          episode,
          title,
          fps,
          totalFrames: timeline.totalFrames,
          ttsProvider: tts.provider,
          ttsDevice: tts.device,
          ambientAudioEnabled: false,
          unsupportedActions: timeline.unsupportedActions,
          renderSeconds: +((performance.now() - startWall) / 1000).toFixed(2),
          ...qa,
        },
        null,
        2
      ),
      "utf8"
    );

    const deliverables = [videoFile, coverFile, sheetFile, srtPath, vttPath, timingFile, qaFile];
    if (deliverables.every((f) => existsSync(f))) {
      rmSync(tempWork, { recursive: true, force: true });
    }

    return {
      episode,
      outputDir,
      videoFile,
      coverFile,
      sheetFile,
      srtPath,
      vttPath,
      timingFile,
      qaFile,
      qa,
      tts,
      fps,
      totalFrames: timeline.totalFrames,
      duration: tts.totalDuration,
      renderSeconds: +((performance.now() - startWall) / 1000).toFixed(2),
      unsupportedActions: timeline.unsupportedActions,
    };
  } catch (err) {
    throw err;
  }
}
