import {
  ItemsPlaceholder,
  LoadingPlaceholder,
  TextPlaceholder,
} from '../../components/loading-placeholder';

/** Number of canonical doctor layers in `DOCTOR_LAYERS` (`diagnostics-model.ts`). */
const DOCTOR_LAYER_COUNT = 7;

/**
 * Pure inner shapes for the Diagnostics checks list: summary line over one titled group of
 * outlined rows per doctor layer. Wrap in a single `LoadingPlaceholder`.
 */
export function DoctorChecksShapes({ layers = DOCTOR_LAYER_COUNT }: { layers?: number }) {
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <TextPlaceholder size="xs" width="half" className="min-w-0 flex-1" />
        <TextPlaceholder size="xs" width="full" className="w-28 shrink-0" />
      </div>
      {Array.from({ length: layers }, (_, index) => (
        <div key={index} className="flex flex-col gap-2">
          <TextPlaceholder width="quarter" />
          <ItemsPlaceholder
            count={3}
            size="sm"
            variant="outline"
            trailing="badge-icon"
            rowClassName="items-start"
          />
        </div>
      ))}
    </>
  );
}

/**
 * The checks list while a run has nothing to show yet: the summary line over one titled group of
 * outlined rows per layer, in the list's own gaps and row size. It holds the list's place, so the
 * results replace it where they will appear instead of pushing Live probes down when they land.
 */
export function DoctorChecksPlaceholder({ label }: { label: string }) {
  return (
    <LoadingPlaceholder label={label} className="gap-5">
      <DoctorChecksShapes />
    </LoadingPlaceholder>
  );
}
