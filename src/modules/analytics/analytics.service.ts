import {
  DeliveryZone,
  ExpenseCategory,
  OrderStatus,
  PaymentMethod,
  PaymentStatus,
  Prisma,
  ProductStatus,
  UserRole,
  UserStatus,
} from "../../generated/prisma/client.js";
import { prisma } from "../../lib/prisma.js";
import { FinancialAnalyticsQuery } from "./analytics.validation.js";

export const getAnalyticsOverview = async () => {
  const [
    orderStatusGroups,
    grossRevenueAgg,
    paidRevenueAgg,
    pendingCollectionAgg,
    paymentStatusGroups,
    totalCustomers,
    activeCustomers,
    staffCount,
    activeProducts,
    draftProducts,
    totalCategories,
    totalBrands,
    recentOrdersRaw,
  ] = await Promise.all([
    prisma.order.groupBy({
      by: ["status"],
      _count: { id: true },
    }),
    prisma.order.aggregate({
      where: {
        status: {
          notIn: [
            OrderStatus.CANCELLED,
            OrderStatus.REFUNDED,
            OrderStatus.RETURNED,
          ],
        },
      },
      _sum: { totalAmount: true },
      _count: { id: true },
    }),
    prisma.payment.aggregate({
      where: {
        status: PaymentStatus.PAID,
        order: {
          status: {
            notIn: [
              OrderStatus.CANCELLED,
              OrderStatus.REFUNDED,
              OrderStatus.RETURNED,
            ],
          },
        },
      },
      _sum: { amount: true },
    }),
    prisma.payment.aggregate({
      where: {
        status: { in: [PaymentStatus.PENDING, PaymentStatus.UNPAID] },
        order: {
          status: {
            notIn: [
              OrderStatus.CANCELLED,
              OrderStatus.REFUNDED,
              OrderStatus.RETURNED,
            ],
          },
        },
      },
      _sum: { amount: true },
    }),
    prisma.payment.groupBy({
      by: ["status"],
      _count: { id: true },
    }),
    prisma.user.count({ where: { role: UserRole.USER } }),
    prisma.user.count({
      where: { role: UserRole.USER, status: UserStatus.ACTIVE },
    }),
    prisma.user.count({
      where: { role: { in: [UserRole.ADMIN, UserRole.MODERATOR] } },
    }),
    prisma.product.count({ where: { status: ProductStatus.ACTIVE } }),
    prisma.product.count({ where: { status: ProductStatus.DRAFT } }),
    prisma.category.count(),
    prisma.brand.count(),
    prisma.order.findMany({
      select: {
        id: true,
        orderNumber: true,
        status: true,
        customerName: true,
        customerPhone: true,
        deliveryZone: true,
        totalAmount: true,
        currency: true,
        createdAt: true,
        payment: {
          select: {
            id: true,
            method: true,
            status: true,
          },
        },
        _count: {
          select: { items: true },
        },
      },
      orderBy: { createdAt: "desc" },
      take: 8,
    }),
  ]);

  const ordersByStatus = Object.fromEntries(
    Object.values(OrderStatus).map((status) => [status, 0]),
  ) as Record<OrderStatus, number>;
  let totalOrders = 0;
  for (const row of orderStatusGroups) {
    ordersByStatus[row.status] = row._count.id;
    totalOrders += row._count.id;
  }

  const paymentsByStatus = Object.fromEntries(
    Object.values(PaymentStatus).map((status) => [status, 0]),
  ) as Record<PaymentStatus, number>;
  for (const row of paymentStatusGroups) {
    paymentsByStatus[row.status] = row._count.id;
  }

  return {
    orders: {
      total: totalOrders,
      activeCount: grossRevenueAgg._count.id,
      byStatus: ordersByStatus,
    },
    revenue: {
      currency: "BDT",
      grossRevenue: (
        grossRevenueAgg._sum.totalAmount ?? new Prisma.Decimal(0)
      ).toFixed(2),
      collectedRevenue: (
        paidRevenueAgg._sum.amount ?? new Prisma.Decimal(0)
      ).toFixed(2),
      pendingCollection: (
        pendingCollectionAgg._sum.amount ?? new Prisma.Decimal(0)
      ).toFixed(2),
    },
    payments: {
      pendingVerificationCount: paymentsByStatus.PENDING,
      unpaidCount: paymentsByStatus.UNPAID,
      paidCount: paymentsByStatus.PAID,
      failedCount: paymentsByStatus.FAILED,
      refundedCount:
        paymentsByStatus.REFUNDED + paymentsByStatus.PARTIALLY_REFUNDED,
    },
    customers: {
      totalCustomers,
      activeCustomers,
      staffCount,
    },
    catalog: {
      activeProducts,
      draftProducts,
      totalCategories,
      totalBrands,
    },
    recentOrders: recentOrdersRaw.map((o) => ({
      ...o,
      totalAmount: o.totalAmount.toFixed(2),
    })),
  };
};

const BD_OFFSET_MS = 6 * 60 * 60 * 1000;
const MONTH_SHORT_NAMES = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

const getBdMonthKey = (date: Date): string =>
  new Date(date.getTime() + BD_OFFSET_MS).toISOString().slice(0, 7);

