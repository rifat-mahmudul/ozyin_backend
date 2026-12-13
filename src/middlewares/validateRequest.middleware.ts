import { RequestHandler } from "express";
import { z } from "zod";

export const validateRequest = <T extends z.ZodType>(
  schema: T,
): RequestHandler => {
  return (req, res, next) => {
    const validationResult = schema.safeParse({
      body: req.body,
      query: req.query,
      params: req.params,
    });

    if (!validationResult.success) {
      return next(validationResult.error);
    }

    res.locals.validated = validationResult.data as {
      body?: unknown;
      query?: unknown;
      params?: unknown;
    };

    next();
  };
};
