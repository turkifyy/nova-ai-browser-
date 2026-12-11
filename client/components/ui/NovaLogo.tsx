import React from 'react';

interface NovaLogoProps {
  className?: string;
}

/**
 * Original geometric prism + browser frame emblem for NOVA AI Browser.
 */
export const NovaLogo: React.FC<NovaLogoProps> = ({ className = 'w-7 h-7' }) => (
  <svg
    viewBox="0 0 32 32"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    className={className}
    aria-hidden="true"
  >
    <rect
      x="2"
      y="2"
      width="28"
      height="28"
      rx="7"
      fill="var(--nova-cta-bg)"
      stroke="var(--nova-border-strong)"
      strokeWidth="1.25"
    />
    <path
      d="M9.5 22V10L16 18.5L22.5 10V22"
      stroke="var(--nova-cta-fg)"
      strokeWidth="2.1"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
    <circle cx="22.5" cy="9.5" r="2.25" fill="var(--nova-accent)" />
  </svg>
);
