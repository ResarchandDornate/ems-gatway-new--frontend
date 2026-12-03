"use client";

/**
 * Route-group error boundary for the authenticated EMS pages.
 *
 * Before this existed the app had no boundary at all, so any render error in a
 * page -- e.g. a telemetry field arriving as a different runtime type than its
 * TypeScript type -- propagated to the root and the whole app fell back to
 * Next's bare "This page couldn't load". This catches it at the page segment,
 * keeps the top bar and navigation usable, and offers a retry. The layout above
 * is untouched, so this only changes what a crashing page shows.
 */

import { useEffect } from "react";

export default function EmsError(
  { error, reset }: { error: Error & { digest?: string }; reset: () => void },
) {
  useEffect(() => {
    // Surface the real error in the console for diagnosis (the UI stays generic).
    console.error("EMS page error:", error);
  }, [error]);

  return (
    <div
      style={{
        display: "flex", flexDirection: "column", alignItems: "center",
        justifyContent: "center", minHeight: "55vh", gap: 12,
        padding: 24, textAlign: "center",
      }}
    >
      <h2 style={{ fontSize: 18, fontWeight: 600 }}>This section hit an error</h2>
      <p style={{ fontSize: 13, opacity: 0.7, maxWidth: 440, lineHeight: 1.5 }}>
        Something on this page failed to render. The rest of the app is still
        fine — try again, or switch to another page from the menu.
      </p>
      <button onClick={reset} className="btn-primary" style={{ marginTop: 4 }}>
        Try again
      </button>
    </div>
  );
}
