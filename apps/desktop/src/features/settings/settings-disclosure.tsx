import type { ComponentProps } from 'react';
import { ChevronDown } from 'lucide-react';
import { Button } from '@atd/ui/components/button';
import { cn } from '@atd/ui/lib/utils';

/** The caller or a Radix CollapsibleTrigger supplies aria-expanded. */
export function SettingsDisclosure({
  children,
  className,
  section = false,
  ...props
}: ComponentProps<'button'> & { section?: boolean }) {
  return (
    <Button
      type="button"
      variant="link"
      size={section ? 'default' : 'xs'}
      className={cn(
        'h-auto max-w-full min-w-0 justify-start gap-1.5 self-start rounded-md border-0 px-0 text-left wrap-anywhere whitespace-normal hover:text-foreground hover:no-underline',
        section ? 'min-h-8 w-full font-semibold text-foreground' : 'min-h-6 text-muted-foreground',
        className,
      )}
      {...props}
    >
      <span className="min-w-0">{children}</span>
      <ChevronDown
        aria-hidden
        className={cn(
          'text-muted-foreground group-hover/button:text-foreground group-aria-expanded/button:rotate-180 motion-safe:transition-transform',
          section ? 'size-4' : 'size-3.5',
        )}
      />
    </Button>
  );
}
