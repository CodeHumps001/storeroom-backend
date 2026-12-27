import { Response } from "express";
import prisma from "../lib/prisma";
import { AuthenticatedRequest } from "../middleware/authMiddleware";
import { getBranchScope } from "../lib/branchScope";

const getDashboardAnalytics = async (req: AuthenticatedRequest, res: Response) => {
  if (!req.user) return res.status(401).json({ status: "failed", message: "Unauthorized" });
  try {
    const days = [7, 30, 90].includes(Number(req.query.days)) ? Number(req.query.days) : 7;
    const branchScope = getBranchScope(req);
    if (!branchScope) return res.status(403).json({ status: "failed", message: "Branch access denied" });
    const requestedBranch = branchScope.branchId;
    const allBranches = branchScope.allBranches;
    const branch = !allBranches && requestedBranch
      ? await prisma.branch.findFirst({
          where: {
            id: requestedBranch,
            organizationId: req.user.organizationId,
            isActive: true,
            ...(req.user.allBranchesAccess ? {} : { id: req.user.branchId ?? "__none__" }),
          },
          select: { id: true },
        })
      : allBranches
        ? null
        : await prisma.branch.findFirst({
            where: {
              organizationId: req.user.organizationId,
              isMainBranch: true,
              ...(req.user.allBranchesAccess ? {} : { id: req.user.branchId ?? "__none__" }),
            },
            select: { id: true },
          });
    if (!branch && !allBranches) {
      return res.status(403).json({ status: "failed", message: "No accessible branch selected" });
    }

    const start = new Date();
    start.setHours(0, 0, 0, 0);
    start.setDate(start.getDate() - days + 1);
    const sales = await prisma.sale.findMany({
      where: {
        organizationId: req.user.organizationId,
        createdAt: { gte: start },
        ...(branch ? { branchId: branch.id } : {}),
      },
      include: {
        payments: true,
        branch: { select: { id: true, name: true } },
        items: {
          include: { product: { select: { name: true, costPrice: true } } },
        },
      },
    });

    const daily = new Map<string, { date: string; revenue: number; profit: number }>();
    for (let offset = 0; offset < days; offset++) {
      const date = new Date(start);
      date.setDate(start.getDate() + offset);
      daily.set(date.toISOString().slice(0, 10), { date: date.toISOString().slice(0, 10), revenue: 0, profit: 0 });
    }
    const methods: Record<string, number> = {
      CASH: 0,
      MOBILE_MONEY: 0,
      CARD: 0,
      CREDIT: 0,
    };
    const top = new Map<string, { productId: string; productName: string; units: number; revenue: number }>();
    const branchComparison = new Map<string, { branchId: string; branchName: string; revenue: number }>();

    for (const sale of sales) {
      const date = sale.createdAt.toISOString().slice(0, 10);
      const currentDay = daily.get(date);
      if (currentDay) currentDay.revenue += sale.totalAmount;
      const payments = sale.payments.length
        ? sale.payments
        : sale.paymentMethod
          ? [{ method: sale.paymentMethod, amount: sale.amountPaid ?? sale.totalAmount }]
          : [];
      const paymentTotal = payments.reduce((sum, payment) => sum + payment.amount, 0);
      for (const payment of payments) {
        const method = payment.method === "MOMO" ? "MOBILE_MONEY" : payment.method;
        if (method in methods && paymentTotal > 0) {
          methods[method] += Math.min(sale.totalAmount, paymentTotal) * payment.amount / paymentTotal;
        }
      }
      const creditBalance = Math.max(0, sale.totalAmount - (sale.amountPaid ?? 0));
      methods.CREDIT += creditBalance;
      if (currentDay) {
        for (const item of sale.items) {
          currentDay.profit += (item.priceAtSale - item.product.costPrice) * item.quantity;
          const current = top.get(item.productId) ?? {
            productId: item.productId,
            productName: item.product.name,
            units: 0,
            revenue: 0,
          };
          current.units += item.quantity;
          current.revenue += item.priceAtSale * item.quantity;
          top.set(item.productId, current);
        }
      }
      const aggregate = branchComparison.get(sale.branch.id) ?? {
        branchId: sale.branch.id,
        branchName: sale.branch.name,
        revenue: 0,
      };
      aggregate.revenue += sale.totalAmount;
      branchComparison.set(sale.branch.id, aggregate);
    }

    const stocks = await prisma.branchStock.findMany({
      where: branch ? { branchId: branch.id } : { branch: { organizationId: req.user.organizationId, isActive: true } },
      select: { quantity: true, lowStockThreshold: true, branchId: true },
    });
    const stockHealth = {
      inStock: stocks.filter((stock) => stock.quantity > stock.lowStockThreshold).length,
      lowStock: stocks.filter((stock) => stock.quantity > 0 && stock.quantity <= stock.lowStockThreshold).length,
      outOfStock: stocks.filter((stock) => stock.quantity === 0).length,
    };

    res.status(200).json({
      status: "success",
      data: {
        trend: [...daily.values()],
        paymentMethods: methods,
        topProducts: [...top.values()].sort((a, b) => b.units - a.units).slice(0, 10),
        stockHealth,
        branchComparison: allBranches ? [...branchComparison.values()] : [],
      },
    });
  } catch (err: any) {
    res.status(500).json({ status: "failed", message: err.message });
  }
};

