# Package 3 — HVAC protocol selection review

> Historical review record: the HEAD, changed-file list and unstaged status below describe the original review session, not the current checkout. The protocol implementation was subsequently committed in `b042c47`. Accepted test results are retained as recorded; they were not rerun during the 17 November 2026 uncommitted-work cleanup. Backend acceptance remains unverified here.

Branch: `feat/package3-flexible-hvac-point-mapping`

HEAD: `5f1a74183fcc6d42771e3ec284b573291ab4d81a` (unchanged)

Frontend implementation is ready for review. Backend acceptance is **not verified**: the backend is on the separate Windows computer, and this checkout contains no backend implementation or authoritative API specification. No live registration, database mutation, or physical execution was performed.

## Every HVAC protocol selector found

Paths below are relative to `bms_frontend/src/components/`.

| File | Selector | Result |
| --- | --- | --- |
| `Forms/UpdateTenants/AddHvacModal.tsx` | New HVAC registration for an existing site | Four canonical options and friendly labels |
| `Forms/HvacConfigForm.tsx` | Add HVAC Unit configuration | Four canonical options; RTU does not display TCP host/port |
| `Pages/Onboarding/Components/HvacForm.tsx` | Current Tenant Onboarding | Four canonical options; schema accepts both explicit Modbus transports |
| `Forms/TenantRegistration/HvacForm.tsx` | Older Tenant Onboarding form | Four canonical options; schema accepts both explicit Modbus transports |
| `Forms/UpdateTenants/UpdateHvacModal.tsx` | Existing HVAC editing | Canonical options plus disabled historical value; legacy/missing protocols require review and explicit selection before saving |
| `DeviceMapping/HvacPointMappingPanel.tsx` | Point-mapping protocol | Existing four canonical values, now friendly labels; compatibility checks and historical display preserved |
| `HvacFaults/HvacFaultMappingPage.tsx` | Create fault mapping | Canonical options; MODBUS_TCP disabled pending backend verification; no substitution to MODBUS |
| `HvacFaults/HvacFaultMappingPage.tsx` | Filter saved fault mappings | Four canonical options plus historical MODBUS and BACNET_IP filters |
| `Simulator/SimulatorHvacFormPanel.tsx` | Simulator HVAC create/edit | Four canonical options; historical values displayed with review required; no silent default on edit |
| `Simulator/SimulatorHvacsPage.tsx` | Simulator HVAC protocol filter | Four canonical options plus historical MODBUS and BACNET_IP filters |
| `UI/BmsFormModal.stories.tsx` | HVAC modal example | Shared canonical options |
| `UI/BmsSelect.stories.tsx` | Three protocol selector examples | Shared canonical options |

`Forms/HvacProtocolOptions.tsx` is the shared renderer, not another independent list. `utils/hvacProtocol.ts` remains the source of canonical values and now owns the labels and canonical TypeScript type. Energy meter selectors were found in `Energy/EnergyMeterPointMappingPage.tsx`; these are outside the HVAC scope and remain unchanged.

## API boundaries and outstanding backend verification

| Exact endpoint | Frontend behavior / outstanding verification |
| --- | --- |
| `POST /api/hvacs/{tenantId}/sites/{siteId}/hvacs` | Both onboarding implementations and existing-site registration send the selected canonical value unchanged. Confirm the backend request enum/validation and persistence accept MODBUS_TCP and MODBUS_RTU. Frontend types previously advertised only BACNET, MODBUS, SIMULATOR; that does not prove server support or rejection. |
| `PUT /api/update-hvac/{tenantId}/sites/{siteId}/hvacs/{hvacId}` | Explicit reviewed canonical selection is sent unchanged. Confirm server support for both Modbus transports. Historical protocol strings remain readable in edit state; they are never automatically converted or saved as BACNET/TCP. |
| `POST /api/hvac/config` | Configuration form sends canonical values unchanged. Confirm server protocol enum and RTU configuration semantics. TCP host/port are only displayed for TCP; controller connection setup remains separate. |
| `POST /api/admin/tenants/{tenantId}/sites/{siteId}/simulator-hvacs` | Simulator default remains SIMULATOR. Canonical selections are sent unchanged; acceptance of explicit physical protocol values needs backend verification. |
| `PUT /api/admin/tenants/{tenantId}/sites/{siteId}/simulator-hvacs/{simulatorHvacId}` | Same protocol verification needed. Existing legacy values remain visible and require an explicit reviewed selection before save. |
| `POST /api/hvac-fault-mappings` | Existing frontend wire contract is SIMULATOR, BACNET, MODBUS, MODBUS_RTU. No evidence establishes MODBUS_TCP support, so creation with MODBUS_TCP is blocked and clearly labelled. No TCP-to-MODBUS alias is introduced. Existing SIMULATOR/BACNET/MODBUS_RTU request values remain unchanged; new ambiguous MODBUS selection is removed. |
| `PUT /api/hvac-fault-mappings/{mappingId}` | Existing request has no protocol field; identity remains immutable. Historical mappings stay readable/editable through this existing contract. |

