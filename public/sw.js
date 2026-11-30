/* Interactive Calendar service worker: Web Push delivery + click routing.
 * Kept dependency-free so a single VPS deployment has nothing extra to run. */
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("push", (event) => {
  let payload = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch {
    payload = { body: event.data ? event.data.text() : "" };
  }
  const title = payload.title || "Interactive Calendar";
  const body = payload.body || "Новое сообщение";
  const url = payload.url || "#/home";
  const tag = payload.tag || "ic-message";

  event.waitUntil(
    (async () => {
      const clients = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      // An open, visible tab shows the floating window and plays the chime
      // itself. A background/closed browser gets a system notification with
      // sound, so the alert is never lost.
      const visibleClients = clients.filter((client) => client.visibilityState === "visible");
      if (visibleClients.length === 0) {
        await self.registration.showNotification(title, {
          body,
          tag,
          renotify: true,
          requireInteraction: false,
          silent: false,
          vibrate: [180, 80, 180],
          icon: "/icon-192.png",
          badge: "/favicon-32x32.png",
          data: { url, payload },
        });
        return;
      }
      // One visible tab owns the floating window, so two open tabs do not
      // duplicate the same message. Favour the focused tab.
      const target = visibleClients.find((client) => client.focused) || visibleClients[0];
      target.postMessage({ type: "push-notification", payload: { ...payload, title, body, url } });
    })()
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const data = event.notification.data || {};
  const target = new URL(data.url || "#/home", self.location.origin).href;

  event.waitUntil(
    (async () => {
      const clients = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      for (const client of clients) {
        if ("focus" in client) {
          await client.focus();
          client.postMessage({ type: "notification-click", payload: data.payload || {} });
          return;
        }
      }
      await self.clients.openWindow(target);
    })()
  );
});