const getSaleSummary = async (req: AuthenticatedRequest, res: Response) => {
  try {
    if (!req.user) {
      return res
        .status(401)
        .json({ status: "failed", message: "Unauthorized" });
    }

    const { from, to } = req.query;
    const dateFilter =
      from && to
        ? {
            createdAt: {
              gte: new Date(from as string),
              lte: new Date(to as string),
            },
          }
        : {};

    const branchScope = getBranchScope(req);
    if (!branchScope) return res.status(403).json({ status: "failed", message: "Branch access denied" });
    const branchFilter = branchScope.branchId ? { branchId: branchScope.branchId } : {};
    const result = await prisma.sale.aggregate({
      where: { organizationId: req.user.organizationId, ...branchFilter, ...dateFilter },
      _sum: { totalAmount: true },
      _count: { id: true },
    });

    const saleItems = await prisma.saleItem.findMany({
      where: {
        sales: { organizationId: req.user.organizationId, ...branchFilter, ...dateFilter },
      },
      include: { product: { select: { costPrice: true } } },
    });
    const reportSales = await prisma.sale.findMany({
      where: { organizationId: req.user.organizationId, ...branchFilter, ...dateFilter },
      include: { branch: { select: { name: true } }, payments: true },
    });

    const totalProfit = saleItems.reduce((acc, item) => {
      const profit =
        (item.priceAtSale - item.product.costPrice) * item.quantity;
      return acc + profit;
    }, 0);
    const paymentBreakdown: Record<string, number> = {
      CASH: 0,
      MOBILE_MONEY: 0,
      CARD: 0,
      CREDIT: 0,
    };
    const byBranch = new Map<string, number>();
    for (const sale of reportSales) {
      const payments = sale.payments.length
        ? sale.payments
        : sale.paymentMethod
          ? [{ method: sale.paymentMethod, amount: sale.amountPaid ?? sale.totalAmount }]
          : [];
      const total = payments.reduce((sum, payment) => sum + payment.amount, 0);
      for (const payment of payments) {
        const method = payment.method === "MOMO" ? "MOBILE_MONEY" : payment.method;
        if (method in paymentBreakdown && total > 0) {
          paymentBreakdown[method] += Math.min(sale.totalAmount, total) * payment.amount / total;
        }
      }
      paymentBreakdown.CREDIT += Math.max(0, sale.totalAmount - (sale.amountPaid ?? 0));
      byBranch.set(sale.branch.name, (byBranch.get(sale.branch.name) ?? 0) + sale.totalAmount);
    }

    res.status(200).json({
      status: "success",
      data: {
        totalRevenue: result._sum.totalAmount,
        totalSales: result._count.id,
        totalProfit,
        paymentBreakdown,
        branchBreakdown: [...byBranch].map(([branchName, revenue]) => ({ branchName, revenue })),
      },
    });
  } catch (err: any) {
    return res
      .status(500)
      .json({ status: "failed", message: "something went wrong" });
  }
};

