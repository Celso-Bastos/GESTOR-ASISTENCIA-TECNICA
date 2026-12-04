export const maintenancePhotoBucket = "maintenance-photos";
export const maintenancePhotoLimit = 3 * 1024 * 1024;
export const maintenancePhotoPixels = 40_000_000;
export const maintenancePhotoEdge = 2560;
export const maintenancePhotoPositions = ["front", "rear"] as const;
export const maintenancePhotoStages = ["intake", "delivery"] as const;
export type MaintenancePhotoPosition = typeof maintenancePhotoPositions[number];
export type MaintenancePhotoStage = typeof maintenancePhotoStages[number];

export const maintenancePhotoLabels: Record<MaintenancePhotoPosition, string> = {
  front: "Foto frontal",
  rear: "Foto traseira"
};

export function maintenancePhotoStage(status: string): MaintenancePhotoStage {
  return status === "entregue" ? "delivery" : "intake";
}
