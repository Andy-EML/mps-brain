'use client';

import { useState } from 'react';
import { useFormStatus } from 'react-dom';
import { useRouter } from 'next/navigation';
import { Plus, RotateCcw } from 'lucide-react';
import {
  resetCustomerAction,
  searchCustomersAction,
  updateCustomerAction,
} from '@/app/(app)/settings/replenishment/actions';
import { CustomerSearch, PickedCustomer, useCustomerSearch } from '@/components/customer-search';
import {
  clearSettingsError,
  SettingsFields,
  SettingsFormError,
  SettingsSubmitButton,
  type SettingsField,
  type SettingsHint,
} from '@/components/settings-dialog';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';

const FIELDS: SettingsField[] = ['black', 'cyan', 'magenta', 'yellow', 'autoReplenish', 'spareBlack', 'alertsEnabled'];

export interface AddCustomerOverrideDialogProps {
  /** The defaults, shown as each field's hint: what the customer's devices get today. */
  initial: Partial<Record<SettingsField, SettingsHint>>;
  /** Customers that already have an override; picking one edits it. */
  existingIds: number[];
  /** A sentence for `?settingsError=` when `settingsFor=add`. */
  error?: string | null;
}

/**
 * *Add customer override*: find a Vantage customer (only those with a linked DRMS device — an
 * override on anyone else reaches no machine), then the same controls as every other settings
 * dialog. Saving posts to `updateCustomerAction`, the same upsert the row's Edit uses.
 */
export function AddCustomerOverrideDialog({ initial, existingIds, error }: AddCustomerOverrideDialogProps) {
  const [open, setOpen] = useState(false);
  const customerSearch = useCustomerSearch(searchCustomersAction);
  const { picked } = customerSearch;
  const router = useRouter();

  function onOpenChange(next: boolean) {
    setOpen(next);
    // Closing forgets the search, so reopening starts clean rather than on a stale customer.
    if (!next) customerSearch.reset();
  }

  async function save(formData: FormData) {
    // A known error comes back as a redirect, which rejects this await and keeps the dialog open
    // (with the picked customer) and the error inside it.
    await updateCustomerAction(formData);
    onOpenChange(false);
    clearSettingsError(router);
  }

  const alreadyHasOverride = picked !== null && existingIds.includes(picked.vantageId);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogTrigger render={<Button size="sm" className="bg-brand hover:bg-brand/90" />}>
        <Plus aria-hidden />
        Add customer override
      </DialogTrigger>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Add a customer override</DialogTitle>
          <DialogDescription>
            {picked
              ? 'Leave a field on Keep to leave it as it is. Inherit uses the default again.'
              : 'Find the customer by name or Vantage reference. Only customers with a linked device are listed.'}
          </DialogDescription>
        </DialogHeader>

        {picked ? (
          <form action={save} className="flex flex-col gap-4">
            <input type="hidden" name="vantageCustomerId" value={picked.vantageId} />
            <input type="hidden" name="settingsFor" value="add" />

            <PickedCustomer customer={picked} onChange={() => customerSearch.setPicked(null)} />
            {alreadyHasOverride ? (
              <p className="text-xs text-muted-foreground">
                This customer already has an override. Saving changes it.
              </p>
            ) : null}

            <SettingsFields fields={FIELDS} initial={initial} allowInherit isColour />

            <SettingsFormError error={error} />

            <DialogFooter>
              <SettingsSubmitButton label="Save" pendingLabel="Saving…" />
            </DialogFooter>
          </form>
        ) : (
          <CustomerSearch
            state={customerSearch}
            note={(c) => (existingIds.includes(c.vantageId) ? 'has an override' : null)}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

export interface ResetCustomerDialogProps {
  vantageCustomerId: number;
  customerName: string;
  deviceCount: number;
  /** The customer page posting this, so a refused reset lands back on it (see `customerReturn`). */
  returnTo?: string;
}

/**
 * A customer override's *Reset*: every field back to Inherit, which deletes the row. Confirmed
 * first — it changes what a whole site's machines do. Device-level settings are untouched.
 */
export function ResetCustomerDialog({
  vantageCustomerId,
  customerName,
  deviceCount: devices,
  returnTo,
}: ResetCustomerDialogProps) {
  const [open, setOpen] = useState(false);

  async function reset(formData: FormData) {
    await resetCustomerAction(formData);
    setOpen(false);
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={<Button variant="outline" size="sm" />}>
        <RotateCcw aria-hidden />
        Reset
      </DialogTrigger>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Reset {customerName} to the defaults?</DialogTitle>
          <DialogDescription>
            This removes every override for this customer, so{' '}
            {devices === 1 ? 'its linked device follows' : `its ${devices} linked devices follow`} the default
            settings again. Settings made on an individual device still apply.
          </DialogDescription>
        </DialogHeader>
        <form action={reset}>
          <input type="hidden" name="vantageCustomerId" value={vantageCustomerId} />
          {returnTo ? <input type="hidden" name="returnTo" value={returnTo} /> : null}
          <DialogFooter>
            <ResetButton />
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function ResetButton() {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" variant="destructive" disabled={pending}>
      {pending ? 'Resetting…' : 'Reset to defaults'}
    </Button>
  );
}
