import { Server as HttpServer } from "http";
import jwt from "jsonwebtoken";
import { Server } from "socket.io";
import prisma from "./prisma";

interface RealtimeUpdate {
  branchId: string | null;
  entities: string[];
}

let socketServer: Server | null = null;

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

      socket.data.organizationId = decoded.organizationId;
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
    void socket.join(`organization:${organizationId}`);
    if (socket.data.allBranchesAccess) {
      void socket.join(`organization:${organizationId}:all-branches`);
    } else if (typeof socket.data.branchId === "string") {
      void socket.join(
        `organization:${organizationId}:branch:${socket.data.branchId}`,
      );
    }
  });

  return socketServer;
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
    return;
  }
  socketServer.to(`organization:${organizationId}`).emit("business:update", payload);
}
