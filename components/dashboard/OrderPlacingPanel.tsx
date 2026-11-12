'use client'
import { useRef, useState } from 'react'
import { X, Plus, Minus, ArrowBigUp, ArrowBigDown } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { InputGroup, InputGroupAddon, InputGroupInput } from '../ui/input-group'
import { Order } from '@/types/orderInterface'
import { TPSLInput } from '../TPSLinput'
import { orders } from '@/backend/src/db/schema'
import { usePriceStore } from './hooks/usePriceStoreHook'
import { toast } from 'sonner'
import { displaySymbol } from './funcs/orderStatusToasts'
import { formatPrice } from './funcs/deriveAskBid'

// Turns a failed order response into a readable toast description
function orderErrorText(errorData: { message?: string; requiredMargin?: number }) {
  if (errorData?.requiredMargin !== undefined)
    return `${errorData.message} - requires $${Number(errorData.requiredMargin).toFixed(2)} margin`
  return errorData?.message ?? "Something went wrong"
}

type OrderPanelProps = {
  // tickers: Record<string, Ticker>,
  // setTickers: React.Dispatch<React.SetStateAction<Record<string, Ticker>>>,
  selectedSymbol: string | null,
  setOrders: React.Dispatch<React.SetStateAction<Order[]>>,
  setTableRerender: React.Dispatch<React.SetStateAction<boolean>>,
}

