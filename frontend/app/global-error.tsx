'use client';

import './globals.css';

// Shown only if the root layout itself crashes. It replaces the layout, so it has its own <html> and <body>.
// Deliberately plain (no hooks, no shared components): Next.js prerenders it at build time, and the built-in
// version failed to prerender on the Windows server ("reading 'useContext'", 2026-11-30, see decisions.md).
export default function GlobalError() {
  return (
    <html lang="en" dir="ltr">
      <body className="min-h-screen bg-white font-sans text-sm text-stone-900 antialiased">
        <main className="mx-auto flex min-h-screen max-w-md flex-col items-center justify-center gap-4 px-4 text-center">
          <h1 className="text-lg font-semibold">Something went wrong</h1>
          <p className="text-stone-600">Please reload the page. If it keeps happening, contact your admin.</p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="focus-ring rounded-md bg-blue-600 px-4 py-2 font-medium text-white hover:bg-blue-700"
          >
            Reload
          </button>
        </main>
      </body>
    </html>
  );
}
