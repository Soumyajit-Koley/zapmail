import { memo, useEffect, useState } from 'react';
import { cn } from '@/utils/cn';

export type AvatarSize = 'sm' | 'md' | 'lg';

export interface AvatarProps {
  src?: string | null;
  name?: string | null;
  size?: AvatarSize;
  className?: string;
}

const SIZE_CLASSES: Record<AvatarSize, string> = {
  sm: 'h-8 w-8 text-xs',
  md: 'h-9 w-9 text-[13px]',
  lg: 'h-10 w-10 text-sm',
};

function getInitials(name?: string | null): string {
  if (!name) return '?';
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  const first = parts[0]?.[0] ?? '';
  const second = parts.length > 1 ? (parts[1]?.[0] ?? '') : '';
  return `${first}${second}`.toUpperCase() || '?';
}

export const Avatar = memo(function Avatar({
  src,
  name,
  size = 'md',
  className,
}: AvatarProps) {
  const [imageFailed, setImageFailed] = useState(false);

  useEffect(() => {
    setImageFailed(false);
  }, [src]);

  const showImage = Boolean(src) && !imageFailed;

  if (showImage && src) {
    return (
      <img
        src={src}
        alt={name ? `${name} avatar` : 'User avatar'}
        onError={() => setImageFailed(true)}
        className={cn(
          'shrink-0 rounded-full object-cover bg-[var(--zm-bg-surface-subtle)]',
          SIZE_CLASSES[size],
          className
        )}
      />
    );
  }

  return (
    <span
      role="img"
      aria-label={name ? `${name} avatar` : 'User avatar'}
      className={cn(
        'inline-flex shrink-0 items-center justify-center rounded-full bg-[var(--zm-color-avatar-green)] font-semibold text-[var(--zm-text-inverse)] select-none',
        SIZE_CLASSES[size],
        className
      )}
    >
      {getInitials(name)}
    </span>
  );
});
