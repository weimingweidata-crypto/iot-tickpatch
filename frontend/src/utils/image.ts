/**
 * 浏览器端 Canvas 图片压缩与缩略图生成工具：
 * - thumbUrl: 最宽 320px，JPEG 0.65 质量（约 8~20KB），用于工单详情页秒开异步预览
 * - dataUrl:  最宽 1920px，JPEG 0.85 质量（约 150~400KB），用于点击放大查看高清原图
 */
export interface ProcessedImage {
  name: string;
  thumbUrl: string;
  dataUrl: string;
}

function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('读取图片失败'));
    reader.readAsDataURL(file);
  });
}

function resizeDataUrl(src: string, maxWidth: number, quality: number): Promise<string> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const ratio = img.width > maxWidth ? maxWidth / img.width : 1;
      const w = Math.max(1, Math.round(img.width * ratio));
      const h = Math.max(1, Math.round(img.height * ratio));
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        resolve(src);
        return;
      }
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(img, 0, 0, w, h);
      try {
        resolve(canvas.toDataURL('image/jpeg', quality));
      } catch {
        resolve(src);
      }
    };
    img.onerror = () => resolve(src);
    img.src = src;
  });
}

export async function processImageFile(file: File): Promise<ProcessedImage> {
  const raw = await readAsDataUrl(file);
  const [thumbUrl, dataUrl] = await Promise.all([
    resizeDataUrl(raw, 320, 0.65),
    resizeDataUrl(raw, 1920, 0.85),
  ]);
  return {
    name: file.name,
    thumbUrl,
    dataUrl,
  };
}
