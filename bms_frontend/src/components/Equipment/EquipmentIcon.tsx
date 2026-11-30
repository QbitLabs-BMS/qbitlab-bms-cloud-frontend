import { equipmentLabels, type EquipmentSubtype } from "@/utils/hvacEquipment";

const outlines = {
  AIR_HANDLING_UNIT: <><path d="M4 7V4h16v3M3 17v3m18-3v3"/><rect x="2" y="7" width="20" height="10" rx="1"/><path d="M8 7v10m8-10v10m-6-3 4-4m-4 1 1-1"/></>,
  WALL_MOUNTED_AC: <><rect x="2" y="5" width="20" height="10" rx="3"/><path d="M5 12h14m-2-4h2M7 18l-1 2m6-2v3m5-3 1 2"/></>,
  CEILING_CASSETTE: <><rect x="3" y="3" width="18" height="18" rx="2"/><rect x="8" y="8" width="8" height="8" rx="1"/><path d="M8 5h8m-8 14h8M5 8v8m14-8v8"/></>,
  OUTDOOR_CONDENSER: <><rect x="2" y="4" width="20" height="15" rx="2"/><circle cx="9" cy="11.5" r="4"/><path d="M9 9v5m-2.5-2.5h5M16 8h3m-3 3.5h3m-3 3.5h3M5 19v2m14-2v2"/></>,
  FAN_COIL_UNIT: <><rect x="3" y="6" width="18" height="12" rx="1"/><path d="M3 10H1m2 4H1m5-5h12M6 12h12m-12 3h12m3-5h2m-2 4h2"/></>,
  PACKAGED_UNIT: <><path d="m3 8 4-4h14v13l-4 3H3zM3 8h14l4-4m-4 4v12m-5-12v12M6 12h3m-3 3h3m12-3-4 3"/></>,
  GENERIC: <><rect x="4" y="4" width="16" height="16" rx="2"/><path d="M8 8h8m-8 4h8m-8 4h4"/></>,
};

export default function EquipmentIcon({ subtype, className, rotation = 0 }: {
  subtype: EquipmentSubtype;
  className?: string;
  rotation?: number;
}) {
  return (
    <svg role="img" aria-label={equipmentLabels[subtype]} viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" className={className}
      style={rotation ? { transform: `rotate(${rotation}deg)` } : undefined}>
      {outlines[subtype]}
    </svg>
  );
}
