export interface PaginationParams {
  page: number;
  limit: number;
  skip: number;
}

export interface PaginationMeta {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

export const parsePagination = (
  pageInput?: number,
  limitInput?: number,
  defaultLimit = 20,
  maxLimit = 100,
): PaginationParams => {
  const rawPage =
    typeof pageInput === "number" && Number.isFinite(pageInput) ? pageInput : 1;
  const rawLimit =
    typeof limitInput === "number" && Number.isFinite(limitInput)
      ? limitInput
      : defaultLimit;
  const page = Math.min(10000, Math.max(1, Math.floor(rawPage)));
  const limit = Math.min(maxLimit, Math.max(1, Math.floor(rawLimit)));

  return {
    page,
    limit,
    skip: (page - 1) * limit,
  };
};

export const buildPaginationMeta = (
  page: number,
  limit: number,
  total: number,
): PaginationMeta => {
  return {
    page,
    limit,
    total,
    totalPages: total === 0 ? 0 : Math.ceil(total / limit),
  };
};
