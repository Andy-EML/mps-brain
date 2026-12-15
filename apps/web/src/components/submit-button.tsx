'use client';

import type { ComponentProps } from 'react';
import { useFormStatus } from 'react-dom';
import { cn } from 'cn';
import { Button } from '@/components/ui/button';

export interface SubmitButtonProps {
  label: string;
  /** Shown, with the button disabled, while the form is submitting. */
  pendingLabel: string;
  variant?: 'default' | 'outline' | 'destructive';
  size?: ComponentProps<typeof Button>['size'];
  disabled?: boolean;
  ariaLabel?: string;
  className?: string;
  /** Asked with the browser's confirm before submitting. */
  confirm?: string;
}

/** A form's submit button. It must be inside the form, so `useFormStatus` can see it submitting. */
export function SubmitButton({ label, pendingLabel, variant = 'default', size, disabled, ariaLabel, className, confirm }: SubmitButtonProps) {
  const { pending } = useFormStatus();
  return (
    <Button
      type="submit"
      variant={variant}
      size={size}
      disabled={pending || disabled}
      aria-label={ariaLabel}
      className={cn(variant === 'default' && 'bg-brand hover:bg-brand/90', className)}
      onClick={(e) => {
        if (confirm && !window.confirm(confirm)) e.preventDefault();
      }}
    >
      {pending ? pendingLabel : label}
    </Button>
  );
}

/** A dialog form's refusal, announced to screen readers. Nothing when there is no error. */
export function FormError({ error }: { error?: string | null }) {
  return error ? (
    <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">
      {error}
    </p>
  ) : null;
}
