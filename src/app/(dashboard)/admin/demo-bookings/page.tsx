'use client'

import { FieldLabel } from '@/components/ui/info-tip'
import { useEffect, useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import * as DialogPrimitive from '@radix-ui/react-dialog'
import { AlertTriangle, CalendarClock, Info, Loader2, Mail, RefreshCw, X } from 'lucide-react'
import { Card, CardContent } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { DialogOverlay, DialogPortal, DialogTitle, DialogDescription } from '@/components/ui/dialog'
import { PageHeader } from '@/components/shared/page-header'
import { FilterBar } from '@/components/shared/filter-bar'
import { useTablePagination } from '@/hooks/use-table-pagination'
import { SortableTh } from '@/components/shared/sortable-th'
import type { SortDir } from '@/hooks/use-table-sort'
import { showToast } from '@/hooks/use-toast'
import { cn } from '@/utils/cn'
import {
  addDaysToDateKey,
  formatBusinessLocal,
  formatInTimeZone,
  toBusinessWallClock,
} from '@/lib/demo-bookings/availability'

type DemoStatus = 'PENDING' | 'CONFIRMED' | 'CANCELLED' | 'COMPLETED'

const STATUSES: DemoStatus[] = ['PENDING', 'CONFIRMED', 'CANCELLED', 'COMPLETED']

const STATUS_LABELS: Record<DemoStatus, string> = {
  PENDING: 'Pending',
  CONFIRMED: 'Confirmed',
  CANCELLED: 'Cancelled',
  COMPLETED: 'Completed',
}

const STATUS_STYLES: Record<DemoStatus, string> = {
  PENDING: 'bg-blue-100 text-blue-800',
  CONFIRMED: 'bg-green-100 text-green-800',
  CANCELLED: 'bg-red-100 text-red-800',
  COMPLETED: 'bg-gray-100 text-gray-700',
}

// Label on the button that moves a booking INTO each status.
const ACTION_LABELS: Record<DemoStatus, string> = {
  PENDING: 'Mark pending',
  CONFIRMED: 'Confirm',
  CANCELLED: 'Cancel booking',
  COMPLETED: 'Mark completed',
}

interface LeadSummary {
  id: string
  firstName: string
  lastName: string
  email: string
  phone: string | null
  companyName: string
}

interface BookingRow {
  id: string
  reference: string
  status: DemoStatus
  startsAt: string
  durationMinutes: number
  timezone: string
  createdAt: string
  lead: LeadSummary
}

interface ListResponse {
  success: boolean
  data: BookingRow[]
  meta: {
    page: number
    pageSize: number
    total: number
    totalPages: number
    counts: Record<DemoStatus, number>
  }
}

interface BookingDetail extends Omit<BookingRow, 'lead'> {
  lead: LeadSummary & { hearAbout: string | null; message: string | null; consentAt: string | null; createdAt: string }
  notes: string | null
  meetingLink: string | null
  allowedNextStatuses: DemoStatus[]
  overlaps: Array<{ id: string; reference: string; status: DemoStatus; startsAt: string }>
  emailSent?: boolean
}

interface CalendarEntry {
  id: string
  reference: string
  status: DemoStatus
  startsAt: string
  durationMinutes: number
  lead: { firstName: string; lastName: string; companyName: string }
  overlapsWith: string[]
}

interface ApiErrorBody {
  error?: { message?: string; details?: Record<string, string> }
}

function errorMessage(json: ApiErrorBody, fallback: string) {
  const details = json.error?.details
  if (details && Object.keys(details).length > 0) return Object.values(details).join(' ')
  return json.error?.message ?? fallback
}

function StatusBadge({ status }: { status: DemoStatus }) {
  return (
    <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${STATUS_STYLES[status] ?? ''}`}>
      {STATUS_LABELS[status] ?? status}
    </span>
  )
}
/** Small "i" icon that reveals an explanation on hover/focus. */
function InfoTip({ text, className }: { text: string; className?: string }) {
  return (
    <span
      tabIndex={0}
      role="img"
      aria-label={text}
      title={text}
      className={cn('inline-flex cursor-help text-muted-foreground hover:text-foreground focus:outline-none', className)}
    >
      <Info className="h-3.5 w-3.5" />
    </span>
  )
}

function MeetingLinkEditor({
  meetingLink,
  editable,
  mutation,
}: {
  meetingLink: string | null
  editable: boolean
  mutation: ReturnType<typeof useMutation<BookingDetail, Error, Record<string, unknown>>>
}) {
  const [editing, setEditing] = useState(false)
  const [value, setValue] = useState(meetingLink ?? '')
  const [error, setError] = useState('')

  useEffect(() => {
    setValue(meetingLink ?? '')
    setEditing(false)
  }, [meetingLink])

  function save() {
    const v = value.trim()
    if (!/^https?:\/\/\S+$/i.test(v)) {
      setError('Enter a valid http(s) link.')
      return
    }
    setError('')
    mutation.mutate({ meetingLink: v })
  }

  return (
    <Section
      title="Meeting link"
      info="Required before a booking can be confirmed. It is included in the confirmation email and calendar invite. Saving the link alone does not email the requester."
    >
      <div className="space-y-2">
        {editing ? (
          <>
            <FieldLabel htmlFor="booking-meeting-link" required>Meeting link</FieldLabel>
            <input
              id="booking-meeting-link"
              type="url"
              value={value}
              onChange={(e) => setValue(e.target.value)}
              placeholder="https://teams.microsoft.com/... or https://meet.google.com/..."
              className="w-full rounded-md border bg-background px-3 py-2 text-sm"
            />
            {error && <p className="text-xs text-destructive">{error}</p>}
            <div className="flex justify-end gap-2">
              <Button size="sm" variant="outline" onClick={() => setEditing(false)} disabled={mutation.isPending}>
                Cancel
              </Button>
              <Button size="sm" onClick={save} disabled={!value.trim() || mutation.isPending}>
                {mutation.isPending && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}
                Save link
              </Button>
            </div>
          </>
        ) : (
          <div className="flex items-start justify-between gap-2">
            {meetingLink ? (
              <a
                href={meetingLink}
                target="_blank"
                rel="noopener noreferrer"
                className="break-all text-sm text-primary hover:underline"
              >
                {meetingLink}
              </a>
            ) : (
              <p className="text-sm text-muted-foreground">No meeting link set yet.</p>
            )}
            {editable && (
              <Button size="sm" variant="outline" onClick={() => setEditing(true)}>
                {meetingLink ? 'Edit' : 'Add link'}
              </Button>
            )}
          </div>
        )}
      </div>
    </Section>
  )
}
function useDebounced<T>(value: T, delay = 300) {
  const [debounced, setDebounced] = useState(value)
  useEffect(() => {
    const t = setTimeout(() => setDebounced(value), delay)
    return () => clearTimeout(t)
  }, [value, delay])
  return debounced
}

/** "HH:mm" in the business timezone, for slot options. */
function slotTime(iso: string) {
  const wall = toBusinessWallClock(new Date(iso))
  return `${String(wall.hour).padStart(2, '0')}:${String(wall.minute).padStart(2, '0')}`
}

export default function AdminDemoBookingsPage() {
  const { page, setPage, resetPage } = useTablePagination()
  const [pageSize, setPageSize] = useState(20)
  const [sortKey, setSortKey] = useState<string | null>(null)
  const [sortDir, setSortDir] = useState<SortDir>('asc')

  // asc -> desc -> off (default schedule order), handled server-side so it spans all pages.
  function toggleSort(key: string) {
    if (sortKey !== key) {
      setSortKey(key)
      setSortDir('asc')
    } else if (sortDir === 'asc') {
      setSortDir('desc')
    } else {
      setSortKey(null)
    }
    resetPage()
  }
  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState<DemoStatus | 'ALL'>('ALL')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [calendarDate, setCalendarDate] = useState('')
  const debouncedSearch = useDebounced(search)

  // Opening a booking from the list also moves the calendar to its day.
  function openBooking(b: BookingRow) {
    setSelectedId(b.id)
    setCalendarDate(toBusinessWallClock(new Date(b.startsAt)).dateKey)
  }

  const params = useMemo(() => {
    const p = new URLSearchParams()
    p.set('page', String(page))
    p.set('pageSize', String(pageSize))
    if (debouncedSearch.trim()) p.set('q', debouncedSearch.trim())
    if (statusFilter !== 'ALL') p.set('status', statusFilter)
    if (sortKey) {
      p.set('sort', sortKey)
      p.set('dir', sortDir)
    }
    return p
  }, [page, pageSize, debouncedSearch, statusFilter, sortKey, sortDir])

  const { data, isLoading, refetch, isFetching } = useQuery({
    queryKey: ['admin-demo-bookings', params.toString()],
    queryFn: async () => {
      const res = await fetch(`/api/admin/demo-bookings?${params.toString()}`)
      const json = await res.json()
      if (!res.ok) throw new Error(json.error?.message ?? 'Failed to load')
      return json as ListResponse
    },
  })

  const rows = data?.data ?? []
  const meta = data?.meta
  const totalAll = meta ? STATUSES.reduce((sum, s) => sum + (meta.counts[s] ?? 0), 0) : 0

  function selectStatus(s: DemoStatus | 'ALL') {
    setStatusFilter((prev) => (prev === s ? 'ALL' : s))
    resetPage()
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Demo Bookings"
        description="Requests from the public “Book a Demo” form"
        actions={
          <Button variant="outline" size="sm" onClick={() => refetch()} disabled={isFetching}>
            <RefreshCw className={cn('mr-1 h-4 w-4', isFetching && 'animate-spin')} />
            Refresh
          </Button>
        }
      />

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        <StageCard label="All" count={totalAll} active={statusFilter === 'ALL'} onClick={() => selectStatus('ALL')} />
        {STATUSES.map((s) => (
          <StageCard
            key={s}
            label={STATUS_LABELS[s]}
            count={meta?.counts[s] ?? 0}
            active={statusFilter === s}
            dotClass={STATUS_STYLES[s]}
            onClick={() => selectStatus(s)}
          />
        ))}
      </div>

      <FilterBar
        searchValue={search}
        onSearchChange={(v) => {
          setSearch(v)
          resetPage()
        }}
        searchPlaceholder="Search reference, name, email, company..."
      />

      {isLoading ? (
        <div className="space-y-2">
          {Array.from({ length: 5 }).map((_, i) => (
            <Skeleton key={i} className="h-14 w-full" />
          ))}
        </div>
      ) : rows.length === 0 ? (
        <Card>
          <CardContent className="flex flex-col items-center justify-center py-12 text-center">
            <CalendarClock className="mb-2 h-8 w-8 text-muted-foreground/50" />
            <p className="text-sm font-medium">No demo bookings found</p>
          </CardContent>
        </Card>
      ) : (
        <div className="overflow-hidden rounded-lg border">
          <div className="max-h-[60vh] overflow-auto">
            <table className="w-full min-w-[720px] text-sm">
              <thead className="sticky top-0 z-10 bg-muted shadow-[inset_0_-1px_0_hsl(var(--border))]">
                <tr className="text-left text-xs font-medium uppercase text-muted-foreground">
                  <SortableTh label="When (Nicosia)" sortKey="startsAt" activeKey={sortKey} dir={sortDir} onSort={toggleSort} className="px-4 py-3" />
                  <SortableTh label="Requester" sortKey="requester" activeKey={sortKey} dir={sortDir} onSort={toggleSort} className="px-4 py-3" />
                  <th className="px-4 py-3">Contact</th>
                  <SortableTh label="Reference" sortKey="reference" activeKey={sortKey} dir={sortDir} onSort={toggleSort} className="px-4 py-3" />
                  <SortableTh label="Status" sortKey="status" activeKey={sortKey} dir={sortDir} onSort={toggleSort} className="px-4 py-3" />
                </tr>
              </thead>
              <tbody>
                {rows.map((b) => (
                  <tr
                    key={b.id}
                    className="cursor-pointer border-b transition-colors last:border-0 hover:bg-muted/50"
                    onClick={() => openBooking(b)}
                  >
                    <td className="px-4 py-3">
                      <div className="font-medium">{formatBusinessLocal(new Date(b.startsAt))}</div>
                      <div className="text-xs text-muted-foreground">{b.durationMinutes} min</div>
                    </td>
                    <td className="px-4 py-3">
                      <div className="font-medium">
                        {b.lead.firstName} {b.lead.lastName}
                      </div>
                      <div className="text-xs text-muted-foreground">{b.lead.companyName}</div>
                    </td>
                    <td className="max-w-[260px] px-4 py-3">
                      <div className="truncate" title={b.lead.email}>{b.lead.email}</div>
                      {b.lead.phone && <div className="text-xs text-muted-foreground">{b.lead.phone}</div>}
                    </td>
                    <td className="px-4 py-3 font-mono text-xs">{b.reference}</td>
                    <td className="px-4 py-3">
                      <StatusBadge status={b.status} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {meta && (
            <TableFooter
              page={page}
              pageSize={pageSize}
              total={meta.total}
              totalPages={Math.max(1, meta.totalPages)}
              onPageChange={setPage}
              onPageSizeChange={(size) => {
                setPageSize(size)
                resetPage()
              }}
            />
          )}
        </div>
      )}

      <BookingDrawer id={selectedId} onClose={() => setSelectedId(null)} />
      <DayCalendar date={calendarDate} setDate={setCalendarDate} onSelect={setSelectedId} />
    </div>
  )
}

const PAGE_SIZES = [10, 20, 50, 100]

/** Compact page list: 1 … 4 5 6 … 20 */
function pageList(current: number, total: number): Array<number | '…'> {
  if (total <= 7) return Array.from({ length: total }, (_, i) => i + 1)
  const pages: Array<number | '…'> = [1]
  const start = Math.max(2, current - 1)
  const end = Math.min(total - 1, current + 1)
  if (start > 2) pages.push('…')
  for (let p = start; p <= end; p++) pages.push(p)
  if (end < total - 1) pages.push('…')
  pages.push(total)
  return pages
}

function TableFooter({
  page,
  pageSize,
  total,
  totalPages,
  onPageChange,
  onPageSizeChange,
}: {
  page: number
  pageSize: number
  total: number
  totalPages: number
  onPageChange: (p: number) => void
  onPageSizeChange: (size: number) => void
}) {
  const from = total === 0 ? 0 : (page - 1) * pageSize + 1
  const to = Math.min(page * pageSize, total)
  return (
    <div className="flex flex-col gap-3 border-t bg-muted/20 px-4 py-3 text-sm sm:flex-row sm:items-center sm:justify-between">
      <div className="flex items-center gap-3 text-xs text-muted-foreground">
        <span>
          Showing <span className="font-medium text-foreground">{from}–{to}</span> of{' '}
          <span className="font-medium text-foreground">{total}</span>
        </span>
        <label className="flex items-center gap-1.5">
          Rows
          <select
            value={pageSize}
            onChange={(e) => onPageSizeChange(Number(e.target.value))}
            className="rounded-md border bg-background px-2 py-1 text-xs text-foreground"
          >
            {PAGE_SIZES.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="flex flex-wrap items-center gap-1">
        <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => onPageChange(page - 1)}>
          Previous
        </Button>
        {pageList(page, totalPages).map((p, i) =>
          p === '…' ? (
            <span key={`gap-${i}`} className="px-1 text-muted-foreground">
              …
            </span>
          ) : (
            <Button
              key={p}
              size="sm"
              variant={p === page ? 'default' : 'outline'}
              className="min-w-8 px-2"
              onClick={() => onPageChange(p)}
            >
              {p}
            </Button>
          ),
        )}
        <Button variant="outline" size="sm" disabled={page >= totalPages} onClick={() => onPageChange(page + 1)}>
          Next
        </Button>
      </div>
    </div>
  )
}

function StageCard({
  label,
  count,
  active,
  dotClass,
  onClick,
}: {
  label: string
  count: number
  active: boolean
  dotClass?: string
  onClick: () => void
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        'rounded-lg border bg-card p-3 text-left transition-colors hover:bg-muted/50',
        active && 'border-primary ring-1 ring-primary',
      )}
    >
      <div className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
        {dotClass && <span className={cn('h-2 w-2 rounded-full', dotClass)} />}
        {label}
      </div>
      <div className="mt-1 text-2xl font-semibold tabular-nums">{count}</div>
    </button>
  )
}

// ─── Day calendar ───────────────────────────────────────────────────────────

/** 09:00–16:30 slot rows, as minutes of the business day. */
const CALENDAR_START = 9 * 60
const CALENDAR_END = 17 * 60
const CALENDAR_ROWS = Array.from({ length: (CALENDAR_END - CALENDAR_START) / 30 }, (_, i) => CALENDAR_START + i * 30)

function DayCalendar({
  date,
  setDate,
  onSelect,
}: {
  /** '' until the server picks the next day with a booking. */
  date: string
  setDate: (date: string) => void
  onSelect: (id: string) => void
}) {
  const { data, isFetching } = useQuery({
    queryKey: ['admin-demo-calendar', date],
    queryFn: async () => {
      const res = await fetch(`/api/admin/demo-bookings/calendar${date ? `?date=${date}` : ''}`)
      const json = await res.json()
      if (!res.ok) throw new Error(json.error?.message ?? 'Failed to load calendar')
      return json.data as { date: string; bookings: CalendarEntry[]; conflictCount: number }
    },
    enabled: date === '' || /^\d{4}-\d{2}-\d{2}$/.test(date),
  })

  // Adopt the day the server chose on first load.
  useEffect(() => {
    if (!date && data?.date) setDate(data.date)
  }, [date, data?.date, setDate])

  const shown = date || data?.date || ''

  const bookings = data?.bookings ?? []
  // A booking sits in the row its start falls in (off-grid starts included).
  const byRow = (rowStart: number) =>
    bookings.filter((b) => {
      const m = toBusinessWallClock(new Date(b.startsAt)).minutesOfDay
      return m >= rowStart && m < rowStart + 30
    })
  const outside = bookings.filter((b) => {
    const m = toBusinessWallClock(new Date(b.startsAt)).minutesOfDay
    return m < CALENDAR_START || m >= CALENDAR_END
  })

  return (
    <Card>
      <CardContent className="space-y-3 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <CalendarClock className="h-4 w-4 text-muted-foreground" />
            <h2 className="text-sm font-semibold">Day schedule (Nicosia time)</h2>
            {isFetching && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />}
          </div>
          <div className="flex items-center gap-2">
            {!!data?.conflictCount && (
              <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-800">
                <AlertTriangle className="h-3 w-3" />
                {data.conflictCount} clashing
              </span>
            )}
            <Button variant="outline" size="sm" disabled={!shown} onClick={() => setDate(addDaysToDateKey(shown, -1))}>
              ‹
            </Button>
            <input
              type="date"
              value={shown}
              onChange={(e) => setDate(e.target.value)}
              className="rounded-md border bg-background px-3 py-1.5 text-sm"
            />
            <Button variant="outline" size="sm" disabled={!shown} onClick={() => setDate(addDaysToDateKey(shown, 1))}>
              ›
            </Button>
          </div>
        </div>

        <div className="divide-y rounded-md border">
          {CALENDAR_ROWS.map((rowStart) => {
            const entries = byRow(rowStart)
            const label = `${String(Math.floor(rowStart / 60)).padStart(2, '0')}:${String(rowStart % 60).padStart(2, '0')}`
            return (
              <div key={rowStart} className="flex min-h-9 items-stretch text-sm">
                <div className="w-16 shrink-0 border-r px-2 py-2 text-xs tabular-nums text-muted-foreground">{label}</div>
                <div className="flex flex-1 flex-wrap gap-1 p-1">
                  {entries.map((b) => (
                    <CalendarChip key={b.id} entry={b} onSelect={onSelect} />
                  ))}
                </div>
              </div>
            )
          })}
        </div>
        {outside.length > 0 && (
          <div className="flex flex-wrap gap-1">
            <span className="text-xs text-muted-foreground">Outside working hours:</span>
            {outside.map((b) => (
              <CalendarChip key={b.id} entry={b} onSelect={onSelect} />
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  )
}

function CalendarChip({ entry, onSelect }: { entry: CalendarEntry; onSelect: (id: string) => void }) {
  const clash = entry.overlapsWith.length > 0
  return (
    <button
      type="button"
      onClick={() => onSelect(entry.id)}
      title={clash ? `Overlaps ${entry.overlapsWith.join(', ')}` : entry.reference}
      className={cn(
        'flex items-center gap-1.5 rounded px-2 py-1 text-left text-xs transition-colors hover:opacity-80',
        STATUS_STYLES[entry.status],
        clash && 'ring-2 ring-amber-500',
      )}
    >
      {clash && <AlertTriangle className="h-3 w-3 text-amber-600" />}
      <span className="font-medium">{slotTime(entry.startsAt)}</span>
      <span>
        {entry.lead.firstName} {entry.lead.lastName} · {entry.lead.companyName}
      </span>
    </button>
  )
}

// ─── Detail drawer ──────────────────────────────────────────────────────────

function BookingDrawer({ id, onClose }: { id: string | null; onClose: () => void }) {
  return (
    <DialogPrimitive.Root open={!!id} onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogPortal>
        <DialogOverlay />
        <DialogPrimitive.Content className="fixed inset-y-0 right-0 z-50 flex w-full max-w-xl flex-col border-l bg-background shadow-lg data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:slide-out-to-right data-[state=open]:slide-in-from-right">
          {id ? <DrawerBody key={id} id={id} /> : <DialogTitle className="sr-only">Booking details</DialogTitle>}
          <DialogPrimitive.Close className="absolute right-4 top-4 rounded-sm opacity-70 transition-opacity hover:opacity-100 focus:outline-none focus:ring-2 focus:ring-ring">
            <X className="h-4 w-4" />
            <span className="sr-only">Close</span>
          </DialogPrimitive.Close>
        </DialogPrimitive.Content>
      </DialogPortal>
    </DialogPrimitive.Root>
  )
}

function DrawerBody({ id }: { id: string }) {
  const queryClient = useQueryClient()
  const [pendingCancel, setPendingCancel] = useState(false)

  const { data: detail, isLoading, error } = useQuery({
    queryKey: ['admin-demo-booking', id],
    queryFn: async () => {
      const res = await fetch(`/api/admin/demo-bookings/${id}`)
      const json = await res.json()
      if (!res.ok) throw new Error(json.error?.message ?? 'Failed to load')
      return json.data as BookingDetail
    },
  })

  const mutation = useMutation({
    mutationFn: async (body: Record<string, unknown>) => {
      const res = await fetch(`/api/admin/demo-bookings/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      const json = await res.json()
      if (!res.ok) throw new Error(errorMessage(json, 'Update failed'))
      return json.data as BookingDetail
    },
    onSuccess: (data, body) => {
      const title = body.startsAt ? 'Booking rescheduled' : body.status ? 'Status updated' : 'Meeting link saved'
      const emailNote =
        data.emailSent === false && (body.status === 'CONFIRMED' || body.status === 'CANCELLED')
          ? 'The requester email could not be sent — please contact them manually.'
          : undefined
      showToast({ type: emailNote ? 'info' : 'success', title, description: emailNote })
      setPendingCancel(false)
      queryClient.invalidateQueries({ queryKey: ['admin-demo-booking', id] })
      queryClient.invalidateQueries({ queryKey: ['admin-demo-bookings'] })
      queryClient.invalidateQueries({ queryKey: ['admin-demo-calendar'] })
      queryClient.invalidateQueries({ queryKey: ['admin-demo-availability'] })
    },
    onError: (err: Error) => {
      showToast({ type: 'error', title: 'Could not update booking', description: err.message })
      // A 409 means the booking changed underneath us — refresh the current state.
      queryClient.invalidateQueries({ queryKey: ['admin-demo-booking', id] })
      queryClient.invalidateQueries({ queryKey: ['admin-demo-bookings'] })
      queryClient.invalidateQueries({ queryKey: ['admin-demo-calendar'] })
    },
  })

  if (isLoading) {
    return (
      <div className="space-y-3 p-6">
        <DialogTitle className="sr-only">Loading booking</DialogTitle>
        <Skeleton className="h-6 w-1/2" />
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-24 w-full" />
      </div>
    )
  }

  if (error || !detail) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center p-6 text-center">
        <AlertTriangle className="mb-2 h-8 w-8 text-muted-foreground/50" />
        <DialogTitle className="text-sm font-medium">Could not load booking</DialogTitle>
        <p className="text-xs text-muted-foreground">{(error as Error | null)?.message}</p>
      </div>
    )
  }

  const reschedulable = detail.status === 'PENDING'

  return (
    <>
      <div className="border-b p-6 pr-12">
        <DialogTitle className="text-lg font-semibold">
          {detail.lead.firstName} {detail.lead.lastName}
          <span className="ml-2 text-sm font-normal text-muted-foreground">{detail.lead.companyName}</span>
        </DialogTitle>
        <DialogDescription className="mt-1 flex items-center gap-2 text-sm text-muted-foreground">
          <StatusBadge status={detail.status} />
          <span className="font-mono text-xs">{detail.reference}</span>
        </DialogDescription>
      </div>

      <div className="flex-1 space-y-6 overflow-y-auto p-6">
        {detail.overlaps.length > 0 && (
          <div className="flex gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <div>
              This time overlaps{' '}
              {detail.overlaps.map((o) => `${o.reference} (${STATUS_LABELS[o.status]})`).join(', ')}. Reschedule one
              of them below — the requester is emailed the new time.
            </div>
          </div>
        )}

        <Section title="Meeting">
          <dl className="grid grid-cols-[140px_1fr] gap-x-4 gap-y-2 text-sm">
            <dt className="text-muted-foreground">Time (Nicosia)</dt>
            <dd className="font-medium">{formatBusinessLocal(new Date(detail.startsAt))}</dd>
            <dt className="text-muted-foreground">Requester&apos;s time</dt>
            <dd>
              {formatInTimeZone(new Date(detail.startsAt), detail.timezone)}
              <span className="text-muted-foreground"> · {detail.timezone}</span>
            </dd>
            <dt className="text-muted-foreground">Duration</dt>
            <dd>{detail.durationMinutes} minutes (video call)</dd>
            <dt className="text-muted-foreground">Requested</dt>
            <dd>{new Date(detail.createdAt).toLocaleString()}</dd>
          </dl>
        </Section>
        <MeetingLinkEditor meetingLink={detail.meetingLink} editable={reschedulable} mutation={mutation} />
        <Section title="Requester">
          <dl className="grid grid-cols-[140px_1fr] gap-x-4 gap-y-2 text-sm">
            <dt className="text-muted-foreground">Name</dt>
            <dd>
              {detail.lead.firstName} {detail.lead.lastName}
            </dd>
            <dt className="text-muted-foreground">Company</dt>
            <dd>{detail.lead.companyName}</dd>
            <dt className="text-muted-foreground">Email</dt>
            <dd>
              <a href={`mailto:${detail.lead.email}`} className="inline-flex items-center gap-1 break-all text-primary hover:underline">
                <Mail className="h-3 w-3" />
                {detail.lead.email}
              </a>
            </dd>
            <dt className="text-muted-foreground">Phone</dt>
            <dd>{detail.lead.phone ?? '—'}</dd>
            {detail.lead.hearAbout && (
              <>
                <dt className="text-muted-foreground">Heard about us</dt>
                <dd>{detail.lead.hearAbout}</dd>
              </>
            )}
            <dt className="flex items-center gap-1 text-muted-foreground">
              Marketing consent
              <InfoTip text="Whether the requester agreed to be contacted when submitting the Book a Demo form." />
            </dt>
            <dd>{detail.lead.consentAt ? `Given ${new Date(detail.lead.consentAt).toLocaleString()}` : 'Not given'}</dd>
          </dl>
        </Section>

        <Section title="Message from the requester" info="What the requester wrote in the Book a Demo form.">
          <p className="whitespace-pre-wrap text-sm">
            {detail.lead.message || detail.notes || <span className="text-muted-foreground">No message given.</span>}
          </p>
          {detail.lead.message && detail.notes && detail.notes !== detail.lead.message && (
            <p className="mt-2 whitespace-pre-wrap text-sm text-muted-foreground">Booking notes: {detail.notes}</p>
          )}
        </Section>

        {reschedulable && <RescheduleSection detail={detail} mutation={mutation} />}
      </div>

      <div className="space-y-3 border-t p-6">
        {detail.allowedNextStatuses.length === 0 ? (
          <p className="text-sm text-muted-foreground">This booking is closed — no further status changes.</p>
        ) : pendingCancel ? (
          <div className="flex justify-end gap-2">
            <Button variant="outline" size="sm" onClick={() => setPendingCancel(false)} disabled={mutation.isPending}>
              Back
            </Button>
            <Button
              size="sm"
              variant="destructive"
              disabled={mutation.isPending}
              onClick={() => mutation.mutate({ status: 'CANCELLED' })}
            >
              {mutation.isPending && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}
              Confirm cancel
            </Button>
          </div>
        ) : (
          <>
          {detail.allowedNextStatuses.includes('CONFIRMED') && !detail.meetingLink && (
            <p className="flex items-center gap-1.5 text-xs text-amber-700">
              <Info className="h-3.5 w-3.5 shrink-0" />
              Add a meeting link above before confirming.
            </p>
          )}
          <div className="flex flex-wrap items-center justify-end gap-2">
            <InfoTip
              className="mr-auto"
              text="Confirm emails the requester with the meeting link and a calendar invite. Cancel emails a cancellation notice. Mark completed is internal only (no email)."
            />
            {detail.allowedNextStatuses.map((s) => {
              const canConfirm = s === 'CONFIRMED' ? (!!detail.startsAt && !!detail.meetingLink) : true
              return (
                <Button
                  key={s}
                  size="sm"
                  variant={s === 'CANCELLED' ? 'destructive' : s === 'CONFIRMED' ? 'default' : 'outline'}
                  disabled={mutation.isPending || !canConfirm}
                  title={!canConfirm ? 'A scheduled time and meeting link are required before confirming the booking.' : undefined}
                  onClick={() => (s === 'CANCELLED' ? setPendingCancel(true) : mutation.mutate({ status: s }))}
                >
                  {ACTION_LABELS[s]}
                </Button>
              )
            })}
          </div>
          </>
        )}
      </div>
    </>
  )
}

