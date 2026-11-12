// export interface HvacCurrentState {
//     id: number;
//     deviceId: number;
//     unitName: string;
//     temperature: number;
//     setpoint: number;
//     onState: boolean;
//     fanSpeed: number;
//     flowRate: number;
//     fault: boolean;
//     telemetryTime: string;
// }

export type HvacSiteDetailsDto = {
  hvacId: string;
  tenantId?: string | null;
  siteId: string;
  hvacName: string;
  unitName: string;
  unitType?: string | null;
  zone?: string | null;
  protocol?: string | null;
  externalDeviceId?: string;
  mapped?: boolean | null;
  temperature?: number | null;
  setpoint?: number | null;
  onState?: boolean | null;
  fanSpeed?: number | null;
  flowRate?: number | null;
  fault?: boolean | null;
  telemetryTime?: string | null;
  online?: boolean | null;
  lastSeenAt?: string | null;
  manufacturer?: string | null;
  model?: string | null;
};

export type HvacCurrentState = {
  id?: number;
  tenantId?: string;
  siteId?: string;
  deviceId?: string;
  unitName: string;
  temperature: number;
  setpoint: number;
  onState: boolean;
  fanSpeed: number;
  flowRate: number;
  fault: boolean;
  telemetryTime: string;
  source?: string;
};

export type HvacPointReading = {
  /** Client-side timestamp retained when a later frame contains other points only. */
  observedAt?: string;
  pointId: string;
  pointKey: string;
  valueType: string;
  numericValue?: number | null;
  booleanValue?: boolean | null;
  textValue?: string | null;
  engineeringUnit?: string | null;
};
export type HvacPointTelemetry = {
  tenantId: string;
  siteId: string;
  hvacId: string;
  externalDeviceId: string;
  configVersion: number;
  timestamp: string;
  source: string;
  readings: HvacPointReading[];
};
