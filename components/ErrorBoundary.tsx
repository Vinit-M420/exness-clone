'use client'

import { Component, type ReactNode } from 'react'
import { AlertTriangle, RotateCcw } from 'lucide-react'

type Props = {
  // Shown in the fallback, e.g. "The chart"
  label: string
  // Extra classes for the fallback box so it keeps the panel's footprint
  className?: string
  children: ReactNode
}

type State = { error: Error | null }

// Contains a crash to one panel: the rest of the dashboard keeps working and
// the panel can be retried without reloading the page.
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null }

  static getDerivedStateFromError(error: Error): State {
    return { error }
  }

  componentDidCatch(error: Error) {
    console.error(`${this.props.label} crashed:`, error)
  }

  render() {
    if (!this.state.error) return this.props.children
    return (
      <div className={`flex flex-col items-center justify-center gap-3 rounded-lg border border-gray-800 bg-[#1a1d2e] p-6 text-center ${this.props.className ?? ''}`}>
        <AlertTriangle className="h-6 w-6 text-amber-400" />
        <p className="text-sm text-gray-300">{this.props.label} hit an error.</p>
        <button
          onClick={() => this.setState({ error: null })}
          className="inline-flex items-center gap-1.5 rounded-md border border-gray-700 px-3 py-1.5 text-xs text-gray-300 hover:bg-gray-800"
        >
          <RotateCcw className="h-3.5 w-3.5" /> Try again
        </button>
      </div>
    )
  }
}
