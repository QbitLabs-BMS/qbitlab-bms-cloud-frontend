import { BmsButton } from "@/components/UI";
import { elementNeedsReview, suitabilityNeedsReview, unresolvedElementCount, type GeometryDocument } from "./geometry";

type ReviewGroup = { label: string; elements: { key: string; label: string; pending: boolean }[] };

export default function FloorPlanModelReviewPanel({
  geometry, selected, activeName, onConfirmElement, onChange, picking, groups, selection, onSelect, onConfirmSelection, buildingReview,
}: {
  geometry: GeometryDocument;
  selected?: { uncertain?: boolean; manualReview?: boolean };
  activeName: string;
  onConfirmElement: () => void;
  onChange: (geometry: GeometryDocument) => void;
  picking: boolean;
  buildingReview: boolean;
  groups: ReviewGroup[];
  selection: ReadonlySet<string>;
  onSelect: (selection: Set<string>) => void;
  onConfirmSelection: (keys: ReadonlySet<string>) => void;
}) {
  const { suitability, reviewConfirmed } = geometry;
  const unresolved = unresolvedElementCount(geometry);
  const allElements = groups.flatMap(({ elements }) => elements);
  const pendingKeys = new Set(allElements.filter(({ pending }) => pending).map(({ key }) => key));
  const checkedPending = new Set([...selection].filter((key) => pendingKeys.has(key)));
  const reviewed = allElements.length - unresolved;
  const suitabilityPending = suitabilityNeedsReview(suitability);

  return (
    <section aria-label="Administrator model review" className="space-y-2 rounded-xl border border-white/15 p-3 text-slate-200">
      <h3 className="font-semibold">Review the drawing</h3>
      {buildingReview && <p>You can review this floor as part of the full building review. Use the controls below to record a separate floor review.</p>}
      <p>{reviewed} of {allElements.length} reviewed. {unresolved} {unresolved === 1 ? "item marked" : "items marked"} for review.</p>
      <progress className="w-full accent-cyan-400" aria-label="Element review progress" max={allElements.length} value={reviewed} />
      {unresolved > 0 && <>
        <p>Compare the walls, rooms, doors, windows and building outline with the source drawing. Confirm all remaining items once you have checked them.</p>
        <BmsButton type="button" size="sm" variant="secondary" disabled={picking}
          onClick={() => onConfirmSelection(pendingKeys)}>Confirm all remaining items</BmsButton>
        <details className="space-y-2">
          <summary className="cursor-pointer">Review selected items</summary>
          {selected && elementNeedsReview(selected) && (
            <BmsButton type="button" size="sm" variant="secondary" disabled={picking} onClick={onConfirmElement}>
              Confirm {activeName}
            </BmsButton>
          )}
          <div className="flex flex-wrap gap-2">
            {groups.filter(({ label, elements }) => label !== "boundary" && elements.some(({ pending }) => pending))
              .map(({ label, elements }) => (
                <BmsButton key={label} type="button" size="sm" variant="secondary" disabled={picking}
                  onClick={() => onSelect(new Set([...selection, ...elements.filter(({ pending }) => pending).map(({ key }) => key)]))}>
                  Select all {label} needing review
                </BmsButton>
              ))}
            <BmsButton type="button" size="sm" variant="secondary" disabled={picking || !checkedPending.size}
              onClick={() => onSelect(new Set())}>Clear review selection</BmsButton>
          </div>
          <div className="max-h-60 space-y-1 overflow-y-auto" role="group" aria-label="Elements to review">
            {allElements.filter(({ pending }) => pending).map(({ key, label }) => (
              <label key={key} className="flex items-start gap-2 break-words">
                <input type="checkbox" className="mt-1" checked={checkedPending.has(key)} disabled={picking}
                  onChange={(event) => {
                    const next = new Set(checkedPending);
                    if (event.target.checked) next.add(key);
                    else next.delete(key);
                    onSelect(next);
                  }} />
                {label}
              </label>
            ))}
          </div>
          <BmsButton type="button" size="sm" variant="secondary" disabled={picking || !checkedPending.size}
            onClick={() => onConfirmSelection(checkedPending)}>Confirm checked items</BmsButton>
        </details>
      </>}
      {suitabilityPending && (suitability?.classification === "architectural_candidate" ? (
        <BmsButton type="button" size="sm" variant="secondary" disabled={picking} onClick={() => onChange({
          ...geometry, suitability: { ...suitability, manualReview: false, uncertain: false }, reviewConfirmed: false,
        })}>
          Confirm this is an architectural floor plan
        </BmsButton>
      ) : <p className="text-amber-200">Publication requires a source classified as an architectural plan.</p>)}
      <label className="flex items-start gap-2">
        <input type="checkbox" className="mt-1" checked={reviewConfirmed === true && !unresolved && !suitabilityPending}
          disabled={picking || unresolved > 0 || suitabilityPending}
          onChange={(event) => onChange({ ...geometry, reviewConfirmed: event.target.checked })} />
        I reviewed the full floor model
      </label>
    </section>
  );
}
