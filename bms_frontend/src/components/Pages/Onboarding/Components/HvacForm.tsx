import EquipmentSubtypeSelect from "@/components/Equipment/EquipmentSubtypeSelect";
import { canSetSubtypeOnCreate } from "@/utils/hvacEquipment";
import HvacProtocolOptions from "@/components/Forms/HvacProtocolOptions";
import { zodResolver } from "@hookform/resolvers/zod";
import { Cpu } from "lucide-react";
import { Controller, useForm } from "react-hook-form";

import {
  BmsButton,
  BmsFormModal,
  BmsInput,
  BmsSelect,
} from "@/components/UI";

import {
  type HvacFormValues,
  type SiteResponse,
  type TenantResponse,
  hvacSchema,
} from "./onboarding.types";

type HvacFormProps = {
  busy: boolean;
  tenant: TenantResponse;
  site: SiteResponse;
  onBack: () => void;
  onAdd: (values: HvacFormValues) => Promise<void>;
  onFinish: () => void;
};

export default function HvacForm({
  busy,
  tenant,
  site,
  onBack,
  onAdd,
  onFinish,
}: HvacFormProps) {
  const form = useForm<HvacFormValues>({
    resolver: zodResolver(hvacSchema),
    defaultValues: {
      hvacName: "",
      deviceId: "",
      unitType: "OTHER",
      zone: "",
      protocol: "SIMULATOR",
      visualEquipmentSubtype: null,
    },
  });

  const {
    register,
    handleSubmit,
    reset,
    formState: { errors, isSubmitting },
  } = form;

  const disabled = busy || isSubmitting;

  return (
    <BmsFormModal
      open
      eyebrow="HVAC SETUP"
      title="Register HVAC"
      subtitle={`Tenant: ${tenant.name} • Site: ${site.siteName}`}
      icon={<Cpu className="h-5 w-5" />}
      onClose={onBack}
    >
      <form
        className="space-y-5"
        onSubmit={handleSubmit(async (values) => {
          await onAdd({
            ...values,
            visualEquipmentSubtype: canSetSubtypeOnCreate() ? values.visualEquipmentSubtype ?? undefined : undefined,
          });

          reset({
            ...values,
            hvacName: "",
            deviceId: "",
            zone: "",
            visualEquipmentSubtype: null,
          });
        })}
      >
        <div className="grid gap-4 md:grid-cols-2">
          <label className="block space-y-2">
            <span className="text-sm font-medium text-slate-200">
              HVAC Name
            </span>

            <BmsInput
              placeholder="e.g., HVAC-1 Lobby"
              disabled={disabled}
              {...register("hvacName")}
            />

            {errors.hvacName?.message && (
              <span className="block text-xs font-medium text-rose-300">
                {errors.hvacName.message}
              </span>
            )}
          </label>

          <label className="block space-y-2">
            <span className="text-sm font-medium text-slate-200">
              Device ID
            </span>

            <BmsInput
              placeholder="e.g., hvac-1"
              disabled={disabled}
              {...register("deviceId")}
            />

            {errors.deviceId?.message && (
              <span className="block text-xs font-medium text-rose-300">
                {errors.deviceId.message}
              </span>
            )}
          </label>

          <label className="block space-y-2">
            <span className="text-sm font-medium text-slate-200">
              Protocol
            </span>

            <BmsSelect disabled={disabled} {...register("protocol")}>
              <HvacProtocolOptions />
            </BmsSelect>

            {errors.protocol?.message && (
              <span className="block text-xs font-medium text-rose-300">
                {errors.protocol.message}
              </span>
            )}
          </label>

          <label className="block space-y-2">
            <span className="text-sm font-medium text-slate-200">
              Unit Type
            </span>

            <BmsSelect disabled={disabled} {...register("unitType")}>
              <option value="OTHER">Other</option>
              <option value="AHU">AHU</option>
              <option value="SPLIT">Split</option>
              <option value="VRF">VRF</option>
              <option value="FAN_COIL">Fan Coil</option>
            </BmsSelect>

            {errors.unitType?.message && (
              <span className="block text-xs font-medium text-rose-300">
                {errors.unitType.message}
              </span>
            )}
          </label>

          <Controller control={form.control} name="visualEquipmentSubtype" render={({ field }) => (
            <EquipmentSubtypeSelect value={field.value} onChange={(value) => field.onChange(value ?? null)} disabled={disabled} />
          )} />

          <label className="block space-y-2 md:col-span-2">
            <span className="text-sm font-medium text-slate-200">
              Zone / Area{" "}
              <span className="font-normal text-slate-500">(optional)</span>
            </span>

            <BmsInput
              placeholder="e.g., Floor 2"
              disabled={disabled}
              {...register("zone")}
            />

            {errors.zone?.message && (
              <span className="block text-xs font-medium text-rose-300">
                {errors.zone.message}
              </span>
            )}
          </label>
        </div>

        <p className="rounded-2xl border border-cyan-400/10 bg-cyan-400/5 px-4 py-3 text-xs leading-5 text-slate-400">
          HVAC UUID is generated by backend. deviceId should match your
          edge-controller or simulator device identifiers.
        </p>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/10 pt-5">
          <BmsButton
            type="button"
            variant="secondary"
            onClick={onBack}
            disabled={disabled}
          >
            Back
          </BmsButton>

          <div className="flex flex-wrap items-center gap-2">
            <BmsButton type="submit" variant="primary" disabled={disabled}>
              {busy || isSubmitting ? "Adding..." : "Add HVAC"}
            </BmsButton>

            <BmsButton type="button" variant="success" onClick={onFinish}>
              Finish
            </BmsButton>
          </div>
        </div>
      </form>
    </BmsFormModal>
  );
}