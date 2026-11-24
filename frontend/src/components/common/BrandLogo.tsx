import { memo } from 'react';
import { cn } from '@/utils/cn';

export interface BrandLogoProps {
  className?: string;
}

export const BrandLogo = memo(function BrandLogo({
  className,
}: BrandLogoProps) {
  return (
    <div
      className={cn('inline-flex items-center select-none', className)}
      aria-label="Zapmail"
    >
      <svg
        width="68"
        height="24"
        viewBox="0 0 68 24"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        aria-hidden="true"
      >
        {/* Geometric blocky wordmark proportions matching reference header */}
        <path
          fillRule="evenodd"
          clipRule="evenodd"
          d="M3 2H17L20 5V19L17 22H3L0 19V5L3 2ZM5 6V18H15V6H5Z"
          fill="#111827"
        />
        <path
          d="M24 2H29.5L38 14.2V2H43V22H37.8L29 9.5V22H24V2Z"
          fill="#111827"
        />
        <path
          fillRule="evenodd"
          clipRule="evenodd"
          d="M50 2H65L68 5V9H63V6H52V18H63V14H57V10H68V19L65 22H50L47 19V5L50 2Z"
          fill="#111827"
        />
      </svg>
    </div>
  );
});
