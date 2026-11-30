'use client'

import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'

type TrendResponse = { from: string; to: string; total: number; days: { date: string; count: number }[] }

const nicosiaToday = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Nicosia', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())

// "2026-11-05" -> "05/11"
const shortDay = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`
// "2026-11-05" -> "05/11/2026"
const fullDay = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`

async function fetchTrend(from: string, to: string): Promise<TrendResponse> {
  const res = await fetch(`/api/company/dashboard/redemption-trend?from=${from}&to=${to}`)
  const body = await res.json()
  if (!res.ok || !body.success) throw new Error(body.error?.message ?? 'Failed to load redemption trend')
  return body.data
}

export function RedemptionTrendCard() {
  const today = nicosiaToday()
  const [from, setFrom] = useState(`${today.slice(0, 8)}01`)
  const [to, setTo] = useState(today)
  const rangeValid = !!from && !!to && from <= to

  const { data, isLoading, error } = useQuery({
    queryKey: ['company-redemption-trend', from, to],
    queryFn: () => fetchTrend(from, to),
    enabled: rangeValid,
  })

  return (
    <Card>
      <CardHeader className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
        <div>
          <CardTitle className="text-lg">Redemption trend</CardTitle>
          <p className="text-sm text-muted-foreground">Daily redemptions by your employees</p>
        </div>
        <div className="flex gap-3">
          <label className="space-y-1 text-sm font-medium">
            <span>From</span>
            <Input type="date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} />
          </label>
          <label className="space-y-1 text-sm font-medium">
            <span>To</span>
            <Input type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} />
          </label>
        </div>
      </CardHeader>
      <CardContent>
        {!rangeValid ? (
          <p className="py-10 text-center text-sm text-destructive">The From date must be on or before the To date.</p>
        ) : isLoading ? (
          <Skeleton className="h-56 w-full" />
        ) : error ? (
          <p className="py-10 text-center text-sm text-destructive">{(error as Error).message}</p>
        ) : !data || data.total === 0 ? (
          <p className="py-10 text-center text-sm text-muted-foreground">No redemptions in this period.</p>
        ) : (
          <div className="h-56">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={data.days} margin={{ top: 8, right: 0, left: -20, bottom: 0 }}>
                <CartesianGrid vertical={false} strokeDasharray="3 3" className="stroke-border" />
                <XAxis dataKey="date" tickFormatter={shortDay} tickLine={false} axisLine={false} fontSize={11} minTickGap={16} />
                <YAxis allowDecimals={false} tickLine={false} axisLine={false} fontSize={11} />
                <Tooltip
                  cursor={{ fillOpacity: 0.08 }}
                  labelFormatter={(v) => fullDay(String(v))}
                  formatter={(v) => [v, 'Redemptions']}
                />
                <Bar dataKey="count" fill="hsl(var(--primary))" radius={[3, 3, 0, 0]} maxBarSize={24} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        )}
      </CardContent>
    </Card>
  )
}
