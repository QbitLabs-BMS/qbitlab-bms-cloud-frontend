export type FloorPlanResponse = {
    id: string;
    name: string;
    siteId: string;
    contentType?: string;
    fileName?: string;
    imageUrl?: string;
};

export type HvacResponse = {
    id: string;
    hvacName: string;
    deviceId: string;
    zone?: string;
    unitType?: string;
    protocol?: string;
}

export type EquipmentMountingMode = "FLOOR" | "WALL" | "CEILING";

export const placementVisualFields = [
    "rotationDegrees", "mountingElevationMeters", "widthMeters", "heightMeters", "depthMeters",
    "mountingMode", "wallId", "wallModelRevisionId",
] as const;

export type UpsertFloorPlanPlacementRequest = {
    itemId: string;
    itemType: "HVAC";
    itemName: string;
    x: number;
    y: number;
    locked: boolean;
    coordinateFrame?: "LEGACY_WRAPPER_PERCENT" | "SOURCE_IMAGE_PERCENT_V1";
    sourceRevision?: number | null;
    rotationDegrees?: number | null;
    mountingElevationMeters?: number | null;
    widthMeters?: number | null;
    heightMeters?: number | null;
    depthMeters?: number | null;
    mountingMode?: EquipmentMountingMode | null;
    wallId?: string | null;
    wallModelRevisionId?: string | null;
    roomId?: string | null;
    zoneId?: string | null;
    alignmentConfirmed?: true;
};

export type FloorPlanPlacement = Omit<UpsertFloorPlanPlacementRequest, "alignmentConfirmed"> & {
    alignmentStatus?: "UNVERIFIED_LEGACY" | "CURRENT_SOURCE" | "STALE_SOURCE";
    wallReferenceStatus?: "CURRENT" | "STALE" | null;
};

export type UploadFloorPlanRequest = {
    tenantId: string;
    siteId: string;
    name: string;
    file: File;
}
