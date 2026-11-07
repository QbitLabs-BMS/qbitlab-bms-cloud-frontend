import { useRef, useState } from "react";
import { BmsButton } from "@/components/UI";
import { useR1DemoState } from "@/hooks/useR1DemoState";

export default function R1DemoControls({ tenantId, siteId, controllerId }: {
  tenantId: string; siteId: string; controllerId: string;
}) {
  const { state, root, error, refresh } = useR1DemoState(tenantId, siteId, controllerId);
  const [pending, setPending] = useState(false);
  const busy = useRef(false);
  async function change(action: "demo/activate" | "demo/close") {
    if (!root || busy.current || !window.confirm(
      `${action === "demo/activate" ? "Activate" : "Close"} R1 DEMO for Edge Controller ${controllerId}? This controller may serve multiple sites. DEMO applies only to trusted Simulator commands. Physical HVAC activation remains OFF / NO-GO.`
    )) return;
    busy.current = true;
    setPending(true);
    try { await refresh(action); }
    finally { busy.current = false; setPending(false); }
  }
  if (!root) return null;
  return <section className="mt-5 space-y-3 border-t border-white/10 pt-4" aria-label="R1 DEMO activation">
    <h3 className="font-semibold">R1 DEMO Simulator commands</h3>
    <p>Mode: {state?.mode ?? "Unknown"} · Gate: {state?.gateState ?? "Unknown"}. Physical HVAC activation remains OFF / NO-GO.</p>
    <BmsButton disabled={pending} onClick={() => void change("demo/activate")}>Activate R1 DEMO</BmsButton>
    <BmsButton disabled={pending} onClick={() => void change("demo/close")}>Close R1 DEMO</BmsButton>
    <BmsButton disabled={pending} onClick={() => void refresh()}>Refresh DEMO state</BmsButton>
    {error && <p role="status">{error}</p>}
  </section>;
}
