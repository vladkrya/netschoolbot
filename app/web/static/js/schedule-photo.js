// Масштабируем на устройстве: исходная фотография не уходит на сервер.
export async function photoData(file) {
  if (!file || file.size > 25 * 1024 * 1024) throw new Error('Выберите фото размером до 25 МБ');
  const bitmap = await createImageBitmap(file);
  try {
    const scale = Math.min(1, 2000 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    const context = canvas.getContext('2d');
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    let url;
    for (const quality of [0.9, 0.75, 0.55, 0.35]) {
      url = canvas.toDataURL('image/jpeg', quality);
      if (url.length < 900000) return url.split(',')[1];
    }
    throw new Error('Фото слишком большое. Обрежьте его до одного дня');
  } finally { bitmap.close(); }
}
