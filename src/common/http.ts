import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { ZodError, z, type ZodTypeAny } from 'zod';
import { BadRequestError } from './errors.js';

export function ok(res: Response, data: unknown, status = 200): void {
  res.status(status).json({ data });
}

export function asyncHandler(
  handler: (req: Request, res: Response, next: NextFunction) => Promise<unknown>,
): RequestHandler {
  return (req, res, next) => {
    void handler(req, res, next).catch(next);
  };
}

export function parseBody<T extends ZodTypeAny>(schema: T, body: unknown): z.infer<T> {
  try {
    return schema.parse(body) as z.infer<T>;
  } catch (error) {
    if (error instanceof ZodError) {
      const details = error.issues.map((issue) => ({
        field: issue.path.join('.') || '_',
        message: issue.message,
      }));
      throw new BadRequestError('Validation failed', 'VALIDATION_ERROR', details);
    }
    throw error;
  }
}