const formatMonthLabel = (monthKey: string): string => {
  const [yearStr, monthStr] = monthKey.split("-");
  const monthIdx = Number(monthStr) - 1;
  return `${MONTH_SHORT_NAMES[monthIdx] ?? monthStr} ${yearStr}`;
};

const getBdMonthBounds = (monthKey: string) => {
  const [yearStr, monthStr] = monthKey.split("-");
  const year = Number(yearStr);
  const month = Number(monthStr); // 1-12
  const startDate = new Date(Date.UTC(year, month - 1, 1, 0, 0, 0, 0) - BD_OFFSET_MS);
  const endDate = new Date(Date.UTC(year, month, 1, 0, 0, 0, 0) - BD_OFFSET_MS - 1);

  const prevRef = new Date(Date.UTC(year, month - 2, 1));
  const prevMonthKey = `${prevRef.getUTCFullYear()}-${String(prevRef.getUTCMonth() + 1).padStart(2, "0")}`;
  const prevMonthStart = new Date(
    Date.UTC(prevRef.getUTCFullYear(), prevRef.getUTCMonth(), 1, 0, 0, 0, 0) -
      BD_OFFSET_MS,
  );
  const prevMonthEnd = new Date(startDate.getTime() - 1);

  return {
    startDate,
    endDate,
    prevMonthKey,
    prevMonthStart,
    prevMonthEnd,
  };
};

const resolveDateWindow = (
  query: FinancialAnalyticsQuery,
): {
  startDate: Date | null;
  endDate: Date | null;
  resolvedRange: string;
  resolvedMonth: string | null;
  prevMonthKey: string | null;
  prevMonthStart: Date | null;
  prevMonthEnd: Date | null;
} => {
  const now = new Date();

  if (query.range === "month" || query.month) {
    const resolvedMonth = query.month ?? getBdMonthKey(now);
    const bounds = getBdMonthBounds(resolvedMonth);
    return {
      startDate: bounds.startDate,
      endDate: bounds.endDate,
      resolvedRange: "month",
      resolvedMonth,
      prevMonthKey: bounds.prevMonthKey,
      prevMonthStart: bounds.prevMonthStart,
      prevMonthEnd: bounds.prevMonthEnd,
    };
  }

  let startDate: Date | null = null;
  let endDate: Date | null = null;

  if (query.from) {
    const parsed = new Date(query.from);
    if (!Number.isNaN(parsed.getTime())) startDate = parsed;
  }
  if (query.to) {
    const parsed = new Date(query.to);
    if (!Number.isNaN(parsed.getTime())) endDate = parsed;
  }

  if (!startDate && !endDate) {
    const range = query.range ?? "30d";
    if (range === "7d") {
      startDate = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    } else if (range === "30d") {
      startDate = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
    } else if (range === "90d") {
      startDate = new Date(now.getTime() - 90 * 24 * 60 * 60 * 1000);
    }
    return {
      startDate,
      endDate: null,
      resolvedRange: range,
      resolvedMonth: null,
      prevMonthKey: null,
      prevMonthStart: null,
      prevMonthEnd: null,
    };
  }

  return {
    startDate,
    endDate,
    resolvedRange: "custom",
    resolvedMonth: null,
    prevMonthKey: null,
    prevMonthStart: null,
    prevMonthEnd: null,
  };
};

