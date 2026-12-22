import { useId } from 'react'
import { Plus, Minus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  InputGroup,
  InputGroupInput,
  InputGroupAddon,
} from '@/components/ui/input-group'
import { priceDecimals } from '@/components/dashboard/funcs/deriveAskBid'

interface TPSLInputProps {
  label: string
  value: string
  onChange: (v: string) => void
  // Current/trigger price: +/- on an empty field start here, and the step
  // size scales with it (10 for BTC, 0.1 for AAPL, 0.0001 for DOGE)
  referencePrice?: number
}

// Roughly 0.1% of the price, rounded down to a power of ten
function stepFor(price: number) {
  if (!(price > 0)) return 1
  return Math.pow(10, Math.floor(Math.log10(price * 0.001)))
}

export function TPSLInput({ label, value, onChange, referencePrice }: TPSLInputProps) {
  // Unique per instance - the order panel and the edit dialog both render these
  const id = useId()
  const base = Number(value) > 0 ? Number(value) : referencePrice ?? 0

  const step = (direction: 1 | -1) => {
    // Empty field: the first press fills in the reference price
    if (!(Number(value) > 0) && referencePrice) {
      onChange(referencePrice.toFixed(priceDecimals(referencePrice)))
      return
    }
    const size = stepFor(base)
    const next = Math.max(0, base + direction * size)
    onChange(next.toFixed(Math.max(priceDecimals(next || base), Math.max(0, -Math.floor(Math.log10(size))))))
  }

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <label htmlFor={id} className="text-sm text-gray-400">{label}</label>
        {value !== '' && (
          <button type="button" onClick={() => onChange('')} className="text-xs text-gray-500 hover:text-gray-300">
            Clear
          </button>
        )}
      </div>

      <div className="flex items-center gap-2">
        <div className="flex-1 flex rounded-lg border border-gray-700 bg-transparent overflow-hidden">
          <InputGroup>
            <InputGroupInput
              id={id}
              type="text"
              inputMode="decimal"
              value={value}
              onChange={(e) => {
                // digits and a single decimal point
                const clean = e.target.value.replace(/[^0-9.]/g, '').replace(/(\..*)\./g, '$1')
                onChange(clean)
              }}
              placeholder="Not set"
              className="border-0 text-gray-300 placeholder:text-gray-500 h-11 focus-visible:ring-0 focus-visible:ring-offset-0"
            />
            <InputGroupAddon align="inline-end" className="text-sm text-gray-400">
              Price
            </InputGroupAddon>
          </InputGroup>
        </div>

        <Button
          variant="ghost"
          size="icon"
          aria-label={`Decrease ${label}`}
          className="h-11 w-11 text-gray-400 hover:text-gray-300 hover:bg-gray-800"
          onClick={() => step(-1)}
        >
          <Minus className="h-4 w-4" />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          aria-label={`Increase ${label}`}
          className="h-11 w-11 text-gray-400 hover:text-gray-300 hover:bg-gray-800"
          onClick={() => step(1)}
        >
          <Plus className="h-4 w-4" />
        </Button>
      </div>
    </div>
  )
}
