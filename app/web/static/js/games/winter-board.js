export function winterBoardKey() {
  const root = document.documentElement;
  return root.dataset.holiday === 'winter' ? root.dataset.winterPalette || 'spruce' : '';
}

export function paintSnakeBoard(ctx, count, cell, winter) {
  let colors = ['#aad751', '#a2d149'];
  let frost;
  if (winter) {
    const styles = getComputedStyle(document.documentElement);
    const css = (name, fallback) => styles.getPropertyValue(name).trim() || fallback;
    colors = [css('--winter-snake-board-a', '#142f38'), css('--winter-snake-board-b', '#1b3d43')];
    frost = css('--winter-snake-frost', '#a9ddd3');
  }
  for (let y = 0; y < count; y += 1) {
    for (let x = 0; x < count; x += 1) {
      ctx.fillStyle = colors[(x + y) % 2];
      ctx.fillRect(x * cell, y * cell, cell + .5, cell + .5);
    }
  }
  if (!frost) return;

  // Sparse, low-contrast ice crystals stay behind the game pieces.
  ctx.save();
  ctx.strokeStyle = frost;
  ctx.globalAlpha = .15;
  ctx.lineWidth = Math.max(.6, cell * .045);
  ctx.lineCap = 'round';
  for (let y = 1; y < count; y += 4) {
    for (let x = (y % 3) + 1; x < count; x += 5) {
      const px = (x + .5) * cell;
      const py = (y + .5) * cell;
      const radius = cell * .15;
      ctx.beginPath();
      for (let branch = 0; branch < 3; branch += 1) {
        const angle = branch * Math.PI / 3;
        const dx = Math.cos(angle) * radius;
        const dy = Math.sin(angle) * radius;
        ctx.moveTo(px - dx, py - dy);
        ctx.lineTo(px + dx, py + dy);
      }
      ctx.stroke();
    }
  }
  ctx.restore();
}
