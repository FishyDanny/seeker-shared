// "St Leonards, Sydney NSW (14 km)": where a role is, and how far from home.
//
// The distance comes from the server (server/src/distance.ts): a straight line
// between suburb centres, from the suburb in USER.md's `- Location:` line. It
// is absent when the ad names only a region ("Sydney NSW"), and then nothing
// is shown rather than a number measured from the middle of Greater Sydney.

/** "14 km", or "under 1 km" for a role in the same suburb. */
export function distanceLabel(km: number): string {
  return km < 1 ? "under 1 km" : `${km.toLocaleString("en-AU")} km`;
}

export default function LocationText({
  location,
  distanceKm,
  className = "",
}: {
  location?: string;
  distanceKm?: number;
  className?: string;
}): JSX.Element {
  if (location === undefined || location.trim() === "") {
    return <span className={`text-slate-500 ${className}`}>Not stated</span>;
  }
  return (
    <span className={className} title={distanceKm === undefined ? location : `${location}, ${distanceLabel(distanceKm)} from home in a straight line`}>
      {location}
      {distanceKm !== undefined && <span className="whitespace-nowrap tabular-nums text-slate-600"> ({distanceLabel(distanceKm)})</span>}
    </span>
  );
}
