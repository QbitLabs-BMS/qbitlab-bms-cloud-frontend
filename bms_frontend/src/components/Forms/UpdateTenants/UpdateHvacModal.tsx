import EquipmentSubtypeSelect from "@/components/Equipment/EquipmentSubtypeSelect";
import { canConfigureEquipment, hvacUnitTypeLabels, hvacUnitTypes } from "@/utils/hvacEquipment";
import { canonicalProtocol } from "@/utils/hvacProtocol";
import HvacProtocolOptions from "@/components/Forms/HvacProtocolOptions";
/* eslint-disable @typescript-eslint/no-explicit-any */
import { BmsApi, type EditHvacRequest, type HvacDto } from "@/api/bms";
import {
  AlertCircle,
  CheckCircle2,
  Cpu,
  RadioTower,
} from "lucide-react";
import {
  useMemo,
  useState,
  type Dispatch,
  type FC,
  type SetStateAction,
  type SubmitEventHandler,
} from "react";

import {
  BmsFormModal,
  BmsFormModalFooter,
  BmsInput,
  BmsModalMessage,
  BmsSelect,
} from "@/components/UI";

export type EditHvacForm = Omit<EditHvacRequest, "unitType"> & { unitType: EditHvacRequest["unitType"] | "" };

type UpdateHvacModalProps = {
  open: boolean;
  tenantId: string;
  siteId: string;
  hvacId: string;
  hvac: HvacDto;
  form: EditHvacForm;
  setForm: Dispatch<SetStateAction<EditHvacForm>>;
  onClose: () => void;
  onUpdated: () => void;
};

const UpdateHvacModal: FC<UpdateHvacModalProps> = ({
  open,
  tenantId,
  siteId,
  hvacId,
  hvac,
  form,
  setForm,
  onClose,
  onUpdated,
}) => {
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);

  const canSubmit = useMemo(() => {
    return (
      !!form.hvacName.trim() &&
      !!form.deviceId.trim() &&
      !!canonicalProtocol(form.protocol) &&
      !!form.unitType
    );
  }, [form]);

  const setField = <K extends keyof EditHvacRequest>(
    key: K,
    value: EditHvacRequest[K]
  ) => {
    setForm((prev) => ({ ...prev, [key]: value }));
  };

  const validate = (): string | null => {
    if (!form.hvacName.trim()) return "HVAC name is required.";
    if (!form.deviceId.trim()) return "Device ID is required.";
    if (!canonicalProtocol(form.protocol)) return "Configuration Review Required: select a verified canonical protocol before saving.";
    if (!form.unitType) return "Unit type is required.";
    return null;
  };

  const handleClose = () => {
    if (saving) return;
    setErr(null);
    setSuccess(false);
    onClose();
  };

  const handleSubmit: SubmitEventHandler<HTMLFormElement> = async (event) => {
    event.preventDefault();

    const validationError = validate();

    if (validationError || !form.unitType) {
      setErr(validationError);
      return;
    }

    try {
      setSaving(true);
      setErr(null);
      setSuccess(false);

      await BmsApi.updateHvac(tenantId, siteId, hvacId, {
        ...form,
        unitType: form.unitType,
        visualEquipmentSubtype: canConfigureEquipment() ? form.visualEquipmentSubtype : undefined,
      });

      setSuccess(true);
      onUpdated?.();

      setTimeout(() => {
        handleClose();
      }, 1200);
    } catch (error: any) {
      const message =
        error?.response?.data?.message ||
        error?.message ||
        "Failed to update HVAC. Please try again.";

      setErr(String(message));
    } finally {
      setSaving(false);
    }
  };

  return (
    <BmsFormModal
      open={open}
      eyebrow="Update HVAC"
      title={form.hvacName || "HVAC Details"}
      icon={<Cpu className="h-5 w-5" />}
      saving={saving}
      onClose={handleClose}
      subtitle={
        <p>
          HVAC ID:
          <span className="ml-1 break-all font-medium text-slate-200">
            {hvacId}
          </span>
        </p>
      }
    >
      <form onSubmit={handleSubmit}>
        {err && (
          <BmsModalMessage
            type="error"
            icon={<AlertCircle className="h-4 w-4" />}
          >
            {err}
          </BmsModalMessage>
        )}

        {success && (
          <BmsModalMessage
            type="success"
            icon={<CheckCircle2 className="h-4 w-4" />}
          >
            HVAC updated successfully.
          </BmsModalMessage>
        )}

        {!canonicalProtocol(form.protocol) && <p role="alert">Configuration Review Required: saved protocol {form.protocol || "is missing"}. Verify the transport before explicitly selecting a replacement.</p>}
        <div className="grid grid-cols-1 gap-4">
          <BmsInput
            label="HVAC Name"
            value={form.hvacName}
            onChange={(event) => setField("hvacName", event.target.value)}
            disabled={saving}
            placeholder="e.g., AHU - Level 2"
          />

          <BmsInput
            label="Device ID"
            value={form.deviceId}
            onChange={(event) => setField("deviceId", event.target.value)}
            disabled={saving}
            placeholder="e.g., hvac-1"
          />

          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <BmsSelect
              label={
                <span className="inline-flex items-center gap-2">
                  <RadioTower className="h-4 w-4 text-cyan-300" />
                  Protocol
                </span>
              }
              value={form.protocol}
              onChange={(event) =>
                setField(
                  "protocol",
                  event.target.value as EditHvacRequest["protocol"]
                )
              }
              disabled={saving}
            >
              <HvacProtocolOptions current={form.protocol} />
            </BmsSelect>

            <BmsSelect
              label="Unit Type"
              value={form.unitType}
              onChange={(event) =>
                setField(
                  "unitType",
                  event.target.value as EditHvacRequest["unitType"]
                )
              }
              disabled={saving}
            >
              {form.unitType === "" && <option value="" disabled>Select the existing unit type</option>}
              {hvacUnitTypes.map((type) => <option key={type} value={type}>{hvacUnitTypeLabels[type]}</option>)}
            </BmsSelect>
            <EquipmentSubtypeSelect
              current={hvac?.visualEquipmentSubtype ?? null}
              unitType={form.unitType}
              value={form.visualEquipmentSubtype}
              onChange={(value) => setField("visualEquipmentSubtype", value)}
              disabled={saving}
            />
          </div>
        </div>

        <BmsFormModalFooter
          saving={saving}
          canSubmit={canSubmit}
          submitLabel="Update HVAC"
          savingLabel="Saving..."
          onCancel={handleClose}
        />
      </form>
    </BmsFormModal>
  );
};

export default UpdateHvacModal;