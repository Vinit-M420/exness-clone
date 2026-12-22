'use client'

import { useMemo, useState } from "react"
import { Settings, MoreVertical, X, Briefcase } from "lucide-react"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Order } from "@/types/orderInterface"
import { OrderDetailsModal } from "./orderDetail"
import { toast } from "sonner"
import { apiFetch, errorMessage } from "@/lib/api"
import { usePriceStore } from "./hooks/usePriceStoreHook"
import { formatPrice } from "./funcs/deriveAskBid"
import { displaySymbol } from "./funcs/orderStatusToasts"

// Unrealized P&L at the live price (the backend closes at this mid price)
function livePnl(order: Order, price: number | undefined) {
  if (price === undefined || order.entryPrice == null) return null
  const entry = Number(order.entryPrice)
  const lots = Number(order.lotSize)
  return order.side === "buy" ? (price - entry) * lots : (entry - price) * lots
}

const fmtPnl = (n: number) => `${n >= 0 ? "+" : "-"}$${Math.abs(n).toFixed(2)}`
const fmtPrice = (v: number | string | null | undefined) =>
  v === null || v === undefined || v === "" ? "-" : formatPrice(Number(v))

export type OrderTabs = "Open" | "Pending" | "Closed";

type OrdersTabProps = {
  orders: Order[],
  setOrders: React.Dispatch<React.SetStateAction<Order[]>>,
  loading?: boolean,
}

