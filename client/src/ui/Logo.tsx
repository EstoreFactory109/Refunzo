/**
 * The white MainLogo.png wordmark. The file has a large transparent margin (visible area 544x126 of 632x431), so `.ui-logo` crops it to the visible part;
 * `width` is the visible width in CSS units.
 */
export function Logo({ width = '130px', className = '' }: { width?: string; className?: string }) {
  return (
    <span className={`ui-logo ${className}`.trim()} style={{ ['--w' as string]: width }}>
      <img src="/app/images/MainLogo.png" alt="Refunzo" />
    </span>
  );
}
