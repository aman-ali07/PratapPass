/**
 * `datetime-local` <-> UTC instant conversion for forms.
 *
 * `datetime-local` values are naive wall-clock strings; converting in the
 * BROWSER (before submit) bakes in the user's real UTC offset. A naive string
 * sent to the server would be parsed in the SERVER's timezone, shifting every
 * window for non-UTC campus clocks. The inverse exists so a rejected submit can
 * re-display what the user typed (KI-032).
 */
export function localToIso(value: string): string {
  if (!value) return "";
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? "" : parsed.toISOString();
}

export function isoToLocal(iso: string): string {
  if (!iso) return "";
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return "";
  const pad = (part: number) => String(part).padStart(2, "0");
  return `${parsed.getFullYear()}-${pad(parsed.getMonth() + 1)}-${pad(parsed.getDate())}T${pad(
    parsed.getHours(),
  )}:${pad(parsed.getMinutes())}`;
}
