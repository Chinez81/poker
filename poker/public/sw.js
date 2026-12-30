// Service worker: arată notificarea „E rândul tău” chiar dacă pagina nu e deschisă.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", e => e.waitUntil(self.clients.claim()));
// fără memorie locală: mereu fișierele cele mai noi de pe server
self.addEventListener("fetch", () => {});

self.addEventListener("push", event => {
  event.waitUntil((async () => {
    let msg = { title: "♠ POKER KY", body: "E rândul tău la masă!", url: "/", tag: "poker" };
    try {
      const sub = await self.registration.pushManager.getSubscription();
      if (sub) {
        const r = await fetch("/api/pushmsg?endpoint=" + encodeURIComponent(sub.endpoint), { cache: "no-store" });
        if (r.ok) msg = Object.assign(msg, await r.json());
      }
    } catch (_) {}
    // timerul POKER LIVE: notificarea nouă o înlocuiește pe cea veche (fiecare sună din nou)
    if (String(msg.tag || "").startsWith("timer")) { try { (await self.registration.getNotifications()).forEach(n => { if (String(n.tag || "").startsWith("timer")) n.close(); }); } catch (_) {} }
    const urgent = /10 secunde|EXPIRAT|5 secunde/.test(msg.title || "");
    await self.registration.showNotification(msg.title, {
      body: msg.body,
      tag: msg.tag || "poker",
      renotify: true,
      requireInteraction: true,
      icon: "/icon-192.png",
      badge: "/icon-192.png",
      vibrate: urgent ? [400, 100, 400, 100, 400, 100, 400] : [250, 100, 250],
      actions: Array.isArray(msg.actions) ? msg.actions.slice(0, 2) : undefined, // ⏭ NEXT / ⏹ Oprește (Android)
      data: { url: msg.url || "/", act: msg.act || null },
    });
  })());
});

self.addEventListener("notificationclick", event => {
  event.notification.close();
  // butoanele timerului: comanda pleacă direct, fără să deschidă aplicația
  const d = event.notification.data || {};
  if ((event.action === "next" || event.action === "stop") && d.act) {
    event.waitUntil((async () => {
      try {
        await fetch("/api/timerAct", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ t: d.act, op: event.action }) });
        (await self.registration.getNotifications()).forEach(n => { if (String(n.tag || "").startsWith("timer")) n.close(); });
      } catch (_) {}
    })());
    return;
  }
  const url = (event.notification.data && event.notification.data.url) || "/";
  event.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const c of all) {
      if (new URL(c.url).pathname.startsWith("/masa/")) { try { await c.focus(); return; } catch (_) {} }
    }
    await self.clients.openWindow(url);
  })());
});
