'use client'

import { useState } from 'react'
import { Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { apiFetch, errorMessage } from '@/lib/api'

// Same limit as the backend (routes/wallets.ts)
const MAX_DEPOSIT = 1_000_000
const PRESETS = [100, 1_000, 10_000, 50_000]

const money = (n: number) =>
  n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })

function validate(raw: string): string | null {
  if (raw.trim() === '') return 'Enter an amount'
  const n = Number(raw)
  if (!Number.isFinite(n) || n <= 0) return 'Enter an amount greater than 0'
  if (n > MAX_DEPOSIT) return `You can add at most $${money(MAX_DEPOSIT)} at a time`
  if (Math.abs(Math.round(n * 100) - n * 100) > 1e-6) return 'Use at most 2 decimals'
  return null
}

type Props = {
  open: boolean
  onOpenChange: (open: boolean) => void
  currency?: string
  // Called with the new balance after a successful deposit
  onDeposited?: (balance: number) => void
}

// Adds demo funds to the user's wallet - no real money or payment provider.
export function DepositDialog({ open, onOpenChange, currency = 'USD', onDeposited }: Props) {
  const [amount, setAmount] = useState('1000')
  const [touched, setTouched] = useState(false)
  const [submitting, setSubmitting] = useState(false)

  const error = validate(amount)

  const handleOpenChange = (next: boolean) => {
    if (submitting) return
    if (!next) {
      setTouched(false)
      setAmount('1000')
    }
    onOpenChange(next)
  }

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setTouched(true)
    if (error || submitting) return
    setSubmitting(true)
    try {
      const value = Number(amount)
      const data = await apiFetch<{ balance?: number }>('/wallet/deposit', {
        method: 'PUT',
        body: { balance: value },
      })
      toast.success('Funds added', {
        description: `$${money(value)} demo ${currency} added to your account`,
      })
      if (typeof data.balance === 'number') onDeposited?.(data.balance)
      setSubmitting(false)
      handleOpenChange(false)
    } catch (err) {
      toast.error("Couldn't add funds", { description: errorMessage(err) })
      setSubmitting(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="bg-[#141829] border-gray-700 text-gray-100 sm:max-w-md">
        <form onSubmit={submit} className="space-y-5">
          <DialogHeader>
            <DialogTitle>Add demo funds</DialogTitle>
            <DialogDescription className="text-gray-400">
              This is a learning project: funds are virtual and no payment is taken.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-2">
            <Label htmlFor="deposit-amount" className="text-sm text-gray-300">Amount ({currency})</Label>
            <div className="relative">
              <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-gray-500">$</span>
              <Input
                id="deposit-amount"
                inputMode="decimal"
                autoFocus
                value={amount}
                onChange={(e) => {
                  setTouched(true)
                  setAmount(e.target.value.replace(/[^0-9.]/g, '').replace(/(\..*)\./g, '$1'))
                }}
                aria-invalid={touched && !!error}
                className={`h-11 pl-7 bg-[#0f1118] text-gray-100 tabular-nums ${touched && error ? 'border-red-500/60' : 'border-gray-700'}`}
              />
            </div>
            {touched && error && <p className="text-xs text-red-400">{error}</p>}
          </div>

          <div className="grid grid-cols-4 gap-2">
            {PRESETS.map((preset) => (
              <button
                key={preset}
                type="button"
                onClick={() => { setAmount(String(preset)); setTouched(true) }}
                aria-pressed={Number(amount) === preset}
                className={`rounded-md border py-2 text-xs font-medium tabular-nums transition-colors ${
                  Number(amount) === preset
                    ? 'border-amber-400/70 bg-amber-400/10 text-amber-300'
                    : 'border-gray-700 text-gray-300 hover:bg-gray-800'
                }`}
              >
                ${preset.toLocaleString()}
              </button>
            ))}
          </div>

          <DialogFooter className="gap-2 sm:gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => handleOpenChange(false)}
              disabled={submitting}
              className="border-gray-700 bg-transparent text-gray-300 hover:bg-gray-800 hover:text-gray-100"
            >
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={submitting || (touched && !!error)}
              className="bg-amber-400 font-semibold text-[#141829] hover:bg-amber-300"
            >
              {submitting ? <><Loader2 className="h-4 w-4 animate-spin" />Adding…</> : `Add $${error ? '0.00' : money(Number(amount))}`}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
