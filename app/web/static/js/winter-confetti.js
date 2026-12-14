const shapes = ['snowflake', 'diamond', 'star', 'spark'];
const directions = [
  [0, -1], [.866, -.5], [.866, .5], [0, 1], [-.866, .5], [-.866, -.5],
];
let snowflake;
let diamond;
let star;

function snowflakePath() {
  const shape = new Path2D();
  for (const [x, y] of directions) {
    const baseX = x * .52;
    const baseY = y * .52;
    shape.moveTo(0, 0);
    shape.lineTo(x, y);
    shape.moveTo(baseX, baseY);
    shape.lineTo(baseX + x * .22 - y * .24, baseY + y * .22 + x * .24);
    shape.moveTo(baseX, baseY);
    shape.lineTo(baseX + x * .22 + y * .24, baseY + y * .22 - x * .24);
  }
  return shape;
}

export function winterConfettiPart(index, styles) {
  const colors = ['--primary', '--winter-highlight', '--text', '--g2'];
  return {
    winter: shapes[index % shapes.length],
    color: styles.getPropertyValue(colors[index % colors.length]).trim() || '#f0f7f6',
    size: 3.2 + Math.random() * 3,
  };
}

export function paintWinterConfetti(ctx, part, scale) {
  ctx.scale(scale, scale);
  ctx.strokeStyle = ctx.fillStyle = part.color;
  if (part.winter === 'snowflake') {
    snowflake ||= snowflakePath();
    ctx.lineWidth = .15;
    ctx.lineCap = 'round';
    ctx.stroke(snowflake);
  } else if (part.winter === 'diamond') {
    diamond ||= new Path2D('M0 -1 L.57 0 L0 1 L-.57 0 Z');
    ctx.fill(diamond);
  } else if (part.winter === 'star') {
    star ||= new Path2D('M0 -1 L.24 -.24 L1 0 L.24 .24 L0 1 L-.24 .24 L-1 0 L-.24 -.24 Z');
    ctx.fill(star);
  } else {
    ctx.beginPath();
    ctx.arc(0, 0, .53, 0, Math.PI * 2);
    ctx.fill();
  }
}