export default function OrderTabs({orders, setOrders, loading} : OrdersTabProps) {
  const [orderTab, setOrderTab] = useState<OrderTabs>("Open")
  const [selectedOrder, setSelectedOrder] = useState<Order | null>(null)
  const [modalOpen, setModalOpen] = useState(false)
  const tabs: OrderTabs[] = ["Open", "Pending", "Closed"]

  // Live prices for every symbol with an open position
  const openSymbols = useMemo(
    () => [...new Set(orders.filter((o) => o.status === "open").map((o) => o.symbol))].sort(),
    [orders]
  )
  const { tickers } = usePriceStore(openSymbols)
  const totalPnl = useMemo(() => {
    let total = 0
    let any = false
    for (const o of orders) {
      if (o.status !== "open") continue
      const pnl = livePnl(o, tickers[o.symbol]?.price)
      if (pnl !== null) { total += pnl; any = true }
    }
    return any ? total : null
  }, [orders, tickers])

  const filteredOrders = useMemo(() => {
    return orders.filter((order) => {
      if (orderTab === "Open") return order.status === "open"
      if (orderTab === "Pending") return order.status === "pending"
      if (orderTab === "Closed") return order.status === "closed"
      return false
    })
  }, [orders, orderTab])

  const formatDate = (dateString: string | null | undefined) => {
    if (!dateString) return "-"
    const date = new Date(dateString)
    if (Number.isNaN(date.getTime())) return "-"
    return date.toLocaleString('en-US', {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    })
  }

  const handleRowClick = (order: Order) => {
    setSelectedOrder(order)
    setModalOpen(true)
  }

  // PUT /order/edit replaces SL/TP (an empty field clears it) and, for a
  // pending order, can move the trigger. Prices go over the wire as numbers.
  const handleUpdateOrder = async (
    orderId: string,
    updates: { stopLoss?: string; takeProfit?: string, triggerPrice?: string }
  ) => {
    const num = (v?: string) => (v === undefined || v === "" ? null : Number(v))
    try {
      const data = await apiFetch<{ order?: Order }>(`/order/edit/${orderId}`, {
        method: 'PUT',
        body: {
          stopLoss: num(updates.stopLoss),
          takeProfit: num(updates.takeProfit),
          ...(updates.triggerPrice ? { triggerPrice: Number(updates.triggerPrice) } : {}),
        },
      })
      toast.success("Order updated")
      setOrders((prev) =>
        prev.map((order) =>
          order.id !== orderId ? order
          : data.order ? { ...order, ...data.order }
          : {
              ...order,
              stopLoss: num(updates.stopLoss),
              takeProfit: num(updates.takeProfit),
              ...(updates.triggerPrice ? { triggerPrice: Number(updates.triggerPrice) } : {}),
            }
        )
      )
    } catch (error) {
      console.error('Update order error:', error)
      toast.error("Couldn't update order", { description: errorMessage(error) })
      throw error
    }
  }

  const handleCloseOrder = async (orderId: string) => {
    try {
      const data = await apiFetch<{ exitPrice?: number; pnl?: number }>(`/order/exit/${orderId}`, { method: 'PUT' })
      setOrders((prev) =>
        prev.map((order) =>
          order.id === orderId
            ? { ...order, status: 'closed', exitPrice: data.exitPrice ?? order.exitPrice, pnl: data.pnl ?? order.pnl, closedAt: new Date().toISOString() }
            : order
        )
      )
      toast.success("Position closed", data.pnl !== undefined ? { description: `P&L ${fmtPnl(data.pnl)}` } : undefined)
    } catch (error) {
      console.error('Close order error:', error)
      toast.error("Couldn't close position", { description: errorMessage(error) })
      throw error
    }
  }

  const bulkActionLabel =
    orderTab === "Open" ? "Close all open positions"
    : orderTab === "Pending" ? "Cancel all pending orders"
    : "Clear closed history"

  const handleBulkAction = async () => {
    const ids = filteredOrders.map((o) => o.id)
    if (ids.length === 0) return

    const action = orderTab === "Open" ? handleCloseOrder : handleDeleteOrder
    await Promise.all(ids.map((id) => action(id).catch((err) => console.error(err))))
  }

  const handleDeleteOrder = async (orderId: string) => {
    try {
      await apiFetch(`/order/order/${orderId}`, { method: 'DELETE' })
      setOrders((prev) => prev.filter((order) => order.id !== orderId))
      toast.success("Order cancelled")
    } catch (error) {
      console.error('Delete order error:', error)
      toast.error("Couldn't cancel order", { description: errorMessage(error) })
      throw error
    }
  }

  return (
    <>
      <div className="bg-[#1a1d2e] border border-gray-800 rounded-lg flex flex-col h-full">

        {/* HEADER */}
        <div className="flex items-center justify-between border-b border-gray-800 px-4">
          <div className="flex">
            {tabs.map((tab) => (
              <button
                key={tab}
                onClick={() => setOrderTab(tab)}
                className={`px-4 py-3 text-sm font-medium transition-colors relative
                  ${orderTab === tab
                    ? "text-gray-200"
                    : "text-gray-500 hover:text-gray-300"}
                `}
              >
                {tab}
                {orderTab === tab && (
                  <div className="absolute bottom-0 left-0 right-0 h-0.5 bg-gray-200" />
                )}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2">
            {orderTab === "Open" && totalPnl !== null && (
              <span className="mr-2 text-xs text-gray-500">
                Unrealized P&L{" "}
                <span className={`font-mono font-medium tabular-nums ${totalPnl >= 0 ? "text-green-400" : "text-red-400"}`}>
                  {fmtPnl(totalPnl)}
                </span>
              </span>
            )}
            <Button variant="ghost" size="icon" className="h-8 w-8 text-gray-400 hover:text-gray-200 hover:bg-gray-800">
              <Settings className="h-4 w-4" />
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  disabled={filteredOrders.length === 0}
                  className="h-8 w-8 text-gray-400 hover:text-gray-200 hover:bg-gray-800 disabled:opacity-40"
                >
                  <MoreVertical className="h-4 w-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="bg-[#141829] border-gray-700 text-gray-100">
                <DropdownMenuItem
                  onClick={handleBulkAction}
                  className="cursor-pointer text-xs hover:bg-gray-800 focus:bg-gray-800"
                >
                  {bulkActionLabel}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            <Button variant="ghost" size="icon" className="h-8 w-8 text-gray-400 hover:text-gray-200 hover:bg-gray-800">
              <X className="h-4 w-4" />
            </Button>
          </div>
        </div>

        {/* CONTENT */}
        <div className="flex-1 overflow-auto">
          {loading ? (
            <div className="flex items-center justify-center h-full p-8">
              <p className="text-sm text-gray-400 animate-pulse">
                Loading orders...
              </p>
            </div>
          ) : !filteredOrders || filteredOrders.length === 0 ? (
            <div className="flex items-center justify-center h-full p-8">
              <div className="flex flex-col items-center gap-4 text-center">
                <div className="w-12 h-12 rounded-full bg-gray-800/50 flex items-center justify-center">
                  <Briefcase className="w-6 h-6 text-gray-500" />
                </div>
                <p className="text-sm text-gray-400">
                  No {orderTab.toLowerCase()} positions
                </p>
              </div>
            </div>
          ) : (
            <Table>
              <TableHeader>
                <TableRow className="border-b border-gray-800 hover:bg-transparent">
                  <TableHead className="text-xs text-gray-500 font-normal">Symbol</TableHead>
                  <TableHead className="text-xs text-gray-500 font-normal">Type</TableHead>
                  <TableHead className="text-xs text-gray-500 font-normal">Side</TableHead>
                  <TableHead className="text-xs text-gray-500 font-normal text-right">Lots</TableHead>
                  {orderTab === "Pending" && (
                    <TableHead className="text-xs text-gray-500 font-normal text-right">Trigger</TableHead>
                  )}
                  {orderTab !== "Pending" && (
                    <TableHead className="text-xs text-gray-500 font-normal text-right">Entry</TableHead>
                  )}
                  {orderTab === "Closed" && (
                    <TableHead className="text-xs text-gray-500 font-normal text-right">Exit</TableHead>
                  )}
                  {orderTab !== "Pending" && (
                    <TableHead className="text-xs text-gray-500 font-normal text-right">P&L</TableHead>
                  )}
                  {orderTab !== "Closed" && (
                    <>
                      <TableHead className="text-xs text-gray-500 font-normal text-right">S/L</TableHead>
                      <TableHead className="text-xs text-gray-500 font-normal text-right">T/P</TableHead>
                    </>
                  )}
                  {orderTab !== "Pending" && (
                  <TableHead className="text-xs text-gray-500 font-normal">
                    {`Opened At`}
                  </TableHead>
                  )}
                  {orderTab === "Closed" && (
                   <TableHead className="text-xs text-gray-500 font-normal">
                    {`Closed At`}
                  </TableHead>
                  )}
                  {orderTab === "Pending" && (
                   <TableHead className="text-xs text-gray-500 font-normal">
                    {`Created At`}
                  </TableHead>
                  )}
                </TableRow>
              </TableHeader>

              <TableBody>
                {filteredOrders.map((order) => {
                  const pnlValue = order.status === "open"
                    ? livePnl(order, tickers[order.symbol]?.price)
                    : order.pnl != null ? Number(order.pnl) : null

                  return (
                    <TableRow 
                      key={order.id} 
                      className="border-b border-gray-800/50 hover:bg-[#1f2333] cursor-pointer"
                      onClick={() => handleRowClick(order)}
                    >
                      <TableCell className="font-medium text-gray-200">
                        {displaySymbol(order.symbol)}
                      </TableCell>

                      <TableCell className="text-gray-400 capitalize text-sm">
                        {order.orderType}
                      </TableCell>

                      <TableCell>
                        <span
                          className={`inline-flex items-center px-2 py-0.5 rounded text-xs font-medium ${
                            order.side === 'buy'
                              ? 'bg-blue-500/10 text-blue-400'
                              : 'bg-red-500/10 text-red-400'
                          }`}
                        >
                          {order.side.toUpperCase()}
                        </span>
                      </TableCell>

                      <TableCell className="text-right font-mono text-sm">
                        {order.lotSize}
                      </TableCell>
                      
                      {orderTab === "Pending" && (    
                        <TableCell className="text-right font-mono text-sm text-gray-300">
                          {fmtPrice(order.triggerPrice)}
                        </TableCell>
                      )}
                      
                      {orderTab !== "Pending" && (  
                        <TableCell className="text-right font-mono text-sm text-gray-300">
                          {fmtPrice(order.entryPrice)}
                        </TableCell>
                      )}

                      {orderTab === "Closed" && (
                        <TableCell className="text-right font-mono text-sm text-gray-300">
                          {fmtPrice(order.exitPrice)}
                        </TableCell>
                      )}

                      {orderTab !== "Pending" && (
                        <TableCell className="text-right font-mono text-sm font-medium">
                          {pnlValue != null ? (
                            <span className={`tabular-nums ${pnlValue >= 0 ? "text-green-400" : "text-red-400"}`}>
                              {fmtPnl(pnlValue)}
                            </span>
                          ) : "-"}
                        </TableCell>
                      )}

                      {orderTab !== "Closed" && (
                        <>
                          <TableCell className="text-right font-mono text-sm text-gray-400">
                            {fmtPrice(order.stopLoss)}
                          </TableCell>

                          <TableCell className="text-right font-mono text-sm text-gray-400">
                            {fmtPrice(order.takeProfit)}
                          </TableCell>
                        </>
                      )}
                      {orderTab !== "Pending" && (
                      <TableCell className="text-gray-400 text-xs">
                        {formatDate(order.openedAt)}
                      </TableCell>
                      )}
                      {orderTab === "Pending" && (
                      <TableCell className="text-gray-400 text-xs">
                        {formatDate(order.createdAt)}
                      </TableCell>
                      )}
                      {orderTab === "Closed" && (
                      <TableCell className="text-gray-400 text-xs">
                        {formatDate(order.closedAt)}
                      </TableCell>
                      )}
                    </TableRow>
                  )
                })}
              </TableBody>
            </Table>
          )}
        </div>
      </div>

      {/* Order Details Modal */}
      <OrderDetailsModal
        order={selectedOrder}
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        onUpdate={handleUpdateOrder}
        onCloseOrder={handleCloseOrder}
        onDelete={handleDeleteOrder}
        orderTab={orderTab}
      />
    </>
  )
}