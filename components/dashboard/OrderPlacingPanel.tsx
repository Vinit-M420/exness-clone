'use client'
import { useRef, useState } from 'react'
import { X, Plus, Minus, ArrowBigUp, ArrowBigDown, Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { InputGroup, InputGroupAddon, InputGroupInput } from '../ui/input-group'
import { Order } from '@/types/orderInterface'
import { TPSLInput } from '../TPSLinput'
import { useFeedStatus, useTicker } from './hooks/usePriceStoreHook'
import { toast } from 'sonner'
import { displaySymbol } from './funcs/orderStatusToasts'
import { formatPrice } from './funcs/deriveAskBid'
import { ApiError, apiFetch, errorMessage } from '@/lib/api'

// Must match the backend (routes/orders.ts, schemas/market_order.ts)
const LEVERAGE = 10
const MIN_LOT = 0.01
const MAX_LOT = 100

// Turns a failed order response into a readable toast description
function orderErrorText(err: unknown) {
  if (err instanceof ApiError && err.body.requiredMargin !== undefined)
    return `${err.message} - requires $${Number(err.body.requiredMargin).toFixed(2)} margin`
  return errorMessage(err, "Something went wrong")
}

function validateVolume(raw: string): string | null {
  const v = Number(raw)
  if (raw.trim() === '' || !Number.isFinite(v)) return 'Enter a lot size'
  if (v < MIN_LOT) return `Minimum is ${MIN_LOT} lots`
  if (v > MAX_LOT) return `Maximum is ${MAX_LOT} lots`
  if (Math.abs(Math.round(v * 100) - v * 100) > 1e-6) return 'Use at most 2 decimals'
  return null
}

const money = (n: number) => n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })

type OrderPanelProps = {
  selectedSymbol: string | null,
  setOrders: React.Dispatch<React.SetStateAction<Order[]>>,
  setTableRerender: React.Dispatch<React.SetStateAction<boolean>>,
  walletBalance?: { balance: string; currency: string } | null,
}

