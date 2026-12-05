"use client";

import { useEffect } from "react";
import { useSession } from "next-auth/react";

// Pings /api/heartbeat every 30 seconds while logged in so supervisors
// can see who's currently online.
export default function Heartbeat() {
  const { status } = useSession();

  useEffect(() => {
    if (status !== "authenticated") return;
    // Only while the tab is actually open on screen — a background tab doesn't ping (fewer requests to the server); it pings
    // again as soon as it is shown.
    const ping = () => { if (document.visibilityState === "visible") fetch("/api/heartbeat", { method: "POST" }).catch(() => {}); };
    ping();
    const id = setInterval(ping, 60000);
    document.addEventListener("visibilitychange", ping);
    return () => { clearInterval(id); document.removeEventListener("visibilitychange", ping); };
  }, [status]);

  return null;
}
