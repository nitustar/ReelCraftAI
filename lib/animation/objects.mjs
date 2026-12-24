// Interactive 2.5D scene props with articulated sub-parts, grip anchors, and hand attachments.

export function createDeskSceneObjects({ width = 1080, height = 1920 } = {}) {
  const isVertical = height > width;
  const centerX = Math.round(width * 0.5);
  const floorY = isVertical ? 1270 : 855;
  const deskTopY = isVertical ? 985 : 625;
  const deskLeft = centerX - (isVertical ? 210 : 300);
  const deskRight = centerX + (isVertical ? 310 : 370);

  return {
    layout: { width, height, isVertical, centerX, floorY, deskTopY, deskLeft, deskRight },
    chair: {
      x: centerX - 155,
      seatY: deskTopY + 94,
      floorY,
    },
    desk: {
      x: deskLeft,
      y: deskTopY,
      width: deskRight - deskLeft,
      height: 30,
      depth: 52,
      floorY,
    },
    lamp: {
      x: deskRight - 58,
      y: deskTopY - 8,
      headTilt: -0.38,
      glow: 1.0,
    },
    window: {
      x: isVertical ? 145 : 140,
      y: isVertical ? 395 : 140,
      width: isVertical ? 245 : 290,
      height: isVertical ? 225 : 210,
    },
    clock: {
      x: isVertical ? width - 225 : width - 230,
      y: isVertical ? 455 : 220,
      radius: isVertical ? 72 : 64,
      minuteAngle: 0,
      hourAngle: 5.2,
      pulse: 0,
    },
    book: {
      x: centerX + 95,
      y: deskTopY - 12,
      rotation: 0,
      width: 152,
      height: 58,
      coverOpen: 0,
      pageFlip: 0,
      pageCount: 1,
      attachedTo: null,
    },
    notebook: {
      x: centerX - 28,
      y: deskTopY - 10,
      width: 164,
      height: 62,
      open: 1,
      inkProgress: 0,
    },
    pencil: {
      x: centerX + 125,
      y: deskTopY - 2,
      rotation: -0.14,
      length: 112,
      attachedTo: null,
    },
  };
}

/**
 * Resolve world-space grab anchor on a prop so character IK reaches the exact moving point.
 */
export function getObjectGripPoint(objects, objectId) {
  const obj = objects[objectId];
  if (!obj) return null;
  if (objectId === "book") {
    return { x: obj.x - 28, y: obj.y - 12 };
  }
  if (objectId === "pencil") {
    return { x: obj.x - 16, y: obj.y - 8 };
  }
  if (objectId === "notebook") {
    return { x: obj.x + (obj.inkProgress - 0.35) * 64, y: obj.y - 12 };
  }
  if (objectId === "clock") {
    return { x: obj.x, y: obj.y };
  }
  return { x: obj.x, y: obj.y };
}

/**
 * Synchronize attached objects to the character's articulated hand position & wrist angle.
 */
export function syncAttachedObjects(objects, skeleton) {
  for (const propName of ["book", "pencil"]) {
    const prop = objects[propName];
    if (!prop?.attachedTo) continue;
    const arm = prop.attachedTo.hand === "left" ? skeleton.leftArm : skeleton.rightArm;
    if (!arm) continue;
    const rot = prop.attachedTo.fixedRot ?? (arm.wristAngle + (prop.attachedTo.offsetRot ?? 0));
    const ox = prop.attachedTo.offsetX ?? 0;
    const oy = prop.attachedTo.offsetY ?? 0;
    if (prop.attachedTo.worldOffset) {
      prop.x = arm.hand.x + ox;
      prop.y = arm.hand.y + oy;
    } else {
      prop.x = arm.hand.x + Math.cos(rot) * ox - Math.sin(rot) * oy;
      prop.y = arm.hand.y + Math.sin(rot) * ox + Math.cos(rot) * oy;
    }
    prop.rotation = rot;
  }
}
