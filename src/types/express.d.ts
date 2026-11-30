declare global {
  namespace Express {
    interface Request {
      requestId?: string;
      auth?: {
        userId: string;
        organizationId: string | null;
        email: string;
        name: string;
        role: string;
        tokenVersion: number;
      };
    }
  }
}

export {};
