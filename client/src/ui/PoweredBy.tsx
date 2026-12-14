import { ESF_LOGO_PATHS, ESF_LOGO_VIEWBOX } from './logoPaths';

/** "Powered by" + the eStore Factory logo in its own colours (red "e" mark, blue lettering), as on SellerQI. Used under the Refunzo logo in the sidebar and the loading splash. */
export function PoweredBy({ className = '' }: { className?: string }) {
  return (
    <div className={`rf-powered ${className}`.trim()}>
      <span>Powered by</span>
      <svg viewBox={ESF_LOGO_VIEWBOX} preserveAspectRatio="xMidYMid meet" role="img" aria-label="eStore Factory">
        <path d={ESF_LOGO_PATHS[0]} fill="#E43028" fillRule="evenodd" />
        <path d={ESF_LOGO_PATHS[1]} fill="#005090" fillRule="evenodd" />
      </svg>
    </div>
  );
}
