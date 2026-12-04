import { Fragment, cache } from 'react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { ArrowLeft, Boxes, EyeOff } from 'lucide-react';
import { notFound } from 'next/navigation';
import {
  getCounterHistory,
  getCustomerContact,
  getDevice,
  getDeviceContact,
  getDeviceParts,
  getDeviceSettings,
  getDeviceShelfOffer,
  getDeviceYield,
  getEquipmentPm,
  getHiddenDevice,
  getOtherDealerControl,
  getPmSettings,
  getSelfManaged,
  getYieldCheckForProposals,
  listAlerts,
  listDeviceAlarms,
  listDeviceOrders,
  listDeviceReplenishment,
  listServiceCalls,
  listShelfForDevice,
  listShelfSummariesByIds,
  previewSelfManaged,
  type AlertRow,
  type DeviceOrders,
} from '@mps/db/queries';
import { cn } from 'cn';
import { acknowledgeAlertAction } from '@/app/(app)/alerts/actions';
import { AlarmGroups } from '@/components/alarm-groups';
import { Breadcrumb } from '@/components/breadcrumb';
import { CopyText } from '@/components/copy-text';
import { CounterTable } from '@/components/counter-table';
import { CustomerContact } from '@/components/customer-contact';
import { VantageNoteSearch } from '@/components/vantage-note-search';
import { DetailCard, DetailRow } from '@/components/detail-card';
import { HideDeviceDialog, UnhideDeviceButton } from '@/components/hide-device';
import { counterHistoryRows, groupAlarms, meterChannels, rawString } from '@/components/device-detail';
import { OtherDealerControl } from '@/components/other-dealer-control';
import { OrderHistory } from '@/components/order-history';
import { PageHeader } from '@/components/page-header';
import { PartsPanel } from '@/components/parts-panel';
import { PmCard } from '@/components/pm-card';
import { ProfitabilityCard } from '@/components/profitability-card';
import { replenishmentErrorMessage } from '@/components/replenishment';
import { ServiceCallsCard } from '@/components/service-calls-card';
import { SelfManagedBadge } from '@/components/self-managed-badge';
import { SelfManagedSwitch } from '@/components/self-managed-switch';
import { ReplenishmentCard } from '@/components/replenishment-card';
import { coveredColours, shelfHref } from '@/components/shelf';
import { customerHref } from '@/components/customers';
import { deviceStatusLabel, hasRecentAlarm, newCartridgeNote, tonerChannels } from '@/components/toner';
import { ToneBadge } from '@/components/tone-badge';
import { TonerTile } from '@/components/toner-tile';
import { TonerYieldCard } from '@/components/toner-yield-card';
import { YieldChecksProvider, type YieldChecks } from '@/components/yield-note';
import { requireUser } from '@/lib/auth';
import { getDb } from '@/lib/db';
import { devicePageHref, resolveDeviceOrigin } from '@/lib/device-origin';
import { formatDate, formatDateTime, formatNumber, formatRelative, pluralise } from '@/lib/format';
import { hideErrorMessage } from '@/lib/hide-device';
import { hrefWith } from '@/lib/href';
import { settingsErrorMessage } from '@/lib/settings-form';
import { shelfErrorMessage } from '@/lib/shelf-form';

/** One device read per request, shared by generateMetadata and the page. */
const loadDevice = cache((id: string) => getDevice(getDb(), id));

/** The tab title names the device. Signed-out requests are redirected before any lookup. */
export async function generateMetadata({ params }: PageProps<'/devices/[id]'>): Promise<Metadata> {
  await requireUser();
  const { id } = await params;
  const detail = await loadDevice(id);
  return { title: `${detail ? detail.displayName : 'Device'} · MPS Dashboard` };
}

/** Rows in the counter-history table, per the brief. */
const HISTORY_ROWS = 30;
/**
 * How far back to ask for counter history. `getCounterHistory` defaults to 90 days; a device that
 * has been quiet for longer would then show an empty history table under populated meter tiles,
 * which reads as a bug. A year covers everything the snapshot table holds.
 */
const HISTORY_DAYS = 365;
/** Alarms are cheap and a device rarely has many; 200 is far above the busiest device we hold (9). */
const ALARM_LIMIT = 200;
/** Orders shown in the table, per the brief. The per-colour headline looks further back itself. */
const ORDER_LIMIT = 10;

