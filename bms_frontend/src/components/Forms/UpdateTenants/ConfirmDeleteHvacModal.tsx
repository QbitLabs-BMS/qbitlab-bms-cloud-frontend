import { Cpu } from "lucide-react";
import { BmsConfirmDeleteModal } from "@/components/UI";

type ConfirmDeleteHvacModalProps = {
  assets: { id: string; name: string }[];
  eligibility: "checking" | "eligible" | "blocked";
  deleting: boolean;
  error: string | null;
  success: boolean;
  onClose: () => void;
  onConfirmDelete: () => Promise<void>;
};

export default function ConfirmDeleteHvacModal({
  assets, eligibility, deleting, error, success, onClose, onConfirmDelete,
}: ConfirmDeleteHvacModalProps) {
  const single = assets.length === 1;

  return (
    <BmsConfirmDeleteModal
      open
      eyebrow="Permanent Deletion"
      title="Confirm Permanent HVAC Deletion"
      entityLabel={single ? "HVAC" : "Selected HVACs"}
      entityName={assets.map(asset => asset.name).join(", ")}
      entityIdLabel={single ? "HVAC ID" : "HVAC IDs"}
      entityId={assets.map(asset => asset.id).join(", ")}
      icon={<Cpu className="h-5 w-5" />}
      description={<>
        This action is irreversible. HVAC-owned operational and historical records will be permanently deleted.
        Independent audit and physical execution safety records may be retained.
        {eligibility === "checking" && <span role="status" className="mt-2 block">Checking deletion eligibility…</span>}
      </>}
      deleting={deleting}
      confirmDisabled={eligibility !== "eligible"}
      error={error}
      success={success}
      successMessage={single ? "HVAC deleted successfully." : `${assets.length} HVAC assets deleted successfully.`}
      confirmLabel={single ? "Permanently Delete HVAC" : "Permanently Delete HVACs"}
      deletingLabel="Deleting…"
      onClose={onClose}
      onConfirmDelete={onConfirmDelete}
    />
  );
}
