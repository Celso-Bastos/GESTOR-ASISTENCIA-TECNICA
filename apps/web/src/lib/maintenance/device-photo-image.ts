import sharp from "sharp";
import { maintenancePhotoEdge, maintenancePhotoLimit, maintenancePhotoPixels } from "./device-photos";

export async function prepareMaintenancePhoto(file: File) {
  if (file.size === 0 || file.size > maintenancePhotoLimit) throw new Error("Tamanho inválido.");

  const image = sharp(Buffer.from(await file.arrayBuffer()), {
    failOn: "warning",
    limitInputPixels: maintenancePhotoPixels
  });
  const metadata = await image.metadata();
  if (!metadata.format || !["jpeg", "png", "webp"].includes(metadata.format) || (metadata.pages ?? 1) !== 1) {
    throw new Error("Formato inválido.");
  }

  // Re-encoding drops EXIF, including location, and never passes through source bytes.
  const output = await image.autoOrient().resize({
    width: maintenancePhotoEdge, height: maintenancePhotoEdge, fit: "inside", withoutEnlargement: true
  }).flatten({ background: "#fff" }).jpeg({ quality: 90, mozjpeg: true }).toBuffer();

  if (output.length === 0 || output.length > maintenancePhotoLimit) throw new Error("Imagem grande demais.");
  return output;
}