/** An unlinked device has no Vantage equipment id, so it can have no orders. */
const NO_ORDERS: DeviceOrders = {
  orders: [],
  lastByColour: { black: null, cyan: null, magenta: null, yellow: null, waste: null },
};

const LINK_METHOD: Record<string, string> = {
  erp_id: 'ERP id match',
  serial: 'Serial match',
  manual: 'Linked by hand',
};

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/**
 * The "No meter reading since …" banner, with Task 8's acknowledge action wired into it.
 *
 * Says what we actually know — DRMS collected no counter set — rather than "offline". When an
 * alarm has arrived inside the last 24 h it says so too: the alarm feed refreshes every ~27 min,
 * so that is proof the device is reaching CSRC and only the meter reading is missing.
 */
function NoMeterReadingBanner({ alert, reachingCsrc, lastAlarmAt, now }: {
  alert: AlertRow;
  reachingCsrc: boolean;
  lastAlarmAt: Date | null;
  now: Date;
}) {
  const since = alert.lastSeenReportAt ?? alert.firstDetectedAt;
  // Only the box and the headline take the tone; putting it on the container would tint the
  // Acknowledge button too, which inherits its colour.
  const box = reachingCsrc ? 'border-warn/30 bg-warn/5' : 'border-critical/25 bg-critical/5';
  return (
    <div className={cn('mb-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border px-5 py-4', box)}>
      <div className="min-w-0">
        <p className={cn('text-[15px] font-medium', reachingCsrc ? 'text-warn' : 'text-critical')}>
          No meter reading since {formatDateTime(since)}
          {reachingCsrc && lastAlarmAt
            ? `, but an alarm arrived ${formatRelative(lastAlarmAt, now)}, so the device is reaching CSRC`
            : null}
        </p>
        <p className="mt-0.5 text-[13px] text-muted-foreground">
          Open since {formatDateTime(alert.firstDetectedAt)}
          {alert.acknowledgedAt
            ? ` · acknowledged ${formatRelative(alert.acknowledgedAt)}${
                alert.acknowledgedByName ? ` by ${alert.acknowledgedByName}` : ''
              }`
            : null}
        </p>
      </div>
      {alert.acknowledgedAt ? null : (
        // Acknowledging in place, rather than sending the operator to /alerts to find the row they
        // are already looking at. A plain form, so it works without JavaScript.
        <form action={acknowledgeAlertAction} className="shrink-0">
          <input type="hidden" name="alertId" value={alert.id} />
          <input type="hidden" name="drmsId" value={alert.drmsId} />
          <button
            type="submit"
            className="rounded-lg border border-line bg-card px-3.5 py-2 text-sm font-medium hover:bg-muted"
          >
            Acknowledge
          </button>
        </form>
      )}
    </div>
  );
}

function Card({
  title,
  meta,
  action,
  children,
  bare,
}: {
  title: string;
  meta?: string | null;
  action?: React.ReactNode;
  children: React.ReactNode;
  /** True when the body supplies its own padding (tables run to the card edge). */
  bare?: boolean;
}) {
  return (
    <section className="rounded-xl border border-line bg-card">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 px-5 py-4">
        <h2 className="text-[15px] font-medium">
          {title}
          {meta ? <span className="ml-3 text-[13px] font-normal text-muted-foreground">{meta}</span> : null}
        </h2>
        {action}
      </div>
      <div className={bare ? '' : 'px-5 pb-5'}>{children}</div>
    </section>
  );
}

function Meter({ label, value }: { label: string; value: number | null }) {
  return (
    <div className="rounded-lg border border-line bg-page/60 px-4 py-3.5">
      <p className="text-[13px] text-muted-foreground">{label}</p>
      <p className="mt-2 text-[26px] leading-none font-semibold tabular">{formatNumber(value)}</p>
    </div>
  );
}

