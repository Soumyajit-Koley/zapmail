import { Loader2 } from 'lucide-react';
import { GoogleIcon } from '@/components/common/GoogleIcon';
import { Button } from '@/components/ui';

export interface GoogleLoginButtonProps {
  onClick: () => void;
  isLoading: boolean;
  disabled: boolean;
}

export function GoogleLoginButton({
  onClick,
  isLoading,
  disabled,
}: GoogleLoginButtonProps) {
  return (
    <Button
      type="button"
      variant="soft"
      size="lg"
      fullWidth
      disabled={disabled || isLoading}
      aria-busy={isLoading}
      onClick={onClick}
      leftIcon={
        isLoading ? (
          <Loader2
            size={18}
            strokeWidth={2}
            className="animate-spin text-[var(--zm-color-primary)]"
            aria-hidden="true"
          />
        ) : (
          <GoogleIcon width={18} height={18} />
        )
      }
      className="text-[13px] font-medium"
    >
      {isLoading ? 'Connecting to Google...' : 'Login with Google'}
    </Button>
  );
}
