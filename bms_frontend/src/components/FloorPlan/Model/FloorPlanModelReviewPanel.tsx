import { BmsButton } from "@/components/UI";
import { elementNeedsReview, suitabilityNeedsReview, unresolvedElementCount, type GeometryDocument } from "./geometry";

type ReviewGroup = { label: string; elements: { key: string; label: string }[] };

export default function FloorPlanModelReviewPanel({
  geometry, selected, activeName, onConfirmElement, onChange, picking, groups, selection, onSelect, onConfirmSelection,
}: {
  geometry: GeometryDocument;
  selected?: { uncertain?: boolean; manualReview?: boolean };
  activeName: string;
  onConfirmElement: () => void;
  onChange: (geometry: GeometryDocument) => void;
  picking: boolean;
  groups: ReviewGroup[];
  selection: ReadonlySet<string>;
  onSelect: (selection: Set<string>) => void;
  onConfirmSelection: () => void;
}) {
  const { suitability, reviewConfirmed } = geometry;
  const unresolved = unresolvedElementCount(geometry);
  const allKeys = groups.flatMap(({ elements }) => elements.map(({ key }) => key));
  const reviewed = allKeys.length - unresolved;
  const suitabilityPending = suitabilityNeedsReview(suitability);

  return (
    <section aria-label="Administrator model review" className="space-y-2 rounded-xl border border-white/15 p-3 text-slate-200">
      <h3 className="font-semibold">Administrator review</h3>
      {selected && (elementNeedsReview(selected) ? (
        <>
          <p className="text-amber-200">
            {activeName} requires review.
            {selected.uncertain !== false && " Uncertain geometry."}
            {selected.manualReview !== false && " Manual review required."}
          </p>
          <BmsButton type="button" size="sm" variant="secondary" disabled={picking} onClick={onConfirmElement}>
            Confirm editing target
          </BmsButton>
        </>
      ) : <p>{activeName} reviewed.</p>)}
      <p>{reviewed} of {allKeys.length} reviewed. {unresolved} {unresolved === 1 ? "element requires" : "elements require"} review.</p>
      <progress className="w-full accent-cyan-400" aria-label="Element review progress" max={allKeys.length} value={reviewed} />
      <h4 className="font-medium">Bulk element review</h4>
      <div className="flex flex-wrap gap-2">
        <BmsButton type="button" size="sm" variant="secondary" disabled={picking}
          onClick={() => onSelect(new Set(allKeys))}>Select all elements</BmsButton>
        {groups.filter(({ label }) => label !== "boundary").map(({ label, elements }) => (
          <BmsButton key={label} type="button" size="sm" variant="secondary" disabled={picking || !elements.length}
            onClick={() => onSelect(new Set([...selection, ...elements.map(({ key }) => key)]))}>
            Select all {label}
          </BmsButton>
        ))}
        <BmsButton type="button" size="sm" variant="secondary" disabled={picking || !selection.size}
          onClick={() => onSelect(new Set())}>Clear review selection</BmsButton>
      </div>
      <div className="max-h-60 space-y-2 overflow-y-auto" role="group" aria-label="Elements to review">
        {groups.map(({ label, elements }) => (
          <div key={label} className="space-y-1">
            {elements.map(({ key, label }) => (
              <label key={key} className="flex items-start gap-2 break-all">
                <input type="checkbox" className="mt-1" checked={selection.has(key)} disabled={picking}
                  onChange={(event) => {
                    const next = new Set(selection);
                    if (event.target.checked) next.add(key);
                    else next.delete(key);
                    onSelect(next);
                  }} />
                {label}
              </label>
            ))}
          </div>
        ))}
      </div>
      <p>Confirm that you inspected every checked element on the source plan.</p>
      <BmsButton type="button" size="sm" variant="secondary" disabled={picking || !selection.size} onClick={onConfirmSelection}>
        Confirm checked elements
      </BmsButton>
      {suitabilityPending && (suitability?.classification === "architectural_candidate" ? (
        <BmsButton type="button" size="sm" variant="secondary" disabled={picking} onClick={() => onChange({
          ...geometry, suitability: { ...suitability, manualReview: false, uncertain: false }, reviewConfirmed: false,
        })}>
          Confirm architectural suitability
        </BmsButton>
      ) : <p className="text-amber-200">Publication requires a source classified as an architectural plan.</p>)}
      <label className="flex items-start gap-2">
        <input type="checkbox" className="mt-1" checked={reviewConfirmed === true && !unresolved && !suitabilityPending}
          disabled={picking || unresolved > 0 || suitabilityPending}
          onChange={(event) => onChange({ ...geometry, reviewConfirmed: event.target.checked })} />
        Confirm overall model review
      </label>
    </section>
  );
}
