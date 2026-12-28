import { Server as HttpServer } from "http";
import jwt from "jsonwebtoken";
import { Server } from "socket.io";
import prisma from "./prisma";

interface RealtimeUpdate {
  branchId: string | null;
  entities: string[];
}

const PLATFORM_ADMIN_ROOM = "platform:super-admin";
const MAX_TIMEOUT_MS = 2_147_000_000;
let socketServer: Server | null = null;
let platformExpiryTimer: NodeJS.Timeout | null = null;

async function schedulePlatformExpiryRefresh() {
  if (platformExpiryTimer) {
    clearTimeout(platformExpiryTimer);
    platformExpiryTimer = null;
  }

  try {
    const now = new Date();
    const [trial, period, legacyExpiry] = await Promise.all([
      prisma.organization.findFirst({
        where: { id: { not: "platform" }, trialEnd: { gt: now } },
        orderBy: { trialEnd: "asc" },
        select: { trialEnd: true },
      }),
      prisma.organization.findFirst({
        where: { id: { not: "platform" }, currentPeriodEnd: { gt: now } },
        orderBy: { currentPeriodEnd: "asc" },
        select: { currentPeriodEnd: true },
      }),
      prisma.organization.findFirst({
        where: {
          id: { not: "platform" },
          currentPeriodEnd: null,
          subscriptionExpiry: { gt: now },
        },
        orderBy: { subscriptionExpiry: "asc" },
        select: { subscriptionExpiry: true },
      }),
    ]);

    const nextExpiry = [trial?.trialEnd, period?.currentPeriodEnd, legacyExpiry?.subscriptionExpiry]
      .filter((date): date is Date => date instanceof Date)
      .sort((left, right) => left.getTime() - right.getTime())[0];
    if (!nextExpiry) return;

    const expiryTime = nextExpiry.getTime();
    const delay = Math.min(
      Math.max(1, expiryTime - Date.now() + 250),
      MAX_TIMEOUT_MS,
    );
    platformExpiryTimer = setTimeout(() => {
      platformExpiryTimer = null;
      if (expiryTime <= Date.now()) {
        emitPlatformUpdate(["subscriptions", "trials"]);
      } else {
        void schedulePlatformExpiryRefresh();
      }
    }, delay);
    platformExpiryTimer.unref();
  } catch (error) {
    console.error("Scheduling platform subscription refresh failed:", error);
    platformExpiryTimer = setTimeout(() => {
      platformExpiryTimer = null;
      void schedulePlatformExpiryRefresh();
    }, 5 * 60 * 1000);
    platformExpiryTimer.unref();
  }
}

export function attachRealtime(server: HttpServer) {
  socketServer = new Server(server, {
    cors: { origin: "*", methods: ["GET", "POST"] },
  });

  socketServer.use(async (socket, next) => {
    const token = socket.handshake.auth?.token;
    const secret = process.env.JWT_SECRET;
    if (typeof token !== "string" || !secret) {
      return next(new Error("Unauthorized"));
    }

    let decoded;
    try {
      decoded = jwt.verify(token, secret);
    } catch {
      return next(new Error("Invalid or expired authentication token"));
    }
    if (
      typeof decoded === "string" ||
      typeof decoded.userId !== "string" ||
      typeof decoded.organizationId !== "string"
    ) {
      return next(new Error("Invalid authentication token"));
    }

    try {
      const organization = await prisma.organization.findUnique({
        where: { id: decoded.organizationId },
        select: { isSuspended: true },
      });
      if (!organization || (organization.isSuspended && decoded.role !== "SUPER_ADMIN")) {
        return next(new Error("Store access is unavailable"));
      }

      const isSuperAdmin = decoded.role === "SUPER_ADMIN";
      if (isSuperAdmin) {
        const admin = await prisma.user.findFirst({
          where: {
            id: decoded.userId,
            organizationId: decoded.organizationId,
            role: "SUPER_ADMIN",
          },
          select: { id: true },
        });
        if (!admin) {
          return next(new Error("Super Admin access is unavailable"));
        }
      }

      socket.data.organizationId = decoded.organizationId;
      socket.data.isSuperAdmin = isSuperAdmin;
      socket.data.branchId =
        typeof decoded.branchId === "string" ? decoded.branchId : null;
      socket.data.allBranchesAccess =
        typeof decoded.allBranchesAccess === "boolean"
          ? decoded.allBranchesAccess
          : decoded.role === "OWNER";
      if (typeof decoded.exp === "number") {
        const remainingMs = decoded.exp * 1000 - Date.now();
        const expirationTimer = setTimeout(
          () => socket.disconnect(true),
          Math.max(0, remainingMs),
        );
        socket.on("disconnect", () => clearTimeout(expirationTimer));
      }
      return next();
    } catch (error) {
      console.error("Realtime authentication lookup failed:", error);
      return next(new Error("Realtime service unavailable"));
    }
  });

  socketServer.on("connection", (socket) => {
    const organizationId = socket.data.organizationId as string;
    if (socket.data.isSuperAdmin === true) {
      void socket.join(PLATFORM_ADMIN_ROOM);
    }
    void socket.join(`organization:${organizationId}`);
    if (socket.data.allBranchesAccess) {
      void socket.join(`organization:${organizationId}:all-branches`);
    } else if (typeof socket.data.branchId === "string") {
      void socket.join(
        `organization:${organizationId}:branch:${socket.data.branchId}`,
      );
    }
  });

  void schedulePlatformExpiryRefresh();
  return socketServer;
}

export function emitPlatformUpdate(entities: string[]) {
  if (!socketServer) return;
  socketServer.to(PLATFORM_ADMIN_ROOM).emit("platform:update", {
    entities,
    occurredAt: new Date().toISOString(),
  });
  if (
    entities.some((entity) =>
      ["subscription", "subscriptions", "trial", "trials"].includes(entity),
    )
  ) {
    void schedulePlatformExpiryRefresh();
  }
}

export function emitOrganizationUpdate(
  organizationId: string,
  update: RealtimeUpdate,
) {
  const payload = {
    ...update,
    occurredAt: new Date().toISOString(),
  };
  if (!socketServer) return;
  if (update.branchId) {
    socketServer
      .to(`organization:${organizationId}:branch:${update.branchId}`)
      .emit("business:update", payload);
    socketServer
      .to(`organization:${organizationId}:all-branches`)
      .emit("business:update", payload);
  } else {
    socketServer.to(`organization:${organizationId}`).emit("business:update", payload);
  }
  // Platform admins get only a refresh hint; organization data stays private.
  emitPlatformUpdate(update.entities);
}