export const getFinancialAnalytics = async (
  query: FinancialAnalyticsQuery,
) => {
  const { startDate, endDate, resolvedRange, resolvedMonth } =
    resolveDateWindow(query);

  const createdAtFilter: Prisma.DateTimeFilter = {
    ...(startDate && { gte: startDate }),
    ...(endDate && { lte: endDate }),
  };

  const baseWhere: Prisma.OrderWhereInput =
    Object.keys(createdAtFilter).length > 0
      ? { createdAt: createdAtFilter }
      : {};

  const expenseWhere: Prisma.ExpenseWhereInput =
    Object.keys(createdAtFilter).length > 0
      ? { incurredAt: createdAtFilter }
      : {};

  const [orders, expenses] = await Promise.all([
    prisma.order.findMany({
      where: baseWhere,
      select: {
        id: true,
        status: true,
        deliveryZone: true,
        subtotalAmount: true,
        deliveryCharge: true,
        discountAmount: true,
        totalAmount: true,
        createdAt: true,
        payment: {
          select: {
            method: true,
            status: true,
            amount: true,
          },
        },
        items: {
          select: {
            sku: true,
            productName: true,
            variantName: true,
            quantity: true,
            lineTotal: true,
            costPrice: true,
          },
        },
      },
      orderBy: { createdAt: "asc" },
    }),
    prisma.expense.findMany({
      where: expenseWhere,
      select: {
        category: true,
        amount: true,
        incurredAt: true,
      },
    }),
  ]);

  let activeOrderCount = 0;
  let cancelledOrderCount = 0;
  let refundedOrderCount = 0;
  let returnedOrderCount = 0;
  let grossSales = new Prisma.Decimal(0);
  let subtotalSales = new Prisma.Decimal(0);
  let deliveryRevenue = new Prisma.Decimal(0);
  let discountTotal = new Prisma.Decimal(0);
  let cogs = new Prisma.Decimal(0);
  let collectedRevenue = new Prisma.Decimal(0);
  let totalUnitsSold = 0;
  let uncostedUnits = 0;

  const methodStats: Record<
    PaymentMethod,
    { count: number; amount: Prisma.Decimal; paidAmount: Prisma.Decimal }
  > = {
    COD: {
      count: 0,
      amount: new Prisma.Decimal(0),
      paidAmount: new Prisma.Decimal(0),
    },
    BKASH: {
      count: 0,
      amount: new Prisma.Decimal(0),
      paidAmount: new Prisma.Decimal(0),
    },
    NAGAD: {
      count: 0,
      amount: new Prisma.Decimal(0),
      paidAmount: new Prisma.Decimal(0),
    },
  };

  const zoneStats: Record<
    DeliveryZone,
    { count: number; amount: Prisma.Decimal }
  > = {
    INSIDE_DHAKA: { count: 0, amount: new Prisma.Decimal(0) },
    OUTSIDE_DHAKA: { count: 0, amount: new Prisma.Decimal(0) },
  };

  const dailyMap = new Map<
    string,
    { orders: number; revenue: Prisma.Decimal; profit: Prisma.Decimal }
  >();
  const monthlyMap = new Map<
    string,
    {
      orders: number;
      revenue: Prisma.Decimal;
      grossProfit: Prisma.Decimal;
      expenses: Prisma.Decimal;
    }
  >();
  const variantMap = new Map<
    string,
    {
      sku: string;
      productName: string;
      variantName: string;
      unitsSold: number;
      revenue: Prisma.Decimal;
      cogs: Prisma.Decimal;
    }
  >();

  for (const order of orders) {
    if (order.status === OrderStatus.CANCELLED) {
      cancelledOrderCount += 1;
      continue;
    }
    if (order.status === OrderStatus.REFUNDED) {
      refundedOrderCount += 1;
      continue;
    }
    if (order.status === OrderStatus.RETURNED) {
      returnedOrderCount += 1;
      continue;
    }

    activeOrderCount += 1;
    grossSales = grossSales.add(order.totalAmount);
    subtotalSales = subtotalSales.add(order.subtotalAmount);
    deliveryRevenue = deliveryRevenue.add(order.deliveryCharge);
    discountTotal = discountTotal.add(order.discountAmount);

    let orderCost = new Prisma.Decimal(0);
    for (const item of order.items) {
      totalUnitsSold += item.quantity;
      if (item.costPrice === null) {
        uncostedUnits += item.quantity;
      }
      const itemCost = item.costPrice
        ? item.costPrice.mul(item.quantity)
        : new Prisma.Decimal(0);
      orderCost = orderCost.add(itemCost);

      const existingVar = variantMap.get(item.sku);
      if (existingVar) {
        existingVar.unitsSold += item.quantity;
        existingVar.revenue = existingVar.revenue.add(item.lineTotal);
        existingVar.cogs = existingVar.cogs.add(itemCost);
      } else {
        variantMap.set(item.sku, {
          sku: item.sku,
          productName: item.productName,
          variantName: item.variantName,
          unitsSold: item.quantity,
          revenue: new Prisma.Decimal(item.lineTotal),
          cogs: itemCost,
        });
      }
    }
    cogs = cogs.add(orderCost);

    const netOrderProductSales = order.subtotalAmount.sub(order.discountAmount);
    const orderProfit = netOrderProductSales.sub(orderCost);

    const dateKey = new Date(order.createdAt.getTime() + BD_OFFSET_MS)
      .toISOString()
      .slice(0, 10);
    const dayEntry = dailyMap.get(dateKey);
    if (dayEntry) {
      dayEntry.orders += 1;
      dayEntry.revenue = dayEntry.revenue.add(order.totalAmount);
      dayEntry.profit = dayEntry.profit.add(orderProfit);
    } else {
      dailyMap.set(dateKey, {
        orders: 1,
        revenue: new Prisma.Decimal(order.totalAmount),
        profit: orderProfit,
      });
    }

    const monthKey = getBdMonthKey(order.createdAt);
    const monthEntry = monthlyMap.get(monthKey);
    if (monthEntry) {
      monthEntry.orders += 1;
      monthEntry.revenue = monthEntry.revenue.add(order.totalAmount);
      monthEntry.grossProfit = monthEntry.grossProfit.add(orderProfit);
    } else {
      monthlyMap.set(monthKey, {
        orders: 1,
        revenue: new Prisma.Decimal(order.totalAmount),
        grossProfit: orderProfit,
        expenses: new Prisma.Decimal(0),
      });
    }

    const zEntry = zoneStats[order.deliveryZone];
    zEntry.count += 1;
    zEntry.amount = zEntry.amount.add(order.totalAmount);

    if (order.payment) {
      const mEntry = methodStats[order.payment.method];
      mEntry.count += 1;
      mEntry.amount = mEntry.amount.add(order.payment.amount);
      if (order.payment.status === PaymentStatus.PAID) {
        collectedRevenue = collectedRevenue.add(order.payment.amount);
        mEntry.paidAmount = mEntry.paidAmount.add(order.payment.amount);
      }
    }
  }

  const netProductSales = subtotalSales.sub(discountTotal);
  const estimatedGrossProfit = netProductSales.sub(cogs);
  const grossMarginPercent = netProductSales.gt(0)
    ? estimatedGrossProfit
        .div(netProductSales)
        .mul(100)
        .toDecimalPlaces(2)
        .toFixed(2)
    : "0.00";
  const averageOrderValue =
    activeOrderCount > 0
      ? grossSales.div(activeOrderCount).toDecimalPlaces(2).toFixed(2)
      : "0.00";

  const totalExpenses = expenses.reduce(
    (sum, exp) => sum.add(exp.amount),
    new Prisma.Decimal(0),
  );

  const expenseBreakdown = Object.fromEntries(
    Object.values(ExpenseCategory).map((c) => [c, new Prisma.Decimal(0)]),
  ) as Record<ExpenseCategory, Prisma.Decimal>;
  for (const exp of expenses) {
    expenseBreakdown[exp.category] = expenseBreakdown[exp.category].add(
      exp.amount,
    );
    const expMonthKey = getBdMonthKey(exp.incurredAt);
    const monthEntry = monthlyMap.get(expMonthKey);
    if (monthEntry) {
      monthEntry.expenses = monthEntry.expenses.add(exp.amount);
    } else {
      monthlyMap.set(expMonthKey, {
        orders: 0,
        revenue: new Prisma.Decimal(0),
        grossProfit: new Prisma.Decimal(0),
        expenses: new Prisma.Decimal(exp.amount),
      });
    }
  }

  const marketingExpenses = expenseBreakdown.MARKETING;
  const estimatedNetProfit = estimatedGrossProfit.sub(totalExpenses);
  const netMarginPercent = netProductSales.gt(0)
    ? estimatedNetProfit
        .div(netProductSales)
        .mul(100)
        .toDecimalPlaces(2)
        .toFixed(2)
    : "0.00";
  const marketingRoas = marketingExpenses.gt(0)
    ? grossSales.div(marketingExpenses).toDecimalPlaces(2).toFixed(2)
    : null;
  const costCoveragePercent =
    totalUnitsSold > 0
      ? (((totalUnitsSold - uncostedUnits) / totalUnitsSold) * 100).toFixed(1)
      : "100.0";

  const topVariants = Array.from(variantMap.values())
    .sort((a, b) => b.revenue.cmp(a.revenue))
    .slice(0, 10)
    .map((v) => ({
      sku: v.sku,
      productName: v.productName,
      variantName: v.variantName,
      unitsSold: v.unitsSold,
      revenue: v.revenue.toFixed(2),
      cogs: v.cogs.toFixed(2),
      grossProfit: v.revenue.sub(v.cogs).toFixed(2),
    }));

  const dailySeries = Array.from(dailyMap.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, data]) => ({
      date,
      orders: data.orders,
      revenue: data.revenue.toFixed(2),
      profit: data.profit.toFixed(2),
    }));

  const monthlySeries = Array.from(monthlyMap.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([month, m]) => ({
      month,
      label: formatMonthLabel(month),
      orders: m.orders,
      revenue: m.revenue.toFixed(2),
      grossProfit: m.grossProfit.toFixed(2),
      expenses: m.expenses.toFixed(2),
      netProfit: m.grossProfit.sub(m.expenses).toFixed(2),
    }));

  return {
    range: resolvedRange,
    month: resolvedMonth,
    currency: "BDT",
    summary: {
      totalOrders: orders.length,
      activeOrderCount,
      cancelledOrderCount,
      refundedOrderCount,
      returnedOrderCount,
      grossSales: grossSales.toFixed(2),
      subtotalSales: subtotalSales.toFixed(2),
      deliveryRevenue: deliveryRevenue.toFixed(2),
      discountTotal: discountTotal.toFixed(2),
      cogs: cogs.toFixed(2),
      estimatedGrossProfit: estimatedGrossProfit.toFixed(2),
      grossMarginPercent,
      totalExpenses: totalExpenses.toFixed(2),
      marketingExpenses: marketingExpenses.toFixed(2),
      estimatedNetProfit: estimatedNetProfit.toFixed(2),
      netMarginPercent,
      marketingRoas,
      collectedRevenue: collectedRevenue.toFixed(2),
      averageOrderValue,
      totalUnitsSold,
      uncostedUnits,
      costCoveragePercent,
    },
    expensesByCategory: Object.fromEntries(
      Object.entries(expenseBreakdown).map(([k, v]) => [k, v.toFixed(2)]),
    ) as Record<ExpenseCategory, string>,
    byPaymentMethod: {
      COD: {
        count: methodStats.COD.count,
        amount: methodStats.COD.amount.toFixed(2),
        paidAmount: methodStats.COD.paidAmount.toFixed(2),
      },
      BKASH: {
        count: methodStats.BKASH.count,
        amount: methodStats.BKASH.amount.toFixed(2),
        paidAmount: methodStats.BKASH.paidAmount.toFixed(2),
      },
      NAGAD: {
        count: methodStats.NAGAD.count,
        amount: methodStats.NAGAD.amount.toFixed(2),
        paidAmount: methodStats.NAGAD.paidAmount.toFixed(2),
      },
    },
    byDeliveryZone: {
      INSIDE_DHAKA: {
        count: zoneStats.INSIDE_DHAKA.count,
        amount: zoneStats.INSIDE_DHAKA.amount.toFixed(2),
      },
      OUTSIDE_DHAKA: {
        count: zoneStats.OUTSIDE_DHAKA.count,
        amount: zoneStats.OUTSIDE_DHAKA.amount.toFixed(2),
      },
    },
    dailySeries,
    monthlySeries,
    topVariants,
  };
};

