import { HVAC_PROTOCOLS, HVAC_PROTOCOL_LABELS } from "@/utils/hvacProtocol";

/** Preserve persisted unknown/legacy values without treating them as new choices. */
export default function HvacProtocolOptions({ current }: { current?: string }) {
  return <>
    {current !== undefined && !HVAC_PROTOCOLS.some(p => p === current) &&
      <option value={current} disabled>{current || "Missing protocol"} — Configuration Review Required</option>}
    {HVAC_PROTOCOLS.map(p => <option key={p} value={p}>{HVAC_PROTOCOL_LABELS[p]}</option>)}
  </>;
}
