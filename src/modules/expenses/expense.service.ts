import { HTTP_STATUS } from "../../constants/http-status.constants.js";
import { Prisma } from "../../generated/prisma/client.js";
import { prisma } from "../../lib/prisma.js";
import { ApiError } from "../../utils/ApiError.js";
import { buildPaginationMeta, parsePagination } from "../../utils/pagination.js";
import {
  CreateExpenseInput,
  ListExpensesQuery,
  UpdateExpenseInput,
} from "./expense.validation.js";

const expenseSelect = {
  id: true,
  title: true,
  category: true,
  amount: true,
  incurredAt: true,
  note: true,
  createdAt: true,
  updatedAt: true,
  recordedBy: {
    select: {
      id: true,
      name: true,
      email: true,
    },
  },
} as const;

type LoadedExpense = Prisma.ExpenseGetPayload<{ select: typeof expenseSelect }>;

const formatExpense = (expense: LoadedExpense) => ({
  ...expense,
  amount: expense.amount.toFixed(2),
});

export const listExpensesAdmin = async (query: ListExpensesQuery) => {
  const { page, limit, skip } = parsePagination(query.page, query.limit, 20, 100);

  const incurredAtFilter: Prisma.DateTimeFilter = {};
  if (query.from) {
    const d = new Date(query.from);
    if (!Number.isNaN(d.getTime())) incurredAtFilter.gte = d;
  }
  if (query.to) {
    const d = new Date(query.to);
    if (!Number.isNaN(d.getTime())) incurredAtFilter.lte = d;
  }

  const where: Prisma.ExpenseWhereInput = {
    ...(query.category && { category: query.category }),
    ...(Object.keys(incurredAtFilter).length > 0 && {
      incurredAt: incurredAtFilter,
    }),
    ...(query.search && {
      OR: [
        { title: { contains: query.search, mode: "insensitive" } },
        { note: { contains: query.search, mode: "insensitive" } },
      ],
    }),
  };

  const [expenses, total, totalAgg] = await Promise.all([
    prisma.expense.findMany({
      where,
      select: expenseSelect,
      orderBy: [{ incurredAt: "desc" }, { createdAt: "desc" }],
      skip,
      take: limit,
    }),
    prisma.expense.count({ where }),
    prisma.expense.aggregate({
      where,
      _sum: { amount: true },
    }),
  ]);

  return {
    items: expenses.map(formatExpense),
    totalAmount: (totalAgg._sum.amount ?? new Prisma.Decimal(0)).toFixed(2),
    meta: buildPaginationMeta(page, limit, total),
  };
};

export const createExpenseAdmin = async (
  input: CreateExpenseInput,
  actorId: string,
) => {
  const created = await prisma.expense.create({
    data: {
      title: input.title,
      category: input.category,
      amount: new Prisma.Decimal(input.amount.toFixed(2)),
      incurredAt: input.incurredAt ?? new Date(),
      note: input.note ?? null,
      recordedById: actorId,
    },
    select: expenseSelect,
  });

  return formatExpense(created);
};

export const updateExpenseAdmin = async (
  id: string,
  input: UpdateExpenseInput,
) => {
  const existing = await prisma.expense.findUnique({
    where: { id },
    select: { id: true },
  });

  if (!existing) {
    throw new ApiError(HTTP_STATUS.NOT_FOUND, "Expense record not found.");
  }

  const updated = await prisma.expense.update({
    where: { id },
    data: {
      ...(input.title !== undefined && { title: input.title }),
      ...(input.category !== undefined && { category: input.category }),
      ...(input.amount !== undefined && {
        amount: new Prisma.Decimal(input.amount.toFixed(2)),
      }),
      ...(input.incurredAt !== undefined && { incurredAt: input.incurredAt }),
      ...(input.note !== undefined && { note: input.note }),
    },
    select: expenseSelect,
  });

  return formatExpense(updated);
};

export const deleteExpenseAdmin = async (id: string) => {
  const existing = await prisma.expense.findUnique({
    where: { id },
    select: { id: true },
  });

  if (!existing) {
    throw new ApiError(HTTP_STATUS.NOT_FOUND, "Expense record not found.");
  }

  await prisma.expense.delete({ where: { id } });
};