export default async function DeviceDetailPage({ params, searchParams }: PageProps<'/devices/[id]'>) {
  // First statement on purpose: the layout's own `requireUser()` does not gate this page, because
  // Next fetches layout and page data concurrently.
  const user = await requireUser();

  const { id } = await params;
  const query = await searchParams;
  const showAllAlarms = first(query.alarms) === 'all';
  // The list this page was opened from (`?from=orders&back=/orders?tab=rejected`), for the
  // breadcrumb root and the Back link. Unknown or missing means the Devices list.
  const fromParam = first(query.from);
  const backParam = first(query.back);
  const origin = resolveDeviceOrigin(fromParam, backParam);
  const settingsErrorCode = first(query.settingsError);
  const settingsError = settingsErrorCode ? settingsErrorMessage(settingsErrorCode) : null;
  // From approve/reject on the Replenishment card (the same actions as /orders).
  const decisionErrorCode = first(query.error);
  const decisionError = decisionErrorCode ? replenishmentErrorMessage(decisionErrorCode) : null;
  const hideErrorCode = first(query.hideError);
  const hideError = hideErrorCode ? hideErrorMessage(hideErrorCode) : null;
  const shelfErrorCode = first(query.shelfError);
  const shelfError = shelfErrorCode ? shelfErrorMessage(shelfErrorCode) : null;

  const db = getDb();
  const detail = await loadDevice(id);
  if (!detail) notFound();

  const vantageEquipmentId = detail.link.vantageEquipmentId;
  // The meters this device has: a mono device never reports `Full Color:Total`, so the page does
  // not ask for it either — nothing downstream can then put an all-em-dash Colour column back.
  const meters = meterChannels(detail.device.isColour);
  const [history, alarms, alerts, orders, settings, replenishment, shelfLink, hidden] = await Promise.all([
    getCounterHistory(db, id, meters.map((m) => m.counter), HISTORY_DAYS),
    listDeviceAlarms(db, id, { limit: ALARM_LIMIT }),
    listAlerts(db, { drmsId: id }),
    // Orders hang off the Vantage equipment, so an unlinked device simply has none.
    vantageEquipmentId == null
      ? Promise.resolve(NO_ORDERS)
      : listDeviceOrders(db, vantageEquipmentId, { limit: ORDER_LIMIT }),
    getDeviceSettings(db, id),
    listDeviceReplenishment(db, id),
    listShelfForDevice(db, id),
    getHiddenDevice(db, id),
  ]);
  // The shelf's holdings say which consumables it takes off normal replenishment.
  const [shelf] = shelfLink ? await listShelfSummariesByIds(db, [shelfLink.shelfId]) : [];
  const shelfOffer = shelfLink ? null : await getDeviceShelfOffer(db, id);
  // Toner yield: the card below, and the "Last ordered … · N pages since" line on each live proposal.
  // Preventive maintenance hangs off the Vantage equipment too; an unlinked device has none.
  // Wear parts: DRMS parts alarms + parts fitted on Vantage visits (the 2026-11-26 parts-status plan).
  const customerId = detail.device.vantageCustomerId;
  const [tonerYield, yieldCheckMap, pm, pmSettings, dealerControl, parts, contact, selfManagedInfo, selfManagedPreview, serviceCalls] = await Promise.all([
    getDeviceYield(db, id),
    getYieldCheckForProposals(
      db,
      replenishment.proposals.filter((p) => p.status === 'pending' || p.status === 'approved').map((p) => p.id),
    ),
    vantageEquipmentId == null ? Promise.resolve(null) : getEquipmentPm(db, vantageEquipmentId),
    getPmSettings(db),
    // Who services the device's site for PM; none for a device with no Vantage customer.
    detail.device.vantageCustomerId == null ? Promise.resolve(null) : getOtherDealerControl(db, detail.device.vantageCustomerId),
    // A parts failure must not take the whole device page down; the card says so instead.
    getDeviceParts(db, { drmsEquipmentId: id, vantageEquipmentId }, new Date()).catch((err: unknown) => {
      console.error('getDeviceParts failed', err);
      return null;
    }),
    // The customer's phone (or its head office's), contacts, and the machine's plus the customer's Vantage alert notes.
    vantageEquipmentId != null
      ? getDeviceContact(db, { vantageEquipmentId })
      : detail.device.vantageCustomerId != null
        ? getCustomerContact(db, detail.device.vantageCustomerId)
        : Promise.resolve(null),
    // The Self-managed switch in the header: the device's customer (site), as on the customer page.
    customerId == null ? Promise.resolve(null) : getSelfManaged(db, customerId),
    customerId == null ? Promise.resolve(null) : previewSelfManaged(db, customerId),
    // The machine's last Vantage service calls; an unlinked device gets no card (as Profitability).
    vantageEquipmentId == null ? Promise.resolve(null) : listServiceCalls(db, vantageEquipmentId),
  ]);
  const yieldChecks: YieldChecks = Object.fromEntries(yieldCheckMap);
  const orderRefs: Record<number, string | null> = Object.fromEntries(orders.orders.map((o) => [o.vantageId, o.reference]));

  const { device, record, link } = detail;
  const now = new Date();
  const status = deviceStatusLabel(device, now);
  const historyRows = counterHistoryRows(history, meters, HISTORY_ROWS);
  const { groups, hiddenCount } = groupAlarms(alarms, showAllAlarms);
  // Stored type name; it means "no meter reading collected", not "unreachable".
  const noReadingAlert = alerts.find((a) => a.type === 'offline');
  const reachingCsrc = hasRecentAlarm(device, now);

  const name = detail.displayName;
  const customer = link.customerName ?? device.customerName ?? 'Unknown customer';
  const comServer = rawString(detail.drmsRaw, 'CsrcComServerId');
  const csrcId = rawString(detail.drmsRaw, 'CsrcId');
  const readAt = detail.latestSnapshotAt ?? device.lastCounterAt;
  // Only the cartridges this device has: a mono device has one tile, not four, and asking about
  // CMY here would drop a healthy mono device into the "no counter set yet" empty state below.
  const channels = tonerChannels(device);
  const hasCounters = channels.some((c) => device.toner[c.key] != null);
  const hasMeters = meters.some((m) => device.meters[m.key] != null);

  const subtitleParts: React.ReactNode[] = [
    // The site, linked to its customer page.
    device.vantageCustomerId != null ? (
      <Link href={customerHref(device.vantageCustomerId)} className="font-medium text-brand hover:underline">
        {customer}
      </Link>
    ) : null,
    device.model,
    device.serial ? (
      <>
        Serial <CopyText text={device.serial} />
      </>
    ) : null,
    device.status,
    // The brief writes this as "COM <server>", but every real value already begins with COM
    // (`COM_GB502`, `DEFCNTCOM_GB500`), and "COM COM_GB502" reads like a stutter.
    comServer,
  ].filter(Boolean);
  const subtitle = subtitleParts.map((part, i) => (
    <Fragment key={i}>
      {i > 0 ? ' · ' : null}
      {part}
    </Fragment>
  ));

  return (
    <>
      <Breadcrumb
        className="mb-3"
        items={[
          { label: origin.label, href: origin.href },
          { label: customer, href: device.vantageCustomerId != null ? customerHref(device.vantageCustomerId) : undefined },
          { label: name },
        ]}
      />

      <Link
        href={origin.href}
        className="mb-4 inline-flex items-center gap-1.5 text-[13px] font-medium text-brand hover:underline"
      >
        <ArrowLeft aria-hidden className="size-3.5" />
        Back to {origin.label}
      </Link>

      {hideError ? (
        <p role="alert" className="mb-5 rounded-xl bg-critical/5 px-5 py-3 text-[13px] text-critical">
          {hideError}
        </p>
      ) : null}

      {/* Still opens from a link or search, but says plainly that the rest of the app ignores it. */}
      {hidden ? (
        <div className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-muted px-5 py-4">
          <div className="flex min-w-0 items-start gap-3">
            <EyeOff aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
            <div className="min-w-0">
              <p className="text-[15px] font-medium">
                Hidden{hidden.hiddenBy ? ` by ${hidden.hiddenBy}` : ''} on {formatDate(hidden.hiddenAt)}
                {hidden.reason ? <span className="font-normal"> — “{hidden.reason}”</span> : null}
              </p>
              <p className="mt-0.5 text-[13px] text-muted-foreground">
                Left out of the device lists, Fleet overview, reconnecting and link issues; no toner proposals or
                alerts. Nothing was sent to DRMS.
              </p>
            </div>
          </div>
          <UnhideDeviceButton drmsId={device.drmsId} from={fromParam} back={backParam} />
        </div>
      ) : null}

      {noReadingAlert ? (
        <NoMeterReadingBanner
          alert={noReadingAlert}
          reachingCsrc={reachingCsrc}
          lastAlarmAt={device.lastAlarmAt}
          now={now}
        />
      ) : null}

      <PageHeader
        title={name}
        badge={
          <>
            <ToneBadge tone={status.tone}>{status.text}</ToneBadge>
            {/* Still monitored, but never counts towards "Needs toner" or raises a proposal. */}
            {hidden ? <ToneBadge tone="muted">Hidden</ToneBadge> : null}
            {/* The customer keeps its own toner: no proposals of any kind. Opens the customer page. */}
            <SelfManagedBadge source={device.selfManagedSource} vantageCustomerId={device.vantageCustomerId} />
            {settings && !settings.autoReplenish.value ? (
              <ToneBadge tone="muted">Manual replenishment</ToneBadge>
            ) : null}
            {shelfLink ? (
              <Link href={shelfHref(shelfLink.shelfId, devicePageHref(device.drmsId, { from: fromParam, back: backParam }))} className="rounded-full hover:opacity-80">
                <ToneBadge tone="muted" dot={false}>
                  <Boxes aria-hidden className="size-3.5" />
                  Site stock: {shelfLink.siteName} · {shelfLink.familyName}
                </ToneBadge>
              </Link>
            ) : null}
          </>
        }
        subtitle={subtitle}
        actions={
          dealerControl || !hidden || selfManagedInfo ? (
            <div className="flex flex-wrap items-center gap-2">
              {customerId != null && selfManagedInfo && selfManagedPreview ? (
                <SelfManagedSwitch
                  vantageCustomerId={customerId}
                  customerName={customer}
                  on={selfManagedInfo.source === 'site'}
                  viaHeadOffice={selfManagedInfo.source === 'head_office' ? selfManagedInfo.headOffice : null}
                  preview={selfManagedPreview}
                />
              ) : null}
              {dealerControl ? (
                <OtherDealerControl
                  // Remounts from the saved state after a save.
                  key={`${dealerControl.ownOverride}|${dealerControl.ownDealerName}`}
                  vantageCustomerId={dealerControl.vantageCustomerId}
                  customerName={dealerControl.customerName}
                  ownOverride={dealerControl.ownOverride}
                  ownDealerName={dealerControl.ownDealerName}
                  effective={dealerControl.effective}
                  defaultInfo={dealerControl.defaultInfo}
                  suggestions={dealerControl.suggestions}
                  isHeadOffice={dealerControl.isHeadOffice}
                />
              ) : null}
              {hidden ? null : <HideDeviceDialog drmsId={device.drmsId} name={name} from={fromParam} back={backParam} />}
            </div>
          ) : null
        }
      />

      {contact ? <CustomerContact contact={contact} showSource className="-mt-3 mb-5 max-w-3xl" /> : null}

      <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_340px]">
        <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4">
          <Card
            title="Toner levels"
            meta={readAt ? `Read ${formatRelative(readAt, now)}` : 'No reading yet'}
          >
            {hasCounters ? (
              // The grid keeps its four columns whatever the device has, so a tile is the same size
              // on a mono device as on a colour one rather than stretching to fill the card.
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                {channels.map((channel) => (
                  <TonerTile
                    key={channel.key}
                    label={channel.label}
                    fillClassName={channel.className}
                    level={device.toner[channel.key]}
                    note={newCartridgeNote(device.tonerNew?.[channel.key])}
                  />
                ))}
              </div>
            ) : (
              <p className="py-6 text-center text-sm text-muted-foreground">
                DRMS has not returned a counter set for this device yet, so there are no toner levels to show.
              </p>
            )}
            {/* DRMS reports no waste-bottle percentage, so the mockup's fifth tile has no source.
                Waste is covered instead by the alarms card below (TO / TR codes). Only worth
                saying when there are tiles for it to sit under. */}
            {hasCounters ? (
              <p className="mt-3 text-[12px] text-muted-foreground">
                DRMS reports no waste-bottle level — waste shows up as an alarm below.
              </p>
            ) : null}
          </Card>

          <Card title="Meters" meta={readAt ? formatDateTime(readAt) : null}>
            {/* Three columns whatever the device reports, so a mono device's two tiles keep the
                same size as every other device's rather than stretching across the card. */}
            <div className="grid gap-3 sm:grid-cols-3">
              {meters.map((meter) => (
                <Meter key={meter.key} label={meter.label} value={device.meters[meter.key]} />
              ))}
            </div>
            {hasMeters ? null : (
              <p className="mt-3 text-[12px] text-muted-foreground">
                No meter readings collected yet — a device reports these once CSRC has connected.
              </p>
            )}
          </Card>

          <Card title="Parts" meta={parts?.familyName ? `${parts.familyName} family` : null}>
            {/* Toner is the card above, so the panel leaves its bars out here. */}
            {parts ? (
              <PartsPanel data={parts} showToner={false} />
            ) : (
              <p className="text-[13px] text-muted-foreground">Parts unavailable</p>
            )}
          </Card>

          <Card
            title="Consumables & alarms"
            meta={`${formatNumber(alarms.length)} ${pluralise(alarms.length, 'alarm')} on record`}
            bare
            action={
              hiddenCount > 0 || showAllAlarms ? (
                <Link
                  // Keeps from/back, so the Back link still knows where this page was opened from.
                  href={hrefWith(`/devices/${encodeURIComponent(id)}`, {
                    alarms: showAllAlarms ? undefined : 'all',
                    from: fromParam,
                    back: backParam,
                  })}
                  scroll={false}
                  className="text-sm font-medium text-brand hover:underline"
                >
                  {showAllAlarms
                    ? 'Hide jams and service calls'
                    : `Show all (${formatNumber(hiddenCount)} more)`}
                </Link>
              ) : null
            }
          >
            {groups.length > 0 ? (
              <AlarmGroups groups={groups} className="border-t border-line" />
            ) : (
              <p className="border-t border-line px-5 py-10 text-center text-sm text-muted-foreground">
                {alarms.length > 0
                  ? 'Only jams and service calls on record — use “Show all” to see them.'
                  : 'No alarms received for this device.'}
              </p>
            )}
          </Card>

          <Card
            title="Consumable orders"
            meta={
              vantageEquipmentId == null
                ? 'Not linked to Vantage'
                : orders.orders.length > 0
                  ? `Last ${formatNumber(orders.orders.length)} ${pluralise(orders.orders.length, 'order')}`
                  : null
            }
            bare
          >
            <OrderHistory
              orders={orders.orders}
              lastByColour={orders.lastByColour}
              isColour={device.isColour}
              emptyMessage={
                vantageEquipmentId == null
                  ? 'Orders are held against Vantage equipment — link this device to see what has been ordered.'
                  : undefined
              }
              className="border-t border-line"
            />
          </Card>

          <TonerYieldCard data={tonerYield} orderRefs={orderRefs} />

          <PmCard
            linked={vantageEquipmentId != null}
            hidden={Boolean(hidden)}
            row={pm}
            qualifyingMinutes={pmSettings.qualifyingMinutes}
            timeCapMonths={pmSettings.timeCapMonths}
          />

          {serviceCalls ? <ServiceCallsCard calls={serviceCalls} /> : null}

          {/* Invoice lines hang off the Vantage equipment: an unlinked device gets no card at all. Keyed so
              moving to another device starts fresh rather than showing this one's figures dimmed. */}
          {vantageEquipmentId != null ? (
            <ProfitabilityCard key={vantageEquipmentId} vantageEquipmentId={vantageEquipmentId} />
          ) : null}

          <Card
            title="Counter history"
            meta={
              historyRows.length > 0
                ? `Last ${formatNumber(Math.min(historyRows.length, HISTORY_ROWS))} ${pluralise(
                    historyRows.length,
                    'snapshot',
                  )}`
                : null
            }
            bare
          >
            <CounterTable
              rows={historyRows}
              channels={meters}
              emptyMessage="No counter snapshots have been collected for this device yet."
            />
            {historyRows.length === 1 ? (
              <p className="px-5 pt-1 pb-4 text-[12px] text-muted-foreground">
                One snapshot so far. DRMS issues a new counter set per device as it collects; the table fills
                in as they arrive.
              </p>
            ) : null}
            {/* The mockup's monthly page-volume bar chart needs aggregates that only exist once
                several months of snapshots have accumulated — a later sub-project. */}
          </Card>
        </div>

        <div className="grid gap-4">
          {settings ? (
            <YieldChecksProvider checks={yieldChecks}>
            <ReplenishmentCard
              drmsId={device.drmsId}
              isColour={device.isColour}
              settings={settings}
              proposals={replenishment.proposals}
              orders={replenishment.orders}
              unlinked={vantageEquipmentId == null}
              error={settingsError}
              decisionError={decisionError}
              siteStock={shelf ? { shelfId: shelf.id, covered: coveredColours(shelf.isColour, shelf.holding) } : null}
              shelfOffer={shelfOffer}
              shelfError={shelfError}
              origin={{ from: fromParam, back: backParam }}
              selfManaged={
                device.selfManaged
                  ? { source: device.selfManagedSource, vantageCustomerId: device.vantageCustomerId }
                  : null
              }
            />
            </YieldChecksProvider>
          ) : null}

          <DetailCard
            title="Links"
            action={
              link.vantageEquipmentId == null ? (
                <Link href="/issues" className="text-[13px] font-medium text-brand hover:underline">
                  Link issues
                </Link>
              ) : null
            }
          >
            <DetailRow label="Vantage id" mono>
              {link.vantageEquipmentId}
            </DetailRow>
            <DetailRow label="Asset number" mono>
              {link.assetNumber}
            </DetailRow>
            <DetailRow label="Customer">{link.customerName ?? device.customerName}</DetailRow>
            <DetailRow label="Location">{link.location}</DetailRow>
            {/* Ruled null: nothing in the schema or the Vantage client carries a contract yet. */}
            <DetailRow label="Contract ref">{detail.contractRef}</DetailRow>
            <DetailRow label="Link method">
              {link.method ? (LINK_METHOD[link.method] ?? link.method) : null}
            </DetailRow>
            <DetailRow label="Linked">{link.linkedAt ? formatDateTime(link.linkedAt) : null}</DetailRow>
          </DetailCard>

          <DetailCard title="Record">
            <DetailRow label="DRMS id" mono>
              {device.drmsId}
            </DetailRow>
            <DetailRow label="ERP id" mono>
              {record.erpId}
            </DetailRow>
            <DetailRow label="CSRC id" mono>
              {csrcId}
            </DetailRow>
            <DetailRow label="Customer ERP id" mono>
              {record.customerErpId}
            </DetailRow>
            <DetailRow label="Communication">{record.communicationType}</DetailRow>
            <DetailRow label="Registered">
              {record.registrationTime ? formatDateTime(record.registrationTime) : null}
            </DetailRow>
            <DetailRow label="First connection">
              {record.initialConnectionTime ? formatDateTime(record.initialConnectionTime) : null}
            </DetailRow>
            <DetailRow label="Last counter">
              {device.lastCounterAt ? formatDateTime(device.lastCounterAt) : null}
            </DetailRow>
            {/* The second signal of life: the alarm feed refreshes every ~27 min, so this moves
                even on a day when no meter reading was collected. */}
            <DetailRow label="Last alarm">
              {device.lastAlarmAt ? formatRelative(device.lastAlarmAt, now) : null}
            </DetailRow>
          </DetailCard>

          <VantageNoteSearch />

          {user.role === 'admin' ? (
            <section className="rounded-xl border border-line bg-card px-5 py-4">
              <h2 className="text-[15px] font-medium">Raw data</h2>
              <p className="mt-1 text-[13px] text-muted-foreground">
                Exactly what DRMS and Vantage returned. Admins only.
              </p>
              <details className="group mt-3">
                <summary className="cursor-pointer text-[13px] font-medium text-brand marker:content-none hover:underline">
                  <span className="group-open:hidden">Show DRMS JSON</span>
                  <span className="hidden group-open:inline">Hide DRMS JSON</span>
                </summary>
                <pre className="mt-2 max-h-80 overflow-auto rounded-lg bg-muted p-3 font-mono text-[11px] whitespace-pre-wrap">
                  {JSON.stringify(detail.drmsRaw, null, 2)}
                </pre>
              </details>
              <details className="group mt-2">
                <summary className="cursor-pointer text-[13px] font-medium text-brand marker:content-none hover:underline">
                  <span className="group-open:hidden">Show Vantage JSON</span>
                  <span className="hidden group-open:inline">Hide Vantage JSON</span>
                </summary>
                <pre className="mt-2 max-h-80 overflow-auto rounded-lg bg-muted p-3 font-mono text-[11px] whitespace-pre-wrap">
                  {detail.vantageRaw ? JSON.stringify(detail.vantageRaw, null, 2) : 'Not linked to Vantage equipment.'}
                </pre>
              </details>
            </section>
          ) : null}
        </div>
      </div>
    </>
  );
}
