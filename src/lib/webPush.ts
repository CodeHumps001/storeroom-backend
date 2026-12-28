import webPush from "web-push";
import prisma from "./prisma";

let missingConfigLogged = false;

function getVapidConfig() {
  const publicKey = process.env.VAPID_PUBLIC_KEY;
  const privateKey = process.env.VAPID_PRIVATE_KEY;
  const subject = process.env.VAPID_SUBJECT;
  if (!publicKey || !privateKey || !subject) {
    throw new Error("Set VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, and VAPID_SUBJECT to enable web push");
  }
  return { publicKey, privateKey, subject };
}

function isSupportedPushEndpoint(endpoint: string) {
  try {
    const url = new URL(endpoint);
    const host = url.hostname.toLowerCase();
    return (
      url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      (host === "fcm.googleapis.com" ||
        host === "push.services.mozilla.com" ||
        host.endsWith(".push.services.mozilla.com") ||
        host === "updates.push.services.mozilla.com" ||
        host === "web.push.apple.com" ||
        host.endsWith(".notify.windows.com"))
    );
  } catch {
    return false;
  }
}

export function getWebPushPublicKey() {
  return getVapidConfig().publicKey;
}

export function isValidPushEndpoint(endpoint: string) {
  return isSupportedPushEndpoint(endpoint);
}

export async function dispatchPushNotifications(notificationIds: string[]) {
  if (!notificationIds.length) return;

  let vapid: ReturnType<typeof getVapidConfig>;
  try {
    vapid = getVapidConfig();
    missingConfigLogged = false;
  } catch (error) {
    if (!missingConfigLogged) {
      console.error("Web push is disabled:", error);
      missingConfigLogged = true;
    }
    return;
  }

  webPush.setVapidDetails(vapid.subject, vapid.publicKey, vapid.privateKey);
  const notifications = await prisma.notification.findMany({
    where: { id: { in: notificationIds } },
  });

  await Promise.all(
    notifications.map(async (notification) => {
      const subscriptions = await prisma.webPushSubscription.findMany({
        where: {
          organizationId: notification.organizationId,
          ...(notification.userId ? { userId: notification.userId } : {}),
          ...(notification.branchId
            ? {
                OR: [{ branchId: null }, { branchId: notification.branchId }],
              }
            : {}),
        },
      });

      await Promise.all(
        subscriptions.map(async (subscription) => {
          try {
            await webPush.sendNotification(
              {
                endpoint: subscription.endpoint,
                keys: { p256dh: subscription.p256dh, auth: subscription.auth },
              },
              JSON.stringify({
                title: notification.title,
                body: notification.message,
                url: notification.link || "/dashboard",
                tag: notification.id,
              }),
            );
          } catch (error) {
            const statusCode =
              typeof error === "object" && error !== null && "statusCode" in error
                ? Number(error.statusCode)
                : undefined;
            if (statusCode === 404 || statusCode === 410) {
              await prisma.webPushSubscription.delete({
                where: { id: subscription.id },
              });
              return;
            }
            console.error("Web push delivery failed:", error);
          }
        }),
      );
    }),
  );
}
