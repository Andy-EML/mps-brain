import type { PartFlag } from '@mps/db/queries';
import { partsText, partsTitle } from '@/components/pm-status';
import { ToneBadge } from '@/components/tone-badge';
import { cn } from 'cn';

/** Amber `Parts: Drum M, Fuser` chip for a machine with parts at end of life; nothing when none are due. */
export function PmPartsChip({ parts, className }: { parts: PartFlag[]; className?: string }) {
  const text = partsText(parts);
  if (text === null) return null;
  return (
    <span title={partsTitle(parts)} className={cn('inline-flex max-w-full', className)}>
      <ToneBadge tone="warn" dot={false} className="px-2 py-0.5 text-[12px] whitespace-normal">
        {text}
      </ToneBadge>
    </span>
  );
}
