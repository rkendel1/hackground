import { s } from "@feltdb/feltkit";
import { app } from "./app.js";

/**
 * The caller's in-app notifications (AppPort Services Notifications). Each person reads and marks only their own;
 * the service enforces it. Delivery is in-app only: no e-mail, SMS or push is configured (docs/status.md).
 */
export const list = app.query({
  access: "notifications.read",
  args: { unread: s.optional(s.boolean()), cursor: s.optional(s.string()) },
  handler: async (ctx, { unread, cursor }) => {
    const page = await ctx.services.notifications.page({ ...(unread ? { unread: true } : {}), limit: 30, ...(cursor ? { cursor } : {}) });
    const { count, complete } = await ctx.services.notifications.unreadCount({ max: 99 });
    return {
      unread: count, unreadComplete: complete, nextCursor: page.nextCursor ?? null,
      items: page.items.map((n) => ({ id: n.id, type: n.type, title: n.title, body: n.body ?? null, data: n.data ?? {}, createdAt: n.createdAt, read: Boolean(n.readAt) })),
    };
  },
});

export const markRead = app.mutation({
  access: "notifications.update",
  args: { id: s.string() },
  handler: async (ctx, { id }) => {
    await ctx.services.notifications.markRead(id);
  },
});

export const markAllRead = app.mutation({
  access: "notifications.update",
  handler: async (ctx) => ctx.services.notifications.markAllRead(),
});
