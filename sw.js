/* =============================================================
   [RYsE] Rise of Dominion HQ — Service Worker (Web Push)
   ============================================================= */

const VERSION = "ryse-sw-1";
const KV = "ryse-kv";

const FALLBACK = {
  title: "[RYsE] Alliance HQ",
  body: "New update on the RYsE alliance board.",
  url: "./#overview",
};

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

async function kvSet(key, value) {
  const cache = await caches.open(KV);
  await cache.put(new Request("./__kv/" + key), new Response(JSON.stringify(value)));
}

async function kvGet(key) {
  const cache = await caches.open(KV);
  const hit = await cache.match(new Request("./__kv/" + key));
  return hit ? hit.json() : null;
}

self.addEventListener("message", (event) => {
  const msg = event.data || {};
  if (msg.type === "config") {
    event.waitUntil(kvSet("cfg", {
      apiUrl: msg.apiUrl || "",
      publicKey: msg.publicKey || "",
      token: msg.token || "",
      username: msg.username || "",
      memberId: msg.memberId || "",
    }));
  }
});

self.addEventListener("push", (event) => {
  let data = { ...FALLBACK };
  if (event.data) {
    try {
      const parsed = event.data.json();
      if (parsed && typeof parsed === "object") {
        data = {
          title: parsed.title || FALLBACK.title,
          body: parsed.body || FALLBACK.body,
          url: parsed.url || FALLBACK.url,
          tag: parsed.tag || "ryse-alert",
        };
      }
    } catch {
      const txt = event.data.text();
      if (txt) data.body = txt;
    }
  }

  event.waitUntil(
    self.registration.showNotification(data.title, {
      body: data.body,
      icon: "assets/icon-192.png",
      badge: "assets/favicon.png",
      tag: data.tag || "ryse-alert",
      renotify: true,
      data: { url: data.url || FALLBACK.url },
    })
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const targetUrl = new URL((event.notification.data && event.notification.data.url) || "./", self.location.href).href;

  event.waitUntil((async () => {
    const list = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const client of list) {
      if (client.url.startsWith(new URL("./", self.location.href).href) && "focus" in client) {
        client.navigate(targetUrl).catch(() => {});
        return client.focus();
      }
    }
    return self.clients.openWindow(targetUrl);
  })());
});

function b64urlToBytes(s) {
  const pad = "=".repeat((4 - (s.length % 4)) % 4);
  const b64 = (s + pad).replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

self.addEventListener("pushsubscriptionchange", (event) => {
  event.waitUntil((async () => {
    const cfg = await kvGet("cfg");
    if (!cfg || !cfg.apiUrl || !cfg.publicKey || !cfg.token) return;
    const sub = event.newSubscription || await self.registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: b64urlToBytes(cfg.publicKey),
    });
    await fetch(cfg.apiUrl, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify({
        action: "push_subscribe",
        token: cfg.token,
        username: cfg.username || "",
        memberId: cfg.memberId || "",
        replaces: event.oldSubscription ? event.oldSubscription.endpoint : "",
        subscription: sub.toJSON(),
        ua: "sw-rotate",
      }),
    });
  })().catch(() => {}));
});
