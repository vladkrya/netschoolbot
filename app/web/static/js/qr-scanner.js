// Сканер QR-кода через камеру устройства для веб-приложения (PWA / браузер).
'use strict';

import { banner, esc, stillMotion } from './core.js';
import { closeSheet, openSheet } from './sheet.js';
import { animateQrRead } from './qr-scan-motion.js';
import jsQR from './vendor/jsQR.js';

export function openWebQrScanner(onSuccess, onRead, onCameraError) {
  let stream = null;
  let scanTimer;
  let active = true;
  let reading = false;
  let cancelAnimation;
  let animationTimer;

  const html = `
    <div class="qr-scanner-modal">
      <div class="qr-viewfinder">
        <video id="qrVideo" playsinline autoplay muted></video>
        <div class="qr-target-box"></div>
      </div>
      <p class="muted small" role="status" style="text-align:center; margin-top:10px;">
        Наведите камеру на QR-код для входа
      </p>
      <input type="file" id="qrFileInput" accept="image/*" hidden>
      <div style="display:flex; justify-content:center; gap:10px; margin-top:12px;">
        <button class="btn outline" id="qrPickFile" type="button">Загрузить фото QR</button>
        <button class="btn" id="qrCancelBtn" type="button">Отмена</button>
      </div>
    </div>
  `;

  const stopCamera = () => {
    clearTimeout(scanTimer);
    stream?.getTracks().forEach((track) => track.stop());
    stream = null;
  };
  const sheet = openSheet('Сканирование QR-кода', html, { onClose: () => {
    active = false;
    clearTimeout(animationTimer);
    cancelAnimation?.();
    stopCamera();
  } });

  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d', { willReadFrequently: true });
  const decode = (source, width, height, maxSide, cropSize) => {
    const cropWidth = cropSize ?? width;
    const cropHeight = cropSize ?? height;
    const left = Math.floor((width - cropWidth) / 2);
    const top = Math.floor((height - cropHeight) / 2);
    const scale = Math.min(1, maxSide / Math.max(cropWidth, cropHeight));
    const w = Math.max(1, Math.round(cropWidth * scale));
    const h = Math.max(1, Math.round(cropHeight * scale));
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;
    context.drawImage(source, left, top, cropWidth, cropHeight, 0, 0, w, h);
    const pixels = context.getImageData(0, 0, w, h);
    const match = jsQR(pixels.data, w, h, { inversionAttempts: 'dontInvert' });
    if (match) match.cameraFrame = { width, height, left, top, cropWidth, cropHeight };
    return match;
  };

  const handleMatch = (match, fromCamera = false) => {
    if (!active || reading || !match?.data) return false;
    reading = true;
    const text = match.data;
    let code = text;
    try { code = new URL(text).searchParams.get('qr') || text; } catch { /* код без URL */ }
    const requestedAt = performance.now();
    const info = onRead?.(code);
    const complete = () => {
      if (!active) return;
      closeSheet();
      onSuccess(code, info);
    };
    if (stillMotion()) {
      complete();
    } else {
      fileInput.disabled = true;
      sheet.querySelector('#qrPickFile').disabled = true;
      const finder = sheet.querySelector('.qr-viewfinder');
      const status = sheet.querySelector('[role=status]');
      status.textContent = 'QR-код считан';
      const start = () => {
        animationTimer = undefined;
        if (!active) return;
        stopCamera();
        cancelAnimation = animateQrRead(finder, canvas, match, fromCamera, complete);
      };
      if (info) {
        const fallback = setTimeout(start, 4200);
        animationTimer = fallback;
        info.then((response) => {
          if (!active || animationTimer !== fallback) return;
          clearTimeout(fallback);
          const data = response?.data;
          const transit = Math.max(0, performance.now() - requestedAt - (data?.sync_wait_ms ?? 0)) / 2;
          const delay = Math.max(0, (data?.animation_delay_ms ?? 0) - transit);
          animationTimer = setTimeout(start, delay);
        });
      } else {
        start();
      }
    }
    return true;
  };

  sheet.querySelector('#qrCancelBtn').addEventListener('click', closeSheet);

  const fileInput = sheet.querySelector('#qrFileInput');
  sheet.querySelector('#qrPickFile').addEventListener('click', () => fileInput.click());

  fileInput.addEventListener('change', async () => {
    const file = fileInput.files?.[0];
    if (!file) return;
    fileInput.value = '';
    const url = URL.createObjectURL(file);
    try {
      const image = new Image();
      image.src = url;
      await image.decode();
      if (!active || reading || handleMatch(decode(image, image.naturalWidth, image.naturalHeight, 1600))) return;
    } catch { /* повреждённое или неподдерживаемое изображение */ }
    finally { URL.revokeObjectURL(url); }
    if (active) banner('Не удалось распознать QR-код на фото', true);
  });

  const video = sheet.querySelector('#qrVideo');
  const scanFrame = () => {
    if (!active || reading) return;
    if (video.readyState >= 2 && video.videoWidth && video.videoHeight) {
      const { videoWidth: width, videoHeight: height } = video;
      const center = Math.round(Math.min(width, height) * .75);
      // В центре сохраняем исходные пиксели камеры. Общий кадр ловит
      // большие коды и коды в стороне от рамки.
      const match = decode(video, width, height, 1080, center) ?? decode(video, width, height, 960);
      if (handleMatch(match, true)) return;
    }
    scanTimer = setTimeout(scanFrame, 150);
  };

  (async () => {
    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error('Камера недоступна в этом браузере');
      }
      stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
        audio: false,
      });
      if (!active || reading) {
        stopCamera();
        return;
      }
      video.srcObject = stream;
      await video.play();
      if (!active || reading) return;
      video.parentElement.classList.add('qr-searching');
      scanTimer = setTimeout(scanFrame, 150);
    } catch (err) {
      stopCamera();
      if (active && !reading && onCameraError) {
        closeSheet();
        onCameraError();
      } else if (active && !reading) {
        const vf = sheet.querySelector('.qr-viewfinder');
        vf.innerHTML = `<p class="empty" style="padding:20px; text-align:center;">${esc(err.message || 'Нет доступа к камере')}</p>`;
      }
    }
  })();
}
