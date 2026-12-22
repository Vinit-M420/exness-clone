'use client'

// Last resort when the root layout itself fails - must render its own <html>
export default function GlobalError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <html lang="en">
      <body style={{ margin: 0, minHeight: '100vh', display: 'grid', placeItems: 'center', background: '#050812', color: '#E8E9ED', fontFamily: 'system-ui, sans-serif' }}>
        <div style={{ textAlign: 'center' }}>
          <h1 style={{ color: '#FFD54F' }}>Something went wrong</h1>
          <p>Please reload the page.</p>
          <button onClick={reset} style={{ padding: '8px 16px', borderRadius: 6, border: 0, background: '#FFD54F', fontWeight: 600, cursor: 'pointer' }}>
            Try again
          </button>
        </div>
      </body>
    </html>
  )
}