function RescheduleSection({
  detail,
  mutation,
}: {
  detail: BookingDetail
  mutation: ReturnType<typeof useMutation<BookingDetail, Error, Record<string, unknown>>>
}) {
  // Start on the booking's own day: the usual fix for a clash is a nearby slot.
  const [date, setDate] = useState(() => toBusinessWallClock(new Date(detail.startsAt)).dateKey)
  const [selectedSlot, setSelectedSlot] = useState('')
  const [meetingLink, setMeetingLink] = useState(detail.meetingLink ?? '')
  const [linkError, setLinkError] = useState('')

  useEffect(() => {
    setMeetingLink(detail.meetingLink ?? '')
    setLinkError('')
  }, [detail.meetingLink])

  const { data: availability, isFetching } = useQuery({
    queryKey: ['admin-demo-availability', date, detail.durationMinutes],
    queryFn: async () => {
      const p = new URLSearchParams({ date, durationMinutes: String(detail.durationMinutes) })
      const res = await fetch(`/api/admin/demo-bookings/availability?${p.toString()}`)
      const json = await res.json()
      if (!res.ok) throw new Error(json.error?.message ?? 'Failed to load slots')
      return json.data as { slots: Array<{ startsAt: string; endAt: string }> }
    },
    enabled: /^\d{4}-\d{2}-\d{2}$/.test(date),
  })

  const slots = availability?.slots ?? []
  const minDate = toBusinessWallClock(new Date()).dateKey

  function handleReschedule() {
    if (!meetingLink.trim()) {
      setLinkError('Meeting link is required.')
      return
    }
    setLinkError('')
    mutation.mutate({ startsAt: selectedSlot, meetingLink: meetingLink.trim() })
  }

  return (
    <Section
      title="Reschedule Meeting"
      info="Move the meeting to another open slot (Nicosia time). The requester is emailed the new time in their own timezone. To only change the link, use Meeting link above."
    >
      <div className="space-y-2">
        <FieldLabel htmlFor="reschedule-date" required>Date</FieldLabel>
        <input
          id="reschedule-date"
          type="date"
          value={date}
          min={minDate}
          onChange={(e) => {
            setDate(e.target.value)
            setSelectedSlot('')
          }}
          className="w-full rounded-md border bg-background px-3 py-2 text-sm"
        />
        {isFetching ? (
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" /> Loading slots...
          </div>
        ) : slots.length === 0 ? (
          <p className="text-sm text-muted-foreground">No open slots on this day.</p>
        ) : (
          <div>
            <FieldLabel htmlFor="reschedule-time" required>Time</FieldLabel>
            <select
              id="reschedule-time"
              value={selectedSlot}
              onChange={(e) => setSelectedSlot(e.target.value)}
              className="w-full rounded-md border bg-background px-3 py-2 text-sm"
            >
              <option value="">Select a time…</option>
              {slots.map((s) => (
                <option key={s.startsAt} value={s.startsAt}>
                  {slotTime(s.startsAt)}
                </option>
              ))}
            </select>
          </div>
        )}
        <div>
          <FieldLabel htmlFor="reschedule-link" required>Meeting link</FieldLabel>
          <input
            id="reschedule-link"
            type="url"
            value={meetingLink}
            onChange={(e) => {
              setMeetingLink(e.target.value)
              if (e.target.value.trim()) setLinkError('')
            }}
            placeholder="https://teams.microsoft.com/... or https://meet.google.com/..."
            className="w-full rounded-md border bg-background px-3 py-2 text-sm"
            required
          />
          {linkError && <p className="mt-1 text-xs text-destructive">{linkError}</p>}
        </div>
        <div className="flex justify-end">
          <Button
            size="sm"
            variant="outline"
            disabled={!selectedSlot || !meetingLink.trim() || mutation.isPending}
            onClick={handleReschedule}
          >
            {mutation.isPending && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}
            Reschedule Meeting
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">
          Times are Nicosia time. Meeting link is required. The requester is emailed the new time in their own timezone.
        </p>
      </div>
    </Section>
  )
}

function Section({ title, info, children }: { title: string; info?: string; children: React.ReactNode }) {
  return (
    <section>
      <h3 className="mb-2 flex items-center gap-1.5 text-sm font-semibold">
        {title}
        {info && <InfoTip text={info} />}
      </h3>
      {children}
    </section>
  )
}