const getTopProduct = async (req: AuthenticatedRequest, res: Response) => {
  if (!req.user) {
    return res.status(401).json({ status: "failed", message: "Unauthorized" });
  }

  try {
    const branchScope = getBranchScope(req);
    if (!branchScope) return res.status(403).json({ status: "failed", message: "Branch access denied" });
    const result = await prisma.saleItem.groupBy({
      by: ["productId"],
      where: {
        sales: {
          organizationId: req.user.organizationId,
          ...(branchScope.branchId ? { branchId: branchScope.branchId } : {}),
        },
      },
      _sum: { quantity: true },
      orderBy: { _sum: { quantity: "desc" } },
      take: 10,
    });

    const productsWithNames = await Promise.all(
      result.map(async (item) => {
        const product = await prisma.product.findUnique({
          where: { id: item.productId },
          select: { name: true },
        });
        return { ...item, productName: product?.name };
      }),
    );

    res.status(200).json({ status: "success", data: productsWithNames });
  } catch (err: any) {
    return res
      .status(500)
      .json({ status: "failed", message: "something went wrong" });
  }
};

const getStockValue = async (req: AuthenticatedRequest, res: Response) => {
  if (!req.user) {
    return res.status(401).json({ status: "failed", message: "Unauthorized" });
  }

  try {
    const branchScope = getBranchScope(req);
    if (!branchScope) return res.status(403).json({ status: "failed", message: "Branch access denied" });
    const branchStock = await prisma.branchStock.findMany({
      where: {
        ...(branchScope.branchId
          ? { branchId: branchScope.branchId }
          : { branch: { organizationId: req.user.organizationId, isActive: true } }),
        product: { organizationId: req.user.organizationId },
      },
      include: { product: { select: { costPrice: true } } },
    });
    const stockValue = branchStock.reduce((acc, stock) => {
      return acc + stock.product.costPrice * stock.quantity;
    }, 0);

    res.status(200).json({ status: "success", data: { stockValue } });
  } catch (err: any) {
    return res
      .status(500)
      .json({ status: "failed", message: "something went wrong" });
  }
};

const getLowStock = async (req: AuthenticatedRequest, res: Response) => {
  if (!req.user) {
    return res.status(401).json({ status: "failed", message: "Unauthorized" });
  }

  try {
    const branchScope = getBranchScope(req);
    if (!branchScope) return res.status(403).json({ status: "failed", message: "Branch access denied" });
    const result = await prisma.branchStock.findMany({
      where: {
        ...(branchScope.branchId
          ? { branchId: branchScope.branchId }
          : { branch: { organizationId: req.user.organizationId, isActive: true } }),
        quantity: { lte: 10 },
        product: { organizationId: req.user.organizationId },
      },
      include: {
        product: { include: { category: { select: { name: true } } } },
        branch: { select: { name: true } },
      },
    });

    return res.status(200).json({
      status: "success",
      data: result.map(({ product, branch, quantity, lowStockThreshold }) => ({
        ...product,
        id: product.id,
        quantity,
        lowStockThreshold,
        branchName: branch.name,
      })),
    });
  } catch (err: any) {
    return res
      .status(500)
      .json({ status: "failed", message: "something went wrong" });
  }
};

export default { getLowStock, getStockValue, getTopProduct, getSaleSummary, getDashboardAnalytics };