const computeDeltaPct = (current: number, previous: number): string | null => {
  if (previous === 0) {
    return current > 0 ? "100.0" : "0.0";
  }
  return (((current - previous) / previous) * 100).toFixed(1);
};

const aggregatePeriodSnapshot = (
  orders: Array<{
    status: OrderStatus;
    subtotalAmount: Prisma.Decimal;
    discountAmount: Prisma.Decimal;
    totalAmount: Prisma.Decimal;
    items: Array<{ costPrice: Prisma.Decimal | null; quantity: number }>;
  }>,
) => {
  let activeCount = 0;
  let badCount = 0;
  let grossSales = new Prisma.Decimal(0);
  let grossProfit = new Prisma.Decimal(0);

  for (const order of orders) {
    if (
      order.status === OrderStatus.CANCELLED ||
      order.status === OrderStatus.REFUNDED ||
      order.status === OrderStatus.RETURNED
    ) {
      badCount += 1;
      continue;
    }

    activeCount += 1;
    grossSales = grossSales.add(order.totalAmount);

    let orderCost = new Prisma.Decimal(0);
    for (const item of order.items) {
      if (item.costPrice) {
        orderCost = orderCost.add(item.costPrice.mul(item.quantity));
      }
    }
    const netProd = order.subtotalAmount.sub(order.discountAmount);
    grossProfit = grossProfit.add(netProd.sub(orderCost));
  }

  const totalCount = orders.length;
  const aov = activeCount > 0 ? grossSales.div(activeCount) : new Prisma.Decimal(0);
  const cancelReturnPct = totalCount > 0 ? (badCount / totalCount) * 100 : 0;

  return {
    activeCount,
    grossSales,
    grossProfit,
    aov,
    cancelReturnPct,
  };
};

