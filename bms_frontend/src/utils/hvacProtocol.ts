export const HVAC_PROTOCOLS = ["SIMULATOR", "BACNET", "MODBUS_TCP", "MODBUS_RTU"] as const;
export type CanonicalHvacProtocol = (typeof HVAC_PROTOCOLS)[number];
export const HVAC_PROTOCOL_LABELS: Record<CanonicalHvacProtocol, string> = {
  SIMULATOR: "Simulator", BACNET: "BACnet/IP", MODBUS_TCP: "Modbus TCP", MODBUS_RTU: "Modbus RTU",
};
export function canonicalProtocol(value?: string | null): string | null {
  const protocol = value?.trim().toUpperCase();
  return HVAC_PROTOCOLS.includes(protocol as typeof HVAC_PROTOCOLS[number]) ? protocol! : null;
}
export function protocolIssue(discovered: string | null | undefined, selected: string | null | undefined, parent?: string | null): string | null {
  const source = canonicalProtocol(discovered), target = canonicalProtocol(selected);
  if (!source || !target || (parent !== undefined && !canonicalProtocol(parent))) return "Configuration Review Required: missing or unknown protocol. Verify the discovered device, logical HVAC and saved point mapping.";
  if (source !== target || (parent !== undefined && canonicalProtocol(parent) !== target)) return `Configuration Review Required: discovered protocol ${source}, logical HVAC protocol ${target}${parent !== undefined ? `, saved point mapping protocol ${parent ?? "UNKNOWN"}` : ""} are incompatible. Review configuration before mapping or saving.`;
  return null;
}
export function protocolError(error: unknown): string | null {
  if (!error || typeof error !== "object") return null;
  const failure = error as { status?: number; body?: { code?: string; error?: string; message?: string; discoveredProtocol?: string; selectedProtocol?: string } };
  const body = failure.body;
  if (failure.status !== 400 || !body || ![body.code, body.error, body.message].some(value => value?.includes("PROTOCOL_INCOMPATIBLE"))) return null;
  return `Configuration Review Required: device protocol ${body.discoveredProtocol ?? "UNKNOWN"} is incompatible with selected protocol ${body.selectedProtocol ?? "UNKNOWN"}. Refresh and review the saved configuration.`;
}