export default function OrderPlacingPanel({ selectedSymbol, setTableRerender, walletBalance }: OrderPanelProps) {
  const [orderType, setOrderType] = useState<'Market' | 'Pending'>('Market')
  const [volume, setVolume] = useState('0.01')
  const [takeProfit, setTakeProfit] = useState('')
  const [stopLoss, setStopLoss] = useState('')
  const [triggerPrice, setTriggerPrice] = useState('');
  // Re-renders only when this symbol ticks
  const ticker = useTicker(selectedSymbol)

  const hasPrice = !!ticker
  // Prices on screen but no longer live: don't let anyone trade on them
  const feedStatus = useFeedStatus()
  const pricesPaused = hasPrice && feedStatus !== 'open'
  // Pending orders don't trade at the current price, so they stay available
  const marketPaused = pricesPaused && orderType === 'Market'
  const buyPrice = ticker?.ask ?? 0
  const sellPrice = ticker?.bid ?? 0
  const spread = buyPrice - sellPrice

  // Recent buy/sell tick momentum (EMA), clamped to a sane display range -
  // this app has no real order-book depth to derive the split from.
  const buyPercentage = Math.round(Math.min(80, Math.max(20, (ticker?.buyRatio ?? 0.5) * 100)));
  const sellPercentage = 100 - buyPercentage;

  // Inline validation - the server re-checks everything
  const volumeError = validateVolume(volume)
  const triggerError = orderType === 'Pending' && !(Number(triggerPrice) > 0) ? 'Set the price this order should fill at' : null
  const formError = volumeError ?? triggerError

  // What the order will lock up (margin = notional / leverage)
  const refPrice = orderType === 'Pending' && Number(triggerPrice) > 0 ? Number(triggerPrice) : ticker?.price
  const requiredMargin = refPrice && !volumeError ? (refPrice * Number(volume)) / LEVERAGE : null
  const freeBalance = walletBalance ? Number(walletBalance.balance) : null
  const notEnoughMargin = requiredMargin !== null && freeBalance !== null && requiredMargin > freeBalance

  // Blocks double-clicks while an order request is in flight. The ref guards
  // synchronously (state updates aren't visible until the next render).
  const [isSubmitting, setIsSubmitting] = useState(false)
  const submittingRef = useRef(false)
  // Idempotency key of an order whose outcome is unknown (the response was
  // lost). Retrying the *same* order reuses it, so the server returns the
  // order it already made instead of opening a second one.
  const unconfirmedRef = useRef<{ key: string; fingerprint: string } | null>(null)

  const orderBody = (side: 'BUY' | 'SELL') => ({
    symbol: selectedSymbol,
    side: side.toLowerCase(),
    lotSize: Number(volume),
    ...(stopLoss && { stopLoss: Number(stopLoss) }),
    ...(takeProfit && { takeProfit: Number(takeProfit) }),
    ...(orderType === 'Pending' && { triggerPrice: Number(triggerPrice) }),
  })

  async function submitOrder(side: 'BUY' | 'SELL') {
    if (submittingRef.current || !selectedSymbol || marketPaused) return;
    if (formError) {
      toast.error("Check the order", { description: formError })
      return
    }
    submittingRef.current = true;
    setIsSubmitting(true);

    const isMarket = orderType === 'Market'
    const path = isMarket ? '/order/market' : '/order/limit'
    const body = orderBody(side)
    const fingerprint = JSON.stringify([path, body])
    const key = unconfirmedRef.current?.fingerprint === fingerprint
      ? unconfirmedRef.current.key
      : crypto.randomUUID()
    unconfirmedRef.current = null
    const what = `${side === 'BUY' ? 'Buy' : 'Sell'} ${volume} ${displaySymbol(selectedSymbol)}`
    try {
      const data = await apiFetch<{ order?: unknown }>(path, {
        method: 'POST',
        body,
        headers: { 'Idempotency-Key': key },
      })
      const duplicate = !!data.order
      toast.success(duplicate ? "Order already placed" : isMarket ? "Market order placed" : "Limit order placed", {
        description: isMarket ? what : `${what} @ ${triggerPrice} - fills when price reaches it`,
      })
      setTableRerender(true);
    } catch (err) {
      console.error("Order failed:", err)
      if (err instanceof ApiError && (err.status === 0 || err.status >= 500)) {
        // The order may or may not exist: keep the key for a retry of the
        // same order, and refresh the table so the user can check
        unconfirmedRef.current = { key, fingerprint }
        setTableRerender(true);
        toast.error(isMarket ? "Order failed" : "Limit order failed", {
          description: "We couldn't confirm the order - check your open positions before retrying",
        })
      } else if (!(err instanceof ApiError && err.status === 401)) {
        toast.error(isMarket ? "Order rejected" : "Limit order rejected", { description: orderErrorText(err) })
      }
    } finally {
      submittingRef.current = false;
      setIsSubmitting(false);
    }
  }

  const stepVolume = (delta: number) => {
    const current = Number(volume)
    const next = (Number.isFinite(current) ? current : MIN_LOT) + delta
    setVolume(Math.min(MAX_LOT, Math.max(MIN_LOT, next)).toFixed(2))
  }

  const getPriceClass = (price: number) => {
    const integerPartLength = Math.floor(price).toString().length
    return integerPartLength > 5 ? "text-xl" : "text-2xl"
  }

  return (
    <div className="w-80 h-full shrink-0 overflow-hidden rounded-lg border border-gray-800 bg-[#1a1d2e] flex flex-col z-10">
      {/* Header */}
      <div className="flex items-center justify-between px-4 py-3 border-b border-gray-800">
        <div className="flex items-center gap-2">
          <span className="text-sm font-medium text-gray-200">{selectedSymbol}</span>
        </div>
        <Button
          variant="ghost"
          size="icon"
          className="h-7 w-7 text-gray-400 hover:text-gray-200 hover:bg-gray-800"
        >
          <X className="h-4 w-4" />
        </Button>
      </div>

      {/* Content */}
      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        {/* Order form mode - only one mode exists, so this is a plain
            label rather than a dropdown with nothing else to select. */}
        <div className="text-xs text-gray-500">Regular form</div>

        {/* Sell / Buy Cards */}
        <div className="grid grid-cols-2 gap-3">
          <div className="bg-linear-to-br from-red-950/30 to-transparent border border-red-900/30 rounded-lg p-3">
            <div className="text-xs text-red-400 mb-1">Sell</div>
            <div className={`font-bold tabular-nums text-red-400 transition-opacity ${pricesPaused ? "opacity-40" : ""} ${hasPrice ? getPriceClass(sellPrice) : "text-2xl"}`}>
              {hasPrice ? formatPrice(sellPrice) : "—"}
            </div>
          </div>

          <div className="bg-linear-to-br from-blue-950/30 to-transparent border border-blue-900/30 rounded-lg p-3">
            <div className="text-xs text-blue-400 mb-1">Buy</div>
            <div className={`font-bold tabular-nums text-blue-400 transition-opacity ${pricesPaused ? "opacity-40" : ""} ${hasPrice ? getPriceClass(buyPrice) : "text-2xl"}`}>
              {hasPrice ? formatPrice(buyPrice) : "—"}
            </div>
          </div>
        </div>
        {!hasPrice && selectedSymbol && (
          <p className="-mt-2 text-xs text-gray-500">Waiting for the first trade on this symbol…</p>
        )}
        {pricesPaused && (
          <p role="status" className="-mt-2 flex items-center gap-1.5 text-xs text-amber-400">
            <Loader2 className="h-3 w-3 animate-spin" />
            {feedStatus === 'delayed'
              ? 'Market data delayed - market orders paused'
              : 'Live prices paused - reconnecting…'}
          </p>
        )}

        {/* Spread Indicator */}
        <div className="relative">
          <div className="flex h-2 rounded-full overflow-hidden">
            <div
              className="bg-linear-to-r from-red-500 to-red-600 transition-[width] duration-500"
              style={{ width: `${sellPercentage}%` }}
              suppressHydrationWarning
            />
            <div
              className="bg-linear-to-r from-blue-600 to-blue-500 transition-[width] duration-500"
              style={{ width: `${100 - sellPercentage}%` }}
              suppressHydrationWarning
            />
          </div>
          <div className="absolute mt-0.5 top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 bg-[#1a1d2e] px-2 py-0.5 rounded text-xs text-gray-400 border border-gray-700 tabular-nums">
            {hasPrice ? formatPrice(spread, buyPrice) : "—"}
          </div>
          <div className="flex justify-between mt-1">
            <span className="text-xs text-red-400" suppressHydrationWarning>{sellPercentage}%</span>
            <span className="text-xs text-blue-400" suppressHydrationWarning>{100 - sellPercentage}%</span>
          </div>
        </div>

        {/* Market / Pending Tabs */}
        <div className="grid grid-cols-2 gap-2">
          {(['Market', 'Pending'] as const).map((type) => (
            <button
              key={type}
              onClick={() => setOrderType(type)}
              aria-pressed={orderType === type}
              className={`py-2.5 rounded-lg text-sm font-medium transition-colors ${
                orderType === type
                  ? 'bg-gray-700 text-gray-200'
                  : 'bg-[#0f1118] text-gray-400 hover:text-gray-300'
              }`}
            >
              {type}
            </button>
          ))}
        </div>

        {/* Volume */}
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <label htmlFor="order-volume" className="text-sm text-gray-400">Volume</label>
          </div>
          <div className="flex items-center gap-2">
            <div className={`flex-1 flex rounded-lg border bg-transparent overflow-hidden ${volumeError ? 'border-red-500/60' : 'border-gray-700'}`}>
              <InputGroup>
                <InputGroupInput
                  id="order-volume"
                  type="text"
                  inputMode="decimal"
                  value={volume}
                  onChange={(e) => setVolume(e.target.value.replace(/[^0-9.]/g, ''))}
                  aria-invalid={!!volumeError}
                  className="border-0 text-gray-300 h-11 focus-visible:ring-0 focus-visible:ring-offset-0"
                />
                <InputGroupAddon align="inline-end" className='text-sm text-gray-400'>Lots</InputGroupAddon>
              </InputGroup>
            </div>

            <Button
              variant="ghost"
              size="icon"
              aria-label="Decrease volume"
              className="h-11 w-11 text-gray-400 hover:text-gray-300 hover:bg-gray-800"
              onClick={() => stepVolume(-0.01)}
            >
              <Minus className="h-4 w-4" />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              aria-label="Increase volume"
              className="h-11 w-11 text-gray-400 hover:text-gray-300 hover:bg-gray-800"
              onClick={() => stepVolume(0.01)}
            >
              <Plus className="h-4 w-4" />
            </Button>
          </div>
          {volumeError && <p className="text-xs text-red-400">{volumeError}</p>}
        </div>

        {orderType === 'Pending' && (
          <div className="space-y-1">
            <TPSLInput label='Trigger' value={triggerPrice} onChange={setTriggerPrice} referencePrice={ticker?.price} />
            {triggerError && triggerPrice !== '' && <p className="text-xs text-red-400">{triggerError}</p>}
          </div>
        )}
        <TPSLInput label='Take Profit' value={takeProfit} onChange={setTakeProfit} referencePrice={refPrice} />
        <TPSLInput label='Stop Loss' value={stopLoss} onChange={setStopLoss} referencePrice={refPrice} />

        {/* Margin summary */}
        <div className="rounded-lg border border-gray-800 bg-[#0f1118] px-3 py-2.5 text-xs space-y-1.5">
          <div className="flex justify-between">
            <span className="text-gray-500">Required margin (1:{LEVERAGE})</span>
            <span className={`tabular-nums ${notEnoughMargin ? 'text-red-400' : 'text-gray-300'}`}>
              {requiredMargin !== null ? `$${money(requiredMargin)}` : '—'}
            </span>
          </div>
          <div className="flex justify-between">
            <span className="text-gray-500">Free balance</span>
            <span className="tabular-nums text-gray-300">{freeBalance !== null ? `$${money(freeBalance)}` : '—'}</span>
          </div>
        </div>
      </div>

      {/* Action Buttons - Buy and Sell */}
      <div className="border-t border-gray-800 p-4 grid grid-cols-2 gap-3">
        <Button
          onClick={() => submitOrder('SELL')}
          disabled={isSubmitting || !selectedSymbol || marketPaused}
          className="h-12 bg-linear-to-br from-red-600 to-red-700 hover:from-red-700 hover:to-red-800 text-white font-semibold"
        >
          Sell
          {isSubmitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <ArrowBigDown className="h-4 w-4 fill-white" />}
        </Button>
        <Button
          onClick={() => submitOrder('BUY')}
          disabled={isSubmitting || !selectedSymbol || marketPaused}
          className="h-12 bg-linear-to-br from-blue-600 to-blue-700 hover:from-blue-700 hover:to-blue-800 text-white font-semibold"
        >
          Buy
          {isSubmitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <ArrowBigUp className="h-4 w-4 fill-white" />}
        </Button>
      </div>
    </div>
  )
}
