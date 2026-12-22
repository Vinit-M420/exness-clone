'use client'

import { useEffect } from 'react'
import Link from 'next/link'
import { Button } from '@/components/ui/button'

// Route-level crash screen (instead of a blank page)
export default function Error({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    console.error(error)
  }, [error])

  return (
    <div className="flex min-h-screen flex-col items-center justify-center gap-5 px-6 text-center">
      <h1 className="text-3xl font-semibold text-(--exness-gold)">Something went wrong</h1>
      <p className="max-w-md text-(--exness-text-dim)">
        An unexpected error interrupted this page. Your orders and balance are safe on the server.
      </p>
      <div className="flex gap-3">
        <Button onClick={reset} className="bg-amber-400 font-semibold text-[#141829] hover:bg-amber-300">
          Try again
        </Button>
        <Link href="/">
          <Button variant="outline" className="border-gray-700 bg-transparent text-gray-200 hover:bg-gray-800">
            Back to home
          </Button>
        </Link>
      </div>
    </div>
  )
}
