/**
 * Optional image-based maturity estimate (computer-vision heuristic).
 *
 * A colour-segmentation heuristic, not a trained model:
 *   • 'red'  (tomato, pepper): share of red pixels among fruit/foliage-coloured
 *            pixels -> % of fruit surface at red-ripe colour;
 *   • 'husk' (sweet maize): share of brown/yellow (dry silk / husk) pixels
 *            among plant-coloured pixels.
 * Background (low saturation or very dark/bright) pixels are ignored.
 * Lighting, camera white balance and framing change the result, so the
 * dashboard labels it IMAGE ANALYSIS with its confidence and asks for field
 * confirmation.
 */

function rgbToHsv(r, g, b) {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const d = max - min;
  let h = 0;
  if (d !== 0) {
    if (max === rn) h = 60 * (((gn - bn) / d) % 6);
    else if (max === gn) h = 60 * ((bn - rn) / d + 2);
    else h = 60 * ((rn - gn) / d + 4);
  }
  if (h < 0) h += 360;
  return { h, s: max === 0 ? 0 : d / max, v: max };
}

/**
 * @param {{data: Uint8ClampedArray, width: number, height: number}} image RGBA pixels
 * @param {'red'|'husk'|null} method
 */
export function analyzeMaturityImage(image, method) {
  if (!method) {
    return { supported: false, note: 'No reliable colour-based maturity cue exists for this crop; record the indicator manually.' };
  }
  const { data } = image;
  let red = 0;
  let yellow = 0;
  let brown = 0;
  let green = 0;
  let considered = 0;
  const step = Math.max(1, Math.floor(data.length / 4 / 60000)); // sample at most ~60k pixels
  for (let i = 0; i < data.length; i += 4 * step) {
    const { h, s, v } = rgbToHsv(data[i], data[i + 1], data[i + 2]);
    if (s < 0.25 || v < 0.18 || v > 0.98) continue; // background, shadows, glare
    considered += 1;
    if (h < 18 || h >= 340) {
      red += 1;
    } else if (h < 30) {
      if (v < 0.55) brown += 1; else red += 1; // dark orange = brown husk, bright = ripening fruit
    } else if (h < 70) {
      if (v < 0.5) brown += 1; else yellow += 1;
    } else if (h < 170) {
      green += 1;
    }
  }
  if (considered < 200) {
    return { supported: true, value: null, confidence: 'none', note: 'Too few coloured pixels - take a closer, well-lit photo of the crop.' };
  }
  const coloured = red + yellow + brown + green;
  let value;
  let cue;
  if (method === 'red') {
    value = (100 * red) / Math.max(1, red + yellow + green);
    cue = `${Math.round((100 * red) / coloured)} % red, ${Math.round((100 * green) / coloured)} % green pixels`;
  } else {
    value = (100 * (brown + yellow)) / Math.max(1, coloured);
    cue = `${Math.round((100 * (brown + yellow)) / coloured)} % brown/yellow, ${Math.round((100 * green) / coloured)} % green pixels`;
  }
  const coverage = considered / Math.max(1, Math.floor(data.length / 4 / step));
  const confidence = coverage > 0.35 ? 'medium' : 'low';
  return {
    supported: true,
    value: Math.round(value * 10) / 10,
    confidence,
    cue,
    note: 'Colour heuristic (not a trained model). Lighting affects the result - confirm in the field.',
  };
}

/** Read an image File into RGBA pixels (browser only). */
export async function imageFileToPixels(file, maxSide = 480) {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  const width = Math.max(1, Math.round(bitmap.width * scale));
  const height = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(bitmap, 0, 0, width, height);
  return ctx.getImageData(0, 0, width, height);
}
