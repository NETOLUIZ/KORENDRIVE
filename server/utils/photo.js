// Foto do motorista: chega do navegador como data URL já reduzida (ver
// squarePhotoFile em public/js/app.js). Aqui só confere que é mesmo uma imagem
// e que não é gigante — o que entra aqui vira <img src> na página pública do link.
const MAX_PHOTO_CHARS = 600_000; // ~450 KB de imagem
const PHOTO_PATTERN = /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/]+=*$/;

export function validDriverPhoto(value) {
  return typeof value === 'string' && value.length <= MAX_PHOTO_CHARS && PHOTO_PATTERN.test(value);
}

// Placa antiga (ABC1234) ou Mercosul (ABC1D23), sem hífen nem espaço.
export function normalizePlate(value) {
  const plate = String(value || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  return /^[A-Z]{3}[0-9][A-Z0-9][0-9]{2}$/.test(plate) ? plate : null;
}
