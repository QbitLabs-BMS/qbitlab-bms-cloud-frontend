import { equipmentLabels, hvacUnitTypes, type EquipmentSubtype } from "@/utils/hvacEquipment";
import { HVAC_PROTOCOLS } from "@/utils/hvacProtocol";
import { z } from "zod";
import { moduleCodes } from "@/api/tenantSiteManagement";

type UUID = string;

export type TenantResponse = {
  tenantId: UUID;
  name: string;
};

export type SiteResponse = {
  siteId: UUID;
  tenantId: UUID;
  siteName: string;
};

export type HvacResponse = {
  hvacId: UUID;
  siteId: UUID;
  hvacName: string;
  deviceId: string;
  visualEquipmentSubtype?: EquipmentSubtype | null;
};

export const tenantSchema = z.object({
  name: z.string().min(2, "Tenant name is required"),
  country: z.string().min(2, "Country is required"),
  addressLine1: z.string().min(2, "Address line 1 is required"),
  city: z.string().min(2, "City is required"),
  postcode: z.string().min(2, "Postcode is required"),
  modules: z.array(z.enum(moduleCodes)).min(1, "Select at least one module"),
});

export type TenantFormValues = z.infer<typeof tenantSchema>;

export const siteSchema = z.object({
  siteName: z.string().min(2, "Site name is required"),
  addressLine1: z.string().min(2, "Address line 1 is required"),
  city: z.string().min(2, "City is required"),
  postcode: z.string().min(2, "Post code is required"),
  timezone: z.string().min(2, "Timezone is required"),
  modules: z.array(z.enum(moduleCodes)).min(1, "Select at least one module"),
});

export type SiteFormValues = z.infer<typeof siteSchema>;

export const hvacSchema = z.object({
  hvacName: z.string().min(2, "HVAC name is required"),
  deviceId: z.string().min(2, "Device ID is required"),
  unitType: z.enum(hvacUnitTypes),
  visualEquipmentSubtype: z.enum(Object.keys(equipmentLabels) as EquipmentSubtype[]).nullish(),
  protocol: z.enum(HVAC_PROTOCOLS),
  zone: z.string().optional(),
});

export type HvacFormValues = z.infer<typeof hvacSchema>;
