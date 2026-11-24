import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { cn } from '@/utils/cn';
import type { SizeVariant } from '@/types/common';

export type ButtonVariant =
  | 'primary'
  | 'soft'
  | 'outline-pill'
  | 'ghost'
  | 'inline-brand';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: SizeVariant;
  fullWidth?: boolean;
  leftIcon?: ReactNode;
  rightIcon?: ReactNode;
}

const VARIANT_CLASS: Record<ButtonVariant, string> = {
  primary: 'zm-btn-primary',
  soft: 'zm-btn-soft',
  'outline-pill': 'zm-btn-outline-pill',
  ghost: 'zm-btn-ghost',
  'inline-brand': 'zm-btn-inline-brand',
};

const SIZE_CLASS: Record<SizeVariant, string> = {
  sm: 'zm-btn-sm',
  md: 'zm-btn-md',
  lg: 'zm-btn-lg',
};

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(
  (
    {
      variant = 'primary',
      size = 'md',
      fullWidth = false,
      leftIcon,
      rightIcon,
      className,
      type = 'button',
      children,
      ...rest
    },
    ref
  ) => {
    return (
      <button
        ref={ref}
        type={type}
        className={cn(
          'zm-btn',
          VARIANT_CLASS[variant],
          SIZE_CLASS[size],
          fullWidth && 'w-full',
          className
        )}
        {...rest}
      >
        {leftIcon ? <span className="shrink-0">{leftIcon}</span> : null}
        <span>{children}</span>
        {rightIcon ? <span className="shrink-0">{rightIcon}</span> : null}
      </button>
    );
  }
);

Button.displayName = 'Button';
