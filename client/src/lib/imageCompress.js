// Client-side image compression for AI vision uploads (max 10 photos)

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('No se pudo leer la imagen.'));
    reader.readAsDataURL(file);
  });
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Formato de imagen no compatible.'));
    img.src = src;
  });
}

export async function compressImageFile(file, { maxDim = 1600, quality = 0.82 } = {}) {
  const dataUrl = await readFileAsDataUrl(file);
  try {
    const img = await loadImage(dataUrl);
    let { width, height } = img;
    if (width > maxDim || height > maxDim) {
      const ratio = Math.min(maxDim / width, maxDim / height);
      width = Math.max(1, Math.round(width * ratio));
      height = Math.max(1, Math.round(height * ratio));
    }
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(img, 0, 0, width, height);

    const outUrl = canvas.toDataURL('image/jpeg', quality);
    const base64 = outUrl.includes(',') ? outUrl.split(',')[1] : outUrl;
    return {
      name: file.name || 'foto.jpg',
      mimeType: 'image/jpeg',
      base64,
      previewUrl: outUrl
    };
  } catch {
    // Fallback if canvas compression fails (e.g. non-raster test mock)
    const base64 = dataUrl.includes(',') ? dataUrl.split(',')[1] : dataUrl;
    return {
      name: file.name || 'foto.jpg',
      mimeType: file.type || 'image/jpeg',
      base64,
      previewUrl: dataUrl
    };
  }
}

export async function compressImageFiles(fileList, { maxFiles = 10, maxDim = 1600, quality = 0.82 } = {}) {
  const files = Array.from(fileList || []).slice(0, maxFiles);
  const results = [];
  for (const file of files) {
    results.push(await compressImageFile(file, { maxDim, quality }));
  }
  return results;
}
