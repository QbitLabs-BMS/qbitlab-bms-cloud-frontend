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
    alignmentConfirmed?: true;
};

export type FloorPlanPlacement = Omit<UpsertFloorPlanPlacementRequest, "alignmentConfirmed"> & {
    alignmentStatus?: "UNVERIFIED_LEGACY" | "CURRENT_SOURCE" | "STALE_SOURCE";
};

export type UploadFloorPlanRequest = {
    tenantId: string;
    siteId: string;
    name: string;
    file: File;
}
