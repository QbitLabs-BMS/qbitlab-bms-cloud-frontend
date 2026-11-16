# QbitLabs SINGLE Package 3 — agreed checkpoint
Saved: 14 November 2026, Pacific/Auckland.
Resume: 15 November 2026, Step 1. User stopped work for today.

## Fixed objective and rules
Complete software without connecting to real devices. Final milestone: "Package 3 software complete and ready for real-device commissioning."
Do not replace, reorder or extend these six steps without the user's agreement.
One focused task at a time; name computer/repository and Agent mode. Preserve local work. No redesign, speculative features, unnecessary repeated tests or AWS database separation.
Normal physical command activation for supported devices must use delivered configuration/administrator action, without source-code edits. Complete enable/disable mechanism within these steps; current mechanism is not yet complete.
Default OFF disables physical command execution, not the equipment or monitoring. Later commissioning must validate hardware before real operation.
AWS software deployment is possible before physical commissioning, subject to acceptance and user approval. No commit/push/merge/deploy without applicable review/approval.

## Fixed six remaining steps
1. Review outstanding changes: RTU result fix, frontend temperature fix and qualification harnesses. Resolve concrete findings, reuse accepted tests.
2. Complete backend command readiness: genuine software gaps in authority, provisioning, freshness, revocation, checkpoint publication, outage handling, result acceptance and activation eligibility/configuration across TCP, RTU, BACnet/IP.
3. Complete Edge runtime orchestration: intake, checkpoint sync, durable execution, recovery, result delivery and controlled enable/disable for all three protocols. Verify guarded synthetic execution, default-OFF and fail-closed behavior.
4. Complete React control integration: configuration, submission, approval, command states/errors/uncertainty/readback, administrator activation controls/status and tenant/site access.
5. Complete software integration acceptance: remaining persistence and backend–Edge–React boundaries; enabled/disabled/fail-closed behavior; focused Simulator/DEMO–PRODUCTION regression. Reuse accepted evidence.
6. Final source/branch review and commissioning handover: device configuration, exact command-execution ON/OFF procedure, verification and rollback instructions. Explicit software-complete/ready-for-commissioning conclusion when justified. Merge/deploy only with approval.

All six steps use synthetic transports, fixtures, temporary DBs where needed and local software integration, with no real-device connection. Hardware transport/effects/site qualification deferred to future commissioning.

## Current checkouts
BACKEND Windows Acer: qbitlab-bms-cloud-backend, branch 8-c7a3-qualification-closure-backend, HEAD 56d0d8cac0b65a61e6d9c76928d79fd53dd25987.
EDGE Ubuntu iMac: qbitlab-edge-controller-prod-i, branch 9-phase-2b3-multiprotocol-physical-activation, HEAD 205c6abd49802b2563e3755570371075c37a4aac.
FRONTEND Ubuntu MacBook Air: qbitlab-frontend, branch feat/package3-flexible-hvac-point-mapping, HEAD e0e99aeccaad280e80846876c4369be4b8c08916.
These are reported versions, not current independently inspected checkouts. Preserve all uncommitted work. Read AGENTS.md. Edge requires pre-edit approval.

## Accepted evidence — do not repeat without specific reason
TCP PAB v3 backend exports FC6/FC16 -> Edge synthetic durable execution/readback -> backend numeric result canonicalization passed.
RTU PAB v5 exports FC5/FC6/FC16 -> Edge -> backend canonicalization passed.
BACnet PAB v4 binary ON/OFF and analog setpoint -> Edge -> backend canonicalization passed.
These are offline synthetic exchange evidence, not production grant provenance, full DB receive paths or real hardware qualification.
Backend source verifies engineeringUnit accepted/stored/returned; current mapping-version enforcement and raw*scale+offset applied once. Numeric telemetry persists engineering values; no raw field. Boolean false preserved.
Multi-device telemetry guarded test passed: actual driver -> loop -> BackendClient JSON, custom types/scales, stale failed-point exclusion, unreadable-point non-access, independent controller/site isolation. Existing 150-reading bound reused.
Frontend point-editor suites: 66 passed.
Frontend temperature/WebSocket affected suites: 23 passed.
Backend WebSocket source: exact /topic/tenants/{tenantId}/sites/{siteId}/hvac-points; envelope configVersion, ISO Instant timestamp; engineering numeric/boolean/text readings; no initial/reconnect replay. No new replay/REST history feature needed.
User manual UI check reports monitoring working and no display in other sites. No captured live frames or database persistence proof claimed.
Simulator retained permanently and isolated from PRODUCTION.

## Outstanding source review (Step 1)
Edge production fix in edge_controller/core/physical_modbus_execution_lifecycle.py:
numeric result selection changed from binding_version == 3 to binding_version in {3,5} AND numeric_plan is not None.
tests/test_physical_modbus_rtu_pab_v5.py parameterized FC5/6/16 durable lifecycle, 3 passed. Preserve coil results, numeric acknowledgements, exact readback, persistence/no replay.
New Edge test-only harnesses:
tests/test_package3_pab_v3_offline_export.py (310 lines, 1 passed)
tests/test_package3_pab_v5_rtu_offline_export.py (356 lines, 1 passed)
tests/test_package3_pab_v4_bacnet_offline_export.py (409 lines, 1 passed)
tests/test_modbus_flexible_telemetry_pipeline.py added 179-line focused multi-device test, 1 passed.
tests/test_physical_modbus_runtime.py one-site fixture correction, containing module 10 passed.
Frontend fix: shared temperature selection in siteTemperature.ts and HvacWsTable.tsx; HvacWsTable.test.tsx updated. 34 insertions/12 deletions; 23 tests passed. Preserves engineering unit, legacy fallback and identity; no double scaling.
Backend new test-only exports: PabV3OfflineQualificationExportTest.java, PabV5RtuOfflineQualificationExportTest.java, PabV4BacnetOfflineQualificationExportTest.java.
Other pre-existing local modifications and untracked exports must remain intact; never print secrets.

## Immediate next task tomorrow
Step 1, first bounded review on EDGE Ubuntu iMac:
Read-only review of physical_modbus_execution_lifecycle.py and test_physical_modbus_rtu_pab_v5.py uncommitted fix. Review validated binding invariants preserving v2/v5 FC5 and v3/v5 FC6/16 behavior. Use existing three passing cases and returned backend validation; do not rerun absent a concrete uncovered concern. Report findings or no findings. No edits/stage/commit/push/merge/deploy or activation-readiness architecture review.
Then continue the remaining Step 1 items, one focused task at a time.
