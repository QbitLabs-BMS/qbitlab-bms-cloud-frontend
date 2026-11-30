import { BmsButton } from "@/components/UI";
import { elementNeedsReview, suitabilityNeedsReview, unresolvedElementCount, type GeometryDocument } from "./geometry";

export default function FloorPlanModelReviewPanel({ geometry, selected, onConfirmElement, onChange, picking }: {
  geometry: GeometryDocument;
  selected?: { uncertain?: boolean; manualReview?: boolean };
  onConfirmElement: () => void;
  onChange: (geometry: GeometryDocument) => void;
  picking: boolean;
}) {
  const { suitability, reviewConfirmed } = geometry;
  const unresolved = unresolvedElementCount(geometry);
  const suitabilityPending = suitabilityNeedsReview(suitability);

  return (
    <section aria-label="Administrator model review" className="space-y-2 rounded-xl border border-white/15 p-3 text-slate-200">
      <h3 className="font-semibold">Administrator review</h3>
      {selected && (elementNeedsReview(selected) ? (
        <>
          <p className="text-amber-200">
            Selected element requires review.
            {selected.uncertain !== false && " Uncertain geometry."}
            {selected.manualReview !== false && " Manual review required."}
          </p>
          <BmsButton type="button" size="sm" variant="secondary" disabled={picking} onClick={onConfirmElement}>
            Confirm selected element
          </BmsButton>
        </>
      ) : <p>Selected element reviewed.</p>)}
      <p>{unresolved} {unresolved === 1 ? "element requires" : "elements require"} review.</p>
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