The outstanding blocker is access to authoritative backend contracts, not a demonstrated API rejection. Physical TCP/RTU registration is implemented on the frontend, but end-to-end success cannot be asserted until the Windows backend is checked. Fault Mapping TCP creation intentionally remains unavailable until compatibility is established.

## Preserved behavior

- The pre-existing `bms_frontend/.env.development` modification was left untouched.
- Device-assignment and point-mapping compatibility enforcement is unchanged.
- Manufacturer-point configuration and all seven legacy point references are unchanged.
- Simulator registration still defaults to SIMULATOR; simulator mapping defaults remain functional in the focused regression tests.
- Registration adds no Edge Controller assignment and no physical execution authorization. Physical execution gates are unchanged/OFF.
- No existing database records were modified. No AWS deployment, Docker rebuild, push, merge, staging, or commit was performed.

## Focused verification

Run from `bms_frontend`:

```sh
./node_modules/.bin/vitest run --config vite.config.ts src/utils/hvacProtocol.test.ts
./node_modules/.bin/vitest run --config vite.config.ts src/components/Forms/HvacProtocolSelection.test.tsx src/components/Forms/HvacConfigForm.test.tsx src/components/HvacFaults/HvacFaultMappingPage.test.tsx src/components/DeviceMapping/HvacDeviceMappingPage.test.tsx
./node_modules/.bin/tsc -b --pretty false
```

- Shared protocol validation: **14 passed** (initial focused run; not repeated).
- Canonical selection/onboarding schemas/legacy editing: **9 passed**.
- Registration payloads, including both explicit Modbus transports and Simulator: **5 passed**.
- Fault Mapping options and unchanged supported payloads: **4 passed**.
- Device/point-mapping compatibility, simulator defaults and seven-reference preservation: **21 passed**.
- Total: **53 focused tests passed** across five files. No unrelated suites were run.
- Initial mapping test failures were display-label assertions; these now use shared friendly labels while retaining payload assertions.
- The fault suite alone was rerun after adding a guard against programmatically selecting the disabled TCP value: **4 passed**.
- TypeScript project validation: **passed**, exit 0, including the final test files.
- `git diff --check`: **passed**.
- Existing registration test mock emits a React setState-during-render warning; tests pass. No live backend integration was tested.

## Exact changed files and final Git status

All changes are unstaged. The environment file is the user's pre-existing modification. `M` means modified tracked file; `??` means new untracked file.

```text
 M bms_frontend/.env.development
 M bms_frontend/src/api/bms.ts
 M bms_frontend/src/api/hvacFaults.ts
 M bms_frontend/src/components/DeviceMapping/HvacDeviceMappingPage.test.tsx
 M bms_frontend/src/components/DeviceMapping/HvacPointMappingPanel.tsx
 M bms_frontend/src/components/Forms/HvacConfigForm.test.tsx
 M bms_frontend/src/components/Forms/HvacConfigForm.tsx
 M bms_frontend/src/components/Forms/TenantRegistration/HvacForm.tsx
 M bms_frontend/src/components/Forms/TenantRegistration/Onboarding.tsx
 M bms_frontend/src/components/Forms/UpdateTenants/AddHvacModal.tsx
 M bms_frontend/src/components/Forms/UpdateTenants/HvacsPages.tsx
 M bms_frontend/src/components/Forms/UpdateTenants/UpdateHvacModal.tsx
 M bms_frontend/src/components/HvacFaults/HvacFaultMappingPage.tsx
 M bms_frontend/src/components/Pages/Onboarding/Components/HvacForm.tsx
 M bms_frontend/src/components/Pages/Onboarding/Components/onboarding.types.ts
 M bms_frontend/src/components/Simulator/SimulatorHvacFormPanel.tsx
 M bms_frontend/src/components/Simulator/SimulatorHvacsPage.tsx
 M bms_frontend/src/components/UI/BmsFormModal.stories.tsx
 M bms_frontend/src/components/UI/BmsSelect.stories.tsx
 M bms_frontend/src/types/HvacUnitConfig.ts
 M bms_frontend/src/utils/hvacProtocol.ts
?? PACKAGE3_HVAC_PROTOCOL_REPORT.md
?? bms_frontend/src/components/Forms/HvacProtocolOptions.tsx
?? bms_frontend/src/components/Forms/HvacProtocolSelection.test.tsx
?? bms_frontend/src/components/HvacFaults/HvacFaultMappingPage.test.tsx
```