export default function OrderPlacingPanel({ selectedSymbol, setTableRerender} : OrderPanelProps) {
  const [orderType, setOrderType] = useState<'Market' | 'Pending'>('Market')
  const [volume, setVolume] = useState('0.01')
  const [takeProfit, setTakeProfit] = useState('')
  const [stopLoss, setStopLoss] = useState('')
  const [triggerPrice, setTriggerPrice] = useState('');
  const { tickers } = usePriceStore();
  const ticker = tickers[selectedSymbol || 'BINANCE:SOLUSDT']

  const buyPrice = ticker?.ask ?? 0
  const sellPrice = ticker?.bid ?? 0
  const spread = buyPrice - sellPrice

  const [jwtToken] = useState<string | null>(() => {
    if (typeof window !== "undefined") {
      return localStorage.getItem("token")
    }
    return null
  })

  // Recent buy/sell tick momentum (EMA), clamped to a sane display range -
  // this app has no real order-book depth to derive the split from.
  const buyPercentage = Math.round(Math.min(80, Math.max(20, (ticker?.buyRatio ?? 0.5) * 100)));
  const sellPercentage = 100 - buyPercentage;

  // Blocks double-clicks while an order request is in flight. The ref guards
  // synchronously (state updates aren't visible until the next render).
  const [isSubmitting, setIsSubmitting] = useState(false)
  const submittingRef = useRef(false)
  
  // useEffect(() => {
  // }, [orders])
  
  async function placeMarketOrder(side: 'BUY' | 'SELL', idempotencyKey: string) {
    try {
      const res = await fetch(`${process.env.NEXT_PUBLIC_API_BASE}/api/v1/order/market`, {
        method: "POST",
        headers: { 
          Authorization: `Bearer ${jwtToken}`, 
          'Content-Type': "application/json",
          'Idempotency-Key': idempotencyKey
        },
        body: JSON.stringify({
          symbol: selectedSymbol,
          side: side.toLowerCase(),
          lotSize: parseFloat(volume),
          ...(stopLoss && { stopLoss: parseFloat(stopLoss) }),
          ...(takeProfit && { takeProfit: parseFloat(takeProfit) })
        })
      });

      if (!res.ok) {
        const errorData = await res.json();
        console.error("Error placing order:", errorData);
        toast.error("Order rejected", { description: orderErrorText(errorData) });
        return;
      }

      const data = await res.json();
      console.log("Order placed successfully:", data);
      // if (data.order) {
      //   setOrders(prevOrders => [...prevOrders, data.order]);
      // }
      toast.success(res.status === 200 ? "Order already placed" : "Market order placed", {
        description: `${side === 'BUY' ? 'Buy' : 'Sell'} ${volume} ${displaySymbol(selectedSymbol ?? '')}`,
      });
      setTableRerender(true);
      console.log("Orders: ", orders);

    } catch (e) {
      console.error("Error:", e);
      toast.error("Order failed", { description: "Network error - please try again" });
    }
  }

  async function placeLimitOrder(side: 'BUY' | 'SELL', idempotencyKey: string) {
    try {
      const res = await fetch(`${process.env.NEXT_PUBLIC_API_BASE}/api/v1/order/limit`, {
        method: "POST",
        headers: { 
          Authorization: `Bearer ${jwtToken}`, 
          'Content-Type': "application/json",
          'Idempotency-Key': idempotencyKey
        },
        body: JSON.stringify({
          symbol: selectedSymbol,
          side: side.toLowerCase(),
          lotSize: parseFloat(volume),
          ...(stopLoss && { stopLoss: parseFloat(stopLoss) }),
          ...(takeProfit && { takeProfit: parseFloat(takeProfit) }),
          ...(triggerPrice && { triggerPrice: parseFloat(triggerPrice) }),          
        })
      });

      if (!res.ok) {
        const errorData = await res.json();
        console.error("Error placing limit order:", errorData);
        toast.error("Limit order rejected", { description: orderErrorText(errorData) });
        return;
      }

      const data = await res.json();
      console.log("Limit Order placed successfully:", data);
      // if (data.order) {
      //   setOrders(prevOrders => [...prevOrders, data.order]);
      // }
      toast.success(res.status === 200 ? "Order already placed" : "Limit order placed", {
        description: `${side === 'BUY' ? 'Buy' : 'Sell'} ${volume} ${displaySymbol(selectedSymbol ?? '')} @ ${triggerPrice} - fills when price reaches it`,
      });
      console.log("Orders: ", orders);
      setTableRerender(true);
    } catch (e) {
      console.error("Error:", e);
      toast.error("Limit order failed", { description: "Network error - please try again" });
    }
  }

  async function submitOrder(side: 'BUY' | 'SELL') {
    if (submittingRef.current) return;
    submittingRef.current = true;
    setIsSubmitting(true);

    // One key per order attempt - the backend returns the existing order
    // instead of creating a duplicate if the same key arrives twice
    const idempotencyKey = crypto.randomUUID();
    try {
      if (orderType === 'Market') await placeMarketOrder(side, idempotencyKey);
      else await placeLimitOrder(side, idempotencyKey);
    } finally {
      submittingRef.current = false;
      setIsSubmitting(false);
    }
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
          {/* Sell Card */}
          <div className="bg-linear-to-br from-red-950/30 to-transparent border border-red-900/30 rounded-lg p-3">
            <div className="text-xs text-red-400 mb-1">Sell</div>
            <div className={`font-bold text-red-400 ${selectedSymbol ? getPriceClass(sellPrice) : "text-2xl"}`}
            >
              {selectedSymbol ? formatPrice(sellPrice) : "-"}
            </div>
          </div>

          {/* Buy Card */}
          <div className="bg-linear-to-br from-blue-950/30 to-transparent border border-blue-900/30 rounded-lg p-3">
            <div className="text-xs text-blue-400 mb-1">Buy</div>
            <div className={`font-bold text-blue-400 ${selectedSymbol ? getPriceClass(buyPrice) : "text-2xl"}`}
            >
              {selectedSymbol ? formatPrice(buyPrice) : "-"}
            </div>
          </div>
        </div>

        {/* Spread Indicator */}
        <div className="relative">
          <div className="flex h-2 rounded-full overflow-hidden">
            <div 
              className="bg-linear-to-r from-red-500 to-red-600"
              style={{ width: `${sellPercentage}%` }}
              suppressHydrationWarning
            />
            <div 
              className="bg-linear-to-r from-blue-600 to-blue-500"
              style={{ width: `${100 - sellPercentage}%` }}
              suppressHydrationWarning
            />
          </div>
          <div className="absolute mt-0.5 top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 bg-[#1a1d2e] px-2 py-0.5 rounded text-xs text-gray-400 border border-gray-700">
            {formatPrice(spread, buyPrice)}
          </div>
          <div className="flex justify-between mt-1">
            <span className="text-xs text-red-400" suppressHydrationWarning>{sellPercentage}%</span>
            <span className="text-xs text-blue-400" suppressHydrationWarning>{100 - sellPercentage}%</span>
          </div>
        </div>

        {/* Market / Pending Tabs */}
        <div className="grid grid-cols-2 gap-2">
          <button
            onClick={() => setOrderType('Market')}
            className={`py-2.5 rounded-lg text-sm font-medium transition-colors ${
              orderType === 'Market'
                ? 'bg-gray-700 text-gray-200'
                : 'bg-[#0f1118] text-gray-400 hover:text-gray-300'
            }`}
          >
            Market
          </button>
          <button
            onClick={() => setOrderType('Pending')}
            className={`py-2.5 rounded-lg text-sm font-medium transition-colors ${
              orderType === 'Pending'
                ? 'bg-gray-700 text-gray-200'
                : 'bg-[#0f1118] text-gray-400 hover:text-gray-300'
            }`}
          >
            Pending
          </button>
        </div>

        {/* Volume */}
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <label className="text-sm text-gray-400">Volume</label>
          </div>
          <div className="flex items-center gap-2">
            <div className="flex-1 flex rounded-lg border border-gray-700 bg-transparent overflow-hidden">
              <InputGroup>
                <InputGroupInput
                  type="text"
                  value={volume}
                  onChange={(e) => setVolume(e.target.value)}
                  className="border-0 text-gray-300 h-11 focus-visible:ring-0 focus-visible:ring-offset-0"
                />
                <InputGroupAddon align="inline-end" className='text-sm text-gray-400'>Lots</InputGroupAddon>
              </InputGroup>
            </div>
            
            <Button
              variant="ghost"
              size="icon"
              className="h-11 w-11 text-gray-400 hover:text-gray-300 hover:bg-gray-800"
              onClick={() => setVolume((parseFloat(volume) - 0.01).toFixed(2))}
            >
              <Minus className="h-4 w-4" />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              className="h-11 w-11 text-gray-400 hover:text-gray-300 hover:bg-gray-800"
              onClick={() => setVolume((parseFloat(volume) + 0.01).toFixed(2))}
            >
              <Plus className="h-4 w-4" />
            </Button>
          </div>
        </div>

        <TPSLInput label='Take Profit' value={takeProfit}  onChange={setTakeProfit} />
        <TPSLInput label='Stop Loss' value={stopLoss}  onChange={setStopLoss} />
        
        {orderType === 'Pending' && (
          <TPSLInput label='Trigger' value={triggerPrice}  onChange={setTriggerPrice} />
        )}

      </div>

      {/* Action Buttons - Buy and Sell */}
      <div className="border-t border-gray-800 p-4 grid grid-cols-2 gap-3">
        <Button 
          onClick={() => submitOrder('SELL')}
          disabled={isSubmitting}
          className="h-12 bg-linear-to-br from-red-600 to-red-700 hover:from-red-700 hover:to-red-800 text-white font-semibold"
        >
          Sell
          <ArrowBigDown className="h-4 w-4 fill-white" />
        </Button>
        <Button 
          onClick={() => submitOrder('BUY')}
          disabled={isSubmitting}
          className="h-12 bg-linear-to-br from-blue-600 to-blue-700 hover:from-blue-700 hover:to-blue-800 text-white font-semibold"
        >
          Buy
          <ArrowBigUp className="h-4 w-4 fill-white" />
        </Button>
      </div>
    </div>
  )
}