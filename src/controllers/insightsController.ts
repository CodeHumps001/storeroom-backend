import axios from "axios";
import { Response } from "express";
import prisma from "../lib/prisma";
import { getBranchScope } from "../lib/branchScope";
import {
  askAiService,
  streamAiService,
  type BusinessInsightResponse,
  type ConversationTurn,
} from "../lib/aiService";
import { AuthenticatedRequest } from "../middleware/authMiddleware";

const DAY_IN_MS = 24 * 60 * 60 * 1000;
const INSIGHT_WINDOW_DAYS = 30;

const getSafeAiErrorDetails = (error: unknown) => {
  if (axios.isAxiosError<{ detail?: unknown }>(error)) {
    const detail = error.response?.data?.detail;
    return {
      status: error.response?.status,
      message: (typeof detail === "string" ? detail : error.message).slice(
        0,
        500,
      ),
    };
  }

  return {
    message: (error instanceof Error
      ? error.message
      : "Unknown AI service error"
    ).slice(0, 500),
  };
};

const askBusinessQuestion = async (
  req: AuthenticatedRequest,
  res: Response,
) => {
  if (!req.user) {
    return res.status(401).json({ status: "failed", message: "Unauthorized" });
  }

  const question =
    typeof req.body?.question === "string" ? req.body.question.trim() : "";
  if (question.length < 2 || question.length > 2000) {
    return res.status(400).json({
      status: "failed",
      message: "Question must be between 2 and 2000 characters.",
    });
  }

  const rawHistory = req.body?.history;
  if (rawHistory !== undefined && !Array.isArray(rawHistory)) {
    return res.status(400).json({
      status: "failed",
      message: "Conversation history must be a list of messages.",
    });
  }
  const history: ConversationTurn[] = [];
  for (const turn of (rawHistory ?? []).slice(-10)) {
    if (
      !turn ||
      typeof turn !== "object" ||
      (turn.role !== "user" && turn.role !== "assistant") ||
      typeof turn.content !== "string" ||
      turn.content.trim().length === 0 ||
      turn.content.length > 2000
    ) {
      return res.status(400).json({
        status: "failed",
        message: "Conversation history contains an invalid message.",
      });
    }
    history.push({ role: turn.role, content: turn.content.trim() });
  }

  try {
    const branchScope = getBranchScope(req);
    if (!branchScope) {
      return res.status(403).json({
        status: "failed",
        message: "Branch access denied",
      });
    }

    let branches: Array<{ id: string; name: string }>;
    if (branchScope.allBranches) {
      branches = await prisma.branch.findMany({
        where: {
          organizationId: req.user.organizationId,
          isActive: true,
        },
        select: { id: true, name: true },
      });
    } else {
      const branchId = branchScope.branchId;
      const branch = branchId
        ? await prisma.branch.findFirst({
            where: {
              id: branchId,
              organizationId: req.user.organizationId,
              isActive: true,
              ...(req.user.allBranchesAccess
                ? {}
                : { id: req.user.branchId ?? "__none__" }),
            },
            select: { id: true, name: true },
          })
        : null;
      branches = branch ? [branch] : [];
    }

    if (branches.length === 0) {
      return res.status(403).json({
        status: "failed",
        message: "No accessible active branch is available.",
      });
    }

    // Date windows calculated deterministically
    const periodEnd = new Date();
    const todayStart = new Date(periodEnd);
    todayStart.setHours(0, 0, 0, 0);
    const last7DaysStart = new Date(periodEnd.getTime() - 7 * DAY_IN_MS);
    const currentPeriodStart = new Date(
      periodEnd.getTime() - INSIGHT_WINDOW_DAYS * DAY_IN_MS,
    );
    const previousPeriodStart = new Date(
      currentPeriodStart.getTime() - INSIGHT_WINDOW_DAYS * DAY_IN_MS,
    );
    const branchIds = branches.map((branch) => branch.id);

    const [
      currentSales,
      previousSales,
      todaySales,
      last7DaysSales,
      branchSalesRows,
      topProductRows,
      creditSummary,
      stockRows,
    ] = await Promise.all([
      prisma.sale.aggregate({
        where: {
          organizationId: req.user.organizationId,
          branchId: { in: branchIds },
          createdAt: { gte: currentPeriodStart, lt: periodEnd },
        },
        _sum: { totalAmount: true },
        _count: { _all: true },
      }),
      prisma.sale.aggregate({
        where: {
          organizationId: req.user.organizationId,
          branchId: { in: branchIds },
          createdAt: { gte: previousPeriodStart, lt: currentPeriodStart },
        },
        _sum: { totalAmount: true },
        _count: { _all: true },
      }),
      prisma.sale.aggregate({
        where: {
          organizationId: req.user.organizationId,
          branchId: { in: branchIds },
          createdAt: { gte: todayStart, lt: periodEnd },
        },
        _sum: { totalAmount: true },
        _count: { _all: true },
      }),
      prisma.sale.aggregate({
        where: {
          organizationId: req.user.organizationId,
          branchId: { in: branchIds },
          createdAt: { gte: last7DaysStart, lt: periodEnd },
        },
        _sum: { totalAmount: true },
        _count: { _all: true },
      }),
      prisma.sale.groupBy({
        by: ["branchId"],
        where: {
          organizationId: req.user.organizationId,
          branchId: { in: branchIds },
          createdAt: { gte: currentPeriodStart, lt: periodEnd },
        },
        _sum: { totalAmount: true },
        _count: { _all: true },
      }),
      prisma.saleItem.groupBy({
        by: ["productId"],
        where: {
          sales: {
            organizationId: req.user.organizationId,
            branchId: { in: branchIds },
            createdAt: { gte: currentPeriodStart, lt: periodEnd },
          },
          product: { organizationId: req.user.organizationId },
        },
        _sum: { quantity: true },
        orderBy: { _sum: { quantity: "desc" } },
        take: 10,
      }),
      prisma.credit.aggregate({
        where: {
          organizationId: req.user.organizationId,
          isPaid: false,
          OR: [
            { branchId: { in: branchIds } },
            ...(branchScope.allBranches ? [{ branchId: null }] : []),
          ],
        },
        _sum: { amount: true, amountPaid: true },
        _count: { _all: true },
      }),
      prisma.branchStock.findMany({
        where: {
          branchId: { in: branchIds },
          product: { organizationId: req.user.organizationId },
        },
        select: {
          quantity: true,
          lowStockThreshold: true,
          branchId: true,
          product: { select: { name: true } },
        },
      }),
    ]);
    const productNames = await prisma.product.findMany({
      where: {
        organizationId: req.user.organizationId,
        id: { in: topProductRows.map((row) => row.productId) },
      },
      select: { id: true, name: true },
    });
    const productNamesById = new Map(
      productNames.map((product) => [product.id, product.name]),
    );
    const currentRevenue = currentSales._sum.totalAmount ?? 0;
    const previousRevenue = previousSales._sum.totalAmount ?? 0;

    const branchNames = new Map(
      branches.map((branch) => [branch.id, branch.name]),
    );
    const branchSalesById = new Map(
      branchSalesRows.map((row) => [
        row.branchId,
        {
          saleCount: row._count._all,
          revenue: Number((row._sum.totalAmount ?? 0).toFixed(2)),
        },
      ]),
    );

    const lowStock = stockRows
      .filter(
        (stock) =>
          stock.quantity === 0 || stock.quantity <= stock.lowStockThreshold,
      )
      .sort((left, right) => left.quantity - right.quantity)
      .slice(0, 15)
      .map((stock) => ({
        productName: stock.product.name,
        branchName: branchNames.get(stock.branchId) ?? "Accessible branch",
        quantity: stock.quantity,
        lowStockThreshold: stock.lowStockThreshold,
      }));

    const businessContext = {
      currency: "GHS",
      dateRange: {
        currentPeriodStart: currentPeriodStart.toISOString(),
        periodEnd: periodEnd.toISOString(),
        previousPeriodStart: previousPeriodStart.toISOString(),
        comparison:
          "The current 30-day period compared with the prior 30 days.",
      },
      branchScope: {
        branchCount: branches.length,
        branchNames: branches.map((branch) => branch.name),
        includesAllAccessibleBranches: branchScope.allBranches,
      },
      sales: {
        today: {
          saleCount: todaySales._count._all,
          revenue: Number((todaySales._sum.totalAmount ?? 0).toFixed(2)),
        },
        last7Days: {
          saleCount: last7DaysSales._count._all,
          revenue: Number((last7DaysSales._sum.totalAmount ?? 0).toFixed(2)),
        },
        currentPeriod: {
          saleCount: currentSales._count._all,
          revenue: Number(currentRevenue.toFixed(2)),
        },
        previousPeriod: {
          saleCount: previousSales._count._all,
          revenue: Number(previousRevenue.toFixed(2)),
        },
        revenueChangePercent:
          previousRevenue > 0
            ? Number(
                (
                  ((currentRevenue - previousRevenue) / previousRevenue) *
                  100
                ).toFixed(1),
              )
            : null,
        byBranchLast30Days: branches.map((branch) => ({
          branchName: branch.name,
          saleCount: branchSalesById.get(branch.id)?.saleCount ?? 0,
          revenue: branchSalesById.get(branch.id)?.revenue ?? 0,
        })),
        topProducts: topProductRows.map((row) => ({
          productId: row.productId,
          productName: productNamesById.get(row.productId) ?? "Unknown product",
          unitsSold: row._sum.quantity ?? 0,
        })),
      },
      inventory: {
        trackedProductBranchCount: stockRows.length,
        lowOrOutOfStockCount: stockRows.filter(
          (stock) =>
            stock.quantity === 0 || stock.quantity <= stock.lowStockThreshold,
        ).length,
        lowOrOutOfStockProducts: lowStock,
      },
      credit: {
        unpaidAccountCount: creditSummary._count._all,
        outstandingBalance: Number(
          Math.max(
            0,
            (creditSummary._sum.amount ?? 0) -
              (creditSummary._sum.amountPaid ?? 0),
          ).toFixed(2),
        ),
      },
    };

    const wantsStream = req.headers.accept?.includes("text/event-stream");

    if (wantsStream) {
      let upstream: globalThis.Response;
      try {
        upstream = await streamAiService(
          req.user.organizationId,
          question,
          businessContext,
          history,
        );
      } catch (error) {
        console.error(
          "AI insight stream request failed:",
          getSafeAiErrorDetails(error),
        );
        return res.status(503).json({
          status: "failed",
          message: "The AI service is temporarily unavailable.",
        });
      }

      res.setHeader("Content-Type", "text/event-stream");
      res.setHeader("Cache-Control", "no-cache");
      res.setHeader("Connection", "keep-alive");
      res.setHeader("X-Accel-Buffering", "no");
      res.flushHeaders();

      res.write(
        `data: ${JSON.stringify({ type: "context", businessContext })}\n\n`,
      );

      const reader = upstream.body!.getReader();
      const decoder = new TextDecoder();

      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          res.write(decoder.decode(value, { stream: true }));
        }
      } catch (streamError) {
        console.error("Error relaying AI stream:", streamError);
        res.write(
          `data: ${JSON.stringify({ type: "error", message: "Stream interrupted." })}\n\n`,
        );
      } finally {
        res.end();
      }
      return;
    }

    let aiResponse: BusinessInsightResponse;
    try {
      aiResponse = await askAiService(
        req.user.organizationId,
        question,
        businessContext,
        history,
      );
    } catch (error) {
      console.error(
        "AI insight service request failed:",
        getSafeAiErrorDetails(error),
      );
      return res.status(503).json({
        status: "failed",
        message: "The AI service is unavailable.",
      });
    }

    return res.status(200).json({
      status: "success",
      data: {
        answer: aiResponse.answer,
        sources: aiResponse.sources,
        businessContext,
      },
    });
  } catch (error) {
    console.error("Business insight metrics query failed:", error);
    return res.status(500).json({
      status: "failed",
      message: "Could not calculate business insight data.",
    });
  }
};

export default { askBusinessQuestion };
