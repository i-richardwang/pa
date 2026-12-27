import type { ReactElement } from "react";

export function ProductIcon({ className }: { className?: string }): ReactElement {
  return (
    <svg aria-hidden="true" className={className} viewBox="0 0 100 100" fill="currentColor">
      <g transform="rotate(-35 50 50)">
        <rect x="6" y="23" width="25" height="56" rx="12.5" />
        <rect x="37.5" y="5" width="25" height="90" rx="12.5" />
        <rect x="69" y="23" width="25" height="25" rx="12.5" />
        <rect x="69" y="54" width="25" height="25" rx="12.5" />
      </g>
    </svg>
  );
}
