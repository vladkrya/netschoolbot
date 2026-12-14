import { vacationRangeCaption } from './winter-vacation.js';

export function scheduleImageColors(root = document.documentElement, print = false) {
  const styles = getComputedStyle(root);
  const css = (name, fallback) => styles.getPropertyValue(name).trim() || fallback;
  const winter = root.dataset.holiday === 'winter';
  if (!winter || print) {
    return {
      background: '#f3f4f8',
      card: '#ffffff',
      ink: '#14171f',
      muted: '#6c7280',
      number: '#9aa0ab',
      accent: winter ? css('--winter-head', '#286653') : css('--primary', '#3b6fc4'),
      edge: '#dfe2e8',
    };
  }
  return {
    winter: true,
    background: css('--bg', '#091920'),
    card: css('--card', '#102930'),
    raised: css('--card-2', '#17363e'),
    ink: css('--text', '#f0f7f6'),
    muted: css('--text2', '#adc9ca'),
    number: css('--winter-highlight', '#9cdbcb'),
    accent: css('--primary', '#ffd88f'),
    edge: css('--border', '#34535a'),
    glow: css('--winter-glow', '#23474e'),
  };
}

export function paintWinterScheduleArt(ctx, width, height, colors) {
  ctx.save();
  const header = ctx.createLinearGradient(0, 0, width, 204);
  header.addColorStop(0, colors.background);
  header.addColorStop(1, colors.glow);
  ctx.fillStyle = header;
  ctx.fillRect(0, 0, width, 170);
  ctx.fillStyle = colors.edge;
  ctx.fillRect(56, 168, width - 112, 2);

  snowflake(ctx, width - 115, 87, 46, colors.accent, .92);
  snowflake(ctx, width - 220, 59, 19, colors.number, .78);
  snowflake(ctx, width - 272, 119, 15, colors.ink, .58);

  ctx.globalAlpha = .62;
  ctx.fillStyle = colors.ink;
  const stars = [
    [.70, 63, 1.8], [.74, 29, 2.4], [.79, 94, 2],
    [.83, 130, 2.2], [.93, 141, 1.7], [.96, 45, 2],
  ];
  for (const [x, y, radius] of stars) {
    ctx.beginPath();
    ctx.arc(x * width, y, radius, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.globalAlpha = .52;
  ctx.fillStyle = colors.glow;
  ctx.beginPath();
  ctx.moveTo(0, height - 31);
  ctx.bezierCurveTo(width * .18, height - 48, width * .38, height - 9, width * .56, height - 23);
  ctx.bezierCurveTo(width * .78, height - 39, width * .87, height - 10, width, height - 31);
  ctx.lineTo(width, height);
  ctx.lineTo(0, height);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function snowflake(ctx, x, y, radius, ink, alpha) {
  ctx.globalAlpha = alpha;
  ctx.strokeStyle = ink;
  ctx.lineWidth = Math.max(1.6, radius * .055);
  ctx.lineCap = 'round';
  ctx.beginPath();
  for (let index = 0; index < 6; index += 1) {
    const angle = index * Math.PI / 3 - Math.PI / 2;
    const dx = Math.cos(angle);
    const dy = Math.sin(angle);
    const jointX = x + dx * radius * .57;
    const jointY = y + dy * radius * .57;
    const tipX = jointX + dx * radius * .22;
    const tipY = jointY + dy * radius * .22;
    ctx.moveTo(x, y);
    ctx.lineTo(x + dx * radius, y + dy * radius);
    ctx.moveTo(jointX, jointY);
    ctx.lineTo(tipX - dy * radius * .21, tipY + dx * radius * .21);
    ctx.moveTo(jointX, jointY);
    ctx.lineTo(tipX + dy * radius * .21, tipY - dx * radius * .21);
  }
  ctx.stroke();
}

export function paintWinterVacationScheduleBanner(ctx, width, colors, vacation) {
  const x = 56;
  const y = 184;
  ctx.save();
  ctx.fillStyle = colors.raised || colors.card;
  ctx.strokeStyle = colors.edge;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.roundRect(x, y, width - x * 2, 58, 16);
  ctx.fill();
  ctx.stroke();
  ctx.font = '700 25px system-ui, sans-serif';
  ctx.fillStyle = colors.accent;
  ctx.fillText(vacation.exact ? 'Зимние каникулы' : 'Зимние каникулы · даты примерные', x + 22, y + 37);
  ctx.textAlign = 'right';
  ctx.font = '400 24px system-ui, sans-serif';
  ctx.fillStyle = colors.muted;
  ctx.fillText(vacationRangeCaption(vacation), width - x - 22, y + 37);
  ctx.restore();
}

export function paintWinterVacationDay(ctx, x, baseline, colors, kind) {
  const exact = kind === 'exact';
  ctx.save();
  ctx.fillStyle = exact && colors.winter ? colors.number : colors.muted;
  ctx.font = `${exact ? 700 : 400} 28px system-ui, sans-serif`;
  ctx.fillText(exact ? 'Зимние каникулы' : 'Уроков нет', x, baseline);
  if (!exact) {
    ctx.font = '400 22px system-ui, sans-serif';
    ctx.fillText('Примерные даты каникул', x, baseline + 30);
  } else if (colors.winter) {
    snowflake(ctx, x + 408, baseline - 10, 9, colors.number, 1);
  }
  ctx.restore();
}