export const getGrowthAnalytics = async (query: FinancialAnalyticsQuery) => {
  const {
    startDate,
    endDate,
    resolvedRange,
    resolvedMonth,
    prevMonthKey,
    prevMonthStart,
    prevMonthEnd,
  } = resolveDateWindow(query);
  const now = new Date();

  let deltaCurrStart: Date;
  let deltaCurrEnd: Date;
  let deltaPrevStart: Date;
  let deltaPrevEnd: Date;
  let comparisonPeriod: string;

  if (
    resolvedRange === "month" &&
    resolvedMonth &&
    prevMonthKey &&
    startDate &&
    endDate &&
    prevMonthStart &&
    prevMonthEnd
  ) {
    deltaCurrStart = startDate;
    deltaCurrEnd = endDate;
    deltaPrevStart = prevMonthStart;
    deltaPrevEnd = prevMonthEnd;
    comparisonPeriod = `${formatMonthLabel(resolvedMonth)} vs ${formatMonthLabel(prevMonthKey)}`;
  } else if (startDate) {
    deltaCurrStart = startDate;
    deltaCurrEnd = endDate ?? now;
    const durationMs = Math.max(
      86_400_000,
      deltaCurrEnd.getTime() - deltaCurrStart.getTime(),
    );
    deltaPrevEnd = deltaCurrStart;
    deltaPrevStart = new Date(deltaCurrStart.getTime() - durationMs);
    comparisonPeriod = `Selected ${resolvedRange} vs Prior Period`;
  } else {
    deltaCurrEnd = endDate ?? now;
    deltaCurrStart = new Date(deltaCurrEnd.getTime() - 30 * 86_400_000);
    deltaPrevEnd = deltaCurrStart;
    deltaPrevStart = new Date(deltaCurrStart.getTime() - 30 * 86_400_000);
    comparisonPeriod = "Last 30d vs Prior 30d";
  }

  const windowFilter: Prisma.DateTimeFilter = {
    ...(startDate && { gte: startDate }),
    ...(endDate && { lte: endDate }),
  };
  const windowWhere: Prisma.OrderWhereInput =
    Object.keys(windowFilter).length > 0 ? { createdAt: windowFilter } : {};

  const thirtyDaysAgo = new Date(now.getTime() - 30 * 86_400_000);

  const [
    windowOrders,
    currDeltaOrders,
    prevDeltaOrders,
    userLifetimeGroups,
    marketingExpenseAgg,
    recentSoldVariantGroups,
    trackedVariants,
  ] = await Promise.all([
    prisma.order.findMany({
      where: windowWhere,
      select: {
        id: true,
        userId: true,
        status: true,
        subtotalAmount: true,
        discountAmount: true,
        totalAmount: true,
        couponCode: true,
        offerTitle: true,
        bundleName: true,
        utmSource: true,
        utmMedium: true,
        utmCampaign: true,
        createdAt: true,
        items: {
          select: {
            variantId: true,
            quantity: true,
            lineTotal: true,
            costPrice: true,
            variant: {
              select: {
                product: {
                  select: {
                    category: { select: { name: true } },
                    brand: { select: { name: true } },
                  },
                },
              },
            },
          },
        },
      },
    }),
    prisma.order.findMany({
      where: { createdAt: { gte: deltaCurrStart, lt: deltaCurrEnd } },
      select: {
        status: true,
        subtotalAmount: true,
        discountAmount: true,
        totalAmount: true,
        items: { select: { costPrice: true, quantity: true } },
      },
    }),
    prisma.order.findMany({
      where: { createdAt: { gte: deltaPrevStart, lt: deltaPrevEnd } },
      select: {
        status: true,
        subtotalAmount: true,
        discountAmount: true,
        totalAmount: true,
        items: { select: { costPrice: true, quantity: true } },
      },
    }),
    prisma.order.groupBy({
      by: ["userId"],
      where: {
        status: {
          notIn: [
            OrderStatus.CANCELLED,
            OrderStatus.REFUNDED,
            OrderStatus.RETURNED,
          ],
        },
      },
      _min: { createdAt: true },
      _count: { id: true },
      _sum: { totalAmount: true },
    }),
    prisma.expense.aggregate({
      where: {
        category: ExpenseCategory.MARKETING,
        ...(Object.keys(windowFilter).length > 0 && {
          incurredAt: windowFilter,
        }),
      },
      _sum: { amount: true },
    }),
    prisma.orderItem.findMany({
      where: {
        variantId: { not: null },
        order: {
          createdAt: { gte: thirtyDaysAgo },
          status: {
            notIn: [
              OrderStatus.CANCELLED,
              OrderStatus.REFUNDED,
              OrderStatus.RETURNED,
            ],
          },
        },
      },
      distinct: ["variantId"],
      select: { variantId: true },
    }),
    prisma.productVariant.findMany({
      where: {
        isActive: true,
        product: { status: ProductStatus.ACTIVE },
        inventory: {
          trackInventory: true,
        },
      },
      select: {
        id: true,
        sku: true,
        name: true,
        price: true,
        costPrice: true,
        product: {
          select: { name: true, salesCount: true },
        },
        inventory: {
          select: { quantity: true, reservedQuantity: true },
        },
      },
    }),
  ]);

  const currSnap = aggregatePeriodSnapshot(currDeltaOrders);
  const prevSnap = aggregatePeriodSnapshot(prevDeltaOrders);

  // Build lifetime user map for cohort & repeat rate analysis
  const lifetimeUserMap = new Map<
    string,
    { firstOrderAt: Date; lifetimeOrders: number; lifetimeSpend: Prisma.Decimal }
  >();
  for (const row of userLifetimeGroups) {
    if (!row._min.createdAt) continue;
    lifetimeUserMap.set(row.userId, {
      firstOrderAt: row._min.createdAt,
      lifetimeOrders: row._count.id,
      lifetimeSpend: row._sum.totalAmount ?? new Prisma.Decimal(0),
    });
  }

  const newCustomerIds = new Set<string>();
  const returningCustomerIds = new Set<string>();
  const distinctActiveUsersInWindow = new Set<string>();
  let newCustomerRevenue = new Prisma.Decimal(0);
  let returningCustomerRevenue = new Prisma.Decimal(0);

  // Attribution, Category, Brand, Promo Maps
  const utmMap = new Map<
    string,
    {
      source: string;
      campaign: string;
      orders: number;
      cancelledOrReturned: number;
      grossSales: Prisma.Decimal;
      grossProfit: Prisma.Decimal;
    }
  >();

  const categoryMap = new Map<
    string,
    { name: string; unitsSold: number; revenue: Prisma.Decimal; cost: Prisma.Decimal }
  >();
  const brandMap = new Map<
    string,
    { name: string; unitsSold: number; revenue: Prisma.Decimal; cost: Prisma.Decimal }
  >();

  const couponMap = new Map<
    string,
    { label: string; uses: number; grossSales: Prisma.Decimal; discountGiven: Prisma.Decimal }
  >();
  const offerMap = new Map<
    string,
    { label: string; uses: number; grossSales: Prisma.Decimal; discountGiven: Prisma.Decimal }
  >();
  const bundleMap = new Map<
    string,
    { label: string; uses: number; grossSales: Prisma.Decimal; discountGiven: Prisma.Decimal }
  >();

  for (const order of windowOrders) {
    const isBadOrder =
      order.status === OrderStatus.CANCELLED ||
      order.status === OrderStatus.REFUNDED ||
      order.status === OrderStatus.RETURNED;

    const utmSource = order.utmSource?.trim() || "Direct / Organic";
    const utmCampaign = order.utmCampaign?.trim() || "—";
    const utmKey = `${utmSource}:::${utmCampaign}`;
    const utmEntry = utmMap.get(utmKey) ?? {
      source: utmSource,
      campaign: utmCampaign,
      orders: 0,
      cancelledOrReturned: 0,
      grossSales: new Prisma.Decimal(0),
      grossProfit: new Prisma.Decimal(0),
    };
    utmEntry.orders += 1;
    if (isBadOrder) {
      utmEntry.cancelledOrReturned += 1;
      utmMap.set(utmKey, utmEntry);
      continue;
    }

    // Active order processing
    let orderCost = new Prisma.Decimal(0);
    for (const item of order.items) {
      const itemCost = item.costPrice
        ? item.costPrice.mul(item.quantity)
        : new Prisma.Decimal(0);
      orderCost = orderCost.add(itemCost);

      const catName = item.variant?.product.category.name ?? "Uncategorized";
      const catEntry = categoryMap.get(catName) ?? {
        name: catName,
        unitsSold: 0,
        revenue: new Prisma.Decimal(0),
        cost: new Prisma.Decimal(0),
      };
      catEntry.unitsSold += item.quantity;
      catEntry.revenue = catEntry.revenue.add(item.lineTotal);
      catEntry.cost = catEntry.cost.add(itemCost);
      categoryMap.set(catName, catEntry);

      const brandName = item.variant?.product.brand?.name ?? "No Brand / In-House";
      const brandEntry = brandMap.get(brandName) ?? {
        name: brandName,
        unitsSold: 0,
        revenue: new Prisma.Decimal(0),
        cost: new Prisma.Decimal(0),
      };
      brandEntry.unitsSold += item.quantity;
      brandEntry.revenue = brandEntry.revenue.add(item.lineTotal);
      brandEntry.cost = brandEntry.cost.add(itemCost);
      brandMap.set(brandName, brandEntry);
    }

    const netOrderProd = order.subtotalAmount.sub(order.discountAmount);
    const orderProfit = netOrderProd.sub(orderCost);
    utmEntry.grossSales = utmEntry.grossSales.add(order.totalAmount);
    utmEntry.grossProfit = utmEntry.grossProfit.add(orderProfit);
    utmMap.set(utmKey, utmEntry);

    // Cohorts: check if user's very first non-cancelled order lies inside current window
    distinctActiveUsersInWindow.add(order.userId);
    const userLife = lifetimeUserMap.get(order.userId);
    const firstOrderAt = userLife?.firstOrderAt ?? order.createdAt;
    const isNewCustomer = !startDate || firstOrderAt >= startDate;

    if (isNewCustomer) {
      newCustomerIds.add(order.userId);
      newCustomerRevenue = newCustomerRevenue.add(order.totalAmount);
    } else {
      returningCustomerIds.add(order.userId);
      returningCustomerRevenue = returningCustomerRevenue.add(order.totalAmount);
    }

    // Promo tracking
    if (order.couponCode) {
      const c = couponMap.get(order.couponCode) ?? {
        label: order.couponCode,
        uses: 0,
        grossSales: new Prisma.Decimal(0),
        discountGiven: new Prisma.Decimal(0),
      };
      c.uses += 1;
      c.grossSales = c.grossSales.add(order.totalAmount);
      c.discountGiven = c.discountGiven.add(order.discountAmount);
      couponMap.set(order.couponCode, c);
    }
    if (order.offerTitle) {
      const o = offerMap.get(order.offerTitle) ?? {
        label: order.offerTitle,
        uses: 0,
        grossSales: new Prisma.Decimal(0),
        discountGiven: new Prisma.Decimal(0),
      };
      o.uses += 1;
      o.grossSales = o.grossSales.add(order.totalAmount);
      o.discountGiven = o.discountGiven.add(order.discountAmount);
      offerMap.set(order.offerTitle, o);
    }
    if (order.bundleName) {
      const b = bundleMap.get(order.bundleName) ?? {
        label: order.bundleName,
        uses: 0,
        grossSales: new Prisma.Decimal(0),
        discountGiven: new Prisma.Decimal(0),
      };
      b.uses += 1;
      b.grossSales = b.grossSales.add(order.totalAmount);
      b.discountGiven = b.discountGiven.add(order.discountAmount);
      bundleMap.set(order.bundleName, b);
    }
  }

  let repeatBuyersInWindow = 0;
  let totalLtvInWindow = new Prisma.Decimal(0);
  for (const uid of distinctActiveUsersInWindow) {
    const info = lifetimeUserMap.get(uid);
    if (!info) continue;
    if (info.lifetimeOrders >= 2) repeatBuyersInWindow += 1;
    totalLtvInWindow = totalLtvInWindow.add(info.lifetimeSpend);
  }

  const repeatPurchaseRatePercent =
    distinctActiveUsersInWindow.size > 0
      ? (
          (repeatBuyersInWindow / distinctActiveUsersInWindow.size) *
          100
        ).toFixed(1)
      : "0.0";
  const averageCustomerLtv =
    distinctActiveUsersInWindow.size > 0
      ? totalLtvInWindow
          .div(distinctActiveUsersInWindow.size)
          .toDecimalPlaces(2)
          .toFixed(2)
      : "0.00";

  const marketingSpend =
    marketingExpenseAgg._sum.amount ?? new Prisma.Decimal(0);
  const cac =
    marketingSpend.gt(0) && newCustomerIds.size > 0
      ? marketingSpend.div(newCustomerIds.size).toDecimalPlaces(2).toFixed(2)
      : null;

  // Dead stock (tracked active variants with stock > 0 and 0 sales in last 30 days)
  const soldLast30Set = new Set(
    recentSoldVariantGroups
      .map((r) => r.variantId)
      .filter((id): id is string => Boolean(id)),
  );
  const deadStock = trackedVariants
    .map((v) => {
      const availableStock = v.inventory
        ? Math.max(0, v.inventory.quantity - v.inventory.reservedQuantity)
        : 0;
      const unitValueDec = v.costPrice ?? v.price;
      const capitalTiedUpDec = unitValueDec.mul(availableStock);
      return {
        variantId: v.id,
        sku: v.sku,
        productName: v.product.name,
        variantName: v.name,
        availableStock,
        unitValue: unitValueDec.toFixed(2),
        capitalTiedUpNum: Number(capitalTiedUpDec),
        capitalTiedUp: capitalTiedUpDec.toFixed(2),
        totalHistoricalSales: v.product.salesCount,
      };
    })
    .filter((v) => v.availableStock > 0 && !soldLast30Set.has(v.variantId))
    .sort((a, b) => b.capitalTiedUpNum - a.capitalTiedUpNum)
    .slice(0, 15)
    .map((row) => ({
      variantId: row.variantId,
      sku: row.sku,
      productName: row.productName,
      variantName: row.variantName,
      availableStock: row.availableStock,
      unitValue: row.unitValue,
      capitalTiedUp: row.capitalTiedUp,
      totalHistoricalSales: row.totalHistoricalSales,
    }));

  const formatPromoRows = (
    map: Map<
      string,
      { label: string; uses: number; grossSales: Prisma.Decimal; discountGiven: Prisma.Decimal }
    >,
  ) =>
    Array.from(map.values())
      .sort((a, b) => b.grossSales.cmp(a.grossSales))
      .slice(0, 10)
      .map((r) => ({
        label: r.label,
        uses: r.uses,
        grossSales: r.grossSales.toFixed(2),
        discountGiven: r.discountGiven.toFixed(2),
        netRevenue: r.grossSales.sub(r.discountGiven).toFixed(2),
      }));

  return {
    range: resolvedRange,
    comparisonPeriod,
    deltas: {
      grossSales: {
        current: currSnap.grossSales.toFixed(2),
        previous: prevSnap.grossSales.toFixed(2),
        changePercent: computeDeltaPct(
          Number(currSnap.grossSales),
          Number(prevSnap.grossSales),
        ),
      },
      orderCount: {
        current: currSnap.activeCount,
        previous: prevSnap.activeCount,
        changePercent: computeDeltaPct(
          currSnap.activeCount,
          prevSnap.activeCount,
        ),
      },
      averageOrderValue: {
        current: currSnap.aov.toFixed(2),
        previous: prevSnap.aov.toFixed(2),
        changePercent: computeDeltaPct(Number(currSnap.aov), Number(prevSnap.aov)),
      },
      grossProfit: {
        current: currSnap.grossProfit.toFixed(2),
        previous: prevSnap.grossProfit.toFixed(2),
        changePercent: computeDeltaPct(
          Number(currSnap.grossProfit),
          Number(prevSnap.grossProfit),
        ),
      },
      cancelReturnRate: {
        currentPercent: currSnap.cancelReturnPct.toFixed(1),
        previousPercent: prevSnap.cancelReturnPct.toFixed(1),
        deltaPoints: (
          currSnap.cancelReturnPct - prevSnap.cancelReturnPct
        ).toFixed(1),
      },
    },
    cohorts: {
      newCustomersCount: newCustomerIds.size,
      returningCustomersCount: returningCustomerIds.size,
      newCustomerRevenue: newCustomerRevenue.toFixed(2),
      returningCustomerRevenue: returningCustomerRevenue.toFixed(2),
      repeatPurchaseRatePercent,
      marketingSpend: marketingSpend.toFixed(2),
      cac,
      averageCustomerLtv,
    },
    utmAttribution: Array.from(utmMap.values())
      .sort((a, b) => b.grossSales.cmp(a.grossSales))
      .slice(0, 15)
      .map((u) => {
        const activeOrders = u.orders - u.cancelledOrReturned;
        const completionRate =
          u.orders > 0 ? ((activeOrders / u.orders) * 100).toFixed(1) : "0.0";
        const aov =
          activeOrders > 0
            ? u.grossSales.div(activeOrders).toDecimalPlaces(2).toFixed(2)
            : "0.00";
        return {
          source: u.source,
          campaign: u.campaign,
          orders: u.orders,
          cancelledOrReturned: u.cancelledOrReturned,
          completionRatePercent: completionRate,
          grossSales: u.grossSales.toFixed(2),
          estimatedGrossProfit: u.grossProfit.toFixed(2),
          aov,
        };
      }),
    categoryPerformance: Array.from(categoryMap.values())
      .sort((a, b) => b.revenue.cmp(a.revenue))
      .slice(0, 8)
      .map((c) => {
        const profit = c.revenue.sub(c.cost);
        const marginPct = c.revenue.gt(0)
          ? profit.div(c.revenue).mul(100).toDecimalPlaces(1).toFixed(1)
          : "0.0";
        return {
          name: c.name,
          unitsSold: c.unitsSold,
          revenue: c.revenue.toFixed(2),
          grossProfit: profit.toFixed(2),
          marginPercent: marginPct,
        };
      }),
    brandPerformance: Array.from(brandMap.values())
      .sort((a, b) => b.revenue.cmp(a.revenue))
      .slice(0, 8)
      .map((b) => ({
        name: b.name,
        unitsSold: b.unitsSold,
        revenue: b.revenue.toFixed(2),
        grossProfit: b.revenue.sub(b.cost).toFixed(2),
      })),
    promoPerformance: {
      coupons: formatPromoRows(couponMap),
      offers: formatPromoRows(offerMap),
      bundles: formatPromoRows(bundleMap),
    },
    deadStock,
  };
};
