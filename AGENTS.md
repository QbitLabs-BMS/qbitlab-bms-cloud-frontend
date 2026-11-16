# QbitLabs — SINGLE Package 3

## Goal
Complete the software for Modbus TCP, Modbus RTU and BACnet/IP monitoring
and control, ready for future real-device commissioning. All remaining
software steps must be verifiable without connecting real devices.

## Fixed remaining sequence
1. Review outstanding fixes and qualification harnesses.
2. Complete backend command readiness.
3. Complete Edge runtime orchestration.
4. Complete React control integration.
5. Complete software integration acceptance.
6. Final review and commissioning handover.

Do not reorder, replace or extend these steps without the user's agreement.
Record progress accurately; do not claim another repository's work is complete.

## Frontend responsibilities
Reuse the existing configuration editor, API clients, authenticated
site-scoped WebSocket connections and control components.
Complete command submission/approval, result and uncertain-outcome states,
and administrator command-execution enable/disable controls/status against
verified backend contracts.
Normal activation of supported devices must not require source-code edits.

## Preserve working behavior
Preserve physical RTU temperature monitoring, custom points, engineering
values/units, Simulator functionality and DEMO/PRODUCTION isolation.
Maintain tenant/site/device separation and clear scoped telemetry on
site or connection changes.
Do not scale already-engineered backend numericValue again.
Do not restore removed Point Monitoring panels.

## Working rules
- One focused task at a time, within the approved scope.
- Inspect current status/diff and preserve unrelated local work.
- Before code edits, present exact files, proposed changes, side effects
  and focused validation; obtain explicit approval unless that exact edit
  plan has already been approved.
- Reuse completed work and accepted evidence. No repeated broad reviews,
  redundant tests, speculative features or architecture redesign.
- Verify current API contracts; do not invent fields or endpoints.
- Run only checks appropriate to the change. Documentation-only edits
  do not require application test suites.
- Keep secrets out of output.
- Review changes before commit, push or deployment. No merge/deployment
  without explicit approval.

## Activation and deployment
Physical command execution defaults OFF. Software must provide a supported,
authorized enable/disable workflow, tested synthetically, without bypassing
qualification or authority checks.
Real-device commissioning remains required before operating equipment.
AWS database separation is deferred and outside current work.

## Package 3 checkpoint
Before any Package 3 task, read:
docs/QbitLabs_Package3_Checkpoint_2026-11-14.md

Follow its agreed six-step sequence and reuse completed evidence.
Check current Git status and source before treating checkpoint versions
as current. Do not reorder or extend the plan without user agreement.
