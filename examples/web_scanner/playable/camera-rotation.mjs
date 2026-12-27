// Turns the camera picture in quarter turns (clockwise), before it is scanned.

export function cleanRotation(value) {
  const degrees = Number(value);
  return [90, 180, 270].includes(degrees) ? degrees : 0;
}

export const nextRotation = (degrees) => (cleanRotation(degrees) + 90) % 360;
export const isSideways = (degrees) => cleanRotation(degrees) % 180 !== 0;

export function rotatedSize(width, height, degrees) {
  return isSideways(degrees) ? { width: height, height: width } : { width, height };
}

// Fills a target canvas of rotatedSize() proportions with the turned source.
export function drawRotated(ctx, source, sourceWidth, sourceHeight, degrees) {
  const { width, height } = ctx.canvas;
  const turned = rotatedSize(width, height, degrees);
  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.rotate((cleanRotation(degrees) * Math.PI) / 180);
  ctx.drawImage(
    source, 0, 0, sourceWidth, sourceHeight,
    -turned.width / 2, -turned.height / 2, turned.width, turned.height,
  );
  ctx.restore();
}

// A point (0-1) on the turned picture, back on the camera's own picture.
export function toCameraPoint(x, y, degrees) {
  switch (cleanRotation(degrees)) {
    case 90: return { x: y, y: 1 - x };
    case 180: return { x: 1 - x, y: 1 - y };
    case 270: return { x: 1 - y, y: x };
    default: return { x, y };
  }
}

// Cropping a sideways picture to fill a wide box would hide most of it.
export function previewScale(boxWidth, boxHeight, width, height, degrees) {
  const fit = isSideways(degrees) ? Math.min : Math.max;
  return fit(boxWidth / width, boxHeight / height);
}
